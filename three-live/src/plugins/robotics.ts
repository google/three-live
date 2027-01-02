/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional articulated robotics viewer plugin (`three-live/robotics`,
 * `dist/three-live-robotics.min.js`) built on `ThreeLivePlugin` with 0 B added to core bundles.
 *
 * Parses `extras.threeLive.robotics` v1 from loaded GLBs, provides a joint-slider overlay
 * (`robotics-ui`), RGB XYZ named-frame triads (`robotics-frames`), link-level selection,
 * deterministic `.tlrec` v1 + embedded-GLB recording playback (`robotics-recording`,
 * `robotics-replay-ui`) with gap-aware segmented scrubbing, and programmatic APIs matching
 * Android (`:robotics:android`) and iOS (`ThreeLiveRobotics`).
 */

import {checkPluginCapability, getSharedRegistry, type ThreeLivePlugin} from '../plugin';
import {installSyntheticMeshHost} from '../view-xr-hosts';
import {
  hasRoboticsMetadata,
  quatRotate,
  RobotModel,
  type JointKind,
  type MimicSpec,
  type Quat,
  type RobotFrameMeta,
  type RobotLinkMeta,
  type SolveResult,
  type Vec3,
  type WorldTrs,
} from './robotics-fk';
import {
  BoundRecording,
  extractEmbeddedRecordingFromGlb,
  extractEmbeddedRecordingFromGltfBin,
  MAX_RECORDING_BYTES,
  ReplayClock,
  RobotRecording,
  type BoundRecordingMetadata,
  type ReplayOverallStatus,
  type ReplaySampleResult,
  type TimelineGap,
  type TrackStatus,
} from './robotics-replay';

// tslint:disable:no-any Viewer/DOM/glTF interop types.

export interface RobotJointState {
  readonly id: string;
  readonly robotId: string;
  readonly linkSemanticId: string;
  readonly kind: JointKind;
  readonly value: number;
  readonly defaultValue: number;
  readonly lower?: number;
  readonly upper?: number;
  readonly mimic?: MimicSpec;
  readonly trackStatus?: TrackStatus;
}

export interface RobotFrameState {
  readonly id: string;
  readonly robotId: string;
  readonly linkSemanticId: string;
  readonly nodeIndex: number | null;
}

export interface RobotFramePoseResult {
  readonly id: string;
  readonly robotId: string;
  readonly linkSemanticId: string;
  readonly worldSpace: WorldTrs;
  readonly robotSpace: WorldTrs;
}

export interface RobotLinkSelection {
  readonly link: RobotLinkMeta;
  readonly joint: RobotJointState | null;
  readonly frames: RobotFrameState[];
}

export interface RobotReplayState {
  readonly playing: boolean;
  readonly currentTimeNs: number;
  readonly durationNs: number;
  readonly speed: number;
  readonly looping: boolean;
  readonly overallStatus: ReplayOverallStatus;
  readonly activeGap: readonly [number, number] | null;
  readonly jointStatuses: TrackStatus[];
  readonly robotBaseStatuses: TrackStatus[];
  readonly objectStatuses: TrackStatus[];
  readonly metadata: BoundRecordingMetadata;
}

export type RoboticsUiPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type RobotRecordingSource = string | Uint8Array | ArrayBuffer | RobotRecording;

export interface RoboticsHostElement extends HTMLElement {
  viewer?: any;
  roboticsController?: RoboticsController;
  getRobotJoints?: () => RobotJointState[];
  setRobotJoint?: (id: string, value: number) => boolean;
  setRobotJoints?: (values: Record<string, number> | readonly number[]) => boolean;
  resetRobotPose?: () => void;
  getRobotFrames?: () => RobotFrameState[];
  getRobotFramePose?: (frameId: string) => RobotFramePoseResult | null;
  getRobotLinkForNode?: (nodeIndexOrName: number | string) => RobotLinkSelection | null;
  loadRobotRecording?: (source: RobotRecordingSource) => Promise<BoundRecordingMetadata>;
  playRobotRecording?: () => void;
  pauseRobotRecording?: () => void;
  seekRobotRecording?: (timeNs: number) => RobotReplayState | null;
  setRobotPlaybackSpeed?: (speed: number) => void;
  setRobotPlaybackLoop?: (loop: boolean) => void;
  getRobotReplayState?: () => RobotReplayState | null;
  __tlRoboticsInstalled?: boolean;
}

const OBSERVED_ATTRS = ['robotics-ui', 'robotics-frames', 'robotics-recording', 'robotics-replay-ui'];
const SPEED_PRESETS = [0.25, 0.5, 1, 2, 4];
const embeddedByGltf = new WeakMap<object, Uint8Array>();

export function parseRoboticsUiOptions(raw: string | null | undefined): {
  position: RoboticsUiPosition;
  collapsed: boolean;
} {
  const toks = String(raw ?? '').trim().toLowerCase().split(/[\s,]+/);
  const position =
    (toks.find((t) =>
      ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(t),
    ) as RoboticsUiPosition | undefined) ?? 'top-right';
  return {position, collapsed: toks.includes('collapsed')};
}

function isAttrFalse(el: HTMLElement, name: string): boolean {
  const v = (el.getAttribute(name) ?? '').trim().toLowerCase();
  return v === 'false' || v === '0' || v === 'off';
}

function isAttrTruthy(el: HTMLElement, name: string): boolean {
  return el.hasAttribute(name) && !isAttrFalse(el, name);
}

function formatJointValue(kind: JointKind, v: number): string {
  return kind === 'prismatic' ? `${(v * 1000).toFixed(1)} mm` : `${((v * 180) / Math.PI).toFixed(1)}°`;
}

function formatTimeNs(ns: number): string {
  const cs = Math.round(Math.max(0, ns) / 1e7);
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const f = cs % 100;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(f).padStart(2, '0')}`;
}

function bucketGaps(gaps: readonly TimelineGap[], dur: number, maxBins = 256): TimelineGap[] {
  if (!gaps.length || dur <= 0 || gaps.length <= maxBins) return [...gaps];
  const bins = new Uint8Array(maxBins); // 0=none, 1=partial, 2=all
  for (const g of gaps) {
    const lo = Math.max(0, Math.min(maxBins - 1, Math.floor((g.startNs / dur) * maxBins)));
    const hi = Math.max(lo, Math.min(maxBins - 1, Math.ceil((g.endNs / dur) * maxBins) - 1));
    const v = g.kind === 'all' ? 2 : 1;
    for (let i = lo; i <= hi; i++) if (v > bins[i]) bins[i] = v;
  }
  const out: TimelineGap[] = [];
  for (let i = 0; i < maxBins; ) {
    if (!bins[i]) {
      i++;
      continue;
    }
    const v = bins[i];
    let j = i + 1;
    while (j < maxBins && bins[j] === v) j++;
    out.push({
      startNs: Math.floor((i * dur) / maxBins),
      endNs: Math.min(dur, Math.ceil((j * dur) / maxBins)),
      kind: v === 2 ? 'all' : 'partial',
    });
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lightweight unlit dynamic axis triad mesh builder (zero Three.js bundle cost)
// ---------------------------------------------------------------------------

interface AxisGeo {
  p: Float32Array;
  n: Float32Array;
  i: Uint16Array | Uint32Array;
}

function buildFrameAxisGeo(frames: readonly WorldTrs[], axisIdx: 0 | 1 | 2, len: number, hw: number): AxisGeo {
  const n = frames.length;
  const p = new Float32Array(n * 72);
  const nr = new Float32Array(n * 72);
  const idx = n * 24 < 65_535 ? new Uint16Array(n * 36) : new Uint32Array(n * 36);
  const lo = [-hw, -hw, -hw];
  const hi = [hw, hw, hw];
  lo[axisIdx] = 0;
  hi[axisIdx] = len;
  // 6 box faces encoded as [nx,ny,nz, c0x,c0y,c0z, c1..., c2..., c3...] with 0=lo, 1=hi
  const F = [
    [0,0,1, 0,0,1, 1,0,1, 1,1,1, 0,1,1],
    [0,0,-1, 1,0,0, 0,0,0, 0,1,0, 1,1,0],
    [1,0,0, 1,0,0, 1,1,0, 1,1,1, 1,0,1],
    [-1,0,0, 0,1,0, 0,0,0, 0,0,1, 0,1,1],
    [0,1,0, 1,1,0, 0,1,0, 0,1,1, 1,1,1],
    [0,-1,0, 0,0,0, 1,0,0, 1,0,1, 0,0,1],
  ];
  let vc = 0;
  let ic = 0;
  for (let fi = 0; fi < n; fi++) {
    const {translation: ft, rotation: fq} = frames[fi];
    for (let k = 0; k < 6; k++) {
      const f = F[k];
      const base = vc;
      const rn = quatRotate(fq, [f[0], f[1], f[2]]);
      for (let c = 0; c < 4; c++) {
        const o = 3 + c * 3;
        const rp = quatRotate(fq, [
          f[o] ? hi[0] : lo[0],
          f[o + 1] ? hi[1] : lo[1],
          f[o + 2] ? hi[2] : lo[2],
        ]);
        const vo = vc * 3;
        p[vo] = ft[0] + rp[0];
        p[vo + 1] = ft[1] + rp[1];
        p[vo + 2] = ft[2] + rp[2];
        nr[vo] = rn[0];
        nr[vo + 1] = rn[1];
        nr[vo + 2] = rn[2];
        vc++;
      }
      idx[ic++] = base;
      idx[ic++] = base + 1;
      idx[ic++] = base + 2;
      idx[ic++] = base;
      idx[ic++] = base + 2;
      idx[ic++] = base + 3;
    }
  }
  return {p, n: nr, i: idx};
}

function makeAxisMesh(name: string, g: AxisGeo, c: [number, number, number, number]): any {
  const m = {
    name,
    visible: true,
    isPluginMesh: true,
    transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    normalMatrix: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    userData: {xr: {pointerEvents: 'none'}},
    primitives: [
      {
        vao: null,
        buffers: [],
        baseColor: c,
        metallic: 0,
        roughness: 1,
        emissiveFactor: c.slice(0, 3),
        doubleSided: true,
        unlit: true,
      },
    ],
  };
  updateAxisMesh(m, g);
  return m;
}

function updateAxisMesh(mesh: any, g: AxisGeo): void {
  const pr = mesh?.primitives?.[0];
  if (!pr) return;
  pr.positions = g.p;
  pr.normals = g.n;
  pr.indices = g.i;
  pr.indexCount = g.i.length;
  pr.indexType = g.i instanceof Uint32Array ? 5125 : 5123;
  pr._threeDirty = true;
  delete pr._boundingSphere;
}

const warn = (e: unknown) => console.warn('[three-live/robotics]', e);

function requestRender(viewer: any): void {
  if (viewer?.requestRender) viewer.requestRender();
  else viewer?.render?.();
}

function composeTrsMat4(t: readonly number[], q: readonly number[], s: readonly number[], o: Float64Array): void {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  o[0] = (1 - (yy + zz)) * sx; o[1] = (xy + wz) * sx; o[2] = (xz - wy) * sx; o[3] = 0;
  o[4] = (xy - wz) * sy; o[5] = (1 - (xx + zz)) * sy; o[6] = (yz + wx) * sy; o[7] = 0;
  o[8] = (xz + wy) * sz; o[9] = (yz - wx) * sz; o[10] = (1 - (xx + yy)) * sz; o[11] = 0;
  o[12] = t[0]; o[13] = t[1]; o[14] = t[2]; o[15] = 1;
}

function mulMat4(a: ArrayLike<number>, b: ArrayLike<number>, o: Float64Array): void {
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c], b1 = b[c + 1], b2 = b[c + 2], b3 = b[c + 3];
    o[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    o[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    o[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function extractLocalMat4(node: any): {m: Float64Array; s: Vec3} {
  const m = new Float64Array(16);
  if (Array.isArray(node?.matrix) && node.matrix.length === 16) {
    for (let i = 0; i < 16; i++) m[i] = Number(node.matrix[i]) || 0;
    return {
      m,
      s: [Math.hypot(m[0], m[1], m[2]) || 1, Math.hypot(m[4], m[5], m[6]) || 1, Math.hypot(m[8], m[9], m[10]) || 1],
    };
  }
  const t = Array.isArray(node?.translation) && node.translation.length >= 3 ? node.translation : [0, 0, 0];
  const q = Array.isArray(node?.rotation) && node.rotation.length >= 4 ? node.rotation : [0, 0, 0, 1];
  const s: Vec3 =
    Array.isArray(node?.scale) && node.scale.length >= 3
      ? [Number(node.scale[0]), Number(node.scale[1]), Number(node.scale[2])]
      : [1, 1, 1];
  composeTrsMat4(t, q, s, m);
  return {m, s};
}

function isSameOriginRel(u: string): boolean {
  if (!u || /[\x00-\x20\\%]/.test(u) || u.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(u)) return false;
  if (u.split(/[/?#]/).includes('..')) return false;
  const origin = typeof location !== 'undefined' ? location.origin : '';
  if (!origin || origin === 'null') return false;
  try {
    return new URL(u, (typeof document !== 'undefined' && document.baseURI) || location.href).origin === origin;
  } catch {
    return false;
  }
}

async function fetchRecordingBytes(host: unknown, url: string, signal: AbortSignal): Promise<Uint8Array> {
  const trimmed = url.trim();
  if (!trimmed) throw new Error('invalid recording URL');
  const mapped = (getSharedRegistry().mapURL?.(trimmed) ?? trimmed).trim();
  if (!mapped) throw new Error('invalid recording URL');
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(mapped);
  const isDataOrBlob = /^(blob|data):/i.test(mapped);
  if (hasScheme && !/^(https?|blob|data):/i.test(mapped)) {
    throw new Error('disallowed recording URL scheme');
  }
  if (!isDataOrBlob && !isSameOriginRel(mapped)) {
    if (!checkPluginCapability(host, 'remote_content', 'roboticsRecording', {url: mapped})) {
      throw new Error("capability 'remote_content' denied");
    }
  }
  if (typeof fetch !== 'function') throw new Error('fetch unavailable');
  const res = await fetch(mapped, {signal});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const cl = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(cl) && cl > MAX_RECORDING_BYTES) throw new Error('>64MiB');
  let out: Uint8Array;
  if (res.body?.getReader) {
    const r = res.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const {done, value} = await r.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RECORDING_BYTES) {
          r.cancel().catch(() => {});
          throw new Error('>64MiB');
        }
        parts.push(value);
      }
    }
    out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.byteLength;
    }
  } else {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_RECORDING_BYTES) throw new Error('>64MiB');
    out = new Uint8Array(buf);
  }
  return out;
}

function detectEmbeddedRec(el: RoboticsHostElement, gltf: unknown, viewer: any): Uint8Array | undefined {
  if (gltf && typeof gltf === 'object') {
    const c = embeddedByGltf.get(gltf as object);
    if (c) return c;
  }
  for (const src of [viewer?.rawGlbBytes, (el as unknown as {getLoadedModel?: () => unknown}).getLoadedModel?.()]) {
    if (!src) continue;
    try {
      const found =
        src instanceof Uint8Array || src instanceof ArrayBuffer
          ? extractEmbeddedRecordingFromGlb(src)
          : typeof src === 'object' && 'gltf' in (src as object)
            ? extractEmbeddedRecordingFromGltfBin((src as any).gltf, (src as any).bin)
            : null;
      if (found) return found;
    } catch (e) {
      warn(e);
    }
  }
  return undefined;
}

interface SubNode {
  ni: number;
  pi: number;
  bm: Float64Array;
  bs: Vec3;
  wm: Float64Array;
  ls: Float64Array;
}

interface ReplayUi {
  rt: HTMLElement;
  pb: HTMLButtonElement;
  tm: HTMLElement;
  gp: HTMLElement;
  tb: HTMLElement;
  fb: HTMLElement;
  th: HTMLElement;
  sb: HTMLButtonElement;
  lb: HTMLButtonElement;
  br: BoundRecording;
}

interface CtrlState {
  el: RoboticsHostElement;
  md: RobotModel | null;
  gf: unknown;
  jv: number[];
  sv: SolveResult | null;
  jm: Map<string, number>;
  fm: Map<string, number>;
  nm: Map<string, number>;
  sn: SubNode[];
  se: Map<number, SubNode>;
  ui: HTMLElement | null;
  um: RobotModel | null;
  sl: Map<string, HTMLInputElement>;
  vs: Map<string, HTMLElement>;
  co: boolean;
  up: RoboticsUiPosition;
  sf: boolean;
  sa: boolean;
  fx: any[];
  lk: RobotLinkSelection | null;
  ob: MutationObserver | null;
  mc: (e: Event) => void;
  br: BoundRecording | null;
  ck: ReplayClock | null;
  sp: ReplaySampleResult | null;
  bp: WorldTrs[] | null;
  op: Map<number, WorldTrs> | null;
  ra: string | null;
  rg: number;
  ab: AbortController | null;
  ru: ReplayUi | null;
}

function addSubtrees(s: CtrlState, nodes: any[], roots: readonly number[]): void {
  if (!Array.isArray(nodes) || !roots.length) return;
  const nc = nodes.length;
  const par = new Int32Array(nc).fill(-1);
  const ch: number[][] = Array.from({length: nc}, () => []);
  for (let i = 0; i < nc; i++) {
    const arr = nodes[i]?.children;
    if (!Array.isArray(arr)) continue;
    for (const c of arr) {
      if (Number.isInteger(c) && c >= 0 && c < nc && par[c] === -1) {
        par[c] = i;
        ch[i].push(c);
      }
    }
  }
  let added = false;
  for (const r of roots) {
    const st = [r];
    while (st.length) {
      const u = st.pop()!;
      if (u < 0 || u >= nc || s.se.has(u)) continue;
      const {m, s: bs} = extractLocalMat4(nodes[u]);
      const e: SubNode = {ni: u, pi: par[u], bm: m, bs, wm: new Float64Array(16), ls: new Float64Array(16)};
      s.sn.push(e);
      s.se.set(u, e);
      added = true;
      for (let k = ch[u].length - 1; k >= 0; k--) st.push(ch[u][k]);
    }
  }
  if (added && s.sn.length > 1) {
    // Keep `s.sn` topologically ordered (parent before child) so `propagate()`
    // never reads a stale/zero parent matrix when object tracks arrive out of order.
    const ordered: SubNode[] = [];
    const visited = new Set<number>();
    const visit = (e: SubNode) => {
      if (visited.has(e.ni)) return;
      visited.add(e.ni);
      if (e.pi !== -1) {
        const pe = s.se.get(e.pi);
        if (pe) visit(pe);
      }
      ordered.push(e);
    };
    for (const e of s.sn) visit(e);
    s.sn = ordered;
  }
}

function buildSubtree(s: CtrlState, nodes: any[], parsed: RobotModel): void {
  addSubtrees(s, nodes, parsed.metadata.robots.map((r) => r.nodeIndex));
}

function emitEvent(s: CtrlState, name: string, detail: unknown): void {
  if (typeof CustomEvent === 'function' && typeof s.el.dispatchEvent === 'function') {
    s.el.dispatchEvent(new CustomEvent(name, {bubbles: true, composed: true, detail}));
  }
}

function removeUi(s: CtrlState): void {
  s.ui?.remove();
  s.ui = null;
  s.um = null;
  s.sl.clear();
  s.vs.clear();
}

function emitReplayState(s: CtrlState): RobotReplayState | null {
  syncReplayBar(s);
  const st = buildReplayState(s);
  if (st) emitEvent(s, 'robotics-replay-state', st);
  return st;
}

function mkBtn(css: string, txt: string, fn: () => void): HTMLButtonElement {
  const b = mkEl('button', css, txt);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

function clearOverlays(s: CtrlState, viewer: any, render = true): void {
  if (!s.fx.length) return;
  const meshes: any[] = Array.isArray(viewer?.meshes) ? viewer.meshes : [];
  for (const fm of s.fx) {
    const i = meshes.indexOf(fm);
    if (i >= 0) meshes.splice(i, 1);
  }
  s.fx = [];
  if (render) requestRender(viewer);
}

function syncOverlays(s: CtrlState, viewer: any, render = true): void {
  if (!s.sf || !s.md || !s.sv || !s.sv.frameWorldTrs.length) {
    clearOverlays(s, viewer, render);
    return;
  }
  if (!Array.isArray(viewer?.meshes)) return;
  installSyntheticMeshHost();
  const radius = Math.max(0.15, Number(viewer.bounds?.radius) || 0.6);
  const len = Math.min(0.15, Math.max(0.03, radius * 0.12));
  const hw = len * 0.045;
  const frames = s.sv.frameWorldTrs;
  const cols: Array<[number, number, number, number]> = [
    [0.95, 0.22, 0.22, 1],
    [0.2, 0.85, 0.35, 1],
    [0.22, 0.55, 0.98, 1],
  ];
  const names = ['__robotics_frame_x', '__robotics_frame_y', '__robotics_frame_z'];
  if (s.fx.length !== 3) {
    clearOverlays(s, viewer, false);
    for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
      const m = makeAxisMesh(names[a], buildFrameAxisGeo(frames, a, len, hw), cols[a]);
      viewer.meshes.push(m);
      s.fx.push(m);
    }
  } else {
    for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
      updateAxisMesh(s.fx[a], buildFrameAxisGeo(frames, a, len, hw));
      if (!viewer.meshes.includes(s.fx[a])) viewer.meshes.push(s.fx[a]);
    }
  }
  if (render) requestRender(viewer);
}

function propagate(s: CtrlState, viewer: any, solved: SolveResult): void {
  if (!viewer || !s.sn.length) return;
  const dyn = new Map<number, {translation: Vec3; rotation: Quat}>();
  for (const r of solved.rootLocalTrs) dyn.set(r.nodeIndex, r);
  for (const m of solved.movableLocalTrs) dyn.set(m.nodeIndex, m);
  if (s.op) for (const [ni, p] of s.op) dyn.set(ni, p);
  const wms: Float32Array[] | undefined = Array.isArray(viewer.worldMatrices) ? viewer.worldMatrices : undefined;

  for (const e of s.sn) {
    const d = dyn.get(e.ni);
    let loc: Float64Array;
    if (d) {
      composeTrsMat4(d.translation, d.rotation, e.bs, e.ls);
      loc = e.ls;
    } else {
      loc = e.bm;
    }
    if (e.pi >= 0) {
      const pe = s.se.get(e.pi);
      if (pe) mulMat4(pe.wm, loc, e.wm);
      else {
        const ext = wms?.[e.pi];
        if (ext && ext.length === 16) mulMat4(ext, loc, e.wm);
        else e.wm.set(loc);
      }
    } else {
      e.wm.set(loc);
    }
    if (wms) {
      let dst = wms[e.ni];
      if (!dst || dst.length !== 16) wms[e.ni] = dst = new Float32Array(16);
      dst.set(e.wm);
    }
  }

  if (Array.isArray(viewer.meshes)) {
    for (const mesh of viewer.meshes) {
      if (!mesh || mesh.isPluginMesh || typeof mesh.nodeIndex !== 'number') continue;
      const e = s.se.get(mesh.nodeIndex);
      if (!e) continue;
      if (!mesh.transform || mesh.transform.length !== 16) mesh.transform = new Float32Array(16);
      mesh.transform.set(e.wm);
    }
  }
}

function mkEl<K extends keyof HTMLElementTagNameMap>(tag: K, css: string, txt?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (css) el.style.cssText = css;
  if (txt !== undefined) el.textContent = txt;
  return el;
}

const DARK_PANEL =
  'position:absolute;pointer-events:auto;background:rgba(15,23,42,0.9);color:#f8fafc;' +
  'border:1px solid rgba(148,163,184,0.3);border-radius:10px;padding:8px 10px;' +
  'font:12px/1.35 system-ui,-apple-system,sans-serif;backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,0.36);';
const SMALL_BTN =
  'background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:5px;padding:2px 7px;font-size:11px;cursor:pointer;';

const isGapStatus = (t?: string) => t === 'gap' || t === 'no_data';

function jointLabel(j: RobotJointState): string {
  return `${formatJointValue(j.kind, j.value)}${j.mimic ? ' (mimic)' : ''}${isGapStatus(j.trackStatus) ? ' (gap)' : ''}`;
}

function renderUi(ctrl: RoboticsController, s: CtrlState): void {
  if (typeof document === 'undefined' || !s.md || !isAttrTruthy(s.el, 'robotics-ui')) {
    removeUi(s);
    return;
  }
  const mount = (s.el as unknown as {uiRoot?: HTMLElement}).uiRoot ?? s.el.shadowRoot ?? s.el;
  let panel = s.ui;
  if (!panel || panel.parentNode !== mount) {
    panel?.remove();
    panel = mkEl('div', '');
    panel.setAttribute('part', 'robotics-ui');
    mount.appendChild(panel);
    s.ui = panel;
  }
  s.um = s.md;
  s.sl.clear();
  s.vs.clear();
  const bot = wantsReplayUi(s) ? '76px' : '12px';
  const pos: Record<RoboticsUiPosition, string> = {
    'top-left': 'top:12px;left:12px;',
    'top-right': 'top:12px;right:12px;',
    'bottom-left': `bottom:${bot};left:12px;`,
    'bottom-right': `bottom:${bot};right:12px;`,
  };
  panel.style.cssText = `${DARK_PANEL}${pos[s.up]}z-index:20;min-width:220px;max-width:280px;max-height:70%;overflow-y:auto;`;
  panel.textContent = '';

  const hdr = mkEl(
    'div',
    `display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:600;${s.co ? '' : 'margin-bottom:8px;'}`,
  );
  const tog = mkBtn(
    'background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer;',
    `${s.co ? '\u25B8' : '\u25BE'} Joints (${s.md.metadata.joints.length})`,
    () => {
      s.co = !s.co;
      renderUi(ctrl, s);
    },
  );
  tog.setAttribute('aria-expanded', String(!s.co));
  hdr.appendChild(tog);

  if (!s.co) {
    const acts = mkEl('div', 'display:flex;gap:4px;align-items:center;');
    if (s.md.metadata.frames.length) {
      acts.appendChild(
        mkBtn(`${SMALL_BTN}${s.sf ? 'background:#0284c7;' : ''}`, s.sf ? 'Frames: On' : 'Frames', () =>
          ctrl.setFramesVisible(!s.sf),
        ),
      );
    }
    acts.appendChild(mkBtn(`${SMALL_BTN}background:#334155;border:0;`, 'Reset', () => ctrl.resetPose()));
    hdr.appendChild(acts);
  }
  panel.appendChild(hdr);
  if (s.co) return;

  if (s.lk) {
    panel.appendChild(
      mkEl(
        'div',
        'background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.35);border-radius:6px;padding:4px 6px;margin-bottom:8px;font-size:11px;',
        `Selected link: ${s.lk.link.semanticId}${s.lk.joint ? ` · joint: ${s.lk.joint.id}` : ''}`,
      ),
    );
  }

  for (const j of ctrl.getJoints()) {
    const row = mkEl('div', 'margin-bottom:6px;');
    const top = mkEl('div', 'display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:11px;');
    const lbl = mkEl('span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', j.id);
    const vs = mkEl('span', `font-variant-numeric:tabular-nums;color:${isGapStatus(j.trackStatus) ? '#fbbf24' : '#cbd5e1'};flex-shrink:0;`, jointLabel(j));
    const key = `${j.robotId}/${j.id}`;
    s.vs.set(key, vs);
    top.append(lbl, vs);
    row.appendChild(top);
    if (!j.mimic) {
      const lo = j.lower ?? -Math.PI;
      const hi = j.upper ?? Math.PI;
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
        const sl = mkEl('input', 'width:100%;margin:2px 0 0;accent-color:#38bdf8;cursor:pointer;');
        sl.type = 'range';
        sl.min = String(lo);
        sl.max = String(hi);
        sl.step = 'any';
        sl.value = String(j.value);
        sl.addEventListener('input', () => {
          const v = Number(sl.value);
          if (Number.isFinite(v)) {
            ctrl.pauseRecording();
            ctrl.setJoint(key, v);
          }
        });
        s.sl.set(key, sl);
        row.appendChild(sl);
      }
    }
    panel.appendChild(row);
  }
}

function syncUi(ctrl: RoboticsController, s: CtrlState): void {
  if (!s.ui || s.um !== s.md) {
    renderUi(ctrl, s);
    return;
  }
  if (s.co) return;
  for (const j of ctrl.getJoints()) {
    const key = `${j.robotId}/${j.id}`;
    const vs = s.vs.get(key);
    if (vs) {
      vs.textContent = jointLabel(j);
      vs.style.color = isGapStatus(j.trackStatus) ? '#fbbf24' : '#cbd5e1';
    }
    const sl = s.sl.get(key);
    if (sl && sl.value !== String(j.value)) sl.value = String(j.value);
  }
}

function wantsReplayUi(s: CtrlState): boolean {
  if (!s.br || !s.ck) return false;
  if (s.el.hasAttribute('robotics-replay-ui') && isAttrFalse(s.el, 'robotics-replay-ui')) return false;
  return isAttrTruthy(s.el, 'robotics-replay-ui') || isAttrTruthy(s.el, 'robotics-ui');
}

function syncReplayBar(s: CtrlState): void {
  const ui = s.ru;
  const ck = s.ck;
  const sp = s.sp;
  if (!ui || !ck) return;
  const dur = ck.durationNs;
  const cur = ck.currentTimeNs;
  const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
  ui.pb.textContent = ck.isPlaying ? 'Pause' : 'Play';
  ui.tm.textContent = `${formatTimeNs(cur)} / ${formatTimeNs(dur)}`;
  ui.sb.textContent = `${ck.speed}×`;
  ui.lb.style.background = ck.isLooping ? '#0284c7' : '#1e293b';
  ui.fb.style.width = `${pct}%`;
  ui.th.style.left = `${pct}%`;
  ui.tb.setAttribute('aria-valuenow', String(cur));
  if (sp && sp.overallStatus !== 'valid') {
    const span = sp.activeGap ? ` (${((sp.activeGap[1] - sp.activeGap[0]) / 1e9).toFixed(2)}s)` : '';
    ui.gp.textContent = `${sp.overallStatus === 'partial_gap' ? 'Partial gap' : sp.overallStatus === 'no_data' ? 'No data' : 'Data gap'}${span}`;
    ui.gp.style.display = 'inline-block';
    ui.th.style.borderColor = '#f59e0b';
  } else {
    ui.gp.style.display = 'none';
    ui.th.style.borderColor = '#0284c7';
  }
}

function removeReplayUi(s: CtrlState): void {
  s.ru?.rt.remove();
  s.ru = null;
}

function renderReplayBar(ctrl: RoboticsController, s: CtrlState): void {
  if (typeof document === 'undefined' || !wantsReplayUi(s) || !s.br || !s.ck) {
    removeReplayUi(s);
    return;
  }
  const br = s.br;
  const mount = (s.el as unknown as {uiRoot?: HTMLElement}).uiRoot ?? s.el.shadowRoot ?? s.el;
  if (s.ru && s.ru.br === br && s.ru.rt.parentNode === mount) {
    syncReplayBar(s);
    return;
  }
  removeReplayUi(s);
  const rt = mkEl(
    'div',
    `${DARK_PANEL}left:12px;right:12px;bottom:12px;z-index:21;max-width:680px;margin:0 auto;display:flex;flex-direction:column;gap:6px;`,
  );
  rt.setAttribute('part', 'robotics-replay-ui');
  const row = mkEl('div', 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;');
  const pb = mkBtn(
    'background:#0284c7;color:#f8fafc;border:0;border-radius:6px;padding:3px 10px;font:600 12px/1.2 inherit;cursor:pointer;min-width:62px;',
    'Play',
    () => (s.ck?.isPlaying ? ctrl.pauseRecording() : ctrl.playRecording()),
  );
  const tm = mkEl('span', 'font-variant-numeric:tabular-nums;color:#e2e8f0;font-size:11px;');
  const gp = mkEl('span', 'display:none;background:rgba(245,158,11,0.22);color:#fde68a;border:1px solid rgba(245,158,11,0.5);border-radius:999px;padding:1px 7px;font-size:11px;');
  const sb = mkBtn(SMALL_BTN, '1×', () => {
    const cur = s.ck?.speed ?? 1;
    ctrl.setPlaybackSpeed(SPEED_PRESETS.find((v) => v > cur + 1e-6) ?? SPEED_PRESETS[0]);
  });
  const lb = mkBtn(SMALL_BTN, 'Loop', () => ctrl.setPlaybackLoop(!(s.ck?.isLooping ?? false)));
  row.append(pb, tm, gp, mkEl('span', 'flex:1;'), sb, lb);
  rt.appendChild(row);

  const tb = mkEl('div', 'position:relative;height:14px;border-radius:7px;background:rgba(56,189,248,0.22);cursor:pointer;touch-action:none;user-select:none;overflow:visible;');
  tb.setAttribute('role', 'slider');
  tb.setAttribute('aria-label', 'Recording timeline');
  tb.setAttribute('aria-valuemin', '0');
  tb.setAttribute('aria-valuemax', String(br.durationNs));
  tb.tabIndex = 0;
  const clip = mkEl('div', 'position:absolute;inset:0;border-radius:7px;overflow:hidden;pointer-events:none;');
  const fb = mkEl('div', 'position:absolute;left:0;top:0;bottom:0;width:0%;background:#38bdf8;');
  clip.appendChild(fb);
  const dur = br.durationNs;
  if (dur > 0) {
    for (const g of bucketGaps(br.metadata.timelineGaps, dur)) {
      const lp = Math.max(0, Math.min(100, (g.startNs / dur) * 100));
      const wp = Math.min(100 - lp, Math.max(0.5, ((g.endNs - g.startNs) / dur) * 100));
      const cut = mkEl(
        'div',
        `position:absolute;left:${lp}%;width:${wp}%;top:0;bottom:0;background:repeating-linear-gradient(-45deg,${g.kind === 'all' ? 'rgba(15,23,42,0.92)' : 'rgba(56,189,248,0.25)'} 0 4px,rgba(245,158,11,0.55) 4px 8px);${g.kind === 'all' ? 'border-inline:1px solid #f59e0b;' : ''}`,
      );
      cut.setAttribute('data-gap-kind', g.kind);
      clip.appendChild(cut);
    }
  }
  tb.appendChild(clip);
  const th = mkEl('div', 'position:absolute;top:50%;left:0%;width:12px;height:18px;margin:-9px 0 0 -6px;border-radius:6px;background:#f8fafc;border:2px solid #0284c7;pointer-events:none;box-shadow:0 1px 4px rgba(0,0,0,0.45);');
  tb.appendChild(th);

  const scrub = (cx: number) => {
    const r = tb.getBoundingClientRect?.();
    if (r && r.width > 0 && dur > 0) {
      ctrl.seekRecording(Math.round(Math.max(0, Math.min(1, (cx - r.left) / r.width)) * dur));
    }
  };
  let drag = false;
  const endDrag = () => (drag = false);
  tb.addEventListener('pointerdown', (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    drag = true;
    ctrl.pauseRecording();
    try {
      tb.setPointerCapture?.(ev.pointerId);
    } catch {}
    scrub(ev.clientX);
  });
  tb.addEventListener('pointermove', (ev: PointerEvent) => {
    if (drag) scrub(ev.clientX);
  });
  tb.addEventListener('pointerup', endDrag);
  tb.addEventListener('pointercancel', endDrag);
  tb.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (dur <= 0 || !s.ck) return;
    const step = Math.max(10_000_000, Math.round(dur / 50));
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      ctrl.pauseRecording();
      ctrl.seekRecording(s.ck.currentTimeNs + (ev.key === 'ArrowRight' ? step : -step));
    } else if (ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      ctrl.pauseRecording();
      ctrl.seekRecording(ev.key === 'Home' ? 0 : dur);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      s.ck.isPlaying ? ctrl.pauseRecording() : ctrl.playRecording();
    }
  });
  rt.appendChild(tb);
  mount.appendChild(rt);
  s.ru = {rt, pb, tm, gp, tb, fb, th, sb, lb, br};
  syncReplayBar(s);
}

function buildReplayState(s: CtrlState): RobotReplayState | null {
  if (!s.br || !s.ck || !s.sp) return null;
  return {
    playing: s.ck.isPlaying,
    currentTimeNs: s.ck.currentTimeNs,
    durationNs: s.ck.durationNs,
    speed: s.ck.speed,
    looping: s.ck.isLooping,
    overallStatus: s.sp.overallStatus,
    activeGap: s.sp.activeGap,
    jointStatuses: [...s.sp.jointStatuses],
    robotBaseStatuses: [...s.sp.robotBaseStatuses],
    objectStatuses: [...s.sp.objectStatuses],
    metadata: s.br.metadata,
  };
}

function applySolved(ctrl: RoboticsController, s: CtrlState, viewer: any, solved: SolveResult, emit: boolean): void {
  if (!s.md) return;
  s.sv = solved;
  s.jv = [...solved.resolvedJoints];
  propagate(s, viewer, solved);
  viewer?.invalidateShadowMap?.();
  syncOverlays(s, viewer, false);
  requestRender(viewer);
  syncUi(ctrl, s);
  if (emit) {
    emitEvent(s, 'robotics-pose-change', {
      joints: ctrl.getJoints(),
      frames: s.md.metadata.frames.map((f, i) => ({id: f.id, robotId: f.robotId, worldSpace: solved.frameWorldTrs[i]})),
    });
  }
}

function applyPose(ctrl: RoboticsController, s: CtrlState, viewer: any, emit: boolean): void {
  if (!s.md) return;
  const solved = s.bp ? s.md.solveWithBases(s.jv, s.bp) : s.md.solve(s.jv);
  applySolved(ctrl, s, viewer, solved, emit);
}

function applySample(ctrl: RoboticsController, s: CtrlState, viewer: any, tNs: number, emit: boolean): RobotReplayState | null {
  if (!s.md || !s.br || !s.ck) return null;
  s.sp = s.br.sampleAt(tNs, s.md);
  s.bp = s.br.lastBasePoses();
  const objNodes = s.br.metadata.boundObjectNodeIndices;
  if (objNodes.length) {
    const map = s.op ?? (s.op = new Map());
    map.clear();
    for (let i = 0; i < objNodes.length; i++) map.set(objNodes[i], s.sp.objectLocalTrs[i]);
  } else {
    s.op = null;
  }
  applySolved(ctrl, s, viewer, s.sp.solve, emit);
  if (wantsReplayUi(s)) renderReplayBar(ctrl, s);
  else removeReplayUi(s);
  const st = buildReplayState(s);
  if (emit && st) emitEvent(s, 'robotics-replay-state', st);
  return st;
}

function clearRec(s: CtrlState): void {
  s.rg++;
  s.ab?.abort();
  s.ab = null;
  s.br = null;
  s.ck = null;
  s.sp = null;
  s.bp = null;
  s.op = null;
  removeReplayUi(s);
}

function bindRec(ctrl: RoboticsController, s: CtrlState, rec: RobotRecording): BoundRecordingMetadata {
  if (!s.md) throw new Error('robot GLB not loaded');
  s.rg++;
  s.ab?.abort();
  s.ab = null;
  const spd = s.ck?.speed ?? 1;
  const lp = s.ck?.isLooping ?? false;
  const br = BoundRecording.bind(rec, s.md);
  const ck = new ReplayClock(br.durationNs);
  ck.setSpeed(spd);
  ck.setLooping(lp);
  s.br = br;
  s.ck = ck;
  addSubtrees(s, (s.gf as any)?.nodes, br.metadata.boundObjectNodeIndices);
  const state = applySample(ctrl, s, s.el.viewer, 0, true);
  if (s.ui && (s.up === 'bottom-left' || s.up === 'bottom-right')) renderUi(ctrl, s);
  emitEvent(s, 'robotics-replay-ready', {metadata: br.metadata, state});
  return br.metadata;
}

function syncRecAttr(ctrl: RoboticsController, s: CtrlState): void {
  if (!s.md) return;
  const attr = s.el.getAttribute('robotics-recording')?.trim() || null;
  if (attr === s.ra) return;
  s.ra = attr;
  if (!attr) {
    const emb = detectEmbeddedRec(s.el, s.gf, s.el.viewer);
    if (emb) {
      try {
        bindRec(ctrl, s, RobotRecording.fromBytes(emb));
      } catch (e) {
        console.warn('[three-live/robotics]', e);
      }
    } else {
      clearRec(s);
      applyPose(ctrl, s, s.el.viewer, true);
    }
    return;
  }
  ctrl.loadRecording(attr).catch((e) => {
    if ((e as {name?: string})?.name !== 'AbortError') console.warn('[three-live/robotics]', e);
  });
}

function syncAttrs(ctrl: RoboticsController, s: CtrlState, viewer?: any, render = true): void {
  const hasUi = isAttrTruthy(s.el, 'robotics-ui');
  if (hasUi) {
    const opts = parseRoboticsUiOptions(s.el.getAttribute('robotics-ui'));
    s.up = opts.position;
    if (!s.ui) s.co = opts.collapsed;
  }
  s.sf = isAttrTruthy(s.el, 'robotics-frames');
  if (s.md) {
    syncOverlays(s, viewer ?? s.el.viewer, render);
    if (hasUi) renderUi(ctrl, s);
    else removeUi(s);
    if (wantsReplayUi(s)) renderReplayBar(ctrl, s);
    else removeReplayUi(s);
    syncRecAttr(ctrl, s);
  } else {
    removeUi(s);
    removeReplayUi(s);
  }
}

/** Per-element articulated robotics controller, joint-slider UI, and recording replay engine. */
function resetModelState(s: CtrlState): void {
  clearRec(s);
  s.ra = s.md = s.gf = s.sv = s.lk = null;
  s.jv = [];
  s.sn = [];
  s.se.clear();
}

export class RoboticsController {
  private readonly __c: CtrlState;

  constructor(host: RoboticsHostElement, defer = false) {
    const s: CtrlState = {
      el: host,
      md: null,
      gf: null,
      jv: [],
      sv: null,
      jm: new Map(),
      fm: new Map(),
      nm: new Map(),
      sn: [],
      se: new Map(),
      ui: null,
      um: null,
      sl: new Map(),
      vs: new Map(),
      co: false,
      up: 'top-right',
      sf: false,
      sa: false,
      fx: [],
      lk: null,
      ob: null,
      mc: (e: Event) => {
        const d = (e as CustomEvent)?.detail;
        const tgt = d?.nodeIndex ?? d?.meshName ?? d?.name;
        if (tgt != null) this.selectNode(tgt);
      },
      br: null,
      ck: null,
      sp: null,
      bp: null,
      op: null,
      ra: null,
      rg: 0,
      ab: null,
      ru: null,
    };
    this.__c = s;
    host.addEventListener?.('meshclick', s.mc);
    if (typeof MutationObserver !== 'undefined' && typeof Node !== 'undefined' && host instanceof Node) {
      s.ob = new MutationObserver(() => {
        if (!s.sa) syncAttrs(this, s);
      });
      s.ob.observe(host, {attributes: true, attributeFilter: OBSERVED_ATTRS});
    }
    if (!defer && host.viewer?.gltf) this.refresh(host.viewer);
    else syncAttrs(this, s);
  }

  public refresh(viewer: any): void {
    const s = this.__c;
    clearOverlays(s, viewer, false);
    resetModelState(s);
    s.jm.clear();
    s.fm.clear();
    s.nm.clear();

    const gltf = viewer?.gltf;
    if (!gltf || !hasRoboticsMetadata(gltf)) {
      removeUi(s);
      return;
    }
    const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (typeof n?.name === 'string' && n.name && !s.nm.has(n.name)) s.nm.set(n.name, i);
      const sid = n?.extras?.semanticId;
      if (typeof sid === 'string' && sid && !s.nm.has(sid)) s.nm.set(sid, i);
    }

    let parsed: RobotModel;
    try {
      parsed = RobotModel.fromGltf(gltf);
    } catch (e) {
      warn(e);
      removeUi(s);
      return;
    }

    s.md = parsed;
    s.gf = gltf;
    buildSubtree(s, nodes, parsed);
    const meta = parsed.metadata;
    meta.joints.forEach((j, i) => {
      if (!s.jm.has(j.id)) s.jm.set(j.id, i);
      s.jm.set(`${j.robotId}/${j.id}`, i);
    });
    meta.frames.forEach((f, i) => {
      if (!s.fm.has(f.id)) s.fm.set(f.id, i);
      s.fm.set(`${f.robotId}/${f.id}`, i);
    });

    s.jv = parsed.defaultJointValues();
    syncAttrs(this, s, viewer, false);
    applyPose(this, s, viewer, true);
    emitEvent(s, 'robotics-ready', {robots: meta.robots, joints: this.getJoints(), frames: this.getFrames()});

    if (!s.ra && !s.br) {
      const emb = detectEmbeddedRec(s.el, gltf, viewer);
      if (emb) {
        try {
          bindRec(this, s, RobotRecording.fromBytes(emb));
        } catch (e) {
          warn(e);
        }
      }
    }
  }

  public hasLoadedGltf(gltf: unknown): boolean {
    return this.__c.md !== null && this.__c.gf === gltf;
  }

  public clear(viewer?: any): void {
    const s = this.__c;
    clearOverlays(s, viewer ?? s.el.viewer, true);
    resetModelState(s);
    removeUi(s);
  }

  public dispose(): void {
    const s = this.__c;
    s.ob?.disconnect();
    s.ob = null;
    s.el.removeEventListener?.('meshclick', s.mc);
    this.clear();
  }

  public getJoints(): RobotJointState[] {
    const s = this.__c;
    if (!s.md) return [];
    const res = s.sv?.resolvedJoints ?? s.jv;
    const st = s.sp?.jointStatuses;
    return s.md.metadata.joints.map((j, i) => ({
      id: j.id,
      robotId: j.robotId,
      linkSemanticId: j.linkSemanticId,
      kind: j.kind,
      value: res[i] ?? j.defaultValue,
      defaultValue: j.defaultValue,
      ...(j.lower !== undefined ? {lower: j.lower} : {}),
      ...(j.upper !== undefined ? {upper: j.upper} : {}),
      ...(j.mimic !== undefined ? {mimic: j.mimic} : {}),
      ...(st ? {trackStatus: st[i]} : {}),
    }));
  }

  public setJoint(id: string, value: number): boolean {
    const s = this.__c;
    const idx = s.jm.get(id);
    if (!s.md || !Number.isFinite(value) || idx === undefined) return false;
    if (s.ck?.isPlaying) this.pauseRecording();
    s.sp = null;
    s.jv[idx] = value;
    applyPose(this, s, s.el.viewer, true);
    syncReplayBar(s);
    return true;
  }

  public setJoints(values: Record<string, number> | readonly number[]): boolean {
    const s = this.__c;
    if (!s.md) return false;
    let changed = false;
    if (Array.isArray(values)) {
      if (values.length !== s.jv.length || !values.every(Number.isFinite)) return false;
      s.jv = [...values];
      changed = true;
    } else {
      for (const [k, v] of Object.entries(values)) {
        const idx = s.jm.get(k);
        if (Number.isFinite(v) && idx !== undefined) {
          s.jv[idx] = v;
          changed = true;
        }
      }
    }
    if (changed) {
      if (s.ck?.isPlaying) this.pauseRecording();
      s.sp = null;
      applyPose(this, s, s.el.viewer, true);
      syncReplayBar(s);
    }
    return changed;
  }

  public resetPose(): void {
    const s = this.__c;
    if (!s.md) return;
    if (s.ck?.isPlaying) this.pauseRecording();
    s.sp = null;
    s.bp = null;
    s.op = null;
    s.jv = s.md.defaultJointValues();
    applyPose(this, s, s.el.viewer, true);
    syncReplayBar(s);
  }

  public getFrames(): RobotFrameState[] {
    return (this.__c.md?.metadata.frames ?? []).map((f: RobotFrameMeta) => ({
      id: f.id,
      robotId: f.robotId,
      linkSemanticId: f.linkSemanticId,
      nodeIndex: f.nodeIndex,
    }));
  }

  public getFramePose(frameId: string): RobotFramePoseResult | null {
    const s = this.__c;
    const idx = s.fm.get(frameId);
    if (!s.md || !s.sv || idx === undefined) return null;
    const m = s.md.metadata.frames[idx];
    const worldSpace = s.sv.frameWorldTrs[idx];
    return {
      id: m.id,
      robotId: m.robotId,
      linkSemanticId: m.linkSemanticId,
      worldSpace,
      robotSpace: s.md.worldPoseToRobotSpace(m.robotId, worldSpace, s.sv),
    };
  }

  public getLinkForNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    const s = this.__c;
    if (!s.md) return null;
    let ni = -1;
    if (typeof nodeIndexOrName === 'number' && Number.isInteger(nodeIndexOrName)) {
      ni = nodeIndexOrName;
    } else if (typeof nodeIndexOrName === 'string') {
      ni = s.nm.get(nodeIndexOrName) ?? -1;
      if (ni < 0 && Array.isArray(s.el.viewer?.meshes)) {
        const m = s.el.viewer.meshes.find((x: any) => x?.name === nodeIndexOrName);
        if (typeof m?.nodeIndex === 'number') ni = m.nodeIndex;
      }
    }
    if (ni < 0) return null;
    const link = s.md.resolveLinkForNode(ni);
    if (!link) return null;
    const joints = this.getJoints();
    return {
      link,
      joint: link.jointIndex !== null ? joints[link.jointIndex] ?? null : null,
      frames: this.getFrames().filter((f) => f.robotId === link.robotId && f.linkSemanticId === link.semanticId),
    };
  }

  public selectNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    const s = this.__c;
    const next = this.getLinkForNode(nodeIndexOrName);
    if (s.lk?.link.nodeIndex === next?.link.nodeIndex && s.lk?.joint?.id === next?.joint?.id) return next;
    s.lk = next;
    if (s.ui && !s.co) renderUi(this, s);
    return next;
  }

  public setFramesVisible(visible: boolean): void {
    const s = this.__c;
    s.sf = visible;
    if (s.el.setAttribute && s.el.removeAttribute) {
      s.sa = true;
      try {
        if (visible) s.el.setAttribute('robotics-frames', '');
        else s.el.removeAttribute('robotics-frames');
      } finally {
        s.sa = false;
      }
    }
    syncOverlays(s, s.el.viewer, true);
    if (s.ui) renderUi(this, s);
  }

  public async loadRecording(source: RobotRecordingSource): Promise<BoundRecordingMetadata> {
    const s = this.__c;
    if (!s.md) throw new Error('robot GLB not loaded');
    const gen = ++s.rg;
    s.ab?.abort();
    s.ab = null;

    let rec: RobotRecording;
    if (source instanceof RobotRecording) {
      rec = source;
    } else if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
      const u8 = source instanceof Uint8Array ? source : new Uint8Array(source);
      rec = RobotRecording.fromBytes(extractEmbeddedRecordingFromGlb(u8) ?? u8);
    } else if (typeof source === 'string') {
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      s.ab = ac;
      let bytes: Uint8Array;
      try {
        bytes = await fetchRecordingBytes(s.el, source, ac?.signal as AbortSignal);
      } finally {
        if (s.ab === ac) s.ab = null;
      }
      if (gen !== s.rg || !s.md) throw new Error('recording load superseded');
      rec = RobotRecording.fromBytes(extractEmbeddedRecordingFromGlb(bytes) ?? bytes);
    } else {
      throw new Error('unsupported recording source');
    }
    if (gen !== s.rg || !s.md) throw new Error('recording load superseded');
    return bindRec(this, s, rec);
  }

  public loadRecordingFromGlb(glbBytes: Uint8Array | ArrayBuffer): BoundRecordingMetadata | null {
    const s = this.__c;
    if (!s.md) throw new Error('robot GLB not loaded');
    const emb = extractEmbeddedRecordingFromGlb(glbBytes);
    if (!emb) return null;
    s.rg++;
    s.ab?.abort();
    s.ab = null;
    return bindRec(this, s, RobotRecording.fromBytes(emb));
  }

  public unloadRecording(): void {
    const s = this.__c;
    clearRec(s);
    if (s.md) applyPose(this, s, s.el.viewer, true);
  }

  public playRecording(): void {
    const s = this.__c;
    if (!s.ck || !s.br) return;
    const prevT = s.ck.currentTimeNs;
    s.ck.play();
    if (s.ck.currentTimeNs !== prevT) applySample(this, s, s.el.viewer, s.ck.currentTimeNs, true);
    else emitReplayState(s);
    requestRender(s.el.viewer);
  }

  public pauseRecording(): void {
    const s = this.__c;
    if (!s.ck?.isPlaying) return;
    s.ck.pause();
    emitReplayState(s);
  }

  public seekRecording(timeNs: number): RobotReplayState | null {
    const s = this.__c;
    return s.ck && s.br ? applySample(this, s, s.el.viewer, s.ck.seek(timeNs), true) : null;
  }

  public setPlaybackSpeed(speed: number): void {
    const s = this.__c;
    if (!s.ck) return;
    s.ck.setSpeed(speed);
    emitReplayState(s);
  }

  public setPlaybackLoop(loop: boolean): void {
    const s = this.__c;
    if (!s.ck) return;
    s.ck.setLooping(loop);
    emitReplayState(s);
  }

  public getReplayState(): RobotReplayState | null {
    return buildReplayState(this.__c);
  }

  public isReplayPlaying(): boolean {
    return Boolean(this.__c.br && this.__c.ck?.isPlaying && this.__c.ck.durationNs > 0);
  }

  public stepReplay(viewer: any, dtSec: number): void {
    const s = this.__c;
    if (!s.md || !s.br || !s.ck?.isPlaying || !Number.isFinite(dtSec) || dtSec <= 0) return;
    const prevT = s.ck.currentTimeNs;
    const wasP = s.ck.isPlaying;
    const nextT = s.ck.advance(Math.round(dtSec * 1e9));
    if (nextT !== prevT || s.ck.isPlaying !== wasP) {
      applySample(this, s, viewer ?? s.el.viewer, nextT, true);
    }
  }
}

const controllers = new WeakMap<object, RoboticsController>();
const viewerToHost = new WeakMap<object, RoboticsHostElement>();

function activeCtrl(el: RoboticsHostElement): RoboticsController | undefined {
  return el.__tlRoboticsInstalled ? controllers.get(el) : undefined;
}

function ctrlForViewer(viewer: any): RoboticsController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as RoboticsHostElement | undefined;
  if (host && typeof host === 'object') {
    const ctrl = controllers.get(host);
    if (ctrl) {
      viewerToHost.set(viewer, host);
      return ctrl;
    }
  }
  return null;
}

/** Optional `<three-live>` / `<xr-live>` articulated robotics plugin. */
export const roboticsPlugin: ThreeLivePlugin = {
  name: 'three-live-robotics',
  onRegister(): void {
    installSyntheticMeshHost();
    if (typeof document !== 'undefined') {
      document.querySelectorAll?.('three-live, xr-live').forEach((n) => roboticsPlugin.onElementConnected?.(n));
    }
  },
  onParseGLB(glbData: any): void {
    if (!glbData?.gltf || typeof glbData.gltf !== 'object') return;
    try {
      const slice = extractEmbeddedRecordingFromGltfBin(glbData.gltf, glbData.bin);
      if (slice) embeddedByGltf.set(glbData.gltf, slice);
    } catch (e) {
      warn(e);
    }
  },
  onElementConnected(host: unknown): void {
    const el = host as RoboticsHostElement | null;
    if (!el || typeof el !== 'object') return;
    let ctrl = controllers.get(el);
    if (el.__tlRoboticsInstalled && ctrl) {
      if (el.viewer) {
        viewerToHost.set(el.viewer, el);
        if (el.viewer.gltf && !ctrl.hasLoadedGltf(el.viewer.gltf)) ctrl.refresh(el.viewer);
      }
      return;
    }
    el.__tlRoboticsInstalled = true;
    if (!ctrl) controllers.set(el, (ctrl = new RoboticsController(el, true)));
    if (el.viewer) viewerToHost.set(el.viewer, el);
    const get = () => activeCtrl(el);
    Object.defineProperty(el, 'roboticsController', {configurable: true, get});
    Object.assign(el, {
      getRobotJoints: () => get()?.getJoints() ?? [],
      setRobotJoint: (id: string, v: number) => get()?.setJoint(id, v) ?? false,
      setRobotJoints: (v: Record<string, number> | readonly number[]) => get()?.setJoints(v) ?? false,
      resetRobotPose: () => get()?.resetPose(),
      getRobotFrames: () => get()?.getFrames() ?? [],
      getRobotFramePose: (id: string) => get()?.getFramePose(id) ?? null,
      getRobotLinkForNode: (n: number | string) => get()?.getLinkForNode(n) ?? null,
      loadRobotRecording: (src: RobotRecordingSource) =>
        get()?.loadRecording(src) ?? Promise.reject(new Error('robotics disconnected')),
      playRobotRecording: () => get()?.playRecording(),
      pauseRobotRecording: () => get()?.pauseRecording(),
      seekRobotRecording: (t: number) => get()?.seekRecording(t) ?? null,
      setRobotPlaybackSpeed: (spd: number) => get()?.setPlaybackSpeed(spd),
      setRobotPlaybackLoop: (lp: boolean) => get()?.setPlaybackLoop(lp),
      getRobotReplayState: () => get()?.getReplayState() ?? null,
    });
    if (el.viewer?.gltf && !ctrl.hasLoadedGltf(el.viewer.gltf)) ctrl.refresh(el.viewer);
  },
  onElementDisconnected(host: unknown): void {
    const el = host as RoboticsHostElement | null;
    if (!el || typeof el !== 'object') return;
    el.__tlRoboticsInstalled = false;
    const ctrl = controllers.get(el);
    if (ctrl) {
      controllers.delete(el);
      ctrl.dispose();
    }
  },
  onLoadModel(viewer: any): void {
    ctrlForViewer(viewer)?.refresh(viewer);
  },
  onClearScene(viewer: any): void {
    ctrlForViewer(viewer)?.clear(viewer);
  },
  onMeshSelect(viewer: any, hit: any): void {
    const tgt = hit?.nodeIndex ?? hit?.meshName ?? hit?.name;
    if (tgt != null) ctrlForViewer(viewer)?.selectNode(tgt);
  },
  onUpdate(viewer: any, dt: number): void {
    ctrlForViewer(viewer)?.stepReplay(viewer, dt);
  },
  needsContinuousFrame(viewer: any): boolean {
    return ctrlForViewer(viewer)?.isReplayPlaying() ?? false;
  },
};
