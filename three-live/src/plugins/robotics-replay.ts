/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Pure `f64` `.tlrec` v1 binary recording parser, embedded GLB recording extractor,
 * deterministic `O(log N)` stateless sampler, gap engine, and playback clock for Web.
 *
 * Mirrors `robotics/core/src/recording.rs` bit-for-bit so Web matches Rust, Android (JNI), and
 * iOS/macOS (C ABI) to `<= 1e-12` against `robotics/testdata/replay_goldens.json`.
 */

import {
  parseGlbOrGltfBytes,
  quatNormalize,
  rosPoseToGltf,
  type Quat,
  type RobotModel,
  type SolveResult,
  type Vec3,
  type WorldTrs,
} from './robotics-fk';

// tslint:disable:no-any glTF / TLRC JSON interop.

export const TLREC_VERSION = 1;
export const TLREC_SCHEMA_VERSION = 1;
export const TLREC_HEADER_BYTES = 16;
export const MAX_RECORDING_BYTES = 64 * 1024 * 1024;
export const MAX_SAFE_TIME_NS = 9_007_199_254_740_991; // 2^53 - 1

const MAX_HEADER_BYTES = 4 * 1024 * 1024;
const MAX_TIME_TABLES = 256;
const MAX_JOINT_TRACKS = 4096;
const MAX_BASE_TRACKS = 1024;
const MAX_OBJECT_TRACKS = 1024;
const MAX_SAMPLES_PER_TABLE = 1_000_000;
const MAX_GAPS_PER_TABLE = 65_536;
const MAX_TOTAL_DECODED_VALUES = 8_000_000;

export type TrackStatus = 'valid' | 'gap' | 'no_data' | 'untracked';
export type ReplayOverallStatus = 'valid' | 'partial_gap' | 'all_gap' | 'no_data';
export type TrackInterpolation = 'linear' | 'step';
export type TimelineGapKind = 'all' | 'partial';

export interface TimelineGap {
  readonly startNs: number;
  readonly endNs: number;
  readonly kind: TimelineGapKind;
}

export interface RecordingExtraMetadata {
  readonly taskId?: string;
  readonly taskInstruction?: string;
  readonly fixedFrame?: string;
  readonly originOffsetRos?: Vec3;
}

export interface DecodedTimeTable {
  readonly timestampsNs: number[];
  readonly gapAfter: Uint8Array;
  readonly gaps: Array<readonly [number, number]>;
}

export interface DecodedJointTrack {
  readonly jointId: string;
  readonly timeTable: number;
  readonly interpolation: TrackInterpolation;
  readonly values: Float64Array;
}

export interface DecodedBasePoseTrack {
  readonly robotId: string;
  readonly timeTable: number;
  readonly interpolation: TrackInterpolation;
  readonly poses: WorldTrs[];
}

export type ObjectTrackFrame = 'ros-rep103' | 'gltf';

export interface DecodedObjectTrack {
  readonly nodeId: string;
  readonly frame: ObjectTrackFrame;
  readonly timeTable: number;
  readonly interpolation: TrackInterpolation;
  readonly poses: WorldTrs[];
}

export interface BoundRecordingMetadata {
  readonly schemaVersion: number;
  readonly sourceFormat: string;
  readonly startTimeNs?: string;
  readonly durationNs: number;
  readonly metadata: RecordingExtraMetadata;
  readonly boundJointIndices: number[];
  readonly boundRobotIndices: number[];
  readonly boundObjectNodeIndices: number[];
  readonly boundObjectIds: string[];
  readonly boundObjectDefaultTrs: Array<readonly [number, number, number, number, number, number, number]>;
  readonly ignoredMimicJointIds: string[];
  readonly unmatchedJointIds: string[];
  readonly unmatchedRobotIds: string[];
  readonly unmatchedObjectIds: string[];
  readonly timelineGaps: TimelineGap[];
}

export interface ReplaySampleResult {
  readonly timeNs: number;
  readonly overallStatus: ReplayOverallStatus;
  readonly activeGap: readonly [number, number] | null;
  readonly jointStatuses: TrackStatus[];
  readonly robotBaseStatuses: TrackStatus[];
  readonly objectStatuses: TrackStatus[];
  readonly objectLocalTrs: WorldTrs[];
  readonly solve: SolveResult;
}

const IDENTITY_POSE: WorldTrs = {translation: [0, 0, 0], rotation: [0, 0, 0, 1]};
const I64_MIN_BIG = -(1n << 63n);
const I64_MAX_BIG = (1n << 63n) - 1n;

function fail(msg: string): never {
  throw new Error(msg);
}

function isSafeNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function clampNonNegInt(v: number, max: number): number {
  if (v === Infinity) return max;
  return !Number.isFinite(v) || v <= 0 ? 0 : Math.min(Math.trunc(v), max);
}

function validateCanonicalI64String(s: unknown): string {
  if (typeof s !== 'string' || !/^-?[0-9]+$/.test(s)) fail('invalid startTimeNs');
  const digits = (s.startsWith('-') ? s.slice(1) : s).replace(/^0+/, '');
  if (digits.length > 19) fail('startTimeNs i64 overflow');
  const bi = BigInt(s);
  if (bi < I64_MIN_BIG || bi > I64_MAX_BIG) fail('startTimeNs i64 overflow');
  return s;
}

function readU64LeSafe(dv: DataView, off: number): number {
  const lo = dv.getUint32(off, true);
  const hi = dv.getUint32(off + 4, true);
  if (hi > 0x001f_ffff) fail('timestamp exceeds MAX_SAFE_TIME_NS');
  return hi * 4_294_967_296 + lo;
}

function partitionPointLe(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function collectTableGaps(
  ts: readonly number[],
  gapAfter: Uint8Array,
  dur: number,
): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  const n = ts.length;
  if (!n) return gaps;
  if (ts[0] > 0) gaps.push([0, ts[0]]);
  for (let i = 0; i < n - 1; i++) {
    if (gapAfter[i]) gaps.push([ts[i], ts[i + 1]]);
  }
  if (ts[n - 1] < dur) gaps.push([ts[n - 1], dur]);
  return gaps;
}

function mergeTimelineGaps(
  tables: readonly DecodedTimeTable[],
  tableIdx: readonly number[],
): TimelineGap[] {
  const total = tableIdx.length;
  if (!total) return [];
  const w = new Int32Array(tables.length);
  for (let i = 0; i < total; i++) w[tableIdx[i]]++;
  const ev: Array<[number, number]> = [];
  for (let ti = 0; ti < w.length; ti++) {
    const wt = w[ti];
    if (!wt) continue;
    for (const [s, e] of tables[ti].gaps) {
      if (s < e) ev.push([s, wt], [e, -wt]);
    }
  }
  if (!ev.length) return [];
  ev.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const out: TimelineGap[] = [];
  let active = 0;
  let i = 0;
  while (i < ev.length) {
    const t = ev[i][0];
    let hitZero = false;
    while (i < ev.length && ev[i][0] === t) {
      active += ev[i++][1];
      if (active === 0) hitZero = true;
    }
    if (i < ev.length && active > 0) {
      const nextT = ev[i][0];
      if (nextT > t) {
        const kind: TimelineGapKind = active >= total ? 'all' : 'partial';
        const last = out.length ? out[out.length - 1] : null;
        if (!hitZero && last && last.endNs === t && last.kind === kind) {
          (last as {endNs: number}).endNs = nextT;
        } else {
          out.push({startNs: t, endNs: nextT, kind});
        }
      }
    }
  }
  return out;
}

function findActiveTimelineGap(
  gaps: readonly TimelineGap[],
  t: number,
  dur: number,
  overall: ReplayOverallStatus,
): readonly [number, number] | null {
  if (!gaps.length || overall === 'valid') return null;
  const desired: TimelineGapKind = overall === 'partial_gap' ? 'partial' : 'all';
  let lo = 0;
  let hi = gaps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (gaps[mid].endNs < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo < gaps.length && gaps[lo].startNs < t && t < gaps[lo].endNs) {
    return [gaps[lo].startNs, gaps[lo].endNs];
  }
  if (t === 0 && gaps[0].startNs === 0) return [gaps[0].startNs, gaps[0].endNs];
  const last = gaps[gaps.length - 1];
  if (t === dur && last.endNs === dur) return [last.startNs, last.endNs];

  let fb: readonly [number, number] | null = null;
  for (let off = 0; off <= 1; off++) {
    const g = gaps[lo + off];
    if (g && g.startNs <= t && t <= g.endNs) {
      if (g.kind === desired) return [g.startNs, g.endNs];
      if (!fb) fb = [g.startNs, g.endNs];
    }
  }
  return fb;
}

function lerpF64(a: number, b: number, alpha: number): number {
  const d = b - a;
  return Number.isFinite(d) ? a + d * alpha : a * (1 - alpha) + b * alpha;
}

/** Shortest-arc spherical linear interpolation (`f64`), matching `robotics/core/src/recording.rs`. */
export function slerpShortestArc(a: Quat, b: Quat, alpha: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.999_999_99) {
    return quatNormalize([
      a[0] + (bx - a[0]) * alpha,
      a[1] + (by - a[1]) * alpha,
      a[2] + (bz - a[2]) * alpha,
      a[3] + (bw - a[3]) * alpha,
    ]);
  }
  const theta = Math.acos(Math.max(-1, Math.min(1, dot)));
  const sinT = Math.sin(theta);
  const wa = Math.sin((1 - alpha) * theta) / sinT;
  const wb = Math.sin(alpha * theta) / sinT;
  return quatNormalize([
    wa * a[0] + wb * bx,
    wa * a[1] + wb * by,
    wa * a[2] + wb * bz,
    wa * a[3] + wb * bw,
  ]);
}

function toU8(bytes: Uint8Array | ArrayBuffer): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

/**
 * Extracts an optional embedded `.tlrec` v1 byte slice from a parsed glTF JSON object + BIN chunk
 * (`scenes[active].extras.threeLive.robotics.recording`). Returns `null` if no recording is embedded.
 */
export function extractEmbeddedRecordingFromGltfBin(
  gltf: any,
  bin: Uint8Array | ArrayBuffer | null | undefined,
): Uint8Array | null {
  const scenes = gltf?.scenes;
  if (!Array.isArray(scenes) || !scenes.length) return null;
  const si = gltf.scene ?? 0;
  if (!Number.isInteger(si) || si < 0 || si >= scenes.length) fail('scene');
  const ptr = scenes[si]?.extras?.threeLive?.robotics?.recording;
  if (ptr == null) return null;
  const bvs = gltf.bufferViews;
  if (typeof ptr !== 'object' || ptr.version !== TLREC_SCHEMA_VERSION || !isSafeNonNegInt(ptr.bufferView) || !Array.isArray(bvs) || ptr.bufferView >= bvs.length) {
    fail('embedded rec');
  }
  const bv = bvs[ptr.bufferView];
  const b0 = Array.isArray(gltf.buffers) ? gltf.buffers[0] : null;
  const off = bv?.byteOffset ?? 0;
  const bvLen = bv?.byteLength;
  const len = ptr.byteLength ?? bvLen;
  if (
    !bv ||
    bv.buffer !== 0 ||
    (b0 && b0.uri != null) ||
    !isSafeNonNegInt(off) ||
    off % 4 !== 0 ||
    !isSafeNonNegInt(bvLen) ||
    !isSafeNonNegInt(len) ||
    !len ||
    len > bvLen ||
    len > MAX_RECORDING_BYTES ||
    !bin
  ) {
    fail('embedded rec range');
  }
  const binU8 = toU8(bin);
  if (off + len > binU8.byteLength) fail('embedded rec OOB');
  return binU8.slice(off, off + len);
}

/** Extracts an optional embedded `.tlrec` v1 byte slice directly from raw GLB 2.0 bytes. */
export function extractEmbeddedRecordingFromGlb(bytes: Uint8Array | ArrayBuffer): Uint8Array | null {
  const u8 = toU8(bytes);
  if (u8.byteLength < 4 || u8[0] !== 0x67 || u8[1] !== 0x6c || u8[2] !== 0x54 || u8[3] !== 0x46) {
    return null;
  }
  const {gltf, bin} = parseGlbOrGltfBytes(u8);
  return extractEmbeddedRecordingFromGltfBin(gltf, bin);
}

/** Validated, in-memory `.tlrec` v1 recording (independent of any specific `RobotModel`). */
export class RobotRecording {
  public readonly sourceFormat: string;
  public readonly startTimeNs?: string;
  public readonly durationNs: number;
  public readonly metadata: RecordingExtraMetadata;
  public readonly timeTables: DecodedTimeTable[];
  public readonly jointTracks: DecodedJointTrack[];
  public readonly basePoseTracks: DecodedBasePoseTrack[];
  public readonly objectTracks: DecodedObjectTrack[];
  public readonly timelineGaps: TimelineGap[];

  private constructor(
    sourceFormat: string,
    startTimeNs: string | undefined,
    durationNs: number,
    metadata: RecordingExtraMetadata,
    timeTables: DecodedTimeTable[],
    jointTracks: DecodedJointTrack[],
    basePoseTracks: DecodedBasePoseTrack[],
    objectTracks: DecodedObjectTrack[],
    timelineGaps: TimelineGap[],
  ) {
    this.sourceFormat = sourceFormat;
    this.startTimeNs = startTimeNs;
    this.durationNs = durationNs;
    this.metadata = metadata;
    this.timeTables = timeTables;
    this.jointTracks = jointTracks;
    this.basePoseTracks = basePoseTracks;
    this.objectTracks = objectTracks;
    this.timelineGaps = timelineGaps;
  }

  public static fromBytes(bytes: Uint8Array | ArrayBuffer): RobotRecording {
    const u8 = toU8(bytes);
    if (
      u8.byteLength < TLREC_HEADER_BYTES ||
      u8.byteLength > MAX_RECORDING_BYTES ||
      u8[0] !== 0x54 ||
      u8[1] !== 0x4c ||
      u8[2] !== 0x52 ||
      u8[3] !== 0x43
    ) {
      fail('TLRC');
    }
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const headerLen = dv.getUint32(8, true);
    const payloadLen = dv.getUint32(12, true);
    const payloadStart = TLREC_HEADER_BYTES + headerLen;
    if (
      dv.getUint16(4, true) !== TLREC_VERSION ||
      dv.getUint16(6, true) !== 0 ||
      !headerLen ||
      headerLen > MAX_HEADER_BYTES ||
      headerLen % 8 !== 0 ||
      payloadLen % 8 !== 0 ||
      payloadStart + payloadLen !== u8.byteLength
    ) {
      fail('TLRC hdr');
    }

    const hdr = JSON.parse(
      new TextDecoder('utf-8', {fatal: true}).decode(u8.subarray(TLREC_HEADER_BYTES, payloadStart)),
    );
    if (
      !hdr ||
      typeof hdr !== 'object' ||
      Array.isArray(hdr) ||
      hdr.version !== TLREC_SCHEMA_VERSION ||
      typeof hdr.sourceFormat !== 'string' ||
      !isSafeNonNegInt(hdr.durationNs) ||
      hdr.durationNs > MAX_SAFE_TIME_NS ||
      (hdr.metadata != null && (typeof hdr.metadata !== 'object' || Array.isArray(hdr.metadata)))
    ) {
      fail('TLRC json');
    }
    const srcFmt: string = hdr.sourceFormat;
    const dur: number = hdr.durationNs;
    const startTimeNs = hdr.startTimeNs != null ? validateCanonicalI64String(hdr.startTimeNs) : undefined;

    const rm = hdr.metadata ?? {};
    let originOffsetRos: Vec3 | undefined;
    if (rm.originOffsetRos != null) {
      const o = rm.originOffsetRos;
      if (!Array.isArray(o) || o.length !== 3 || !o.every((x: unknown) => typeof x === 'number' && Number.isFinite(x))) {
        fail('origin');
      }
      originOffsetRos = [o[0], o[1], o[2]];
    }
    const metadata: RecordingExtraMetadata = {
      ...(typeof rm.taskId === 'string' ? {taskId: rm.taskId} : {}),
      ...(typeof rm.taskInstruction === 'string' ? {taskInstruction: rm.taskInstruction} : {}),
      ...(typeof rm.fixedFrame === 'string' ? {fixedFrame: rm.fixedFrame} : {}),
      ...(originOffsetRos ? {originOffsetRos} : {}),
    };

    const expectArr = (v: unknown): any[] => {
      if (v === undefined) return [];
      if (!Array.isArray(v)) fail('TLRC arr');
      return v;
    };
    const rawTables = expectArr(hdr.timeTables);
    const rawJoints = expectArr(hdr.jointTracks);
    const rawBases = expectArr(hdr.basePoseTracks);
    const rawObjs = expectArr(hdr.objectTracks);
    if (hdr.timelineGaps !== undefined && !Array.isArray(hdr.timelineGaps)) fail('TLRC gaps');
    if (
      rawTables.length > MAX_TIME_TABLES ||
      rawJoints.length > MAX_JOINT_TRACKS ||
      rawBases.length > MAX_BASE_TRACKS ||
      rawObjs.length > MAX_OBJECT_TRACKS
    ) {
      fail('TLRC limit');
    }

    const pdv = new DataView(u8.buffer, u8.byteOffset + payloadStart, payloadLen);
    let budget = 0;
    const addBudget = (n: number) => {
      budget += n;
      if (budget > MAX_TOTAL_DECODED_VALUES) fail('TLRC budget');
    };

    const timeTables: DecodedTimeTable[] = [];
    for (let ti = 0; ti < rawTables.length; ti++) {
      const sp = rawTables[ti];
      const spGaps = expectArr(sp?.gaps);
      if (
        !isSafeNonNegInt(sp?.count) ||
        !sp.count ||
        sp.count > MAX_SAMPLES_PER_TABLE ||
        !isSafeNonNegInt(sp.byteOffset) ||
        sp.byteOffset % 8 !== 0 ||
        spGaps.length > MAX_GAPS_PER_TABLE ||
        sp.byteOffset + sp.count * 8 > payloadLen
      ) {
        fail('TLRC tt');
      }
      addBudget(sp.count);
      const ts = new Array<number>(sp.count);
      for (let i = 0; i < sp.count; i++) {
        const v = readU64LeSafe(pdv, sp.byteOffset + i * 8);
        if (v > dur || (i > 0 && v <= ts[i - 1])) fail('TLRC ts');
        ts[i] = v;
      }
      const gapAfter = new Uint8Array(sp.count);
      let prevEnd = -1;
      for (const pair of spGaps) {
        if (!Array.isArray(pair) || pair.length !== 2 || !isSafeNonNegInt(pair[0]) || !isSafeNonNegInt(pair[1])) {
          fail('TLRC gap');
        }
        const [a, b] = pair;
        if (a >= b || b > dur || (prevEnd >= 0 && a < prevEnd)) fail('TLRC gap');
        prevEnd = b;
        if ((a === 0 && b === ts[0]) || (a === ts[ts.length - 1] && b === dur)) continue;
        const hi = partitionPointLe(ts, a);
        const lo = hi - 1;
        if (lo < 0 || ts[lo] !== a || lo + 1 >= ts.length || ts[lo + 1] !== b) fail('TLRC gap');
        gapAfter[lo] = 1;
      }
      timeTables.push({timestampsNs: ts, gapAfter, gaps: collectTableGaps(ts, gapAfter, dur)});
    }

    const validateTrack = (sp: any, idKey: string, seen: Set<string>, elemBytes: number, valMul: number) => {
      const id = typeof sp?.[idKey] === 'string' ? sp[idKey].trim() : '';
      if (
        !id ||
        seen.has(id) ||
        !isSafeNonNegInt(sp.timeTable) ||
        sp.timeTable >= timeTables.length ||
        (sp.interpolation !== 'linear' && sp.interpolation !== 'step') ||
        !isSafeNonNegInt(sp.byteOffset) ||
        sp.byteOffset % 8 !== 0
      ) {
        fail('TLRC track');
      }
      seen.add(id);
      const count = timeTables[sp.timeTable].timestampsNs.length;
      addBudget(count * valMul);
      if (sp.byteOffset + count * elemBytes > payloadLen) fail('TLRC OOB');
      return {id, count, tt: sp.timeTable as number, interp: sp.interpolation as TrackInterpolation, off: sp.byteOffset as number};
    };

    const seenJ = new Set<string>();
    const jointTracks: DecodedJointTrack[] = [];
    for (const sp of rawJoints) {
      const isF32 = sp?.valueType === 'f32';
      if (!isF32 && sp?.valueType !== 'f64') fail('TLRC vt');
      const {id, count, tt, interp, off} = validateTrack(sp, 'jointId', seenJ, isF32 ? 4 : 8, 1);
      const values = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const v = isF32 ? pdv.getFloat32(off + i * 4, true) : pdv.getFloat64(off + i * 8, true);
        if (!Number.isFinite(v)) fail('TLRC NaN');
        values[i] = v;
      }
      jointTracks.push({jointId: id, timeTable: tt, interpolation: interp, values});
    }

    const decodePoses = (off: number, count: number): WorldTrs[] => {
      const poses: WorldTrs[] = new Array(count);
      for (let i = 0; i < count; i++) {
        const b = off + i * 56;
        const tx = pdv.getFloat64(b, true), ty = pdv.getFloat64(b + 8, true), tz = pdv.getFloat64(b + 16, true);
        const qx = pdv.getFloat64(b + 24, true), qy = pdv.getFloat64(b + 32, true);
        const qz = pdv.getFloat64(b + 40, true), qw = pdv.getFloat64(b + 48, true);
        const ql = Math.hypot(qx, qy, qz, qw);
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz) || !Number.isFinite(ql) || ql <= 1e-12) {
          fail('TLRC pose');
        }
        poses[i] = {translation: [tx, ty, tz], rotation: [qx / ql, qy / ql, qz / ql, qw / ql]};
      }
      return poses;
    };

    const seenR = new Set<string>();
    const basePoseTracks: DecodedBasePoseTrack[] = [];
    for (const sp of rawBases) {
      if (sp?.frame !== 'ros-rep103') fail('TLRC frame');
      const {id, count, tt, interp, off} = validateTrack(sp, 'robotId', seenR, 56, 7);
      basePoseTracks.push({robotId: id, timeTable: tt, interpolation: interp, poses: decodePoses(off, count)});
    }

    const seenO = new Set<string>();
    const objectTracks: DecodedObjectTrack[] = [];
    for (const sp of rawObjs) {
      if (sp?.frame !== 'ros-rep103' && sp?.frame !== 'gltf') fail('TLRC frame');
      const {id, count, tt, interp, off} = validateTrack(sp, 'nodeId', seenO, 56, 7);
      objectTracks.push({nodeId: id, frame: sp.frame, timeTable: tt, interpolation: interp, poses: decodePoses(off, count)});
    }

    if (Array.isArray(hdr.timelineGaps)) {
      let prevEnd = -1;
      for (const tg of hdr.timelineGaps) {
        if (
          !isSafeNonNegInt(tg?.startNs) ||
          !isSafeNonNegInt(tg?.endNs) ||
          tg.startNs >= tg.endNs ||
          tg.endNs > dur ||
          (tg.kind !== 'all' && tg.kind !== 'partial') ||
          (prevEnd >= 0 && tg.startNs < prevEnd)
        ) {
          fail('TLRC gaps');
        }
        prevEnd = tg.endNs;
      }
    }

    const allTt = [
      ...jointTracks.map((t) => t.timeTable),
      ...basePoseTracks.map((t) => t.timeTable),
      ...objectTracks.map((t) => t.timeTable),
    ];
    return new RobotRecording(
      srcFmt,
      startTimeNs,
      dur,
      metadata,
      timeTables,
      jointTracks,
      basePoseTracks,
      objectTracks,
      mergeTimelineGaps(timeTables, allTt),
    );
  }
}

interface BoundState {
  rec: RobotRecording;
  mod: RobotModel;
  jc: number;
  rc: number;
  jMap: Int32Array;
  bMap: Int32Array;
  bo: Array<{ti: number; def: WorldTrs}>;
  defJ: number[];
  mimic: ReadonlyArray<readonly [number, number]>;
  meta: BoundRecordingMetadata;
  sj: number[];
  sb: WorldTrs[];
  so: WorldTrs[];
}

/** Recording pre-bound to a `RobotModel` for stateless, deterministic `O(log N)` sampling. */
export class BoundRecording {
  private readonly __r: BoundState;

  private constructor(st: BoundState) {
    this.__r = st;
  }

  public static bind(recording: RobotRecording, model: RobotModel): BoundRecording {
    const meta = model.metadata;
    const jc = meta.joints.length;
    const rc = meta.robots.length;

    const qual = new Map<string, number>();
    const unqual = new Map<string, number | null>();
    for (let ji = 0; ji < jc; ji++) {
      const j = meta.joints[ji];
      qual.set(`${j.robotId}/${j.id}`, ji);
      unqual.set(j.id, unqual.has(j.id) ? null : ji);
    }
    const rById = new Map<string, number>();
    for (let ri = 0; ri < rc; ri++) rById.set(meta.robots[ri].id, ri);

    const jMap = new Int32Array(jc).fill(-1);
    const seenJ = new Uint8Array(jc);
    const boundJ: number[] = [];
    const ignMimic: string[] = [];
    const unmJ: string[] = [];
    const boundTt: number[] = [];

    for (let ti = 0; ti < recording.jointTracks.length; ti++) {
      const tr = recording.jointTracks[ti];
      let ji: number | undefined;
      if (qual.has(tr.jointId)) ji = qual.get(tr.jointId)!;
      else if (unqual.has(tr.jointId)) {
        const u = unqual.get(tr.jointId);
        if (u === null) fail(`ambiguous joint "${tr.jointId}"`);
        ji = u;
      }
      if (ji !== undefined) {
        if (seenJ[ji]) fail(`duplicate binding for joint "${tr.jointId}"`);
        seenJ[ji] = 1;
        if (meta.joints[ji].mimic) {
          ignMimic.push(tr.jointId);
          continue;
        }
        jMap[ji] = ti;
        boundJ.push(ji);
        boundTt.push(tr.timeTable);
      } else {
        unmJ.push(tr.jointId);
      }
    }

    const bMap = new Int32Array(rc).fill(-1);
    const boundR: number[] = [];
    const unmR: string[] = [];
    for (let bi = 0; bi < recording.basePoseTracks.length; bi++) {
      const tr = recording.basePoseTracks[bi];
      let ri = rById.get(tr.robotId);
      if (ri === undefined && rc === 1 && tr.robotId === '*') ri = 0;
      if (ri !== undefined) {
        if (bMap[ri] !== -1) fail(`duplicate base binding for "${meta.robots[ri].id}"`);
        const sf = meta.robots[ri].sourceFrame;
        if (sf && sf !== 'ros-rep103') fail(`incompatible sourceFrame "${sf}"`);
        bMap[ri] = bi;
        boundR.push(ri);
        boundTt.push(tr.timeTable);
      } else {
        unmR.push(tr.robotId);
      }
    }

    const bySem = new Map<string, number | null>();
    const byName = new Map<string, number | null>();
    const sceneObjs = model.sceneObjects();
    for (let i = 0; i < sceneObjs.length; i++) {
      const o = sceneObjs[i];
      if (o.semanticId) bySem.set(o.semanticId, bySem.has(o.semanticId) ? null : i);
      if (o.name) byName.set(o.name, byName.has(o.name) ? null : i);
    }
    const bo: Array<{ti: number; def: WorldTrs}> = [];
    const boundObjNodes: number[] = [];
    const boundObjIds: string[] = [];
    const boundObjDefs: Array<readonly [number, number, number, number, number, number, number]> = [];
    const unmObj: string[] = [];
    const seenObjNode = new Set<number>();
    for (let oi = 0; oi < recording.objectTracks.length; oi++) {
      const tr = recording.objectTracks[oi];
      let si: number | undefined;
      if (bySem.has(tr.nodeId)) {
        const u = bySem.get(tr.nodeId);
        if (u === null) fail(`ambiguous object "${tr.nodeId}"`);
        si = u;
      } else if (byName.has(tr.nodeId)) {
        const u = byName.get(tr.nodeId);
        if (u === null) fail(`ambiguous object "${tr.nodeId}"`);
        si = u;
      }
      if (si !== undefined) {
        const o = sceneObjs[si];
        if (seenObjNode.has(o.nodeIndex)) fail(`duplicate object binding "${tr.nodeId}"`);
        seenObjNode.add(o.nodeIndex);
        const def: WorldTrs = {translation: [...o.bindT], rotation: [...o.bindQ]};
        bo.push({ti: oi, def});
        boundObjNodes.push(o.nodeIndex);
        boundObjIds.push(tr.nodeId);
        boundObjDefs.push([o.bindT[0], o.bindT[1], o.bindT[2], o.bindQ[0], o.bindQ[1], o.bindQ[2], o.bindQ[3]]);
        boundTt.push(tr.timeTable);
      } else {
        unmObj.push(tr.nodeId);
      }
    }

    const boundMeta: BoundRecordingMetadata = {
      schemaVersion: TLREC_SCHEMA_VERSION,
      sourceFormat: recording.sourceFormat,
      ...(recording.startTimeNs !== undefined ? {startTimeNs: recording.startTimeNs} : {}),
      durationNs: recording.durationNs,
      metadata: recording.metadata,
      boundJointIndices: boundJ,
      boundRobotIndices: boundR,
      boundObjectNodeIndices: boundObjNodes,
      boundObjectIds: boundObjIds,
      boundObjectDefaultTrs: boundObjDefs,
      ignoredMimicJointIds: ignMimic,
      unmatchedJointIds: unmJ,
      unmatchedRobotIds: unmR,
      unmatchedObjectIds: unmObj,
      timelineGaps: mergeTimelineGaps(recording.timeTables, boundTt),
    };

    const defJ = model.defaultJointValues();
    return new BoundRecording({
      rec: recording,
      mod: model,
      jc,
      rc,
      jMap,
      bMap,
      bo,
      defJ,
      mimic: model.mimicOrder(),
      meta: boundMeta,
      sj: [...defJ],
      sb: Array.from({length: rc}, () => IDENTITY_POSE),
      so: bo.map((b) => b.def),
    });
  }

  public get metadata(): BoundRecordingMetadata {
    return this.__r.meta;
  }

  public get durationNs(): number {
    return this.__r.rec.durationNs;
  }

  public get recording(): RobotRecording {
    return this.__r.rec;
  }

  /** Stateless deterministic evaluation at `timeNs` (clamped to `[0, durationNs]`). */
  public sampleAt(timeNs: number, model: RobotModel): ReplaySampleResult {
    const st = this.__r;
    if (model !== st.mod) fail('model mismatch');
    const dur = st.rec.durationNs;
    const t = clampNonNegInt(timeNs, dur);

    let boundCount = 0;
    let validCount = 0;
    let gapCount = 0;
    let gsMin = Infinity;
    let geMax = 0;

    const evalBracket = <T>(
      tbl: DecodedTimeTable,
      interp: TrackInterpolation,
      defVal: T,
      getAt: (i: number) => T,
      blend: (a: T, b: T, alpha: number) => T,
    ): [T, TrackStatus] => {
      boundCount++;
      const ts = tbl.timestampsNs;
      const hi = partitionPointLe(ts, t);
      if (hi === 0) {
        gsMin = Math.min(gsMin, 0);
        geMax = Math.max(geMax, ts[0]);
        return [defVal, 'no_data'];
      }
      const lo = hi - 1;
      if (ts[lo] === t) {
        validCount++;
        return [getAt(lo), 'valid'];
      }
      if (hi === ts.length || tbl.gapAfter[lo]) {
        gapCount++;
        gsMin = Math.min(gsMin, ts[lo]);
        geMax = Math.max(geMax, hi === ts.length ? dur : ts[hi]);
        return [getAt(lo), 'gap'];
      }
      validCount++;
      const v = interp === 'step' ? getAt(lo) : blend(getAt(lo), getAt(hi), (t - ts[lo]) / (ts[hi] - ts[lo]));
      return [v, 'valid'];
    };

    const jointStatuses: TrackStatus[] = new Array(st.jc);
    for (let ji = 0; ji < st.jc; ji++) {
      const ti = st.jMap[ji];
      if (ti >= 0) {
        const tr = st.rec.jointTracks[ti];
        const [v, status] = evalBracket(
          st.rec.timeTables[tr.timeTable],
          tr.interpolation,
          st.defJ[ji],
          (i) => tr.values[i],
          lerpF64,
        );
        st.sj[ji] = v;
        jointStatuses[ji] = status;
      } else {
        st.sj[ji] = st.defJ[ji];
        jointStatuses[ji] = 'untracked';
      }
    }
    for (const [mJi, dJi] of st.mimic) jointStatuses[mJi] = jointStatuses[dJi];

    const blendPose = (a: WorldTrs, b: WorldTrs, alpha: number): WorldTrs => ({
      translation: [
        lerpF64(a.translation[0], b.translation[0], alpha),
        lerpF64(a.translation[1], b.translation[1], alpha),
        lerpF64(a.translation[2], b.translation[2], alpha),
      ],
      rotation: slerpShortestArc(a.rotation, b.rotation, alpha),
    });

    const robotBaseStatuses: TrackStatus[] = new Array(st.rc);
    for (let ri = 0; ri < st.rc; ri++) {
      const bi = st.bMap[ri];
      if (bi >= 0) {
        const tr = st.rec.basePoseTracks[bi];
        const [p, status] = evalBracket(
          st.rec.timeTables[tr.timeTable],
          tr.interpolation,
          IDENTITY_POSE,
          (i) => tr.poses[i],
          blendPose,
        );
        st.sb[ri] = p;
        robotBaseStatuses[ri] = status;
      } else {
        st.sb[ri] = IDENTITY_POSE;
        robotBaseStatuses[ri] = 'untracked';
      }
    }

    const oc = st.bo.length;
    const objectStatuses: TrackStatus[] = new Array(oc);
    const objectLocalTrs: WorldTrs[] = new Array(oc);
    for (let oi = 0; oi < oc; oi++) {
      const {ti, def} = st.bo[oi];
      const tr = st.rec.objectTracks[ti];
      const [raw, status] = evalBracket(
        st.rec.timeTables[tr.timeTable],
        tr.interpolation,
        def,
        (i) => tr.poses[i],
        blendPose,
      );
      const p = status === 'no_data' ? def : tr.frame === 'ros-rep103' ? rosPoseToGltf(raw) : raw;
      st.so[oi] = p;
      objectLocalTrs[oi] = p;
      objectStatuses[oi] = status;
    }

    const overallStatus: ReplayOverallStatus =
      !boundCount ? 'no_data' : validCount === boundCount ? 'valid' : validCount > 0 ? 'partial_gap' : gapCount > 0 ? 'all_gap' : 'no_data';

    const activeGap =
      overallStatus !== 'valid' && Number.isFinite(gsMin)
        ? findActiveTimelineGap(st.meta.timelineGaps, t, dur, overallStatus) ?? [gsMin, geMax]
        : null;

    return {
      timeNs: t,
      overallStatus,
      activeGap,
      jointStatuses,
      robotBaseStatuses,
      objectStatuses,
      objectLocalTrs,
      solve: model.solveWithBases(st.sj, st.sb),
    };
  }

  public lastBasePoses(): WorldTrs[] {
    return this.__r.sb.map((p) => ({
      translation: [p.translation[0], p.translation[1], p.translation[2]],
      rotation: [p.rotation[0], p.rotation[1], p.rotation[2], p.rotation[3]],
    }));
  }
}

interface ClockState {
  dur: number;
  cur: number;
  frac: number;
  play: boolean;
  spd: number;
  loop: boolean;
}

/** Pure, deterministic playback clock matching `robotics/core/src/recording.rs:ReplayClock`. */
export class ReplayClock {
  public static readonly MIN_SPEED = 0.0625;
  public static readonly MAX_SPEED = 16;

  private readonly __k: ClockState;

  constructor(durationNs: number) {
    this.__k = {
      dur: clampNonNegInt(durationNs, MAX_SAFE_TIME_NS),
      cur: 0,
      frac: 0,
      play: false,
      spd: 1,
      loop: false,
    };
  }

  public get durationNs(): number {
    return this.__k.dur;
  }

  public get currentTimeNs(): number {
    return this.__k.cur;
  }

  public get isPlaying(): boolean {
    return this.__k.play;
  }

  public get speed(): number {
    return this.__k.spd;
  }

  public get isLooping(): boolean {
    return this.__k.loop;
  }

  public play(): void {
    const k = this.__k;
    if (k.dur > 0 && k.cur >= k.dur) {
      k.cur = 0;
      k.frac = 0;
    }
    k.play = true;
  }

  public pause(): void {
    this.__k.play = false;
  }

  public seek(timeNs: number): number {
    const k = this.__k;
    k.cur = clampNonNegInt(timeNs, k.dur);
    k.frac = 0;
    return k.cur;
  }

  public setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) fail('invalid playback speed');
    this.__k.spd = Math.max(ReplayClock.MIN_SPEED, Math.min(ReplayClock.MAX_SPEED, speed));
  }

  public setLooping(looping: boolean): void {
    this.__k.loop = Boolean(looping);
  }

  public advance(dtNs: number): number {
    const k = this.__k;
    if (!k.play || !Number.isFinite(dtNs) || dtNs <= 0) return k.cur;
    if (!k.dur) {
      if (!k.loop) k.play = false;
      k.cur = 0;
      k.frac = 0;
      return 0;
    }
    const sc = dtNs * k.spd + k.frac;
    let step = 0;
    if (!Number.isFinite(sc) || sc <= 0) {
      k.frac = 0;
    } else if (sc >= MAX_SAFE_TIME_NS) {
      k.frac = 0;
      step = MAX_SAFE_TIME_NS;
    } else {
      step = Math.floor(sc);
      k.frac = sc - step;
    }
    const rem = k.dur - k.cur;
    if (step >= rem) {
      if (k.loop) k.cur = (step - rem) % k.dur;
      else {
        k.cur = k.dur;
        k.frac = 0;
        k.play = false;
      }
    } else {
      k.cur += step;
    }
    return k.cur;
  }
}
