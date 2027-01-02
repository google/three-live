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
 *
 * @fileoverview Phase 2.2: Zero-WASM Analytical Depth-Heightfield & Plane Physics.
 * Replaces 1.5 MB Rapier3D WASM with a ~120-line semi-implicit Euler rigid-body
 * solver supporting gravity, restitution bounce, real-world WebXR depth heightfield
 * collisions, room plane collisions, and O(N^2) sphere-to-sphere Ballpit collisions.
 */

import type {XRDepthManager} from './xr-depth';
import {
  applyMeshTRS,
  extractPosition,
  extractQuaternion,
  extractScale,
  getMeshXRTraits,
} from './xr-traits';

export interface PhysicsBodyState {
  velocity: [number, number, number];
  radius: number;
  restitution: number;
  friction: number;
}

export interface XRCameraCollisionContext {
  modelRootMatrix?: Float32Array | null;
  viewMatrix?: Float32Array | null;
  projMatrix?: Float32Array | null;
  isAR?: boolean;
}

type Vec3 = [number, number, number];

interface AabbCollider {
  min: Vec3;
  max: Vec3;
  /** Upright cylinder-like prop (e.g. a pedestal), collided as a disc in plan. */
  round?: boolean;
}

interface SceneBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ceilingY: number;
}

/** Floor, props, and walls derived from the loaded scene's own meshes. */
interface SceneEnvironment {
  floorY: number;
  colliders: AabbCollider[];
  walls: SceneBounds;
}

/** Shared with the iOS and Android runtimes. */
const SCENE_WALL = 1.55;
const WIDE_FLOOR_SPAN = 1.8;
const FOUNTAIN_START_S = 2.2;
const FOUNTAIN_PERIOD_S = 1.8;
const GOLDEN_ANGLE = 2.39996;
/**
 * How far from the exact tap a finger still counts as touching a body, as an angle
 * at the eye: about 24 px on a phone, half of a 48 px touch target.
 */
export const TOUCH_SLOP_RAD = 0.033;

/** A finger tap: where the eye was and the point it hit, both in model space. */
export interface TouchRay {
  eye: Vec3;
  point: Vec3;
}

/** Whether the segment from `a` to `b` passes through the box. */
function segmentHitsBox(a: Vec3, b: Vec3, box: {min: Vec3; max: Vec3}): boolean {
  let t0 = 0;
  let t1 = 1;
  for (let k = 0; k < 3; k++) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-9) {
      if (a[k] < box.min[k] || a[k] > box.max[k]) return false;
      continue;
    }
    const u = (box.min[k] - a[k]) / d;
    const v = (box.max[k] - a[k]) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * How far back a finger tap looks, in seconds. It is handled when the finger lifts,
 * but was aimed at what the screen showed when the finger landed. Up close in AR, a
 * moving body is long gone by then.
 */
const TOUCH_LOOK_BACK_S = 0.25;

/**
 * Index of the body that came nearest a finger tap at any of its recent `centers`,
 * or `-1` when none came within `TOUCH_SLOP_RAD`. Bodies hidden behind a blocker do
 * not count.
 */
export function bodyNearTouch(
  touch: TouchRay,
  bodies: ReadonlyArray<{centers: readonly Vec3[]; radius: number}>,
  blockers: ReadonlyArray<{min: Vec3; max: Vec3}>,
): number {
  const {eye, point} = touch;
  const fromEye = (p: Vec3): Vec3 => [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const ray = fromEye(point);
  const len = Math.hypot(...ray);
  if (!(len > 1e-6)) return -1;
  let best = -1;
  let bestMiss = TOUCH_SLOP_RAD;
  bodies.forEach(({centers, radius}, i) => {
    for (const center of centers) {
      const c = fromEye(center);
      const dist = Math.hypot(...c);
      if (!(dist > radius)) continue;
      const cos = (c[0] * ray[0] + c[1] * ray[1] + c[2] * ray[2]) / (dist * len);
      const miss = Math.acos(Math.max(-1, Math.min(1, cos))) - Math.asin(radius / dist);
      if (miss > bestMiss || blockers.some((b) => segmentHitsBox(eye, center, b))) continue;
      bestMiss = miss;
      best = i;
    }
  });
  return best;
}

/** World-space AABB of a mesh's primitives, or `null` when it has no geometry. */
function meshAabb(mesh: any): AabbCollider | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const m = mesh.transform as Float32Array;
  for (const prim of mesh.primitives ?? []) {
    const p = prim?.positions;
    if (!p) continue;
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const w = m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k];
        if (w < min[k]) min[k] = w;
        if (w > max[k]) max[k] = w;
      }
    }
  }
  return min[0] <= max[0] ? {min, max} : null;
}

const isDynamicMesh = (mesh: any): boolean => {
  const t = mesh && getMeshXRTraits(mesh);
  return t?.physics === 'dynamic' && !t?.rigidBody;
};

const dynMeshes = (meshes: any[]): any[] =>
  meshes.filter((m) => m && m.visible !== false && isDynamicMesh(m));

/** Meshes that move on their own (or by hand) never act as static colliders. */
const isMovingTrait = (t: any): boolean =>
  Boolean(
    t &&
      (t.orbit ||
        t.follow ||
        t.lazyFollow ||
        t.billboard ||
        t.grab ||
        t.grabbable ||
        t.rigidBody ||
        (Array.isArray(t.traits) &&
          t.traits.some((n: unknown) => ['grab', 'billboard', 'follow'].includes(n as string)))),
  );

export class XRHeightfieldPhysics {
  private bodies = new WeakMap<object, PhysicsBodyState>();
  private sceneKey: object | null = null;
  private sceneEnv: SceneEnvironment | null = null;
  private elapsed = 0;
  private fountainTimer = 0;
  private fountainIndex = 0;
  private settledTime = 0;
  /** Where each body was over the last `TOUCH_LOOK_BACK_S`, for finger taps. */
  private recent: Array<{time: number; wall: number; centers: Map<object, Vec3>}> =
    [];
  public gravity: [number, number, number] = [0, -9.81, 0];
  public tableCenter: [number, number] = [0, 0];
  public tableRadius = 0.62;
  public colliders: Array<{
    min: [number, number, number];
    max: [number, number, number];
  }> = [];
  public roomBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    ceilingY: number;
  } | null = null;

  public getOrCreateBody(mesh: any): PhysicsBodyState {
    let state = this.bodies.get(mesh);
    if (!state) {
      let radius = 0.1;
      let maxR = 0;
      for (const prim of mesh?.primitives ?? []) {
        const pos = prim?.positions;
        if (!pos) continue;
        for (let i = 0; i + 2 < pos.length; i += 3) {
          const r = Math.hypot(pos[i], pos[i + 1], pos[i + 2]);
          if (r > maxR) maxR = r;
        }
      }
      if (maxR > 0.005) radius = maxR;
      const scl = extractScale(mesh.transform);
      radius *= Math.max(scl[0], scl[1], scl[2]);
      state = {
        velocity: [0, 0, 0],
        radius,
        restitution: 0.65,
        friction: 0.25,
      };
      this.bodies.set(mesh, state);
    }
    return state;
  }

  public setVelocity(mesh: any, vx: number, vy: number, vz: number): void {
    const body = this.getOrCreateBody(mesh);
    body.velocity = [vx, vy, vz];
  }

  /**
   * Derives the floor, prop colliders, and walls from the scene's static meshes,
   * matching the iOS and Android runtimes: a mesh wider than 1.8 m on both
   * horizontal axes is a floor, everything else is a box (or round) prop.
   */
  private syncScene(meshes: any[], fallbackFloorY: number): SceneEnvironment | null {
    const dyn = dynMeshes(meshes);
    if (dyn.length === 0) return null;
    if (this.sceneEnv && this.sceneKey === dyn[0]) return this.sceneEnv;

    const colliders: AabbCollider[] = [];
    let wideFloorY: number | null = null;
    for (const mesh of meshes) {
      if (!mesh?.transform || isDynamicMesh(mesh)) continue;
      const t = getMeshXRTraits(mesh) as any;
      const colliderOnly = t?.collider === 'only';
      if ((mesh.visible === false && !colliderOnly) || isMovingTrait(t)) continue;
      if ([false, 'false', 'none'].includes(t?.collider)) continue;
      const aabb = meshAabb(mesh);
      if (!aabb) continue;
      const {min, max} = aabb;
      const spanX = max[0] - min[0];
      const spanZ = max[2] - min[2];
      if (spanX > WIDE_FLOOR_SPAN && spanZ > WIDE_FLOOR_SPAN) {
        wideFloorY = wideFloorY === null ? max[1] : Math.max(wideFloorY, max[1]);
      } else {
        const round = spanX > 0.25 && spanX < 2.2 && Math.abs(spanX - spanZ) < 0.05;
        colliders.push({min, max, round});
      }
    }
    const floorY =
      wideFloorY ?? colliders.reduce((y, c) => Math.min(y, c.max[1]), fallbackFloorY);
    for (const c of colliders) c.round = c.round && c.max[1] > floorY + 0.12;

    // Never pull in a body the author placed outside the default walls.
    let wx = SCENE_WALL;
    let wz = SCENE_WALL;
    for (const mesh of dyn) {
      const p = extractPosition(mesh.transform);
      const r = this.getOrCreateBody(mesh).radius;
      wx = Math.max(wx, Math.abs(p[0]) + r);
      wz = Math.max(wz, Math.abs(p[2]) + r);
    }
    this.sceneKey = dyn[0];
    this.sceneEnv = {
      floorY,
      colliders,
      walls: {minX: -wx, maxX: wx, minZ: -wz, maxZ: wz, ceilingY: Infinity},
    };
    this.elapsed = this.fountainTimer = this.settledTime = 0;
    this.recent = [];
    this.fountainIndex = 0;
    if (dyn.length > 1) {
      dyn.forEach((mesh, i) => {
        const v = this.getOrCreateBody(mesh).velocity;
        if (v[0] || v[1] || v[2]) return;
        const a = (i / dyn.length) * Math.PI * 2;
        this.setVelocity(mesh, Math.cos(a) * 0.85, 1.1 + (i % 4) * 0.45, Math.sin(a) * 0.85);
      });
    }
    return this.sceneEnv;
  }

  /**
   * Steps a scene against its own floor and props, and keeps multi-body scenes
   * lively with a periodic toss (matching the iOS and Android runtimes).
   */
  public stepScene(
    meshes: any[],
    dt: number,
    fallbackFloorY = 0,
    onBounce?: (mesh: any, speed: number) => void,
    isHeld?: (mesh: any) => boolean,
  ): void {
    if (!(dt > 0)) return;
    const env = this.syncScene(meshes, fallbackFloorY);
    if (!env) return;
    const free = isHeld ? meshes.filter((m) => !isDynamicMesh(m) || !isHeld(m)) : meshes;
    this.step(free, dt, undefined, env.floorY, undefined, onBounce, undefined, env);

    const clampedDt = Math.max(0.001, Math.min(0.05, dt));
    this.elapsed += clampedDt;
    const dyn = dynMeshes(free);
    this.recent = this.recent.filter((f) => this.elapsed - f.time <= TOUCH_LOOK_BACK_S);
    if (dyn.length === 0) return;
    this.recent.push({
      time: this.elapsed,
      wall: performance.now(),
      centers: new Map(dyn.map((m) => [m, extractPosition(m.transform)])),
    });
    if (dyn.length > 1) {
      this.fountainTimer += clampedDt;
      if (this.elapsed >= FOUNTAIN_START_S && this.fountainTimer >= FOUNTAIN_PERIOD_S) {
        this.fountainTimer = 0;
        const i = this.fountainIndex++ % dyn.length;
        const p = extractPosition(dyn[i].transform);
        const a = i * GOLDEN_ANGLE + this.elapsed;
        this.setVelocity(
          dyn[i],
          -p[0] * 0.8 + Math.cos(a) * 0.45,
          3.4 + (i % 4) * 0.45,
          -p[2] * 0.8 + Math.sin(a) * 0.45,
        );
      }
    }
    const settled = dyn.every((m) => {
      const v = this.getOrCreateBody(m).velocity;
      return v[0] * v[0] + v[1] * v[1] + v[2] * v[2] < 0.025;
    });
    this.settledTime = settled ? this.settledTime + clampedDt : 0;
    if (this.settledTime >= FOUNTAIN_PERIOD_S) {
      this.settledTime = 0;
      this.tossAll(dyn);
    }
  }

  private tossAll(dyn: any[]): void {
    dyn.forEach((mesh, i) => {
      const p = extractPosition(mesh.transform);
      if (dyn.length === 1) {
        this.setVelocity(mesh, -p[0] * 1.5, 2.8, -p[2] * 1.5);
        return;
      }
      const a = i * GOLDEN_ANGLE;
      this.setVelocity(
        mesh,
        -p[0] * 0.85 + Math.cos(a) * 0.55,
        3.6 + (i % 5) * 0.38,
        -p[2] * 0.85 + Math.sin(a) * 0.55,
      );
    });
  }

  /**
   * Tapping a dynamic body tosses only that body (others move only if it hits
   * them); tapping anything else tosses every body. Returns `false` when the scene
   * has none. With `touch`, a finger tap that just misses a body still counts as
   * touching it, and one that hit no mesh (`hitMesh` is `null`) does nothing else.
   */
  public impulseOnSelect(meshes: any[], hitMesh: any, touch?: TouchRay): boolean {
    const dyn = dynMeshes(meshes);
    if (dyn.length === 0) return false;
    this.settledTime = 0;
    // Expire look-back history in wall-clock time too. `elapsed` only
    // advances while stepping, so after a pause (tab hidden, stepping
    // stopped) stale centers would otherwise match a tap near where a body
    // used to be, long past `TOUCH_LOOK_BACK_S`.
    // Simulation age is already pruned in `stepScene`; only wall time can
    // have moved on since the last step.
    this.recent = this.recent.filter(
      (f) => performance.now() - f.wall <= TOUCH_LOOK_BACK_S * 1000,
    );
    let idx = dyn.indexOf(hitMesh);
    if (idx < 0 && touch) {
      const bodies = dyn.map((m) => ({
        centers: [
          extractPosition(m.transform),
          ...this.recent.map((f) => f.centers.get(m)).filter((c) => c !== undefined),
        ],
        radius: this.getOrCreateBody(m).radius,
      }));
      // Anything visible in front of the body hides it, not just static
      // colliders: a grabbable prop or a `collider: 'none'` panel the finger
      // actually landed on must not hand the tap to the ball behind it.
      // `pointerEvents: 'none'` meshes are tap-through by design, and dynamic
      // bodies are skipped (the candidate would block itself). AABBs are read
      // at tap time so a moved occluder blocks where it is now.
      const blockers = [...(this.sceneEnv?.colliders ?? [])];
      for (const m of meshes) {
        if (!m?.transform || m.visible === false || dyn.includes(m)) continue;
        if (getMeshXRTraits(m)?.pointerEvents === 'none') continue;
        const b = meshAabb(m);
        if (b) blockers.push(b);
      }
      idx = bodyNearTouch(touch, bodies, blockers);
      if (idx >= 0) hitMesh = dyn[idx];
    }
    if (idx < 0) {
      if (touch && !hitMesh) return false;
      this.tossAll(dyn);
      return true;
    }
    const h = extractPosition(hitMesh.transform);
    const a = idx * GOLDEN_ANGLE + this.elapsed;
    const vy = this.getOrCreateBody(hitMesh).velocity[1];
    this.setVelocity(
      hitMesh,
      -h[0] * 0.9 + Math.cos(a) * 0.65,
      Math.max(vy + 3.8, 3.8),
      -h[2] * 0.9 + Math.sin(a) * 0.65,
    );
    return true;
  }

  /**
   * Steps all `userData.xr.physics = 'dynamic'` meshes for `dt` seconds.
   */
  public step(
    meshes: any[],
    dt: number,
    depthManager?: XRDepthManager,
    floorY = 0,
    tableY?: number,
    onBounce?: (mesh: any, speed: number) => void,
    xrCameraContext?: XRCameraCollisionContext,
    env?: SceneEnvironment,
  ): void {
    if (!(dt > 0)) return;
    const clampedDt = Math.max(0.001, Math.min(0.05, dt));
    const dynamicMeshes: Array<{mesh: any; body: PhysicsBodyState}> = [];

    for (const mesh of meshes) {
      if (!mesh || mesh.visible === false) continue;
      const traits = getMeshXRTraits(mesh);
      if (traits?.physics !== 'dynamic' || traits?.rigidBody) continue;

      const body = this.getOrCreateBody(mesh);
      dynamicMeshes.push({mesh, body});

      const pos = extractPosition(mesh.transform);
      const quat = extractQuaternion(mesh.transform);
      const scl = extractScale(mesh.transform);

      // 1. Semi-implicit Euler integration
      body.velocity[0] += this.gravity[0] * clampedDt;
      body.velocity[1] += this.gravity[1] * clampedDt;
      body.velocity[2] += this.gravity[2] * clampedDt;

      pos[0] += body.velocity[0] * clampedDt;
      pos[1] += body.velocity[1] * clampedDt;
      pos[2] += body.velocity[2] * clampedDt;

      // 2. Check WebXR hardware depth heightfield collision
      if (depthManager && depthManager.getLatestDepthInfo()) {
        const viewMat = xrCameraContext?.viewMatrix;
        const projMat = xrCameraContext?.projMatrix;
        if (viewMat && projMat) {
          const rm = xrCameraContext?.modelRootMatrix;
          const sRoot = rm ? Math.hypot(rm[0], rm[1], rm[2]) || 1 : 1;
          const wx = rm
            ? rm[0] * pos[0] + rm[4] * pos[1] + rm[8] * pos[2] + rm[12]
            : pos[0];
          const wy = rm
            ? rm[1] * pos[0] + rm[5] * pos[1] + rm[9] * pos[2] + rm[13]
            : pos[1];
          const wz = rm
            ? rm[2] * pos[0] + rm[6] * pos[1] + rm[10] * pos[2] + rm[14]
            : pos[2];

          const vx =
            viewMat[0] * wx + viewMat[4] * wy + viewMat[8] * wz + viewMat[12];
          const vy =
            viewMat[1] * wx + viewMat[5] * wy + viewMat[9] * wz + viewMat[13];
          const vz =
            viewMat[2] * wx + viewMat[6] * wy + viewMat[10] * wz + viewMat[14];
          const camDist = -vz;

          const cx =
            projMat[0] * vx + projMat[4] * vy + projMat[8] * vz + projMat[12];
          const cy =
            projMat[1] * vx + projMat[5] * vy + projMat[9] * vz + projMat[13];
          const cw =
            projMat[3] * vx + projMat[7] * vy + projMat[11] * vz + projMat[15];

          if (cw > 0.05 && camDist > 0.15) {
            const u = (cx / cw) * 0.5 + 0.5;
            const v = 0.5 - (cy / cw) * 0.5;
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
              const sample = depthManager.sampleDepthAndNormal(u, v, projMat);
              const worldRadius = body.radius * sRoot;
              if (
                sample &&
                sample.depthMeters > 0.2 &&
                camDist + worldRadius > sample.depthMeters &&
                camDist - worldRadius < sample.depthMeters + 0.18
              ) {
                const [vnx, vny, vnz] = sample.normal;
                const invS = 1 / sRoot;
                const m00 = rm ? rm[0] * invS : 1,
                  m10 = rm ? rm[1] * invS : 0,
                  m20 = rm ? rm[2] * invS : 0;
                const m01 = rm ? rm[4] * invS : 0,
                  m11 = rm ? rm[5] * invS : 1,
                  m21 = rm ? rm[6] * invS : 0;
                const m02 = rm ? rm[8] * invS : 0,
                  m12 = rm ? rm[9] * invS : 0,
                  m22 = rm ? rm[10] * invS : 1;

                // Column vectors of R_vm = R_v * R_m in view space
                const r00 =
                  viewMat[0] * m00 + viewMat[4] * m10 + viewMat[8] * m20;
                const r10 =
                  viewMat[1] * m00 + viewMat[5] * m10 + viewMat[9] * m20;
                const r20 =
                  viewMat[2] * m00 + viewMat[6] * m10 + viewMat[10] * m20;

                const r01 =
                  viewMat[0] * m01 + viewMat[4] * m11 + viewMat[8] * m21;
                const r11 =
                  viewMat[1] * m01 + viewMat[5] * m11 + viewMat[9] * m21;
                const r21 =
                  viewMat[2] * m01 + viewMat[6] * m11 + viewMat[10] * m21;

                const r02 =
                  viewMat[0] * m02 + viewMat[4] * m12 + viewMat[8] * m22;
                const r12 =
                  viewMat[1] * m02 + viewMat[5] * m12 + viewMat[9] * m22;
                const r22 =
                  viewMat[2] * m02 + viewMat[6] * m12 + viewMat[10] * m22;

                let lnx = r00 * vnx + r10 * vny + r20 * vnz;
                let lny = r01 * vnx + r11 * vny + r21 * vnz;
                let lnz = r02 * vnx + r12 * vny + r22 * vnz;
                const nLen = Math.hypot(lnx, lny, lnz) || 1;
                lnx /= nLen;
                lny /= nLen;
                lnz /= nLen;

                const vDotN =
                  body.velocity[0] * lnx +
                  body.velocity[1] * lny +
                  body.velocity[2] * lnz;
                if (vDotN < 0) {
                  const j = -(1 + body.restitution) * vDotN;
                  body.velocity[0] += j * lnx;
                  body.velocity[1] += j * lny;
                  body.velocity[2] += j * lnz;
                  const pushLocal = Math.min(
                    (camDist + worldRadius - sample.depthMeters) * invS,
                    body.radius * 1.5,
                  );
                  pos[0] += lnx * pushLocal;
                  pos[1] += lny * pushLocal;
                  pos[2] += lnz * pushLocal;
                  onBounce?.(mesh, Math.abs(vDotN));
                }
              }
            }
          }
        } else {
          const u = Math.max(0, Math.min(1, pos[0] * 0.5 + 0.5));
          const v = Math.max(0, Math.min(1, 0.5 - pos[1] * 0.35));
          const sample = depthManager.sampleDepthAndNormal(u, v);
          if (sample) {
            const virtDepth = Math.abs(pos[2]);
            if (
              virtDepth + body.radius > sample.depthMeters &&
              virtDepth - body.radius < sample.depthMeters + 0.25
            ) {
              const [nx, ny, nz] = sample.normal;
              const vDotN =
                body.velocity[0] * nx +
                body.velocity[1] * ny +
                body.velocity[2] * nz;
              if (vDotN < 0) {
                const j = -(1 + body.restitution) * vDotN;
                body.velocity[0] += j * nx;
                body.velocity[1] += j * ny;
                body.velocity[2] += j * nz;
                pos[2] = -Math.max(0.05, sample.depthMeters - body.radius);
                onBounce?.(mesh, Math.abs(vDotN));
              }
            }
          }
        }
      }

      // 3 & 4. Check tabletop surface collision & floor plane collision
      const resolvePlaneBounce = (planeY: number) => {
        const impactSpeed = Math.abs(body.velocity[1]);
        pos[1] = planeY + body.radius;
        if (body.velocity[1] < 0) {
          body.velocity[1] = -body.velocity[1] * body.restitution;
          body.velocity[0] *= 1 - body.friction * clampedDt * 5;
          body.velocity[2] *= 1 - body.friction * clampedDt * 5;
          if (Math.abs(body.velocity[1]) < 0.08) body.velocity[1] = 0;
          if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
        }
      };

      if (tableY !== undefined) {
        const dxT = pos[0] - this.tableCenter[0];
        const dzT = pos[2] - this.tableCenter[1];
        const distT = Math.hypot(dxT, dzT);
        if (
          distT < this.tableRadius + body.radius * 0.4 &&
          pos[1] - body.radius < tableY &&
          pos[1] >= tableY - body.radius - 0.35
        ) {
          resolvePlaneBounce(tableY);
        } else if (
          pos[1] < tableY &&
          pos[1] + body.radius > floorY &&
          distT < this.tableRadius + body.radius &&
          distT > 1e-4
        ) {
          const nx = dxT / distT;
          const nz = dzT / distT;
          pos[0] = this.tableCenter[0] + nx * (this.tableRadius + body.radius);
          pos[2] = this.tableCenter[1] + nz * (this.tableRadius + body.radius);
          const vDotN = body.velocity[0] * nx + body.velocity[2] * nz;
          if (vDotN < 0) {
            body.velocity[0] -= (1 + body.restitution) * vDotN * nx;
            body.velocity[2] -= (1 + body.restitution) * vDotN * nz;
            if (Math.abs(vDotN) > 0.2) onBounce?.(mesh, Math.abs(vDotN));
          }
        }
      }

      const activeColliders: AabbCollider[] = xrCameraContext?.isAR
        ? []
        : env
          ? env.colliders.concat(this.colliders)
          : this.colliders;
      for (const box of activeColliders) {
        let cx = Math.max(box.min[0], Math.min(box.max[0], pos[0]));
        const cy = Math.max(box.min[1], Math.min(box.max[1], pos[1]));
        let cz = Math.max(box.min[2], Math.min(box.max[2], pos[2]));
        if (box.round) {
          const mx = (box.min[0] + box.max[0]) * 0.5;
          const mz = (box.min[2] + box.max[2]) * 0.5;
          const rad = (box.max[0] - box.min[0]) * 0.5;
          const rd = Math.hypot(pos[0] - mx, pos[2] - mz);
          const k = rd > rad && rd > 1e-5 ? rad / rd : 1;
          cx = mx + (pos[0] - mx) * k;
          cz = mz + (pos[2] - mz) * k;
        }
        const dx = pos[0] - cx;
        const dy = pos[1] - cy;
        const dz = pos[2] - cz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < body.radius) {
          let nx = 0,
            ny = 1,
            nz = 0;
          if (dist > 1e-5) {
            nx = dx / dist;
            ny = dy / dist;
            nz = dz / dist;
            pos[0] = cx + nx * body.radius;
            pos[1] = cy + ny * body.radius;
            pos[2] = cz + nz * body.radius;
          } else {
            pos[1] = box.max[1] + body.radius;
          }
          const vDotN =
            body.velocity[0] * nx +
            body.velocity[1] * ny +
            body.velocity[2] * nz;
          if (vDotN < 0) {
            const j = -(1 + body.restitution) * vDotN;
            body.velocity[0] += j * nx;
            body.velocity[1] += j * ny;
            body.velocity[2] += j * nz;
            if (ny > 0.7 && Math.abs(body.velocity[1]) < 0.08) {
              body.velocity[1] = 0;
            }
            // Balls at rest on a raised prop roll off instead of piling up.
            if (
              env &&
              ny > 0.7 &&
              box.max[1] > floorY + 0.12 &&
              body.velocity[0] ** 2 + body.velocity[2] ** 2 < 0.02
            ) {
              const a = dynamicMeshes.length * GOLDEN_ANGLE;
              body.velocity[0] += Math.cos(a) * 0.35;
              body.velocity[2] += Math.sin(a) * 0.35;
            }
            if (Math.abs(vDotN) > 0.2) onBounce?.(mesh, Math.abs(vDotN));
          }
        }
      }

      if (pos[1] - body.radius < floorY) {
        resolvePlaneBounce(floorY);
      }

      const b = this.roomBounds ?? env?.walls;
      if (b) {
        if (pos[1] + body.radius > b.ceilingY) {
          const impactSpeed = Math.abs(body.velocity[1]);
          pos[1] = b.ceilingY - body.radius;
          if (body.velocity[1] > 0) {
            body.velocity[1] = -body.velocity[1] * body.restitution;
            if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
          }
        }
        if (pos[0] - body.radius < b.minX) {
          const impactSpeed = Math.abs(body.velocity[0]);
          pos[0] = b.minX + body.radius;
          if (body.velocity[0] < 0) {
            body.velocity[0] = -body.velocity[0] * body.restitution;
            if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
          }
        } else if (pos[0] + body.radius > b.maxX) {
          const impactSpeed = Math.abs(body.velocity[0]);
          pos[0] = b.maxX - body.radius;
          if (body.velocity[0] > 0) {
            body.velocity[0] = -body.velocity[0] * body.restitution;
            if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
          }
        }
        if (pos[2] - body.radius < b.minZ) {
          const impactSpeed = Math.abs(body.velocity[2]);
          pos[2] = b.minZ + body.radius;
          if (body.velocity[2] < 0) {
            body.velocity[2] = -body.velocity[2] * body.restitution;
            if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
          }
        } else if (pos[2] + body.radius > b.maxZ) {
          const impactSpeed = Math.abs(body.velocity[2]);
          pos[2] = b.maxZ - body.radius;
          if (body.velocity[2] > 0) {
            body.velocity[2] = -body.velocity[2] * body.restitution;
            if (impactSpeed > 0.2) onBounce?.(mesh, impactSpeed);
          }
        }
      }

      applyMeshTRS(mesh, quat, pos, scl);
    }

    // 5. Resolve sphere-to-sphere elastic collisions (for dynamic ballpit scenes!)
    for (let i = 0; i < dynamicMeshes.length; i++) {
      for (let j = i + 1; j < dynamicMeshes.length; j++) {
        const a = dynamicMeshes[i];
        const b = dynamicMeshes[j];
        const posA = extractPosition(a.mesh.transform);
        const posB = extractPosition(b.mesh.transform);
        const dx = posB[0] - posA[0];
        const dy = posB[1] - posA[1];
        const dz = posB[2] - posA[2];
        const dist = Math.hypot(dx, dy, dz);
        const minDist = a.body.radius + b.body.radius;

        if (dist > 1e-5 && dist < minDist) {
          const nx = dx / dist;
          const ny = dy / dist;
          const nz = dz / dist;
          const overlap = (minDist - dist) * 0.5;

          posA[0] -= nx * overlap;
          posA[1] -= ny * overlap;
          posA[2] -= nz * overlap;
          posB[0] += nx * overlap;
          posB[1] += ny * overlap;
          posB[2] += nz * overlap;

          const rvx = b.body.velocity[0] - a.body.velocity[0];
          const rvy = b.body.velocity[1] - a.body.velocity[1];
          const rvz = b.body.velocity[2] - a.body.velocity[2];
          const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;

          if (velAlongNormal < 0) {
            const e = Math.min(a.body.restitution, b.body.restitution);
            const impulse = -(1 + e) * velAlongNormal * 0.5;
            a.body.velocity[0] -= impulse * nx;
            a.body.velocity[1] -= impulse * ny;
            a.body.velocity[2] -= impulse * nz;
            b.body.velocity[0] += impulse * nx;
            b.body.velocity[1] += impulse * ny;
            b.body.velocity[2] += impulse * nz;
          }

          applyMeshTRS(
            a.mesh,
            extractQuaternion(a.mesh.transform),
            posA,
            extractScale(a.mesh.transform),
          );
          applyMeshTRS(
            b.mesh,
            extractQuaternion(b.mesh.transform),
            posB,
            extractScale(b.mesh.transform),
          );
        }
      }
    }
  }
}
