/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Exact all-or-nothing state-diff tracer for function callbacks
 * authored on `node.userData.interactivity` (`onSelect`, `onClick`, `toggle`,
 * `onActivate`, `onHoverIn`, `onHoverOut`).
 *
 * Traces deterministic cyclic or idempotent property mutations over live
 * Three.js scene objects before `compileInteractivityGraph()`, synthesizing
 * standard declarative actions (`toggleTransform`, `toggleVisibility`,
 * `cycleMaterialColor`, `cycleStates`, `interpolate`, `setProperty`,
 * `playAnimation`, `stopAnimation`, `toggleAnimation`) into ratified
 * `KHR_interactivity`. Non-deterministic (`Math.random`), topology-mutating
 * (`scene.add`/`remove`), geometry-mutating, or non-cyclic handlers are
 * rejected cleanly with `TL116` and leave zero partial graph behind.
 */

import {
  beginCallbackMixerTrace,
  endCallbackMixerTrace,
  getMixerActions,
  getRealNowMs,
  isInStep,
  markCallbackRandomUsed,
  resetCallbackRandomUsed,
  setInStep,
  takeCallbackMixerCalls,
  type TrackedMixerCall,
  wasCallbackRandomUsed,
} from './compiler-state';
import type {SharedRegistry} from './plugin';

export const MAX_TRACED_HANDLERS = 64;
export const MAX_TRACE_CYCLES = 6;
export const MAX_SETTLE_STEPS = 20;
export const MAX_DIFF_PROPS_PER_HANDLER = 32;
export const DEFAULT_TRACE_BUDGET_MS = 500;

const EPS = 1e-4;
const LERP_CLOSE_EPS = 1.5e-2;

export interface CallbackTraceDiagnostic {
  readonly code: 'TL116';
  readonly severity: 'warning';
  readonly message: string;
  readonly hint?: string;
  readonly symbol?: string;
  readonly nodeName?: string;
}

export interface CallbackTraceContext {
  // tslint:disable-next-line:no-any
  scene: any;
  // tslint:disable-next-line:no-any
  nodeObjects: readonly any[];
  // tslint:disable-next-line:no-any
  gltfNodes: any[];
  // tslint:disable-next-line:no-any
  materialObjects: ReadonlyArray<any | null>;
  // tslint:disable-next-line:no-any
  gltfMaterials: any[];
  // tslint:disable-next-line:no-any
  gltfAnimations?: readonly any[];
  recordDiagnostic: (diag: CallbackTraceDiagnostic) => void;
  budgetMs?: number;
}

interface NodeSnap {
  pos: [number, number, number];
  quat: [number, number, number, number];
  eulerOrder: string;
  scl: [number, number, number];
  vis: boolean;
  weights: number[];
}

interface MatSnap {
  color: [number, number, number];
  opacity: number;
  transparent: boolean;
  emissive: [number, number, number];
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
}

interface ActionSnap {
  // tslint:disable-next-line:no-any
  action: any;
  wasRunning: boolean;
  paused: boolean;
  time: number;
}

interface SceneSnap {
  nodes: NodeSnap[];
  mats: Array<MatSnap | null>;
  actions: ActionSnap[];
}

interface TopologySnap {
  nodeCount: number;
  // tslint:disable-next-line:no-any
  childrenByObj: Map<any, any[]>;
  // tslint:disable-next-line:no-any
  geoChecks: Array<{obj: any; geo: any; posVersion: number; posCount: number}>;
}

interface DiffProp {
  kind:
    | 'translation'
    | 'rotation'
    | 'scale'
    | 'visible'
    | 'weights'
    | 'baseColorFactor'
    | 'emissiveFactor'
    | 'roughnessFactor'
    | 'metallicFactor';
  index: number;
  pointer: string;
  values: unknown[];
  /** baseColorFactor only: a traced state had `material.transparent === true`. */
  blend?: boolean;
}

function fin(v: unknown, fb: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function normQuat(
  x: number,
  y: number,
  z: number,
  w: number,
): [number, number, number, number] {
  const len = Math.hypot(x, y, z, w);
  if (!Number.isFinite(len) || len < 1e-8) return [0, 0, 0, 1];
  return [x / len, y / len, z / len, w / len];
}

function roundNum(v: number): number {
  const r = Math.abs(v) < 1e-7 ? 0 : Number(v.toFixed(6));
  return Object.is(r, -0) ? 0 : r;
}

function roundArr(arr: readonly number[]): number[] {
  return arr.map(roundNum);
}

function snapshotInterState(
  inter: Record<string, unknown>,
): Array<[string, unknown]> {
  const saved: Array<[string, unknown]> = [];
  for (const k of Object.keys(inter)) {
    const v = inter[k];
    if (typeof v === 'function') continue;
    if (
      v === null ||
      typeof v === 'boolean' ||
      typeof v === 'number' ||
      typeof v === 'string'
    ) {
      saved.push([k, v]);
    } else if (Array.isArray(v) && v.every((x) => typeof x !== 'object' && typeof x !== 'function')) {
      saved.push([k, v.slice()]);
    }
  }
  return saved;
}

function restoreInterState(
  inter: Record<string, unknown>,
  saved: ReadonlyArray<[string, unknown]>,
  dropNewPrimitives = false,
): void {
  for (let i = 0; i < saved.length; i++) {
    const [k, v] = saved[i]!;
    try {
      inter[k] = Array.isArray(v) ? v.slice() : v;
    } catch {}
  }
  if (!dropNewPrimitives) return;
  const keep = new Set(saved.map(([k]) => k));
  for (const k of Object.keys(inter)) {
    const v = inter[k];
    if (!keep.has(k) && (v === null || typeof v !== 'object') && typeof v !== 'function') {
      try {
        delete inter[k];
      } catch {}
    }
  }
}

type UserDataSnap = Array<[Record<string, unknown>, Array<[string, unknown]>]>;

/**
 * Snapshots primitive `userData` state of the traced node and the scene so
 * handlers that keep counters there don't leak tracing side effects into the
 * live scene (INTERACT-4). Closure-captured state cannot be observed or
 * restored; the period confirmation pass guards against it instead.
 */
// tslint:disable-next-line:no-any
function snapshotUserData(...objs: any[]): UserDataSnap {
  const out: UserDataSnap = [];
  for (const o of objs) {
    const ud = o?.userData;
    if (ud && typeof ud === 'object' && !out.some(([u]) => u === ud)) {
      out.push([ud, snapshotInterState(ud)]);
    }
  }
  return out;
}

function restoreUserData(snap: UserDataSnap): void {
  for (const [ud, saved] of snap) restoreInterState(ud, saved, true);
}

// tslint:disable-next-line:no-any
function captureTopology(scene: any, nodeObjects: readonly any[]): TopologySnap {
  // tslint:disable-next-line:no-any
  const childrenByObj = new Map<any, any[]>();
  // tslint:disable-next-line:no-any
  const seen = new Set<any>();
  // tslint:disable-next-line:no-any
  const stack: any[] = [];
  if (scene && typeof scene === 'object') stack.push(scene);
  while (stack.length > 0 && seen.size < 65536) {
    const cur = stack.pop()!;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const kids = Array.isArray(cur.children) ? cur.children.slice() : [];
    childrenByObj.set(cur, kids);
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push(kids[i]);
    }
  }
  const geoChecks: TopologySnap['geoChecks'] = [];
  for (let i = 0; i < nodeObjects.length; i++) {
    const obj = nodeObjects[i];
    const geo = obj?.geometry;
    if (geo && typeof geo === 'object') {
      const posAttr = geo.attributes?.position;
      geoChecks.push({
        obj,
        geo,
        posVersion: Number(posAttr?.version ?? 0) || 0,
        posCount: Number(posAttr?.count ?? 0) || 0,
      });
    }
  }
  return {nodeCount: seen.size, childrenByObj, geoChecks};
}

// tslint:disable-next-line:no-any
function checkTopologyIntact(scene: any, topo: TopologySnap): string | null {
  // tslint:disable-next-line:no-any
  const seen = new Set<any>();
  // tslint:disable-next-line:no-any
  const stack: any[] = [];
  if (scene && typeof scene === 'object') stack.push(scene);
  while (stack.length > 0 && seen.size < 65536) {
    const cur = stack.pop()!;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const origKids = topo.childrenByObj.get(cur);
    if (!origKids) {
      return 'scene topology mutated (added node)';
    }
    const curKids = Array.isArray(cur.children) ? cur.children : [];
    if (curKids.length !== origKids.length) {
      return 'scene topology mutated (children changed)';
    }
    for (let i = 0; i < origKids.length; i++) {
      if (curKids[i] !== origKids[i]) {
        return 'scene topology mutated (reordered or replaced child)';
      }
      stack.push(curKids[i]);
    }
  }
  if (seen.size !== topo.nodeCount) {
    return 'scene topology mutated (node count changed)';
  }
  for (let i = 0; i < topo.geoChecks.length; i++) {
    const gc = topo.geoChecks[i]!;
    if (gc.obj?.geometry !== gc.geo) {
      return 'mesh geometry replaced';
    }
    const posAttr = gc.geo?.attributes?.position;
    if (
      (Number(posAttr?.version ?? 0) || 0) !== gc.posVersion ||
      (Number(posAttr?.count ?? 0) || 0) !== gc.posCount
    ) {
      return 'mesh vertex buffer mutated';
    }
  }
  return null;
}

function restoreTopology(topo: TopologySnap): void {
  for (const [obj, origKids] of topo.childrenByObj.entries()) {
    if (!Array.isArray(obj.children)) continue;
    let differs = obj.children.length !== origKids.length;
    if (!differs) {
      for (let i = 0; i < origKids.length; i++) {
        if (obj.children[i] !== origKids[i]) {
          differs = true;
          break;
        }
      }
    }
    if (differs) {
      for (const curChild of obj.children) {
        if (curChild && typeof curChild === 'object' && !origKids.includes(curChild)) {
          curChild.parent = null;
        }
      }
      obj.children.length = 0;
      for (const k of origKids) {
        obj.children.push(k);
        if (k && typeof k === 'object') k.parent = obj;
      }
    }
  }
}

function takeSnapshot(
  // tslint:disable-next-line:no-any
  nodeObjects: readonly any[],
  // tslint:disable-next-line:no-any
  materialObjects: ReadonlyArray<any | null>,
): SceneSnap {
  const nodes: NodeSnap[] = new Array(nodeObjects.length);
  for (let i = 0; i < nodeObjects.length; i++) {
    const o = nodeObjects[i];
    const p = o?.position;
    const q = o?.quaternion;
    const s = o?.scale;
    const rawW = Array.isArray(o?.morphTargetInfluences)
      ? o.morphTargetInfluences
      : [];
    const weights = new Array<number>(rawW.length);
    for (let w = 0; w < rawW.length; w++) weights[w] = fin(rawW[w], 0);
    nodes[i] = {
      pos: [fin(p?.x, 0), fin(p?.y, 0), fin(p?.z, 0)],
      quat: normQuat(fin(q?.x, 0), fin(q?.y, 0), fin(q?.z, 0), fin(q?.w, 1)),
      eulerOrder: typeof o?.rotation?.order === 'string' ? o.rotation.order : 'XYZ',
      scl: [fin(s?.x, 1), fin(s?.y, 1), fin(s?.z, 1)],
      vis: o?.visible !== false,
      weights,
    };
  }
  const mats: Array<MatSnap | null> = new Array(materialObjects.length);
  for (let m = 0; m < materialObjects.length; m++) {
    const mo = materialObjects[m];
    if (!mo || typeof mo !== 'object') {
      mats[m] = null;
      continue;
    }
    const c = mo.color;
    const e = mo.emissive;
    mats[m] = {
      color: [fin(c?.r, 1), fin(c?.g, 1), fin(c?.b, 1)],
      opacity: fin(mo.opacity, 1),
      transparent: Boolean(mo.transparent),
      emissive: [fin(e?.r, 0), fin(e?.g, 0), fin(e?.b, 0)],
      emissiveIntensity: fin(mo.emissiveIntensity, 1),
      roughness: fin(mo.roughness, 0.5),
      metalness: fin(mo.metalness, 0),
    };
  }
  const trackedActions = getMixerActions();
  const actions: ActionSnap[] = new Array(trackedActions.length);
  for (let a = 0; a < trackedActions.length; a++) {
    const act = trackedActions[a]!.action;
    actions[a] = {
      action: act,
      wasRunning: typeof act?.isRunning === 'function' && Boolean(act.isRunning()),
      paused: Boolean(act?.paused),
      time: fin(act?.time, 0),
    };
  }
  return {nodes, mats, actions};
}

function restoreSnapshot(
  snap: SceneSnap,
  // tslint:disable-next-line:no-any
  nodeObjects: readonly any[],
  // tslint:disable-next-line:no-any
  materialObjects: ReadonlyArray<any | null>,
): void {
  for (let i = 0; i < snap.nodes.length; i++) {
    const o = nodeObjects[i];
    const ns = snap.nodes[i]!;
    if (!o) continue;
    o.position?.set?.(ns.pos[0], ns.pos[1], ns.pos[2]);
    if (o.rotation && typeof o.rotation.order === 'string') {
      o.rotation.order = ns.eulerOrder;
    }
    o.quaternion?.set?.(ns.quat[0], ns.quat[1], ns.quat[2], ns.quat[3]);
    o.scale?.set?.(ns.scl[0], ns.scl[1], ns.scl[2]);
    o.visible = ns.vis;
    if (Array.isArray(o.morphTargetInfluences)) {
      o.morphTargetInfluences.length = ns.weights.length;
      for (let w = 0; w < ns.weights.length; w++) {
        o.morphTargetInfluences[w] = ns.weights[w];
      }
    }
  }
  for (let m = 0; m < snap.mats.length; m++) {
    const mo = materialObjects[m];
    const ms = snap.mats[m];
    if (!mo || !ms) continue;
    if (mo.color && typeof mo.color.setRGB === 'function') {
      mo.color.setRGB(ms.color[0], ms.color[1], ms.color[2]);
    }
    mo.opacity = ms.opacity;
    mo.transparent = ms.transparent;
    if (mo.emissive && typeof mo.emissive.setRGB === 'function') {
      mo.emissive.setRGB(ms.emissive[0], ms.emissive[1], ms.emissive[2]);
    }
    if ('emissiveIntensity' in mo) mo.emissiveIntensity = ms.emissiveIntensity;
    if ('roughness' in mo) mo.roughness = ms.roughness;
    if ('metalness' in mo) mo.metalness = ms.metalness;
  }
  for (let a = 0; a < snap.actions.length; a++) {
    const as = snap.actions[a]!;
    const act = as.action;
    if (!act || typeof act !== 'object') continue;
    try {
      const nowRunning =
        typeof act.isRunning === 'function' && Boolean(act.isRunning());
      if (nowRunning && !as.wasRunning && typeof act.stop === 'function') {
        act.stop();
      } else if (!nowRunning && as.wasRunning && typeof act.play === 'function') {
        act.play();
      }
      act.paused = as.paused;
      act.time = as.time;
    } catch {}
  }
}

function vec3Delta(a: readonly number[], b: readonly number[]): number {
  return Math.max(
    Math.abs(a[0]! - b[0]!),
    Math.abs(a[1]! - b[1]!),
    Math.abs(a[2]! - b[2]!),
  );
}

function quatDelta(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  const dot = Math.abs(
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3],
  );
  return Math.sqrt(Math.max(0, 2 * (1 - Math.min(1, dot))));
}

function emissiveRgbClamped(m: MatSnap): [number, number, number] {
  // Core glTF 2.0 `emissiveFactor` channels must lie in [0, 1].
  return [
    clamp01(m.emissive[0] * m.emissiveIntensity),
    clamp01(m.emissive[1] * m.emissiveIntensity),
    clamp01(m.emissive[2] * m.emissiveIntensity),
  ];
}

function snapMaxDelta(a: SceneSnap, b: SceneSnap): number {
  let maxD = 0;
  for (let i = 0; i < a.nodes.length; i++) {
    const na = a.nodes[i]!;
    const nb = b.nodes[i]!;
    if (na.vis !== nb.vis) return 1;
    maxD = Math.max(
      maxD,
      vec3Delta(na.pos, nb.pos),
      quatDelta(na.quat, nb.quat),
      vec3Delta(na.scl, nb.scl),
    );
    const wLen = Math.max(na.weights.length, nb.weights.length);
    for (let w = 0; w < wLen; w++) {
      maxD = Math.max(maxD, Math.abs((na.weights[w] ?? 0) - (nb.weights[w] ?? 0)));
    }
  }
  for (let m = 0; m < a.mats.length; m++) {
    const ma = a.mats[m];
    const mb = b.mats[m];
    if (!ma || !mb) continue;
    maxD = Math.max(
      maxD,
      vec3Delta(ma.color, mb.color),
      Math.abs(ma.opacity - mb.opacity),
      vec3Delta(emissiveRgbClamped(ma), emissiveRgbClamped(mb)),
      Math.abs(ma.roughness - mb.roughness),
      Math.abs(ma.metalness - mb.metalness),
    );
  }
  return maxD;
}

function collectDiffProps(states: readonly SceneSnap[]): DiffProp[] {
  const s0 = states[0]!;
  const diffs: DiffProp[] = [];
  const k = states.length;

  for (let i = 0; i < s0.nodes.length; i++) {
    const n0 = s0.nodes[i]!;
    if (states.some((st) => vec3Delta(n0.pos, st.nodes[i]!.pos) > EPS)) {
      diffs.push({
        kind: 'translation',
        index: i,
        pointer: `/nodes/${i}/translation`,
        values: states.map((st) => roundArr(st.nodes[i]!.pos)),
      });
    }
    if (states.some((st) => quatDelta(n0.quat, st.nodes[i]!.quat) > EPS)) {
      diffs.push({
        kind: 'rotation',
        index: i,
        pointer: `/nodes/${i}/rotation`,
        values: states.map((st) => roundArr(st.nodes[i]!.quat)),
      });
    }
    if (states.some((st) => vec3Delta(n0.scl, st.nodes[i]!.scl) > EPS)) {
      diffs.push({
        kind: 'scale',
        index: i,
        pointer: `/nodes/${i}/scale`,
        values: states.map((st) => roundArr(st.nodes[i]!.scl)),
      });
    }
    if (states.some((st) => n0.vis !== st.nodes[i]!.vis)) {
      diffs.push({
        kind: 'visible',
        index: i,
        pointer: `/nodes/${i}/extensions/KHR_node_visibility/visible`,
        values: states.map((st) => st.nodes[i]!.vis),
      });
    }
    const maxW = states.reduce((acc, st) => Math.max(acc, st.nodes[i]!.weights.length), 0);
    if (maxW > 0) {
      let wChanged = false;
      for (let si = 1; si < k && !wChanged; si++) {
        const ws = states[si]!.nodes[i]!.weights;
        for (let w = 0; w < maxW; w++) {
          if (Math.abs((n0.weights[w] ?? 0) - (ws[w] ?? 0)) > EPS) {
            wChanged = true;
            break;
          }
        }
      }
      if (wChanged) {
        diffs.push({
          kind: 'weights',
          index: i,
          pointer: `/nodes/${i}/weights`,
          values: states.map((st) => {
            const arr = new Array<number>(maxW);
            for (let w = 0; w < maxW; w++) arr[w] = roundNum(st.nodes[i]!.weights[w] ?? 0);
            return arr;
          }),
        });
      }
    }
  }

  for (let m = 0; m < s0.mats.length; m++) {
    const m0 = s0.mats[m];
    if (!m0) continue;
    // Three.js ignores opacity unless `transparent` is set: when no traced state
    // is transparent, hold the rest alpha so no fade / BLEND is synthesized
    // (INTERACT-6 / PARITY-6).
    const anyTransparent = states.some((st) => st.mats[m]?.transparent === true);
    const effOpacity = (ms: MatSnap): number => (anyTransparent ? ms.opacity : m0.opacity);
    const bcfChanged = states.some((st) => {
      const ms = st.mats[m]!;
      return (
        vec3Delta(m0.color, ms.color) > EPS ||
        Math.abs(m0.opacity - effOpacity(ms)) > EPS
      );
    });
    if (bcfChanged) {
      diffs.push({
        kind: 'baseColorFactor',
        index: m,
        pointer: `/materials/${m}/pbrMetallicRoughness/baseColorFactor`,
        blend: anyTransparent,
        values: states.map((st) => {
          const ms = st.mats[m]!;
          return roundArr([
            clamp01(ms.color[0]),
            clamp01(ms.color[1]),
            clamp01(ms.color[2]),
            clamp01(effOpacity(ms)),
          ]);
        }),
      });
    }
    const em0 = emissiveRgbClamped(m0);
    if (
      states.some((st) => {
        const ms = st.mats[m]!;
        return vec3Delta(em0, emissiveRgbClamped(ms)) > EPS;
      })
    ) {
      diffs.push({
        kind: 'emissiveFactor',
        index: m,
        pointer: `/materials/${m}/emissiveFactor`,
        values: states.map((st) => roundArr(emissiveRgbClamped(st.mats[m]!))),
      });
    }
    if (states.some((st) => Math.abs(m0.roughness - st.mats[m]!.roughness) > EPS)) {
      diffs.push({
        kind: 'roughnessFactor',
        index: m,
        pointer: `/materials/${m}/pbrMetallicRoughness/roughnessFactor`,
        values: states.map((st) => roundNum(clamp01(st.mats[m]!.roughness))),
      });
    }
    if (states.some((st) => Math.abs(m0.metalness - st.mats[m]!.metalness) > EPS)) {
      diffs.push({
        kind: 'metallicFactor',
        index: m,
        pointer: `/materials/${m}/pbrMetallicRoughness/metallicFactor`,
        values: states.map((st) => roundNum(clamp01(st.mats[m]!.metalness))),
      });
    }
  }
  return diffs;
}

function resolveAnimationRef(
  call: TrackedMixerCall,
  // tslint:disable-next-line:no-any
  gltfAnimations?: readonly any[],
): number | string {
  if (call.clipName && Array.isArray(gltfAnimations)) {
    const idx = gltfAnimations.findIndex((a) => a?.name === call.clipName);
    if (idx >= 0) return idx;
  }
  return call.clipName || 0;
}

function synthesizeMixerActions(
  callsPerClick: ReadonlyArray<readonly TrackedMixerCall[]>,
  // tslint:disable-next-line:no-any
  gltfAnimations?: readonly any[],
): {actions: Array<Record<string, unknown>>; error?: string} {
  const c1 = callsPerClick[0] ?? [];
  const c2 = callsPerClick[1] ?? [];
  const anyCalls = callsPerClick.some((c) => c.length > 0);
  if (!anyCalls) return {actions: []};
  if (c1.length === 0) {
    return {
      actions: [],
      error: 'inconsistent mixer calls across invocations (no call on first click)',
    };
  }
  // Reject multi-clip mutations on a single click or cycling across distinct clips.
  const distinctClips1 = new Set(c1.map((c) => c.clipName || c.clip));
  if (distinctClips1.size > 1) {
    return {
      actions: [],
      error: 'callback triggers multiple distinct AnimationClips per click',
    };
  }
  const last1 = c1[c1.length - 1]!;
  if (c2.length > 0) {
    const distinctClips2 = new Set(c2.map((c) => c.clipName || c.clip));
    if (distinctClips2.size > 1) {
      return {
        actions: [],
        error: 'callback triggers multiple distinct AnimationClips per click',
      };
    }
    const last2 = c2[c2.length - 1]!;
    if (
      last1.clip !== last2.clip &&
      last1.clipName !== last2.clipName
    ) {
      return {
        actions: [],
        error: 'callback cycles across multiple distinct AnimationClips',
      };
    }
    if (last1.op === 'play' && last2.op === 'stop') {
      return {
        actions: [
          {
            action: 'toggleAnimation',
            animation: resolveAnimationRef(last1, gltfAnimations),
            stopOnToggle: true,
          },
        ],
      };
    }
    if (last1.op === 'stop' && last2.op === 'play') {
      return {
        actions: [],
        error: 'callback stops before playing AnimationAction (cannot lower losslessly)',
      };
    }
  }
  if (last1.op === 'play') {
    return {
      actions: [
        {
          action: 'playAnimation',
          animation: resolveAnimationRef(last1, gltfAnimations),
        },
      ],
    };
  }
  return {actions: [{action: 'stopAnimation'}]};
}

function ensureNodeInteractivity(
  // tslint:disable-next-line:no-any
  gltfNode: any,
): Record<string, unknown> {
  if (!gltfNode.extras || typeof gltfNode.extras !== 'object') {
    gltfNode.extras = {};
  }
  if (
    !gltfNode.extras.interactivity ||
    typeof gltfNode.extras.interactivity !== 'object'
  ) {
    gltfNode.extras.interactivity = {};
  }
  return gltfNode.extras.interactivity as Record<string, unknown>;
}

function markAlphaBlendIfNeeded(
  diffs: readonly DiffProp[],
  // tslint:disable-next-line:no-any
  gltfMaterials: any[],
): void {
  for (const d of diffs) {
    if (d.kind !== 'baseColorFactor' || d.blend !== true) continue;
    const mat = gltfMaterials[d.index];
    if (!mat) continue;
    for (const v of d.values) {
      if (Array.isArray(v) && typeof v[3] === 'number' && v[3] < 0.999) {
        mat.alphaMode = 'BLEND';
        delete mat.alphaCutoff;
        if ('alpha_blend' in mat) mat.alpha_blend = true;
        if ('alpha_mask' in mat) mat.alpha_mask = false;
        break;
      }
    }
  }
}

/**
 * Traces `userData.interactivity` function callbacks across `nodeObjects`,
 * synthesizing exact declarative actions on `gltfNodes[i].extras.interactivity`
 * and emitting `TL116` on any untraceable handler.
 */
export const traceInteractivityCallbacks = Object.freeze(
  function traceInteractivityCallbacks(ctx: CallbackTraceContext): void {
    const {
      scene,
      nodeObjects,
      gltfNodes,
      materialObjects,
      gltfMaterials,
      gltfAnimations,
      recordDiagnostic,
    } = ctx;
    const budgetMs =
      typeof ctx.budgetMs === 'number' && Number.isFinite(ctx.budgetMs) && ctx.budgetMs > 0
        ? ctx.budgetMs
        : DEFAULT_TRACE_BUDGET_MS;

    // Quick scan: skip all snapshot/spy overhead when no node has function callbacks.
    let anyFnHandler = false;
    for (let i = 0; i < nodeObjects.length; i++) {
      const inter = nodeObjects[i]?.userData?.interactivity;
      if (!inter || typeof inter !== 'object' || Array.isArray(inter)) continue;
      if (
        typeof inter.onSelect === 'function' ||
        typeof inter.onClick === 'function' ||
        typeof inter.toggle === 'function' ||
        typeof inter.onActivate === 'function' ||
        typeof inter.onHoverIn === 'function' ||
        typeof inter.onHoverOut === 'function'
      ) {
        anyFnHandler = true;
        break;
      }
    }
    if (!anyFnHandler) return;

    const startMs = getRealNowMs();
    const prevInStep = isInStep();
    setInStep(true);
    beginCallbackMixerTrace();

    // Install Math.random spy when Math is writable/configurable (hardened VMs
    // already pre-wrap Math.random in compiler-bundle.ts before freezing built-ins).
    const origRandomDesc = Object.getOwnPropertyDescriptor(Math, 'random');
    const origRandom = Math.random;
    let patchedRandom = false;
    try {
      if (origRandomDesc && (origRandomDesc.writable || origRandomDesc.configurable)) {
        Object.defineProperty(Math, 'random', {
          value: () => {
            markCallbackRandomUsed();
            return origRandom.call(Math);
          },
          writable: true,
          configurable: true,
        });
        patchedRandom = true;
      }
    } catch {
      patchedRandom = false;
    }

    // Suppress host requestAnimationFrame during tracing when writable/configurable.
    const gObj = globalThis as Record<string, unknown>;
    const origRafDesc = Object.getOwnPropertyDescriptor(gObj, 'requestAnimationFrame');
    let patchedRaf = false;
    try {
      if (
        typeof gObj['requestAnimationFrame'] === 'function' &&
        origRafDesc &&
        (origRafDesc.writable || origRafDesc.configurable)
      ) {
        Object.defineProperty(gObj, 'requestAnimationFrame', {
          value: () => 0,
          writable: true,
          configurable: true,
        });
        patchedRaf = true;
      }
    } catch {
      patchedRaf = false;
    }

    let tracedCount = 0;
    let budgetExceeded = false;

    const emitReject = (
      nodeLabel: string,
      symbol: string,
      reason: string,
    ): void => {
      recordDiagnostic({
        code: 'TL116',
        severity: 'warning',
        symbol,
        nodeName: nodeLabel,
        message: `Could not trace userData.interactivity.${symbol} callback on '${nodeLabel}': ${reason}.`,
        hint: 'Use declarative userData.interactivity actions (toggleTransform, toggleVisibility, cycleMaterialColor, cycleStates, interpolate, setProperty, playAnimation) for cross-platform KHR_interactivity.',
      });
    };

    try {
      for (let nodeIdx = 0; nodeIdx < nodeObjects.length; nodeIdx++) {
        const nodeObj = nodeObjects[nodeIdx];
        const inter = nodeObj?.userData?.interactivity;
        if (!inter || typeof inter !== 'object' || Array.isArray(inter)) continue;
        const nodeLabel =
          (typeof nodeObj.name === 'string' && nodeObj.name.trim()) ||
          (typeof gltfNodes[nodeIdx]?.name === 'string' && gltfNodes[nodeIdx].name) ||
          `Node_${nodeIdx}`;

        // 1. Select/Click/Toggle/Activate function callback
        const selectKey =
          typeof inter.onSelect === 'function'
            ? 'onSelect'
            : typeof inter.onClick === 'function'
              ? 'onClick'
              : typeof inter.toggle === 'function'
                ? 'toggle'
                : typeof inter.onActivate === 'function'
                  ? 'onActivate'
                  : null;
        const hasDeclarativeSelect =
          inter.onSelect != null && typeof inter.onSelect !== 'function';

        if (selectKey && !hasDeclarativeSelect) {
          if (tracedCount >= MAX_TRACED_HANDLERS) {
            emitReject(
              nodeLabel,
              selectKey,
              `exceeded maxTracedHandlers (${MAX_TRACED_HANDLERS})`,
            );
            continue;
          }
          if (getRealNowMs() - startMs > budgetMs) {
            if (!budgetExceeded) {
              budgetExceeded = true;
              emitReject(
                nodeLabel,
                selectKey,
                `callback tracing budget (${budgetMs}ms) exceeded`,
              );
            }
            break;
          }
          tracedCount++;

          const fn = inter[selectKey] as (n: unknown) => unknown;
          const updateFn =
            typeof inter.update === 'function'
              ? (inter.update as (dt: number, t: number) => unknown)
              : null;
          const topo0 = captureTopology(scene, nodeObjects);
          const s0 = takeSnapshot(nodeObjects, materialObjects);
          const savedInter = snapshotInterState(inter as Record<string, unknown>);
          const states: SceneSnap[] = [s0];
          const mixerCallsPerClick: TrackedMixerCall[][] = [];
          let rejectReason: string | null = null;
          let period = 0;
          let derivedDuration = 0;
          let usedLerpSettle = false;

          const savedUserData = snapshotUserData(nodeObj, scene);

          /**
           * Invokes the handler once (plus `inter.update()` lerp settling) and
           * returns the resulting snapshot, or `null` with `rejectReason` set.
           */
          const invokeOnce = (
            prevState: SceneSnap,
          ): {snap: SceneSnap; calls: TrackedMixerCall[]} | null => {
            if (getRealNowMs() - startMs > budgetMs) {
              rejectReason = `callback tracing budget (${budgetMs}ms) exceeded`;
              budgetExceeded = true;
              return null;
            }
            resetCallbackRandomUsed();
            takeCallbackMixerCalls();
            try {
              fn.call(inter, nodeObj);
            } catch (err) {
              rejectReason = `handler threw ${String((err as Error)?.message ?? err)}`;
              return null;
            }
            if (wasCallbackRandomUsed()) {
              rejectReason = 'handler called Math.random() (non-deterministic)';
              return null;
            }
            const topoErr = checkTopologyIntact(scene, topo0);
            if (topoErr) {
              rejectReason = topoErr;
              return null;
            }
            const mCalls = takeCallbackMixerCalls();

            let sCur = takeSnapshot(nodeObjects, materialObjects);
            if (updateFn && snapMaxDelta(prevState, sCur) <= EPS) {
              let settlePrev = sCur;
              let firstStepDelta = 0;
              let lastStepDelta = 0;
              let settledAt = 0;
              for (let st = 1; st <= MAX_SETTLE_STEPS; st++) {
                try {
                  updateFn.call(inter, 0.1, st * 0.1);
                } catch (err) {
                  rejectReason = `inter.update() threw ${String((err as Error)?.message ?? err)}`;
                  return null;
                }
                if (wasCallbackRandomUsed()) {
                  rejectReason = 'inter.update() called Math.random()';
                  return null;
                }
                const tErr = checkTopologyIntact(scene, topo0);
                if (tErr) {
                  rejectReason = tErr;
                  return null;
                }
                const nextSnap = takeSnapshot(nodeObjects, materialObjects);
                const stepDelta = snapMaxDelta(settlePrev, nextSnap);
                if (st === 1) firstStepDelta = stepDelta;
                lastStepDelta = stepDelta;
                settlePrev = nextSnap;
                if (st >= 2 && stepDelta < EPS) {
                  settledAt = st;
                  break;
                }
              }
              if (firstStepDelta > EPS) {
                const converged =
                  settledAt > 0 ||
                  (lastStepDelta < 1e-2 && lastStepDelta < firstStepDelta * 0.15);
                if (!converged) {
                  rejectReason =
                    'inter.update() did not converge within 20 settle steps (continuous animation)';
                  return null;
                }
                sCur = settlePrev;
                usedLerpSettle = true;
                const stepsUsed = settledAt > 0 ? settledAt : MAX_SETTLE_STEPS;
                derivedDuration = Math.max(
                  0.15,
                  Math.min(1.5, Number((stepsUsed * 0.1).toFixed(2))),
                );
              }
            }
            return {snap: sCur, calls: mCalls};
          };
          const mixerSig = (calls: readonly TrackedMixerCall[] | undefined): string =>
            (calls ?? []).map((c) => `${c.op}:${c.clipName}`).join('|');

          let lastSnap = s0;
          try {
            for (let step = 1; step <= MAX_TRACE_CYCLES; step++) {
              const prevState = states[states.length - 1]!;
              const res = invokeOnce(prevState);
              if (!res) break;
              const mCalls = res.calls;
              const sCur = res.snap;
              lastSnap = sCur;
              mixerCallsPerClick.push(mCalls);

              const closeEps = usedLerpSettle ? LERP_CLOSE_EPS : EPS;
              const deltaToZero = snapMaxDelta(s0, sCur);
              const deltaToPrev = snapMaxDelta(prevState, sCur);

              if (step === 1 && deltaToZero <= EPS) {
                if (mCalls.length > 0) {
                  states.push(sCur);
                  continue;
                }
                rejectReason = 'handler produced no observable node/material state change';
                break;
              }
              if (step >= 2 && deltaToZero <= closeEps) {
                period = step;
                break;
              }
              if (step >= 2 && deltaToPrev <= closeEps && snapMaxDelta(s0, states[1]!) > EPS) {
                period = 1;
                break;
              }
              states.push(sCur);
            }

            if (!rejectReason && period === 0) {
              const hasMixerOnly =
                mixerCallsPerClick[0] &&
                mixerCallsPerClick[0].length > 0 &&
                states.every((st) => snapMaxDelta(s0, st) <= EPS);
              if (hasMixerOnly) {
                period = 2;
              } else {
                rejectReason = `state did not close a cycle or converge within ${MAX_TRACE_CYCLES} invocations`;
              }
            }

            // INTERACT-4: confirm the detected period with a second full cycle
            // (two extra calls for idempotent handlers). Hidden closure/userData
            // state can make the first return to s0 coincidental (e.g. 0,1,0,2).
            // Running exactly 2*period calls also leaves periodic hidden closure
            // state back at phase 0 after a successful trace.
            if (!rejectReason && period > 0) {
              const reps = period === 1 ? 2 : period;
              let prevSnap = lastSnap;
              for (let k = 1; k <= reps; k++) {
                const res = invokeOnce(prevSnap);
                if (!res) break;
                const expected = period === 1 ? states[1]! : states[k % period]!;
                const expectedCalls =
                  period === 1 ? mixerCallsPerClick[1] : mixerCallsPerClick[k - 1];
                const closeEps = usedLerpSettle ? LERP_CLOSE_EPS : EPS;
                if (
                  snapMaxDelta(expected, res.snap) > closeEps ||
                  mixerSig(res.calls) !== mixerSig(expectedCalls)
                ) {
                  rejectReason =
                    'handler state sequence is not periodic (hidden closure or userData state)';
                  break;
                }
                prevSnap = res.snap;
              }
            }

            if (!rejectReason) {
              const cycleStates =
                period === 1 ? [s0, states[1]!] : states.slice(0, period);
              const diffs = collectDiffProps(cycleStates);
              const mixerRes = synthesizeMixerActions(
                mixerCallsPerClick,
                gltfAnimations,
              );
              if (mixerRes.error) {
                rejectReason = mixerRes.error;
              } else if (diffs.length > MAX_DIFF_PROPS_PER_HANDLER) {
                rejectReason = `mutated ${diffs.length} properties (exceeds maxDiffPropsPerHandler=${MAX_DIFF_PROPS_PER_HANDLER})`;
              } else if (diffs.length === 0 && mixerRes.actions.length === 0) {
                rejectReason = 'handler produced no observable state diff';
              } else {
                markAlphaBlendIfNeeded(diffs, gltfMaterials);
                const synthesized: Array<Record<string, unknown>> = [];
                // INTERACT-5: handlers that mutate instantly must stay instant;
                // only `inter.update()` lerp-settling justifies a tween.
                const dur = usedLerpSettle ? derivedDuration : 0;

                if (period === 1) {
                  for (const d of diffs) {
                    if (d.kind === 'visible' || dur <= 0) {
                      synthesized.push({
                        action: 'setProperty',
                        pointer: d.pointer,
                        value: d.values[1],
                      });
                    } else {
                      synthesized.push({
                        action: 'interpolate',
                        pointer: d.pointer,
                        to: d.values[1],
                        duration: dur,
                      });
                    }
                  }
                } else if (
                  diffs.length === 1 &&
                  diffs[0]!.kind === 'baseColorFactor'
                ) {
                  synthesized.push({
                    action: 'cycleMaterialColor',
                    materialIndex: diffs[0]!.index,
                    colors: diffs[0]!.values,
                    duration: dur,
                  });
                } else if (period === 2) {
                  const restDiffs: DiffProp[] = [];
                  for (const d of diffs) {
                    if (
                      d.kind === 'translation' ||
                      d.kind === 'rotation' ||
                      d.kind === 'scale'
                    ) {
                      synthesized.push({
                        action: 'toggleTransform',
                        targetNode: d.index,
                        property: d.kind,
                        from: d.values[0],
                        to: d.values[1],
                        duration: dur,
                      });
                    } else if (d.kind === 'visible') {
                      synthesized.push({
                        action: 'toggleVisibility',
                        targetNode: d.index,
                      });
                    } else {
                      restDiffs.push(d);
                    }
                  }
                  if (restDiffs.length > 0) {
                    synthesized.push({
                      action: 'cycleStates',
                      duration: dur,
                      states: [0, 1].map((si) =>
                        restDiffs.map((d) => ({
                          pointer: d.pointer,
                          value: d.values[si],
                          interpolate: d.kind !== 'visible',
                        })),
                      ),
                    });
                  }
                } else {
                  const stateEntries: Array<Array<Record<string, unknown>>> = [];
                  for (let si = 0; si < period; si++) {
                    stateEntries.push(
                      diffs.map((d) => ({
                        pointer: d.pointer,
                        value: d.values[si],
                        interpolate: d.kind !== 'visible',
                      })),
                    );
                  }
                  synthesized.push({
                    action: 'cycleStates',
                    duration: dur,
                    states: stateEntries,
                  });
                }

                synthesized.push(...mixerRes.actions);
                if (synthesized.length > 0) {
                  const targetInter = ensureNodeInteractivity(gltfNodes[nodeIdx]);
                  targetInter.onSelect = synthesized;
                }
              }
            }
          } finally {
            restoreTopology(topo0);
            restoreSnapshot(s0, nodeObjects, materialObjects);
            restoreInterState(inter as Record<string, unknown>, savedInter);
            restoreUserData(savedUserData);
          }

          if (rejectReason) {
            emitReject(nodeLabel, selectKey, rejectReason);
          }
        }

        // 2. Hover function pair (`onHoverIn` / `onHoverOut`)
        const hasFnHoverIn = typeof inter.onHoverIn === 'function';
        const hasFnHoverOut = typeof inter.onHoverOut === 'function';
        if (hasFnHoverIn || hasFnHoverOut) {
          if (tracedCount >= MAX_TRACED_HANDLERS) {
            emitReject(
              nodeLabel,
              hasFnHoverIn ? 'onHoverIn' : 'onHoverOut',
              `exceeded maxTracedHandlers (${MAX_TRACED_HANDLERS})`,
            );
            continue;
          }
          if (getRealNowMs() - startMs > budgetMs) {
            if (!budgetExceeded) {
              budgetExceeded = true;
              emitReject(
                nodeLabel,
                'onHoverIn',
                `callback tracing budget (${budgetMs}ms) exceeded`,
              );
            }
            break;
          }
          tracedCount++;

          const topo0 = captureTopology(scene, nodeObjects);
          const s0 = takeSnapshot(nodeObjects, materialObjects);
          const savedInter = snapshotInterState(inter as Record<string, unknown>);
          const savedHoverUserData = snapshotUserData(nodeObj, scene);
          let rejectReason: string | null = null;
          let hoverInDiffs: DiffProp[] = [];
          let hoverOutDiffs: DiffProp[] = [];
          let hoverInMixer: TrackedMixerCall[] = [];
          let hoverOutMixer: TrackedMixerCall[] = [];

          const runHoverFn = (
            label: 'onHoverIn' | 'onHoverOut',
            cb: (n: unknown) => unknown,
          ): TrackedMixerCall[] | null => {
            resetCallbackRandomUsed();
            takeCallbackMixerCalls();
            try {
              cb.call(inter, nodeObj);
            } catch (err) {
              rejectReason = `${label} threw ${String((err as Error)?.message ?? err)}`;
              return null;
            }
            if (wasCallbackRandomUsed()) {
              rejectReason = `${label} called Math.random() (non-deterministic)`;
              return null;
            }
            const tErr = checkTopologyIntact(scene, topo0);
            if (tErr) {
              rejectReason = tErr;
              return null;
            }
            return takeCallbackMixerCalls();
          };

          try {
            let s1 = s0;
            if (hasFnHoverIn) {
              const calls = runHoverFn('onHoverIn', inter.onHoverIn as (n: unknown) => unknown);
              if (!rejectReason && calls) {
                hoverInMixer = calls;
                s1 = takeSnapshot(nodeObjects, materialObjects);
                hoverInDiffs = collectDiffProps([s0, s1]);
                if (hoverInDiffs.length > MAX_DIFF_PROPS_PER_HANDLER) {
                  rejectReason = `onHoverIn mutated ${hoverInDiffs.length} properties`;
                }
              }
            }

            let s2 = s1;
            if (!rejectReason && hasFnHoverOut) {
              const calls = runHoverFn('onHoverOut', inter.onHoverOut as (n: unknown) => unknown);
              if (!rejectReason && calls) {
                hoverOutMixer = calls;
                s2 = takeSnapshot(nodeObjects, materialObjects);
                hoverOutDiffs = collectDiffProps([s1, s2]);
                if (hoverOutDiffs.length > MAX_DIFF_PROPS_PER_HANDLER) {
                  rejectReason = `onHoverOut mutated ${hoverOutDiffs.length} properties`;
                }
              }
            }

            // Determinism / idempotence verification: re-run a 2nd hover cycle
            // and verify it reaches the exact same hovered/unhovered states.
            if (!rejectReason && hasFnHoverIn) {
              runHoverFn('onHoverIn', inter.onHoverIn as (n: unknown) => unknown);
              if (!rejectReason) {
                const s1Repeat = takeSnapshot(nodeObjects, materialObjects);
                if (snapMaxDelta(s1, s1Repeat) > EPS) {
                  rejectReason = 'onHoverIn is not idempotent/deterministic across hover cycles';
                }
              }
            }
            if (!rejectReason && hasFnHoverOut) {
              runHoverFn('onHoverOut', inter.onHoverOut as (n: unknown) => unknown);
              if (!rejectReason) {
                const s2Repeat = takeSnapshot(nodeObjects, materialObjects);
                if (snapMaxDelta(s2, s2Repeat) > EPS) {
                  rejectReason = 'onHoverOut is not idempotent/deterministic across hover cycles';
                }
              }
            }

            if (!rejectReason) {
              const inMixRes = hoverInMixer.length > 0
                ? synthesizeMixerActions([hoverInMixer], gltfAnimations)
                : {actions: []};
              const outMixRes = hoverOutMixer.length > 0
                ? synthesizeMixerActions([hoverOutMixer], gltfAnimations)
                : {actions: []};
              if (inMixRes.error) {
                rejectReason = inMixRes.error;
              } else if (outMixRes.error) {
                rejectReason = outMixRes.error;
              } else if (
                hoverInDiffs.length === 0 &&
                hoverOutDiffs.length === 0 &&
                inMixRes.actions.length === 0 &&
                outMixRes.actions.length === 0
              ) {
                rejectReason = 'hover handlers produced no observable state diff';
              } else {
                markAlphaBlendIfNeeded(hoverInDiffs, gltfMaterials);
                markAlphaBlendIfNeeded(hoverOutDiffs, gltfMaterials);
                const targetInter = ensureNodeInteractivity(gltfNodes[nodeIdx]);
                // INTERACT-5: hover handlers mutate instantly in Three.js; emit
                // instant `pointer/set` actions rather than synthetic tweens.
                const toActions = (diffs: DiffProp[]) =>
                  diffs.map((d) => ({action: 'setProperty', pointer: d.pointer, value: d.values[1]}));
                const inActs = [...toActions(hoverInDiffs), ...inMixRes.actions];
                const outActs = [...toActions(hoverOutDiffs), ...outMixRes.actions];
                if (hasFnHoverIn && inActs.length > 0) {
                  targetInter.onHoverIn = inActs;
                }
                if (hasFnHoverOut && outActs.length > 0) {
                  targetInter.onHoverOut = outActs;
                }
              }
            }
          } finally {
            restoreTopology(topo0);
            restoreSnapshot(s0, nodeObjects, materialObjects);
            restoreInterState(inter as Record<string, unknown>, savedInter);
            restoreUserData(savedHoverUserData);
          }

          if (rejectReason) {
            emitReject(nodeLabel, hasFnHoverIn ? 'onHoverIn' : 'onHoverOut', rejectReason);
          }
        }
      }
    } finally {
      if (patchedRandom && origRandomDesc) {
        try {
          Object.defineProperty(Math, 'random', origRandomDesc);
        } catch {}
      }
      if (patchedRaf && origRafDesc) {
        try {
          Object.defineProperty(gObj, 'requestAnimationFrame', origRafDesc);
        } catch {}
      }
      endCallbackMixerTrace();
      setInStep(prevInStep);
    }
  },
);

export function installCallbackTracer(registry: SharedRegistry): void {
  if (!registry.traceInteractivityCallbacks) {
    registry.traceInteractivityCallbacks = traceInteractivityCallbacks;
  }
}
