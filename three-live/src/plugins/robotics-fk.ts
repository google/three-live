/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Pure `f64` forward-kinematics engine for `extras.threeLive.robotics` v1 scenes.
 *
 * Mirrors `robotics/core/src/{schema,fk}.rs` bit-for-bit so Web matches Android (JNI) and
 * iOS/macOS (C ABI) to `<= 1e-12` against `robotics/testdata/fk_goldens.json`, with zero WASM
 * initialization latency and 0 B added to core `<three-live>` bundles.
 */

// tslint:disable:no-any glTF JSON interop.

export const ROBOTICS_SCHEMA_VERSION = 1;

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type JointKind = 'fixed' | 'revolute' | 'continuous' | 'prismatic';

export interface MimicSpec {
  readonly joint: string;
  readonly multiplier: number;
  readonly offset: number;
}

export interface RobotRootMeta {
  readonly id: string;
  readonly nodeIndex: number;
  readonly sourceFormat?: string;
  readonly sourceFrame?: string;
}

export interface RobotJointMeta {
  readonly id: string;
  readonly robotId: string;
  readonly nodeIndex: number;
  readonly linkSemanticId: string;
  readonly kind: JointKind;
  readonly axis: Vec3;
  readonly lower?: number;
  readonly upper?: number;
  readonly defaultValue: number;
  readonly mimic?: MimicSpec;
}

export interface MovableNodeMeta {
  readonly nodeIndex: number;
  readonly jointIndex: number;
  readonly jointId: string;
  readonly robotId: string;
  readonly linkSemanticId: string;
}

export interface RobotLinkMeta {
  readonly nodeIndex: number;
  readonly semanticId: string;
  readonly robotId: string;
  readonly parentNodeIndex: number | null;
  readonly jointIndex: number | null;
}

export interface RobotFrameMeta {
  readonly id: string;
  readonly robotId: string;
  readonly linkSemanticId: string;
  readonly nodeIndex: number | null;
}

export interface RobotMetadata {
  readonly schemaVersion: number;
  readonly robots: RobotRootMeta[];
  readonly joints: RobotJointMeta[];
  readonly movableNodes: MovableNodeMeta[];
  readonly links: RobotLinkMeta[];
  readonly frames: RobotFrameMeta[];
}

export interface LocalTrs {
  readonly nodeIndex: number;
  readonly translation: Vec3;
  readonly rotation: Quat;
}

export interface WorldTrs {
  readonly translation: Vec3;
  readonly rotation: Quat;
}

export interface SolveResult {
  readonly resolvedJoints: number[];
  readonly movableLocalTrs: LocalTrs[];
  readonly rootLocalTrs: LocalTrs[];
  readonly linkWorldTrs: WorldTrs[];
  readonly frameWorldTrs: WorldTrs[];
  readonly robotRootWorldPoses: Record<string, {translation: Vec3; rotation: Quat; scale: number}>;
}

const MAX_GLTF_JSON_BYTES = 32 * 1024 * 1024;
const MAX_NODES = 65_536;
const MAX_ROBOTS = 1024;
const MAX_JOINTS = 4096;
const MAX_LINKS = 4096;
const MAX_FRAMES = 4096;

// ---------------------------------------------------------------------------
// Overflow/underflow-safe f64 vector & quaternion helpers
// ---------------------------------------------------------------------------

function len3(v: readonly number[]): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalize3(v: readonly number[]): Vec3 | null {
  const m = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  if (!Number.isFinite(m) || m < 1e-12) return null;
  const x = v[0] / m;
  const y = v[1] / m;
  const z = v[2] / m;
  const l = Math.hypot(x, y, z);
  if (!Number.isFinite(l) || l === 0) return null;
  return [x / l, y / l, z / l];
}

function normalize4(v: readonly number[]): Quat | null {
  const m = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]), Math.abs(v[3]));
  if (!Number.isFinite(m) || m < 1e-12) return null;
  const x = v[0] / m, y = v[1] / m, z = v[2] / m, w = v[3] / m;
  const l = Math.hypot(x, y, z, w);
  if (!Number.isFinite(l) || l === 0) return null;
  return [x / l, y / l, z / l, w / l];
}

function cross3(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function quatMul(a: readonly number[], b: readonly number[]): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatNormalize(q: readonly number[]): Quat {
  const m = Math.max(Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]), Math.abs(q[3]));
  if (!Number.isFinite(m) || m === 0) return [0, 0, 0, 1];
  const x = q[0] / m, y = q[1] / m, z = q[2] / m, w = q[3] / m;
  const l = Math.hypot(x, y, z, w);
  if (!Number.isFinite(l) || l === 0) return [0, 0, 0, 1];
  return [x / l, y / l, z / l, w / l];
}

export function quatConj(q: readonly number[]): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatRotate(q: readonly number[], v: readonly number[]): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function quatFromAxisAngle(axis: readonly number[], angle: number): Quat {
  const half = 0.5 * angle;
  const s = Math.sin(half);
  const c = Math.cos(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, c];
}

function mat3ColsToQuat(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0], m10 = x[1], m20 = x[2];
  const m01 = y[0], m11 = y[1], m21 = y[2];
  const m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(Math.max(1e-18, 1 + m00 - m11 - m22)) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(Math.max(1e-18, 1 + m11 - m00 - m22)) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(Math.max(1e-18, 1 + m22 - m00 - m11)) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return quatNormalize(q);
}

/** Matches `THREE.Frames.buildBasis` and `robotics/core/src/schema.rs:basis_to_quat`. */
function basisToQuat(normal: Vec3, upHint?: Vec3): Quat | null {
  const z = normalize3(normal);
  if (!z) return null;
  let up = (upHint ? normalize3(upHint) : null) ?? (Math.abs(z[1]) < 0.99 ? [0, 1, 0] : [0, 0, 1]);
  let xRaw = cross3(up, z);
  if (len3(xRaw) < 1e-6) {
    up = Math.abs(z[0]) < 0.99 ? [1, 0, 0] : [0, 0, 1];
    xRaw = cross3(up, z);
  }
  const x = normalize3(xRaw);
  if (!x) return null;
  const y = cross3(z, x);
  return mat3ColsToQuat(x, y, z);
}

// ---------------------------------------------------------------------------
// Schema parsing & validation
// ---------------------------------------------------------------------------

interface EvalNode {
  p: number | null;
  bt: Vec3;
  bq: Quat;
  bs: number;
  ji: number | null;
  ri: number | null;
}

type FrameBinding =
  | {k: 0; e: number}
  | {k: 1; e: number; ot: Vec3; oq: Quat};

function fail(m: string): never {
  throw new Error(m);
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parseVec3(v: unknown, label: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !isNum(v[0]) || !isNum(v[1]) || !isNum(v[2])) {
    fail(`${label}: vec3`);
  }
  return [v[0], v[1], v[2]];
}

function parseRigidTransform(ni: number, node: any): {t: Vec3; q: Quat; s: number} {
  const hasMat = node?.matrix != null;
  const hasTrs = node?.translation != null || node?.rotation != null || node?.scale != null;
  if (hasMat && hasTrs) fail(`node ${ni}: matrix+TRS`);
  if (hasMat) {
    const m = node.matrix;
    if (
      !Array.isArray(m) ||
      m.length !== 16 ||
      !m.every(isNum) ||
      Math.abs(m[3]) > 1e-5 ||
      Math.abs(m[7]) > 1e-5 ||
      Math.abs(m[11]) > 1e-5 ||
      Math.abs(m[15] - 1) > 1e-5
    ) {
      fail(`node ${ni}: affine matrix`);
    }
    const c0: Vec3 = [m[0], m[1], m[2]];
    const c1: Vec3 = [m[4], m[5], m[6]];
    const c2: Vec3 = [m[8], m[9], m[10]];
    const sx = len3(c0), sy = len3(c1), sz = len3(c2);
    const minS = Math.min(sx, sy, sz);
    const maxS = Math.max(sx, sy, sz);
    if (!Number.isFinite(minS) || !Number.isFinite(maxS) || minS <= 1e-6 || (maxS - minS) / maxS > 1e-4) {
      fail(`node ${ni}: matrix scale`);
    }
    const u0: Vec3 = [c0[0] / sx, c0[1] / sx, c0[2] / sx];
    const u1: Vec3 = [c1[0] / sy, c1[1] / sy, c1[2] / sy];
    const u2: Vec3 = [c2[0] / sz, c2[1] / sz, c2[2] / sz];
    if (
      dot3(u0, cross3(u1, u2)) <= 0 ||
      Math.abs(dot3(u0, u1)) > 1e-4 ||
      Math.abs(dot3(u0, u2)) > 1e-4 ||
      Math.abs(dot3(u1, u2)) > 1e-4
    ) {
      fail(`node ${ni}: matrix shear/reflection`);
    }
    return {t: [m[12], m[13], m[14]], q: mat3ColsToQuat(u0, u1, u2), s: sx / 3 + sy / 3 + sz / 3};
  }

  const t: Vec3 = node?.translation != null ? parseVec3(node.translation, `n${ni}.t`) : [0, 0, 0];
  let q: Quat = [0, 0, 0, 1];
  if (node?.rotation != null) {
    const r = node.rotation;
    if (!Array.isArray(r) || r.length !== 4 || !r.every(isNum)) fail(`n${ni}.q`);
    const nq = normalize4(r);
    if (!nq) fail(`n${ni}.q0`);
    q = nq;
  }
  let s = 1;
  if (node?.scale != null) {
    const sv = parseVec3(node.scale, `n${ni}.s`);
    const minS = Math.min(sv[0], sv[1], sv[2]);
    const maxS = Math.max(sv[0], sv[1], sv[2]);
    if (minS <= 1e-6 || (maxS - minS) / maxS > 1e-4) fail(`n${ni}.scale`);
    s = sv[0] / 3 + sv[1] / 3 + sv[2] / 3;
  }
  return {t, q, s};
}

const UTF8_FATAL = new TextDecoder('utf-8', {fatal: true});

/** Parses binary GLB 2.0 chunks (`{gltf, bin}`), or UTF-8 glTF JSON (`bin = null`). */
export function parseGlbOrGltfBytes(bytes: Uint8Array): {gltf: any; bin: Uint8Array | null} {
  if (bytes.byteLength >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) {
    if (bytes.byteLength < 20) fail('invalid GLB');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const totalLen = dv.getUint32(8, true);
    const jsonLen = dv.getUint32(12, true);
    if (
      dv.getUint32(4, true) !== 2 ||
      totalLen < 20 ||
      totalLen > bytes.byteLength ||
      totalLen % 4 !== 0 ||
      jsonLen > MAX_GLTF_JSON_BYTES ||
      jsonLen % 4 !== 0 ||
      dv.getUint32(16, true) !== 0x4e4f534a ||
      20 + jsonLen > totalLen
    ) {
      fail('invalid GLB');
    }
    const afterJson = 20 + jsonLen;
    const gltf = JSON.parse(UTF8_FATAL.decode(bytes.subarray(20, afterJson)));
    let bin: Uint8Array | null = null;
    let off = afterJson;
    while (off < totalLen) {
      if (off + 8 > totalLen) fail('truncated GLB chunk');
      const chunkLen = dv.getUint32(off, true);
      const chunkType = dv.getUint32(off + 4, true);
      if (chunkLen % 4 !== 0 || off + 8 + chunkLen > totalLen) fail('GLB chunk out of bounds');
      if (chunkType === 0x004e4942 && bin === null) {
        bin = bytes.subarray(off + 8, off + 8 + chunkLen);
      }
      off += 8 + chunkLen;
    }
    return {gltf, bin};
  }
  if (bytes.byteLength > MAX_GLTF_JSON_BYTES) fail('glTF JSON exceeds limit');
  return {gltf: JSON.parse(UTF8_FATAL.decode(bytes)), bin: null};
}

/** Extracts glTF JSON object from a binary GLB 2.0 buffer or UTF-8 JSON string/bytes. */
export function extractGltfFromBytes(bytes: Uint8Array): any {
  return parseGlbOrGltfBytes(bytes).gltf;
}

/**
 * Returns true if a parsed glTF JSON object contains any `extras.threeLive.robotics` metadata
 * in its active scene (matching `RobotModel.fromGltf`).
 */
export function hasRoboticsMetadata(gltf: any): boolean {
  const nodes = gltf?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  const nodeCount = nodes.length;
  const visited = new Uint8Array(nodeCount);
  const stack: number[] = [];
  if (Array.isArray(gltf.scenes) && gltf.scenes.length > 0) {
    const sceneIdx = gltf.scene ?? 0;
    if (!Number.isInteger(sceneIdx) || sceneIdx < 0 || sceneIdx >= gltf.scenes.length) {
      return false;
    }
    const rawRoots = gltf.scenes[sceneIdx]?.nodes;
    if (Array.isArray(rawRoots)) {
      for (const r of rawRoots) {
        if (Number.isInteger(r) && r >= 0 && r < nodeCount) stack.push(r);
      }
    }
  } else {
    for (let i = 0; i < nodeCount; i++) stack.push(i);
  }
  while (stack.length > 0) {
    const ni = stack.pop()!;
    if (visited[ni]) continue;
    visited[ni] = 1;
    const node = nodes[ni];
    const ex = node?.extras;
    if (ex && typeof ex === 'object') {
      if (ex.threeLive?.robotics && typeof ex.threeLive.robotics === 'object') return true;
      const st = typeof ex.semanticType === 'string' ? ex.semanticType.trim() : '';
      if (st === 'robotics.robot' || st === 'robotics.link' || st === 'robotics.frame') return true;
    }
    const ch = node?.children;
    if (Array.isArray(ch)) {
      for (const c of ch) {
        if (Number.isInteger(c) && c >= 0 && c < nodeCount && !visited[c]) stack.push(c);
      }
    }
  }
  return false;
}

export interface SceneObjectNode {
  readonly nodeIndex: number;
  readonly semanticId?: string;
  readonly name: string;
  readonly bindT: Vec3;
  readonly bindQ: Quat;
}

export const Q_ROS_TO_GLTF_FRONT_Z: Quat = [-0.5, -0.5, -0.5, 0.5];

export function rosPoseToGltf(p: WorldTrs): WorldTrs {
  return {
    translation: quatRotate(Q_ROS_TO_GLTF_FRONT_Z, p.translation),
    rotation: quatNormalize(quatMul(Q_ROS_TO_GLTF_FRONT_Z, p.rotation)),
  };
}

interface RobotModelState {
  en: EvalNode[];
  me: number[];
  re: number[];
  le: number[];
  fb: FrameBinding[];
  mo: Array<[number, number]>;
  rr: Map<string, number>;
  np: Int32Array;
  ln: Map<number, number>;
  so: SceneObjectNode[];
}

/** Compiled articulated robot model ready for fast `f64` FK evaluation. */
export class RobotModel {
  public readonly metadata: RobotMetadata;
  // Single dunder-prefixed state field so `scripts/mangle-privates.js` adds zero names to
  // the global private-mangling pool and keeps core bundles byte-for-byte untouched.
  private readonly __m: RobotModelState;

  private constructor(
    metadata: RobotMetadata,
    en: EvalNode[],
    me: number[],
    re: number[],
    le: number[],
    fb: FrameBinding[],
    mo: Array<[number, number]>,
    rr: Map<string, number>,
    np: Int32Array,
    so: SceneObjectNode[],
  ) {
    this.metadata = metadata;
    const ln = new Map<number, number>();
    for (let i = 0; i < metadata.links.length; i++) {
      ln.set(metadata.links[i].nodeIndex, i);
    }
    this.__m = {en, me, re, le, fb, mo, rr, np, ln, so};
  }

  public static fromBytes(bytes: Uint8Array): RobotModel {
    return RobotModel.fromGltf(extractGltfFromBytes(bytes));
  }

  public static fromGltf(root: any): RobotModel {
    if (!root || !Array.isArray(root.nodes)) fail('no nodes');
    const nodes: any[] = root.nodes;
    const nodeCount = nodes.length;
    if (nodeCount > MAX_NODES) fail('node limit');

    const parentOf = new Int32Array(nodeCount).fill(-1);
    const childrenOf: number[][] = Array.from({length: nodeCount}, () => []);
    for (let ni = 0; ni < nodeCount; ni++) {
      const ch = nodes[ni]?.children;
      if (ch == null) continue;
      if (!Array.isArray(ch)) fail(`n${ni}: children`);
      for (const c of ch) {
        if (!Number.isInteger(c) || c < 0 || c >= nodeCount || c === ni || parentOf[c] !== -1) {
          fail(`n${ni}: child ${c}`);
        }
        parentOf[c] = ni;
        childrenOf[ni].push(c);
      }
    }

    // Cycle check across all nodes.
    const color = new Uint8Array(nodeCount);
    for (let start = 0; start < nodeCount; start++) {
      if (color[start] !== 0) continue;
      const stack: Array<[number, number]> = [[start, 0]];
      color[start] = 1;
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const u = top[0];
        if (top[1] < childrenOf[u].length) {
          const v = childrenOf[u][top[1]++];
          if (color[v] === 1) fail(`cycle ${v}`);
          if (color[v] === 0) {
            color[v] = 1;
            stack.push([v, 0]);
          }
        } else {
          color[u] = 2;
          stack.pop();
        }
      }
    }

    // Active scene roots (matches schema.rs:resolve_active_scene_roots).
    let sceneRoots: number[];
    const allRoots = () => {
      const out: number[] = [];
      for (let i = 0; i < nodeCount; i++) if (parentOf[i] === -1) out.push(i);
      return out;
    };
    if (root.scenes != null) {
      if (!Array.isArray(root.scenes)) fail('scenes');
      if (root.scenes.length > 0) {
        const sceneIdx = root.scene ?? 0;
        if (!Number.isInteger(sceneIdx) || sceneIdx < 0 || sceneIdx >= root.scenes.length) fail('scene');
        const rawRoots = root.scenes[sceneIdx]?.nodes;
        if (rawRoots == null) {
          sceneRoots = [];
        } else {
          if (!Array.isArray(rawRoots)) fail('scene.nodes');
          sceneRoots = [];
          const seen = new Set<number>();
          for (const r of rawRoots) {
            if (!Number.isInteger(r) || r < 0 || r >= nodeCount || parentOf[r] !== -1 || seen.has(r)) {
              fail(`root ${r}`);
            }
            seen.add(r);
            sceneRoots.push(r);
          }
        }
      } else {
        sceneRoots = allRoots();
      }
    } else {
      if (root.scene != null) fail('scene');
      sceneRoots = allRoots();
    }

    // Active-scene DFS pre-order.
    const activeOrder: number[] = [];
    const inActive = new Uint8Array(nodeCount);
    {
      const stack = [...sceneRoots].reverse();
      while (stack.length > 0) {
        const u = stack.pop()!;
        if (inActive[u]) continue;
        inActive[u] = 1;
        activeOrder.push(u);
        const ch = childrenOf[u];
        for (let k = ch.length - 1; k >= 0; k--) stack.push(ch[k]);
      }
    }

    // Parse active node info.
    interface ParsedRawJoint {
      id: string;
      kind: JointKind;
      axis: Vec3;
      lower?: number;
      upper?: number;
      defaultValue: number;
      explicitDefault: boolean;
      mimic?: MimicSpec;
    }
    interface RawInfo {
      semanticId?: string;
      semanticType?: string;
      name: string;
      robotics?: {
        sourceFormat?: string;
        sourceFrame?: string;
        isFrame: boolean;
        joint?: ParsedRawJoint;
      };
    }

    const rawInfo = new Map<number, RawInfo>();
    const parseJoint = (ni: number, raw: any): ParsedRawJoint => {
      if (!raw || typeof raw !== 'object') fail(`n${ni}: joint`);
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
      if (!id || (kind !== 'fixed' && kind !== 'revolute' && kind !== 'continuous' && kind !== 'prismatic')) {
        fail(`n${ni}: joint id/kind`);
      }
      let axis: Vec3 = [0, 0, 1];
      if (kind === 'fixed') {
        if (raw.axis != null && !normalize3(parseVec3(raw.axis, id))) fail(`n${ni}: axis`);
      } else {
        const n = raw.axis != null ? normalize3(parseVec3(raw.axis, id)) : null;
        if (!n) fail(`n${ni}: axis`);
        axis = n;
      }
      let lower: number | undefined;
      let upper: number | undefined;
      if (kind === 'revolute' || kind === 'prismatic') {
        if (!isNum(raw.lower) || !isNum(raw.upper) || raw.lower > raw.upper) fail(`n${ni}: limits`);
        lower = raw.lower;
        upper = raw.upper;
      } else if (raw.lower != null || raw.upper != null) {
        fail(`n${ni}: unexpected limits`);
      }
      let explicitDefault = false;
      let defaultValue = 0;
      if (raw.default != null) {
        if (!isNum(raw.default) || (kind === 'fixed' && raw.default !== 0)) fail(`n${ni}: default`);
        if (lower !== undefined && upper !== undefined) {
          if (raw.default < lower - 1e-6 || raw.default > upper + 1e-6) fail(`n${ni}: default out of range`);
          defaultValue = Math.max(lower, Math.min(upper, raw.default));
        } else {
          defaultValue = raw.default;
        }
        explicitDefault = true;
      } else if (lower !== undefined && upper !== undefined) {
        defaultValue = Math.max(lower, Math.min(upper, 0));
      }
      let mimic: MimicSpec | undefined;
      if (raw.mimic != null) {
        if (kind === 'fixed' || typeof raw.mimic !== 'object') fail(`n${ni}: mimic`);
        const target = typeof raw.mimic.joint === 'string' ? raw.mimic.joint.trim() : '';
        const multiplier = raw.mimic.multiplier == null ? 1 : raw.mimic.multiplier;
        const offset = raw.mimic.offset == null ? 0 : raw.mimic.offset;
        if (!target || !isNum(multiplier) || !isNum(offset)) fail(`n${ni}: mimic`);
        mimic = {joint: target, multiplier, offset};
      }
      return {id, kind, axis, lower, upper, defaultValue, explicitDefault, mimic};
    };

    for (const ni of activeOrder) {
      const node = nodes[ni] ?? {};
      const ex = node.extras && typeof node.extras === 'object' ? node.extras : null;
      const primarySem = typeof ex?.semanticId === 'string' && ex.semanticId.trim() ? ex.semanticId.trim() : undefined;
      const fallbackSem = typeof ex?.threeLive?.semanticId === 'string' && ex.threeLive.semanticId.trim()
        ? ex.threeLive.semanticId.trim()
        : undefined;
      const semanticId = primarySem ?? fallbackSem;
      const semanticType = typeof ex?.semanticType === 'string' && ex.semanticType.trim() ? ex.semanticType.trim() : undefined;
      const name = typeof node.name === 'string' ? node.name : '';
      let robotics: RawInfo['robotics'];
      const rawRob = ex?.threeLive?.robotics;
      if (rawRob != null) {
        if (typeof rawRob !== 'object' || rawRob.version !== ROBOTICS_SCHEMA_VERSION) fail(`n${ni}: robotics`);
        const sf = typeof rawRob.sourceFormat === 'string' ? rawRob.sourceFormat.trim() : '';
        const sfr = typeof rawRob.sourceFrame === 'string' ? rawRob.sourceFrame.trim() : '';
        robotics = {
          sourceFormat: sf || undefined,
          sourceFrame: sfr || undefined,
          isFrame: rawRob.frame === true,
          joint: rawRob.joint != null ? parseJoint(ni, rawRob.joint) : undefined,
        };
      }
      rawInfo.set(ni, {semanticId, semanticType, name, robotics});
    }

    const resolveId = (info: RawInfo, ni: number, prefix: string): string =>
      info.semanticId || info.name.trim() || `${prefix}_${ni}`;

    // Two-pass robot scoping (matches schema.rs:425-496).
    const robotRoots: RobotRootMeta[] = [];
    const seenRobotIds = new Set<string>();
    const nodeRobotIdx = new Int32Array(nodeCount).fill(-1);
    const addRobot = (ni: number, info: RawInfo) => {
      if (robotRoots.length >= MAX_ROBOTS) fail('robot limit');
      const id = resolveId(info, ni, 'robot');
      if (seenRobotIds.has(id)) fail(`dup robot ${id}`);
      seenRobotIds.add(id);
      nodeRobotIdx[ni] = robotRoots.length;
      robotRoots.push({
        id,
        nodeIndex: ni,
        sourceFormat: info.robotics?.sourceFormat,
        sourceFrame: info.robotics?.sourceFrame,
      });
    };

    for (const ni of activeOrder) {
      const info = rawInfo.get(ni)!;
      const pNi = parentOf[ni];
      const parentRobot = pNi !== -1 ? nodeRobotIdx[pNi] : -1;
      const isExplicitRobot =
        info.semanticType === 'robotics.robot' ||
        (info.robotics !== undefined &&
          info.robotics.joint === undefined &&
          !info.robotics.isFrame &&
          parentRobot === -1 &&
          info.semanticType !== 'robotics.link' &&
          info.semanticType !== 'robotics.frame');
      if (isExplicitRobot) {
        if (parentRobot !== -1) fail(`nested robot n${ni}`);
        addRobot(ni, info);
      } else if (parentRobot !== -1) {
        nodeRobotIdx[ni] = parentRobot;
      }
    }

    for (const ni of activeOrder) {
      if (nodeRobotIdx[ni] !== -1) continue;
      const pNi = parentOf[ni];
      if (pNi !== -1 && nodeRobotIdx[pNi] !== -1) {
        nodeRobotIdx[ni] = nodeRobotIdx[pNi];
        continue;
      }
      const info = rawInfo.get(ni)!;
      if (info.robotics !== undefined || info.semanticType === 'robotics.link' || info.semanticType === 'robotics.frame') {
        addRobot(ni, info);
      }
    }

    // Identify links, frames, and required evaluation nodes.
    const isLink = new Uint8Array(nodeCount);
    const isFrameNode = new Uint8Array(nodeCount);
    const needsEval = new Uint8Array(nodeCount);
    const markAncestors = (start: number): void => {
      let cur = start;
      while (cur !== -1 && !needsEval[cur]) {
        needsEval[cur] = 1;
        cur = parentOf[cur];
      }
    };

    for (const r of robotRoots) markAncestors(r.nodeIndex);
    for (const ni of activeOrder) {
      if (nodeRobotIdx[ni] === -1) continue;
      const info = rawInfo.get(ni)!;
      if (info.semanticType === 'robotics.frame' || info.robotics?.isFrame === true) {
        if (info.robotics?.joint && info.robotics.joint.kind !== 'fixed') fail(`n${ni}: frame joint`);
        isFrameNode[ni] = 1;
        markAncestors(ni);
      } else if (info.semanticType === 'robotics.link' || info.robotics?.joint !== undefined) {
        isLink[ni] = 1;
        markAncestors(ni);
      }
    }

    // Build evaluation chain, joints, movableNodes, links.
    const evalNodes: EvalNode[] = [];
    const evalCumScale: number[] = [];
    const nodeToEval = new Int32Array(nodeCount).fill(-1);
    const joints: RobotJointMeta[] = [];
    const jointExplicitDefault: boolean[] = [];
    const movableNodes: MovableNodeMeta[] = [];
    const movableEvalIndices: number[] = [];
    const links: RobotLinkMeta[] = [];
    const linkEvalIndices: number[] = [];
    const jointIdToIndex = new Map<string, number>();
    const fixedJointIds = new Set<string>();
    const linkIdsPerRobot = new Set<string>();

    for (const ni of activeOrder) {
      if (!needsEval[ni]) continue;
      const info = rawInfo.get(ni)!;
      const {t: bindT, q: bindQ, s: bindScale} = parseRigidTransform(ni, nodes[ni]);
      const pNi = parentOf[ni];
      const evalParent = pNi !== -1 && nodeToEval[pNi] !== -1 ? nodeToEval[pNi] : null;
      const cumScale = (evalParent !== null ? evalCumScale[evalParent] : 1) * bindScale;
      if (!Number.isFinite(cumScale) || cumScale <= 1e-12) fail(`n${ni}: scale`);
      const evalIdx = evalNodes.length;
      let jointIndex: number | null = null;
      const rIdx = nodeRobotIdx[ni];

      if (rIdx !== -1) {
        const robotId = robotRoots[rIdx].id;
        if (isFrameNode[ni] && info.robotics?.joint) {
          const fkKey = `${rIdx}\0${info.robotics.joint.id}`;
          if (fixedJointIds.has(fkKey) || jointIdToIndex.has(fkKey)) fail(`dup joint ${info.robotics.joint.id}`);
          fixedJointIds.add(fkKey);
        }
        if (isLink[ni]) {
          const linkId = resolveId(info, ni, 'link');
          const lkKey = `${rIdx}\0${linkId}`;
          if (linkIdsPerRobot.has(lkKey)) fail(`dup link ${linkId}`);
          linkIdsPerRobot.add(lkKey);

          const rj = info.robotics?.joint;
          if (rj) {
            const jkKey = `${rIdx}\0${rj.id}`;
            if (fixedJointIds.has(jkKey) || jointIdToIndex.has(jkKey)) fail(`dup joint ${rj.id}`);
            if (rj.kind === 'fixed') {
              fixedJointIds.add(jkKey);
            } else {
              if (joints.length >= MAX_JOINTS) fail('joint limit');
              const ji = joints.length;
              jointIdToIndex.set(jkKey, ji);
              joints.push({
                id: rj.id,
                robotId,
                nodeIndex: ni,
                linkSemanticId: linkId,
                kind: rj.kind,
                axis: rj.axis,
                lower: rj.lower,
                upper: rj.upper,
                defaultValue: rj.defaultValue,
                mimic: rj.mimic,
              });
              jointExplicitDefault.push(rj.explicitDefault);
              movableNodes.push({
                nodeIndex: ni,
                jointIndex: ji,
                jointId: rj.id,
                robotId,
                linkSemanticId: linkId,
              });
              movableEvalIndices.push(evalIdx);
              jointIndex = ji;
            }
          }
          if (links.length >= MAX_LINKS) fail('link limit');
          links.push({
            nodeIndex: ni,
            semanticId: linkId,
            robotId,
            parentNodeIndex: pNi !== -1 ? pNi : null,
            jointIndex,
          });
          linkEvalIndices.push(evalIdx);
        }
      }

      const robotIndex = rIdx !== -1 && robotRoots[rIdx].nodeIndex === ni ? rIdx : null;
      evalNodes.push({p: evalParent, bt: bindT, bq: bindQ, bs: bindScale, ji: jointIndex, ri: robotIndex});
      evalCumScale.push(cumScale);
      nodeToEval[ni] = evalIdx;
    }

    // Collect named frames: dedicated `robotics.frame` nodes first, then link `extras.frames`.
    const frames: RobotFrameMeta[] = [];
    const frameBindings: FrameBinding[] = [];
    const dedicatedFrames = new Set<string>();
    const linkOffsetFrames = new Set<string>();

    const nearestAncestorLinkId = (ni: number): string | null => {
      let cur = parentOf[ni];
      while (cur !== -1) {
        if (isLink[cur]) return resolveId(rawInfo.get(cur)!, cur, 'link');
        cur = parentOf[cur];
      }
      return null;
    };

    for (const ni of activeOrder) {
      if (!isFrameNode[ni]) continue;
      const rIdx = nodeRobotIdx[ni];
      const evalIdx = nodeToEval[ni];
      if (rIdx === -1 || evalIdx === -1) continue;
      const info = rawInfo.get(ni)!;
      const frameId = resolveId(info, ni, 'frame');
      const robotId = robotRoots[rIdx].id;
      const fk = `${rIdx}\0${frameId}`;
      if (dedicatedFrames.has(fk)) fail(`dup frame ${frameId}`);
      dedicatedFrames.add(fk);
      if (frames.length >= MAX_FRAMES) fail('frame limit');
      frames.push({
        id: frameId,
        robotId,
        linkSemanticId: nearestAncestorLinkId(ni) ?? robotId,
        nodeIndex: ni,
      });
      frameBindings.push({k: 0, e: evalIdx});
    }

    for (const ni of activeOrder) {
      if (!isLink[ni]) continue;
      const rIdx = nodeRobotIdx[ni];
      const evalIdx = nodeToEval[ni];
      if (rIdx === -1 || evalIdx === -1) continue;
      const rawFrames = nodes[ni]?.extras?.frames;
      if (rawFrames == null) continue;
      if (typeof rawFrames !== 'object' || Array.isArray(rawFrames)) fail(`n${ni}: frames`);
      const robotId = robotRoots[rIdx].id;
      const linkId = resolveId(rawInfo.get(ni)!, ni, 'link');
      for (const rawKey of Object.keys(rawFrames).sort()) {
        const frameId = rawKey.trim();
        const val = rawFrames[rawKey];
        if (!frameId || !val || typeof val !== 'object') fail(`n${ni}: frame`);
        const pos = parseVec3(val.position, frameId);
        const normal = parseVec3(val.normal, frameId);
        const up = val.up != null ? parseVec3(val.up, frameId) : undefined;
        const quat = basisToQuat(normal, up);
        if (!quat) fail(`n${ni}: frame normal`);
        const fk = `${rIdx}\0${frameId}`;
        if (dedicatedFrames.has(fk)) continue;
        if (linkOffsetFrames.has(fk)) fail(`dup frame ${frameId}`);
        linkOffsetFrames.add(fk);
        if (frames.length >= MAX_FRAMES) fail('frame limit');
        frames.push({id: frameId, robotId, linkSemanticId: linkId, nodeIndex: null});
        frameBindings.push({k: 1, e: evalIdx, ot: pos, oq: quat});
      }
    }

    // Mimic topological order & cycle check.
    const robotIdxById = new Map<string, number>();
    for (let i = 0; i < robotRoots.length; i++) robotIdxById.set(robotRoots[i].id, i);
    const driverOf = new Int32Array(joints.length).fill(-1);
    for (let ji = 0; ji < joints.length; ji++) {
      const m = joints[ji].mimic;
      if (!m) continue;
      const driver = jointIdToIndex.get(`${robotIdxById.get(joints[ji].robotId)!}\0${m.joint}`);
      if (driver === undefined || driver === ji) fail(`mimic ${joints[ji].id}`);
      driverOf[ji] = driver;
    }

    const mState = new Uint8Array(joints.length);
    const mimicOrder: Array<[number, number]> = [];
    for (let start = 0; start < joints.length; start++) {
      if (mState[start] !== 0 || driverOf[start] === -1) continue;
      const chain: number[] = [];
      let cur = start;
      while (cur !== -1) {
        if (mState[cur] === 2) break;
        if (mState[cur] === 1) fail(`mimic cycle ${joints[cur].id}`);
        mState[cur] = 1;
        chain.push(cur);
        cur = driverOf[cur];
      }
      for (let k = chain.length - 1; k >= 0; k--) {
        const u = chain[k];
        mState[u] = 2;
        if (driverOf[u] !== -1) mimicOrder.push([u, driverOf[u]]);
      }
    }

    // Propagate default values along mimic chains (matching schema.rs).
    for (const [dep, drv] of mimicOrder) {
      const m = joints[dep].mimic!;
      let derived = m.multiplier * joints[drv].defaultValue + m.offset;
      if (!Number.isFinite(derived)) fail('mimic default');
      if (joints[dep].lower !== undefined && joints[dep].upper !== undefined) {
        derived = Math.max(joints[dep].lower!, Math.min(joints[dep].upper!, derived));
      }
      if (jointExplicitDefault[dep] && Math.abs(joints[dep].defaultValue - derived) > 1e-6) {
        fail(`mimic default conflict ${joints[dep].id}`);
      }
      (joints[dep] as {defaultValue: number}).defaultValue = derived;
    }

    const rootEvalIndexByRobotId = new Map<string, number>();
    const robotEvalIndices: number[] = [];
    for (const r of robotRoots) {
      const rei = nodeToEval[r.nodeIndex];
      rootEvalIndexByRobotId.set(r.id, rei);
      robotEvalIndices.push(rei);
    }

    const sceneObjects: SceneObjectNode[] = [];
    for (const ni of activeOrder) {
      if (nodeRobotIdx[ni] !== -1 || needsEval[ni]) continue;
      const info = rawInfo.get(ni)!;
      const trimmedName = info.name.trim();
      if (!info.semanticId && !trimmedName) continue;
      const n = nodes[ni];
      if (n?.matrix != null) continue;
      const rt = Array.isArray(n?.translation) && n.translation.length === 3 && n.translation.every(isNum)
        ? (n.translation as Vec3)
        : ([0, 0, 0] as Vec3);
      const rq = Array.isArray(n?.rotation) && n.rotation.length === 4 && n.rotation.every(isNum)
        ? normalize4(n.rotation)
        : null;
      sceneObjects.push({
        nodeIndex: ni,
        semanticId: info.semanticId,
        name: trimmedName,
        bindT: [rt[0], rt[1], rt[2]],
        bindQ: rq ?? [0, 0, 0, 1],
      });
    }

    return new RobotModel(
      {
        schemaVersion: ROBOTICS_SCHEMA_VERSION,
        robots: robotRoots,
        joints,
        movableNodes,
        links,
        frames,
      },
      evalNodes,
      movableEvalIndices,
      robotEvalIndices,
      linkEvalIndices,
      frameBindings,
      mimicOrder,
      rootEvalIndexByRobotId,
      parentOf,
      sceneObjects,
    );
  }

  public defaultJointValues(): number[] {
    return this.metadata.joints.map((j) => j.defaultValue);
  }

  /** Topological mimic evaluation pairs `[dependentJointIndex, driverJointIndex]`. */
  public mimicOrder(): ReadonlyArray<readonly [number, number]> {
    return this.__m.mo;
  }

  /** Non-robot active-scene nodes eligible for `.tlrec` `objectTracks` binding. */
  public sceneObjects(): readonly SceneObjectNode[] {
    return this.__m.so;
  }

  /** Walks the glTF node ancestor chain from `nodeIndex` up to the nearest `robotics.link`. */
  public resolveLinkForNode(nodeIndex: number): RobotLinkMeta | null {
    const st = this.__m;
    let cur = nodeIndex;
    let guard = 0;
    while (cur >= 0 && cur < st.np.length && guard++ < 256) {
      const li = st.ln.get(cur);
      if (li !== undefined) return this.metadata.links[li];
      cur = st.np[cur];
    }
    return null;
  }

  /** Evaluates forward kinematics for `jointValues` in metadata joint order (identity base poses). */
  public solve(jointValues: readonly number[]): SolveResult {
    return this.solveWithBases(jointValues, null);
  }

  /**
   * Evaluates forward kinematics for `jointValues` and optional per-robot ROS-space base poses
   * (`basePoses.length === metadata.robots.length`), matching `robotics/core/src/fk.rs:solve_with_bases`.
   */
  public solveWithBases(
    jointValues: readonly number[],
    basePoses: readonly WorldTrs[] | null,
  ): SolveResult {
    const st = this.__m;
    const joints = this.metadata.joints;
    const robots = this.metadata.robots;
    if (jointValues.length !== joints.length) fail('joint count mismatch');

    let baseT: Vec3[] | null = null;
    let baseQ: Quat[] | null = null;
    if (basePoses !== null) {
      if (basePoses.length !== robots.length) fail('base pose count mismatch');
      baseT = new Array(robots.length);
      baseQ = new Array(robots.length);
      for (let i = 0; i < robots.length; i++) {
        const {translation: bt, rotation: bq} = basePoses[i];
        if (!isNum(bt[0]) || !isNum(bt[1]) || !isNum(bt[2]) || !isNum(bq[0]) || !isNum(bq[1]) || !isNum(bq[2]) || !isNum(bq[3])) {
          fail('non-finite base pose');
        }
        const nq = normalize4(bq);
        if (!nq) fail('zero base quaternion');
        baseT[i] = [bt[0], bt[1], bt[2]];
        baseQ[i] = nq;
      }
    }

    const resolved = new Array<number>(joints.length);
    for (let i = 0; i < joints.length; i++) {
      const v = jointValues[i];
      if (!Number.isFinite(v)) fail('non-finite joint');
      const j = joints[i];
      resolved[i] = j.lower !== undefined && j.upper !== undefined ? Math.max(j.lower, Math.min(j.upper, v)) : v;
    }

    for (let i = 0; i < st.mo.length; i++) {
      const [dep, drv] = st.mo[i];
      const j = joints[dep];
      const m = j.mimic!;
      let v = m.multiplier * resolved[drv] + m.offset;
      if (!Number.isFinite(v)) fail('mimic overflow');
      if (j.lower !== undefined && j.upper !== undefined) v = Math.max(j.lower, Math.min(j.upper, v));
      resolved[dep] = v;
    }

    const n = st.en.length;
    const localT: Vec3[] = new Array(n);
    const localQ: Quat[] = new Array(n);
    const worldT: Vec3[] = new Array(n);
    const worldQ: Quat[] = new Array(n);
    const worldS = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const en = st.en[i];
      let lt: Vec3 = [en.bt[0], en.bt[1], en.bt[2]];
      let lq: Quat = [en.bq[0], en.bq[1], en.bq[2], en.bq[3]];

      if (en.ri !== null && baseT !== null && baseQ !== null) {
        const bt = baseT[en.ri];
        const bq = baseQ[en.ri];
        if (bt[0] || bt[1] || bt[2] || bq[0] || bq[1] || bq[2] || bq[3] !== 1) {
          const rotT = quatRotate(lq, [bt[0] * en.bs, bt[1] * en.bs, bt[2] * en.bs]);
          lt = [lt[0] + rotT[0], lt[1] + rotT[1], lt[2] + rotT[2]];
          lq = quatNormalize(quatMul(lq, bq));
        }
      }

      if (en.ji !== null) {
        const j = joints[en.ji];
        const qVal = resolved[en.ji];
        if (j.kind === 'revolute' || j.kind === 'continuous') {
          lq = quatNormalize(quatMul(lq, quatFromAxisAngle(j.axis, qVal)));
        } else if (j.kind === 'prismatic') {
          const sq = qVal * en.bs;
          const delta = quatRotate(lq, [j.axis[0] * sq, j.axis[1] * sq, j.axis[2] * sq]);
          lt = [lt[0] + delta[0], lt[1] + delta[1], lt[2] + delta[2]];
        }
      }
      if (!Number.isFinite(lt[0]) || !Number.isFinite(lt[1]) || !Number.isFinite(lt[2])) fail('local transform overflow');
      localT[i] = lt;
      localQ[i] = lq;

      if (en.p !== null) {
        const p = en.p;
        const ps = worldS[p];
        const rotT = quatRotate(worldQ[p], [lt[0] * ps, lt[1] * ps, lt[2] * ps]);
        const wt: Vec3 = [worldT[p][0] + rotT[0], worldT[p][1] + rotT[1], worldT[p][2] + rotT[2]];
        const ws = ps * en.bs;
        if (!Number.isFinite(wt[0]) || !Number.isFinite(wt[1]) || !Number.isFinite(wt[2]) || !Number.isFinite(ws)) {
          fail('world transform overflow');
        }
        worldT[i] = wt;
        worldQ[i] = quatNormalize(quatMul(worldQ[p], lq));
        worldS[i] = ws;
      } else {
        worldT[i] = lt;
        worldQ[i] = lq;
        worldS[i] = en.bs;
      }
    }

    const movableLocalTrs: LocalTrs[] = st.me.map((ei, idx) => ({
      nodeIndex: this.metadata.movableNodes[idx].nodeIndex,
      translation: localT[ei],
      rotation: localQ[ei],
    }));
    const rootLocalTrs: LocalTrs[] = st.re.map((ei, idx) => ({
      nodeIndex: robots[idx].nodeIndex,
      translation: localT[ei],
      rotation: localQ[ei],
    }));
    const linkWorldTrs: WorldTrs[] = st.le.map((ei) => ({
      translation: worldT[ei],
      rotation: worldQ[ei],
    }));
    const frameWorldTrs: WorldTrs[] = st.fb.map((fb) => {
      if (fb.k === 0) return {translation: worldT[fb.e], rotation: worldQ[fb.e]};
      const ws = worldS[fb.e];
      const rotOff = quatRotate(worldQ[fb.e], [fb.ot[0] * ws, fb.ot[1] * ws, fb.ot[2] * ws]);
      const wt: Vec3 = [worldT[fb.e][0] + rotOff[0], worldT[fb.e][1] + rotOff[1], worldT[fb.e][2] + rotOff[2]];
      if (!Number.isFinite(wt[0]) || !Number.isFinite(wt[1]) || !Number.isFinite(wt[2])) fail('frame overflow');
      return {translation: wt, rotation: quatNormalize(quatMul(worldQ[fb.e], fb.oq))};
    });

    const robotRootWorldPoses: Record<string, {translation: Vec3; rotation: Quat; scale: number}> = {};
    for (const [rid, rootEval] of st.rr) {
      robotRootWorldPoses[rid] = {translation: worldT[rootEval], rotation: worldQ[rootEval], scale: worldS[rootEval]};
    }

    return {
      resolvedJoints: resolved,
      movableLocalTrs,
      rootLocalTrs,
      linkWorldTrs,
      frameWorldTrs,
      robotRootWorldPoses,
    };
  }

  /** Converts a scene-space pose into a robot's base-root frame (unrotated, ROS REP-103 space). */
  public worldPoseToRobotSpace(robotId: string, worldPose: WorldTrs, lastSolve: SolveResult): WorldTrs {
    const rootPose = lastSolve.robotRootWorldPoses[robotId];
    if (!rootPose) return worldPose;
    const invQ = quatConj(rootPose.rotation);
    const invS = rootPose.scale > 1e-12 ? 1 / rootPose.scale : 1;
    const diff: Vec3 = [
      (worldPose.translation[0] - rootPose.translation[0]) * invS,
      (worldPose.translation[1] - rootPose.translation[1]) * invS,
      (worldPose.translation[2] - rootPose.translation[2]) * invS,
    ];
    return {
      translation: quatRotate(invQ, diff),
      rotation: quatNormalize(quatMul(invQ, worldPose.rotation)),
    };
  }
}
