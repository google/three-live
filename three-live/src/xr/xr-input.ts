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
 * @fileoverview Phase 1.2: 6DoF Input, Ray/Direct-Pinch & Mobile Screen Touch Manager.
 * Tracks WebXR controllers, 25-joint XRHand pinch hysteresis, and mobile screen touch rays,
 * performing mesh raycasting & poke detection and dispatching `xr-select-*` & `xr-squeeze` events.
 */

import {
  mat4Create,
  mat4FromRotationTranslationScale,
  rayIntersectsTriangle,
} from '../math';
import {registeredPlugins} from '../plugin';
import {
  extractPosition,
  extractQuaternion,
  getMeshXRTraits,
  type XRPose6DoF,
  type XRTraitSystem,
} from './xr-traits';

export interface XRInputHit {
  mesh: any;
  distance: number;
  point: [number, number, number];
  uv: [number, number];
}

export type XRSpatialSlotEventType =
  | 'pointermove'
  | 'pointerdown'
  | 'pointerup'
  | 'pointercancel'
  | 'click';

export interface XRSpatialPointerContext {
  hand: 'left' | 'right' | 'screen';
  buttons: number;
  rayOrigin?: [number, number, number];
  rayDirection?: [number, number, number];
  thumbstickY?: number;
  dt?: number;
}

/** Select state is keyed by this, so duplicates for one hand share a slot. */
const HANDS = ['left', 'right', 'screen'] as const;
const handOf = (source: any): 'left' | 'right' | 'screen' =>
  source?.handedness === 'left' || source?.handedness === 'right'
    ? source.handedness
    : 'screen';

export type XRSelectEndReason =
  | 'release'
  | 'input-lost'
  | 'tracking-lost'
  | 'session-hidden'
  | 'session-end';

export interface XRSelectEventDetail {
  hand: 'left' | 'right' | 'screen';
  pivotPosition: [number, number, number];
  quaternion: [number, number, number, number];
  rayOrigin: [number, number, number];
  rayDirection: [number, number, number];
  hit: XRInputHit | null;
  reason?: XRSelectEndReason;
  canceled?: boolean;
}

/**
 * Raycasts a 3D world ray `(origin, dir)` against all interactive `MeshGpu` instances in `ThreeView`.
 */
const _v0: [number, number, number] = [0, 0, 0];
const _v1: [number, number, number] = [0, 0, 0];
const _v2: [number, number, number] = [0, 0, 0];
const _sphereCenter: [number, number, number] = [0, 0, 0];

function getOrComputePrimitiveSphere(
  prim: any,
  pos: Float32Array,
): {
  cx: number;
  cy: number;
  cz: number;
  r: number;
} {
  if (prim._boundingSphere) return prim._boundingSphere;
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const r = Math.hypot(maxX - cx, maxY - cy, maxZ - cz);
  prim._boundingSphere = {cx, cy, cz, r};
  return prim._boundingSphere;
}

function maxMatrixScale(m: Float32Array): number {
  const sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);
  return Math.max(sx, sy, sz, 1e-4);
}

function rayIntersectsSphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  maxDist: number,
): boolean {
  const vx = cx - ox;
  const vy = cy - oy;
  const vz = cz - oz;
  const proj = vx * dx + vy * dy + vz * dz;
  if (proj + r < 0 || proj - r > maxDist) return false;
  const distSq = vx * vx + vy * vy + vz * vz - proj * proj;
  return distSq <= r * r;
}

export function raycastGpuMeshes(
  meshes: any[],
  modelRootMatrixOrOrigin: Float32Array | [number, number, number] | null,
  originOrDir: [number, number, number],
  maybeDir?: [number, number, number],
): XRInputHit | null {
  let modelRootMatrix: Float32Array | null = null;
  let origin: [number, number, number];
  let dir: [number, number, number];

  if (maybeDir !== undefined) {
    modelRootMatrix = modelRootMatrixOrOrigin as Float32Array | null;
    origin = originOrDir;
    dir = maybeDir;
  } else {
    origin = modelRootMatrixOrOrigin as [number, number, number];
    dir = originOrDir;
  }

  let closestHit: XRInputHit | null = null;
  const outHit = {
    distance: Infinity,
    point: [0, 0, 0] as [number, number, number],
    normal: [0, 0, 1] as [number, number, number],
  };

  const rootScale = modelRootMatrix ? maxMatrixScale(modelRootMatrix) : 1.0;

  for (const mesh of meshes) {
    if (
      !mesh ||
      (mesh.visible === false && !mesh.renderViaQuadLayer) ||
      mesh.name === '__xr_reticle__'
    ) {
      continue;
    }
    const traits = getMeshXRTraits(mesh);
    if (traits?.pointerEvents === 'none') continue;

    const effectiveRoot = mesh.worldSpace ? null : modelRootMatrix;
    const effectiveRootScale = mesh.worldSpace ? 1.0 : rootScale;
    const m =
      mesh.worldSpace &&
      mesh.worldMatrix instanceof Float32Array &&
      mesh.worldMatrix.length === 16
        ? mesh.worldMatrix
        : mesh.transform;
    const meshScale = maxMatrixScale(m) * effectiveRootScale;

    for (const prim of mesh.primitives || []) {
      const pos = prim.positions as Float32Array | undefined;
      if (!pos || pos.length < 9) continue;

      const sphere = getOrComputePrimitiveSphere(prim, pos);
      transformCoordsOut(
        _sphereCenter,
        sphere.cx,
        sphere.cy,
        sphere.cz,
        m,
        effectiveRoot,
      );
      const worldRadius = sphere.r * meshScale + 0.05;
      if (
        !rayIntersectsSphere(
          origin[0],
          origin[1],
          origin[2],
          dir[0],
          dir[1],
          dir[2],
          _sphereCenter[0],
          _sphereCenter[1],
          _sphereCenter[2],
          worldRadius,
          outHit.distance,
        )
      ) {
        continue;
      }

      const uvs = prim.uvs as Float32Array | undefined;
      const indices = prim.indices as Uint16Array | Uint32Array | null;
      const triCount = indices
        ? Math.floor(indices.length / 3)
        : Math.floor(pos.length / 9);

      for (let t = 0; t < triCount; t++) {
        const i0 = indices ? indices[t * 3] : t * 3;
        const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
        const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

        transformPointOut(_v0, pos, i0, m, effectiveRoot);
        transformPointOut(_v1, pos, i1, m, effectiveRoot);
        transformPointOut(_v2, pos, i2, m, effectiveRoot);

        const hit = rayIntersectsTriangle(
          origin[0],
          origin[1],
          origin[2],
          dir[0],
          dir[1],
          dir[2],
          _v0[0],
          _v0[1],
          _v0[2],
          _v1[0],
          _v1[1],
          _v1[2],
          _v2[0],
          _v2[1],
          _v2[2],
          outHit,
        );
        if (hit) {
          const hitPoint: [number, number, number] = [
            outHit.point[0],
            outHit.point[1],
            outHit.point[2],
          ];
          const uv = computeBarycentricUV(
            hitPoint,
            _v0,
            _v1,
            _v2,
            uvs,
            i0,
            i1,
            i2,
          );
          closestHit = {
            mesh,
            distance: outHit.distance,
            point: hitPoint,
            uv,
          };
        }
      }
    }
  }

  return closestHit;
}

function transformCoordsOut(
  out: [number, number, number],
  x: number,
  y: number,
  z: number,
  meshMat: Float32Array,
  rootMat: Float32Array | null,
): void {
  let wx = meshMat[0] * x + meshMat[4] * y + meshMat[8] * z + meshMat[12];
  let wy = meshMat[1] * x + meshMat[5] * y + meshMat[9] * z + meshMat[13];
  let wz = meshMat[2] * x + meshMat[6] * y + meshMat[10] * z + meshMat[14];
  if (rootMat) {
    const rx =
      rootMat[0] * wx + rootMat[4] * wy + rootMat[8] * wz + rootMat[12];
    const ry =
      rootMat[1] * wx + rootMat[5] * wy + rootMat[9] * wz + rootMat[13];
    const rz =
      rootMat[2] * wx + rootMat[6] * wy + rootMat[10] * wz + rootMat[14];
    wx = rx;
    wy = ry;
    wz = rz;
  }
  out[0] = wx;
  out[1] = wy;
  out[2] = wz;
}

function transformPointOut(
  out: [number, number, number],
  pos: Float32Array,
  idx: number,
  meshMat: Float32Array,
  rootMat: Float32Array | null,
): void {
  transformCoordsOut(
    out,
    pos[idx * 3],
    pos[idx * 3 + 1],
    pos[idx * 3 + 2],
    meshMat,
    rootMat,
  );
}

function computeBarycentricUV(
  p: [number, number, number],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  uvs: Float32Array | undefined,
  i0: number,
  i1: number,
  i2: number,
): [number, number] {
  if (!uvs || uvs.length <= Math.max(i0, i1, i2) * 2 + 1) {
    return [0.5, 0.5];
  }
  const v0x = b[0] - a[0],
    v0y = b[1] - a[1],
    v0z = b[2] - a[2];
  const v1x = c[0] - a[0],
    v1y = c[1] - a[1],
    v1z = c[2] - a[2];
  const v2x = p[0] - a[0],
    v2y = p[1] - a[1],
    v2z = p[2] - a[2];
  const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
  const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
  const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
  const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
  const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) < 1e-8) return [0.5, 0.5];
  const v = (d11 * d20 - d01 * d21) / denom;
  const w = (d00 * d21 - d01 * d20) / denom;
  const u = 1.0 - v - w;
  const texU = u * uvs[i0 * 2] + v * uvs[i1 * 2] + w * uvs[i2 * 2];
  const texV = u * uvs[i0 * 2 + 1] + v * uvs[i1 * 2 + 1] + w * uvs[i2 * 2 + 1];
  return [Math.max(0, Math.min(1, texU)), Math.max(0, Math.min(1, texV))];
}

const spatialHandState = new WeakMap<
  XRInputManager,
  {
    captured: Record<'left' | 'right' | 'screen', any>;
    hovered: Record<'left' | 'right' | 'screen', any>;
  }
>();

function getSpatialHandState(mgr: XRInputManager) {
  let st = spatialHandState.get(mgr);
  if (!st) {
    st = {
      captured: {left: null, right: null, screen: null},
      hovered: {left: null, right: null, screen: null},
    };
    spatialHandState.set(mgr, st);
  }
  return st;
}

export class XRInputManager {
  private isPinching: Record<'left' | 'right' | 'screen', boolean> = {
    left: false,
    right: false,
    screen: false,
  };
  private isHandPinchSelect: Record<'left' | 'right' | 'screen', boolean> = {
    left: false,
    right: false,
    screen: false,
  };
  private handPoses: Partial<Record<'left' | 'right' | 'screen', XRPose6DoF>> =
    {};
  private onSpatialSlotHit?: (
    hit: XRInputHit | null,
    type: XRSpatialSlotEventType,
    ctx?: XRSpatialPointerContext,
  ) => boolean | void;

  constructor(
    private element: any,
    private traitSystem: XRTraitSystem,
    onSpatialSlotHit?: (
      hit: XRInputHit | null,
      type: XRSpatialSlotEventType,
      ctx?: XRSpatialPointerContext,
    ) => boolean | void,
  ) {
    this.onSpatialSlotHit = onSpatialSlotHit;
  }

  public getHandPoses(): Partial<
    Record<'left' | 'right' | 'screen', XRPose6DoF>
  > {
    return this.handPoses;
  }

  public cancelHandSelect(
    viewer: any,
    handedness: 'left' | 'right' | 'screen',
    reason: Exclude<XRSelectEndReason, 'release'> = 'input-lost',
  ): boolean {
    const sh = getSpatialHandState(this);
    const hadSpatial = Boolean(
      sh.captured[handedness] || sh.hovered[handedness],
    );
    sh.captured[handedness] = null;
    sh.hovered[handedness] = null;
    if (hadSpatial) {
      this.onSpatialSlotHit?.(null, 'pointercancel', {
        hand: handedness,
        buttons: 0,
      });
    }
    if (!this.isPinching[handedness]) return false;
    this.isPinching[handedness] = false;
    this.isHandPinchSelect[handedness] = false;
    const lastPose = this.handPoses[handedness];
    delete this.handPoses[handedness];
    this.traitSystem.endGrab(handedness, this.handPoses);
    const position: [number, number, number] = lastPose?.position ?? [0, 0, 0];
    const quaternion: [number, number, number, number] =
      lastPose?.quaternion ?? [0, 0, 0, 1];
    const m = lastPose?.matrix;
    let rayDirection: [number, number, number] = [0, 0, -1];
    if (m) {
      const len = Math.hypot(m[8], m[9], m[10]) || 1;
      rayDirection = [-m[8] / len, -m[9] / len, -m[10] / len];
    }
    this.dispatchXREvent('xr-select-cancel', {
      hand: handedness,
      pivotPosition: position,
      quaternion,
      rayOrigin: position,
      rayDirection,
      hit: null,
      reason,
      canceled: true,
    });
    return true;
  }

  public cancelActiveSelects(
    viewer: any,
    reason: Exclude<XRSelectEndReason, 'release'>,
  ): void {
    for (const hand of HANDS) {
      this.cancelHandSelect(viewer, hand, reason);
    }
  }

  public handleInputSourcesChange(viewer: any, event: any): void {
    const removed = event?.removed;
    if (!removed) return;
    const remainingHands = new Set<'left' | 'right' | 'screen'>();
    const currentSources = event?.target?.inputSources;
    if (currentSources) {
      for (const src of currentSources) remainingHands.add(handOf(src));
    }
    for (const source of removed) {
      const hand = handOf(source);
      if (!remainingHands.has(hand)) {
        this.cancelHandSelect(viewer, hand, 'input-lost');
      }
    }
  }

  /**
   * Processes a single WebXR frame's input sources (6DoF controllers, 25-joint hands, and mobile screen rays).
   */
  public processXRFrame(
    viewer: any,
    session: any,
    frame: any,
    refSpace: any,
    allowHands = true,
    dt = 1 / 60,
  ): void {
    if (!viewer || !session || !frame || !refSpace) return;
    if (session.visibilityState === 'hidden') {
      this.cancelActiveSelects(viewer, 'session-hidden');
      return;
    }
    // Two sources for one hand (a hand and a controller, say) must not both
    // drive its select slot: in list order an unpressed duplicate ends the
    // other's select and the next frame re-grabs. Keep one per hand,
    // preferring tracked (4) over pressed (3) over hand (2), so a tracked
    // source releasing still reads as a release next to an untracked
    // duplicate, a pinching hand (6) beats an unpressed controller (4), and
    // a pressed controller (7) beats a tracked hand. Pinch state itself is
    // left to the loop below; the weights only pick who drives.
    const score = (source: any): number =>
      (source.gamepad?.buttons?.[0]?.pressed ? 3 : 0) +
      (source.hand ? 2 : 0) +
      (source.targetRaySpace &&
      frame.getPose?.(source.targetRaySpace, refSpace)?.transform?.matrix
        ? 4
        : 0);
    const seen = new Set<string>();
    const sources = [...(session.inputSources || [])].sort(
      (a, b) => score(b) - score(a),
    );
    for (const source of sources) {
      const handedness = handOf(source);
      if (seen.has(handedness)) continue;
      seen.add(handedness);

      let poseMat: Float32Array | null = null;
      if (source.targetRaySpace && typeof frame.getPose === 'function') {
        const rayPose = frame.getPose(source.targetRaySpace, refSpace);
        if (rayPose?.transform?.matrix) {
          poseMat = new Float32Array(rayPose.transform.matrix);
        }
      }

      // Check 25-joint XRHand pinch state (distance between index-finger-tip and thumb-tip)
      let handPinchState: boolean | null = null;
      if (
        allowHands &&
        source.hand &&
        typeof frame.getJointPose === 'function'
      ) {
        const indexTip = source.hand.get('index-finger-tip');
        const thumbTip = source.hand.get('thumb-tip');
        if (indexTip && thumbTip) {
          const indexPose = frame.getJointPose(indexTip, refSpace);
          const thumbPose = frame.getJointPose(thumbTip, refSpace);
          if (
            indexPose?.transform?.position &&
            thumbPose?.transform?.position
          ) {
            const ip = indexPose.transform.position;
            const tp = thumbPose.transform.position;
            const dist = Math.hypot(ip.x - tp.x, ip.y - tp.y, ip.z - tp.z);
            const wasPinching = this.isPinching[handedness];
            // Hysteresis: trigger at 1.8cm, release at 2.6cm
            handPinchState = wasPinching ? dist < 0.026 : dist < 0.018;

            // Use midpoint between thumb and index tip as the manipulation pivot
            const midPos: [number, number, number] = [
              (ip.x + tp.x) * 0.5,
              (ip.y + tp.y) * 0.5,
              (ip.z + tp.z) * 0.5,
            ];
            const quat = poseMat
              ? extractQuaternion(poseMat)
              : ([0, 0, 0, 1] as [number, number, number, number]);
            poseMat = mat4Create();
            mat4FromRotationTranslationScale(poseMat, quat, midPos, [1, 1, 1]);
          }
        }
      }

      if (!poseMat) {
        // The source is still present but untracked (e.g. the hand left the
        // camera frustum): `getPose()` returns null and the select state is
        // unknowable, so cancel any held select instead of leaving the grab
        // stuck until tracking returns.
        if (this.isPinching[handedness]) {
          this.cancelHandSelect(viewer, handedness, 'tracking-lost');
        } else {
          const sh = getSpatialHandState(this);
          if (sh.hovered[handedness]) {
            sh.hovered[handedness] = null;
            this.onSpatialSlotHit?.(null, 'pointermove', {
              hand: handedness,
              buttons: 0,
            });
          }
          delete this.handPoses[handedness];
        }
        continue;
      }

      const gamepadPressed = Boolean(source.gamepad?.buttons?.[0]?.pressed);
      if (
        handPinchState === null &&
        this.isPinching[handedness] &&
        this.isHandPinchSelect[handedness] &&
        !gamepadPressed
      ) {
        // A pinch-owned select lost its hand input mid-pinch: tip joint poses
        // dropped out, `source.hand` disappeared, or hands were disabled
        // (`allowHands` false). The pinch state is unknowable, so cancel with
        // `'tracking-lost'` instead of falling back to `gamepadPressed`
        // (`false`) and emitting a spurious `'release'` that commits the
        // grab/paint stroke. If the gamepad is held, ownership transfers to
        // it below instead of cancelling.
        this.cancelHandSelect(viewer, handedness, 'tracking-lost');
        continue;
      }

      const position = extractPosition(poseMat);
      const quaternion = extractQuaternion(poseMat);
      const rayDirection: [number, number, number] = [
        -poseMat[8],
        -poseMat[9],
        -poseMat[10],
      ];
      const len =
        Math.hypot(rayDirection[0], rayDirection[1], rayDirection[2]) || 1;
      rayDirection[0] /= len;
      rayDirection[1] /= len;
      rayDirection[2] /= len;

      const currentPose: XRPose6DoF = {
        position,
        quaternion,
        matrix: poseMat,
      };
      this.handPoses[handedness] = currentPose;

      // Determine select active state from either XRHand pinch or Gamepad button 0
      const squeezePressed = Boolean(source.gamepad?.buttons?.[1]?.pressed);
      const isNowSelecting =
        handPinchState !== null ? handPinchState : gamepadPressed;
      const wasSelecting = this.isPinching[handedness];

      const hit = raycastGpuMeshes(
        viewer.meshes || [],
        viewer.modelRootMatrix || null,
        position,
        rayDirection,
      );

      const eventDetail: XRSelectEventDetail = {
        hand: handedness,
        pivotPosition: position,
        quaternion,
        rayOrigin: position,
        rayDirection,
        hit,
      };

      const axes = source.gamepad?.axes;
      const rawStickY =
        axes && axes.length >= 4
          ? Number(axes[3])
          : axes && axes.length >= 2
            ? Number(axes[1])
            : 0;
      const thumbstickY = Number.isFinite(rawStickY) ? rawStickY : 0;

      const sh = getSpatialHandState(this);
      if (isNowSelecting && !wasSelecting) {
        this.isPinching[handedness] = true;
        this.isHandPinchSelect[handedness] = handPinchState === true;
        if (hit) {
          this.notifyMeshSelectPlugins(viewer, hit);
          let capturedByPanel = false;
          if (hit.mesh.isSpatialSlot && this.onSpatialSlotHit) {
            if (sh.hovered[handedness] && sh.hovered[handedness] !== hit.mesh) {
              this.onSpatialSlotHit(null, 'pointermove', {
                hand: handedness,
                buttons: 0,
                rayOrigin: position,
                rayDirection,
                dt,
              });
            }
            sh.hovered[handedness] = hit.mesh;
            capturedByPanel = Boolean(
              this.onSpatialSlotHit(hit, 'pointerdown', {
                hand: handedness,
                buttons: 1,
                rayOrigin: position,
                rayDirection,
                dt,
              }),
            );
            if (capturedByPanel) {
              sh.captured[handedness] = hit.mesh;
            }
          } else if (sh.hovered[handedness]) {
            sh.hovered[handedness] = null;
            this.onSpatialSlotHit?.(null, 'pointermove', {
              hand: handedness,
              buttons: 0,
              rayOrigin: position,
              rayDirection,
              dt,
            });
          }
          if (!capturedByPanel) {
            this.traitSystem.startGrab(hit.mesh, handedness, currentPose, viewer);
          }
        } else if (sh.hovered[handedness]) {
          sh.hovered[handedness] = null;
          this.onSpatialSlotHit?.(null, 'pointermove', {
            hand: handedness,
            buttons: 0,
            rayOrigin: position,
            rayDirection,
            dt,
          });
        }
        this.dispatchXREvent('xr-select-start', eventDetail);
      } else if (isNowSelecting && wasSelecting) {
        // Ownership can move mid-select: a gamepad-started select that the
        // pinch takes over must cancel if the joints then drop out, and a
        // pinch-started select held by the gamepad must end as a normal
        // gamepad release.
        if (handPinchState === true) {
          this.isHandPinchSelect[handedness] = true;
        } else if (handPinchState === null && gamepadPressed) {
          this.isHandPinchSelect[handedness] = false;
        }
        const capturedMesh = sh.captured[handedness];
        if (capturedMesh && this.onSpatialSlotHit) {
          this.onSpatialSlotHit(
            hit && hit.mesh === capturedMesh ? hit : null,
            'pointermove',
            {
              hand: handedness,
              buttons: 1,
              rayOrigin: position,
              rayDirection,
              dt,
            },
          );
        }
        this.dispatchXREvent('xr-select-move', eventDetail);
      } else if (!isNowSelecting && wasSelecting) {
        this.isPinching[handedness] = false;
        this.isHandPinchSelect[handedness] = false;
        const capturedMesh = sh.captured[handedness];
        sh.captured[handedness] = null;
        if (capturedMesh && this.onSpatialSlotHit) {
          this.onSpatialSlotHit(
            hit && hit.mesh === capturedMesh ? hit : null,
            'pointerup',
            {
              hand: handedness,
              buttons: 0,
              rayOrigin: position,
              rayDirection,
              dt,
            },
          );
        }
        this.traitSystem.endGrab(handedness, this.handPoses);
        this.dispatchXREvent('xr-select-end', {
          ...eventDetail,
          reason: 'release',
          canceled: false,
        });
      } else if (this.onSpatialSlotHit) {
        if (hit?.mesh?.isSpatialSlot) {
          sh.hovered[handedness] = hit.mesh;
          this.onSpatialSlotHit(hit, 'pointermove', {
            hand: handedness,
            buttons: 0,
            rayOrigin: position,
            rayDirection,
            thumbstickY,
            dt,
          });
        } else if (sh.hovered[handedness]) {
          sh.hovered[handedness] = null;
          this.onSpatialSlotHit(null, 'pointermove', {
            hand: handedness,
            buttons: 0,
            rayOrigin: position,
            rayDirection,
            dt,
          });
        }
      }

      if (squeezePressed) {
        this.dispatchXREvent('xr-squeeze', eventDetail);
      }
    }

    const shEnd = getSpatialHandState(this);
    for (const hand of HANDS) {
      if (!seen.has(hand)) {
        if (this.isPinching[hand]) {
          this.cancelHandSelect(viewer, hand, 'input-lost');
        } else if (shEnd.hovered[hand]) {
          shEnd.hovered[hand] = null;
          this.onSpatialSlotHit?.(null, 'pointermove', {hand, buttons: 0});
        }
      }
    }
  }

  /**
   * Handles a tap on a phone screen in AR. Chrome on Android gives touches a
   * gamepad whose button 0 is an unused placeholder, so `processXRFrame` never
   * sees them as pressed.
   */
  public handleScreenSelect(viewer: any, event: any, refSpace: any): void {
    const src = event?.inputSource;
    // `isPinching.screen`: `processXRFrame` already handled this press.
    if (src?.targetRayMode !== 'screen' || this.isPinching.screen) return;
    const m = event.frame?.getPose?.(src.targetRaySpace, refSpace)?.transform?.matrix;
    if (!m) return;
    const eye = extractPosition(m);
    const dir = eye.map((_, k) => -m[8 + k]) as [number, number, number];
    const hit = raycastGpuMeshes(viewer?.meshes || [], viewer?.modelRootMatrix || null, eye, dir);
    if (hit) {
      this.notifyMeshSelectPlugins(viewer, hit, eye);
      if (hit.mesh?.isSpatialSlot && this.onSpatialSlotHit) {
        this.onSpatialSlotHit(hit, 'click', {
          hand: 'screen',
          buttons: 0,
          rayOrigin: eye,
          rayDirection: dir,
        });
      }
    } else for (const p of registeredPlugins) p.onTapMiss?.(viewer, {touchEye: eye, dir});
  }

  /**
   * Simulates a 6DoF select start/move/end from the Desktop Simulator or programmatic tests.
   */
  public triggerSyntheticSelect(
    type: 'start' | 'move' | 'end',
    hand: 'left' | 'right' | 'screen',
    viewer: any,
    origin: [number, number, number],
    direction: [number, number, number],
    quaternion: [number, number, number, number] = [0, 0, 0, 1],
  ): XRInputHit | null {
    const matrix = mat4Create();
    mat4FromRotationTranslationScale(matrix, quaternion, origin, [1, 1, 1]);
    const pose: XRPose6DoF = {position: origin, quaternion, matrix};
    this.handPoses[hand] = pose;

    const hit = raycastGpuMeshes(
      viewer?.meshes || [],
      viewer?.modelRootMatrix || null,
      origin,
      direction,
    );

    const detail: XRSelectEventDetail = {
      hand,
      pivotPosition: origin,
      quaternion,
      rayOrigin: origin,
      rayDirection: direction,
      hit,
    };

    const sh = getSpatialHandState(this);
    if (type === 'start') {
      this.isPinching[hand] = true;
      this.isHandPinchSelect[hand] = false;
      if (hit) {
        this.notifyMeshSelectPlugins(viewer, hit);
        let capturedByPanel = false;
        if (hit.mesh.isSpatialSlot && this.onSpatialSlotHit) {
          if (sh.hovered[hand] && sh.hovered[hand] !== hit.mesh) {
            this.onSpatialSlotHit(null, 'pointermove', {
              hand,
              buttons: 0,
              rayOrigin: origin,
              rayDirection: direction,
            });
          }
          sh.hovered[hand] = hit.mesh;
          capturedByPanel = Boolean(
            this.onSpatialSlotHit(hit, 'pointerdown', {
              hand,
              buttons: 1,
              rayOrigin: origin,
              rayDirection: direction,
            }),
          );
          if (capturedByPanel) {
            sh.captured[hand] = hit.mesh;
          }
        } else if (sh.hovered[hand]) {
          sh.hovered[hand] = null;
          this.onSpatialSlotHit?.(null, 'pointermove', {
            hand,
            buttons: 0,
            rayOrigin: origin,
            rayDirection: direction,
          });
        }
        if (!capturedByPanel) {
          this.traitSystem.startGrab(hit.mesh, hand, pose, viewer);
        }
      } else if (sh.hovered[hand]) {
        sh.hovered[hand] = null;
        this.onSpatialSlotHit?.(null, 'pointermove', {
          hand,
          buttons: 0,
          rayOrigin: origin,
          rayDirection: direction,
        });
      }
      this.dispatchXREvent('xr-select-start', detail);
    } else if (type === 'move') {
      const capturedMesh = sh.captured[hand];
      if (capturedMesh && this.onSpatialSlotHit) {
        this.onSpatialSlotHit(
          hit && hit.mesh === capturedMesh ? hit : null,
          'pointermove',
          {
            hand,
            buttons: 1,
            rayOrigin: origin,
            rayDirection: direction,
          },
        );
      }
      this.dispatchXREvent('xr-select-move', detail);
    } else {
      this.isPinching[hand] = false;
      this.isHandPinchSelect[hand] = false;
      const capturedMesh = sh.captured[hand];
      sh.captured[hand] = null;
      if (capturedMesh && this.onSpatialSlotHit) {
        this.onSpatialSlotHit(
          hit && hit.mesh === capturedMesh ? hit : null,
          'pointerup',
          {
            hand,
            buttons: 0,
            rayOrigin: origin,
            rayDirection: direction,
          },
        );
      }
      this.traitSystem.endGrab(hand, this.handPoses);
      this.dispatchXREvent('xr-select-end', {
        ...detail,
        reason: 'release',
        canceled: false,
      });
    }

    return hit;
  }

  /**
   * Simulates a 6DoF hover / thumbstick scroll ray from the Desktop Simulator or unit tests.
   */
  public triggerSyntheticHover(
    hand: 'left' | 'right' | 'screen',
    viewer: any,
    origin: [number, number, number],
    direction: [number, number, number],
    thumbstickY = 0,
    dt = 1 / 60,
  ): XRInputHit | null {
    const sh = getSpatialHandState(this);
    const hit = raycastGpuMeshes(
      viewer?.meshes || [],
      viewer?.modelRootMatrix || null,
      origin,
      direction,
    );
    if (hit?.mesh?.isSpatialSlot) {
      sh.hovered[hand] = hit.mesh;
      this.onSpatialSlotHit?.(hit, 'pointermove', {
        hand,
        buttons: 0,
        rayOrigin: origin,
        rayDirection: direction,
        thumbstickY,
        dt,
      });
    } else if (sh.hovered[hand]) {
      sh.hovered[hand] = null;
      this.onSpatialSlotHit?.(null, 'pointermove', {
        hand,
        buttons: 0,
        rayOrigin: origin,
        rayDirection: direction,
        dt,
      });
    }
    return hit;
  }

  private notifyMeshSelectPlugins(
    viewer: any,
    hit: XRInputHit,
    touchEye?: [number, number, number],
  ): void {
    const meshes = viewer?.meshes || [];
    const meshIndex = meshes.indexOf(hit.mesh);
    const detail = {
      meshIndex,
      meshName: hit.mesh?.name || '',
      nodeIndex: hit.mesh?.nodeIndex,
      distance: hit.distance,
      hitPoint: hit.point,
      normal: [0, 1, 0] as [number, number, number],
      screenX: 0,
      screenY: 0,
      touchEye,
    };
    for (const plugin of registeredPlugins) {
      plugin.onMeshSelect?.(viewer, detail);
    }
  }

  private dispatchXREvent(name: string, detail: XRSelectEventDetail): void {
    if (
      this.element &&
      typeof this.element.dispatchEvent === 'function' &&
      typeof CustomEvent !== 'undefined'
    ) {
      this.element.dispatchEvent(
        new CustomEvent(name, {
          bubbles: true,
          composed: true,
          detail,
        }),
      );
    }
  }
}
