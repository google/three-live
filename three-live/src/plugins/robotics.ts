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
 * (`robotics-ui`), RGB XYZ named-frame triads (`robotics-frames`), link-level selection, and
 * programmatic joint & frame-pose APIs matching Android (`:robotics:android`) and iOS (`ThreeLiveRobotics`).
 */

import {type ThreeLivePlugin} from '../plugin';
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
  /** Pose in glTF scene space (`Y-up`). */
  readonly worldSpace: WorldTrs;
  /** Pose in the robot's native base-root frame (e.g. ROS REP-103 `Z-up`). */
  readonly robotSpace: WorldTrs;
}

export interface RobotLinkSelection {
  readonly link: RobotLinkMeta;
  readonly joint: RobotJointState | null;
  readonly frames: RobotFrameState[];
}

export type RoboticsUiPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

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
  __tlRoboticsInstalled?: boolean;
}

const OBSERVED_ATTRS = ['robotics-ui', 'robotics-frames'];

export function parseRoboticsUiOptions(raw: string | null | undefined): {
  position: RoboticsUiPosition;
  collapsed: boolean;
} {
  const tokens = String(raw ?? '').trim().toLowerCase().split(/[\s,]+/);
  const position =
    (tokens.find((t) =>
      ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(t),
    ) as RoboticsUiPosition | undefined) ?? 'top-right';
  return {position, collapsed: tokens.includes('collapsed')};
}

function isAttrTruthy(el: HTMLElement, name: string): boolean {
  if (!el.hasAttribute(name)) return false;
  const v = (el.getAttribute(name) ?? '').trim().toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'off';
}

function formatJointValue(kind: JointKind, value: number): string {
  if (kind === 'prismatic') {
    return `${(value * 1000).toFixed(1)} mm`;
  }
  return `${((value * 180) / Math.PI).toFixed(1)}°`;
}

// ---------------------------------------------------------------------------
// Lightweight unlit dynamic axis triad mesh builder (zero Three.js bundle cost)
// ---------------------------------------------------------------------------

interface AxisGeometry {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
}

function buildFrameAxisGeometry(
  frames: readonly WorldTrs[],
  axisIdx: 0 | 1 | 2,
  axisLen: number,
  halfWidth: number,
): AxisGeometry {
  const n = frames.length;
  // One thin 3D box (8 verts? 24 verts with clean normals, 36 indices) per frame per axis.
  const positions = new Float32Array(n * 24 * 3);
  const normals = new Float32Array(n * 24 * 3);
  const indices = n * 24 < 65_535 ? new Uint16Array(n * 36) : new Uint32Array(n * 36);

  const localMin: Vec3 = [-halfWidth, -halfWidth, -halfWidth];
  const localMax: Vec3 = [halfWidth, halfWidth, halfWidth];
  localMin[axisIdx] = 0;
  localMax[axisIdx] = axisLen;

  const [x0, y0, z0] = localMin;
  const [x1, y1, z1] = localMax;
  const boxFaces: Array<{n: Vec3; v: [Vec3, Vec3, Vec3, Vec3]}> = [
    {n: [0, 0, 1], v: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]},
    {n: [0, 0, -1], v: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]},
    {n: [1, 0, 0], v: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]},
    {n: [-1, 0, 0], v: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]]},
    {n: [0, 1, 0], v: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]]},
    {n: [0, -1, 0], v: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]},
  ];

  let vCursor = 0;
  let iCursor = 0;
  for (let fi = 0; fi < n; fi++) {
    const f = frames[fi];
    const ft = f.translation;
    const fq = f.rotation;
    for (let k = 0; k < 6; k++) {
      const face = boxFaces[k];
      const base = vCursor;
      const rn = quatRotate(fq, face.n);
      for (let c = 0; c < 4; c++) {
        const rp = quatRotate(fq, face.v[c]);
        const vo = vCursor * 3;
        positions[vo] = ft[0] + rp[0];
        positions[vo + 1] = ft[1] + rp[1];
        positions[vo + 2] = ft[2] + rp[2];
        normals[vo] = rn[0];
        normals[vo + 1] = rn[1];
        normals[vo + 2] = rn[2];
        vCursor++;
      }
      indices[iCursor++] = base;
      indices[iCursor++] = base + 1;
      indices[iCursor++] = base + 2;
      indices[iCursor++] = base;
      indices[iCursor++] = base + 2;
      indices[iCursor++] = base + 3;
    }
  }
  return {positions, normals, indices};
}

function makePluginAxisMesh(name: string, geo: AxisGeometry, color: [number, number, number, number]): any {
  return {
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
        positions: geo.positions,
        normals: geo.normals,
        indices: geo.indices,
        indexCount: geo.indices.length,
        indexType: geo.indices instanceof Uint32Array ? 5125 : 5123,
        baseColor: color,
        metallic: 0,
        roughness: 1,
        emissiveFactor: [color[0], color[1], color[2]],
        doubleSided: true,
        unlit: true,
        alwaysOnTop: false,
        _threeDirty: true,
      },
    ],
  };
}

function updatePluginAxisMesh(mesh: any, geo: AxisGeometry): void {
  const prim = mesh?.primitives?.[0];
  if (!prim) return;
  prim.positions = geo.positions;
  prim.normals = geo.normals;
  prim.indices = geo.indices;
  prim.indexCount = geo.indices.length;
  prim.indexType = geo.indices instanceof Uint32Array ? 5125 : 5123;
  prim._threeDirty = true;
  delete prim._boundingSphere;
}

function requestViewerRender(viewer: any): void {
  if (!viewer) return;
  if (typeof viewer.requestRender === 'function') {
    viewer.requestRender();
  } else if (typeof viewer.render === 'function') {
    viewer.render();
  }
}

function composeTrsMat4(t: readonly number[], q: readonly number[], s: readonly number[], out: Float64Array): void {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = s[0], sy = s[1], sz = s[2];
  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;
  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;
  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
}

function mulMat4(a: ArrayLike<number>, b: ArrayLike<number>, out: Float64Array): void {
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c], b1 = b[c + 1], b2 = b[c + 2], b3 = b[c + 3];
    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function extractNodeLocalMat4(node: any): {localMat: Float64Array; scale: [number, number, number]} {
  const localMat = new Float64Array(16);
  if (Array.isArray(node?.matrix) && node.matrix.length === 16) {
    for (let i = 0; i < 16; i++) localMat[i] = Number(node.matrix[i]) || 0;
    const sx = Math.hypot(localMat[0], localMat[1], localMat[2]) || 1;
    const sy = Math.hypot(localMat[4], localMat[5], localMat[6]) || 1;
    const sz = Math.hypot(localMat[8], localMat[9], localMat[10]) || 1;
    return {localMat, scale: [sx, sy, sz]};
  }
  const t = Array.isArray(node?.translation) && node.translation.length >= 3 ? node.translation : [0, 0, 0];
  const q = Array.isArray(node?.rotation) && node.rotation.length >= 4 ? node.rotation : [0, 0, 0, 1];
  const s: [number, number, number] =
    Array.isArray(node?.scale) && node.scale.length >= 3
      ? [Number(node.scale[0]), Number(node.scale[1]), Number(node.scale[2])]
      : [1, 1, 1];
  composeTrsMat4(t, q, s, localMat);
  return {localMat, scale: s};
}

interface SubtreeNodeEntry {
  nodeIndex: number;
  parentIndex: number;
  bindLocalMat: Float64Array;
  bindScale: [number, number, number];
  worldMat: Float64Array;
  localScratch: Float64Array;
}

/**
 * Per-element articulated robotics controller & optional joint-slider UI.
 */
export class RoboticsController {
  private model: RobotModel | null = null;
  private loadedGltfRef: unknown = null;
  private jointValues: number[] = [];
  private lastSolve: SolveResult | null = null;
  private jointIndexById = new Map<string, number>();
  private frameIndexById = new Map<string, number>();
  private nodeIndexByName = new Map<string, number>();
  private subtreeNodes: SubtreeNodeEntry[] = [];
  private subtreeEntryByNode = new Map<number, SubtreeNodeEntry>();
  private uiRoot: HTMLElement | null = null;
  private uiModelRef: RobotModel | null = null;
  private uiSliders = new Map<string, HTMLInputElement>();
  private uiValSpans = new Map<string, HTMLElement>();
  private uiCollapsed = false;
  private uiPosition: RoboticsUiPosition = 'top-right';
  private showFrames = false;
  private suppressAttrSync = false;
  private frameMeshes: any[] = [];
  private selectedLink: RobotLinkSelection | null = null;
  private observer: MutationObserver | null = null;
  private readonly onMeshClickEvent: (e: Event) => void;

  constructor(private readonly host: RoboticsHostElement) {
    this.onMeshClickEvent = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const target = detail?.nodeIndex ?? detail?.meshName ?? detail?.name;
      if (target !== undefined && target !== null) {
        this.selectNode(target);
      }
    };
    if (typeof host.addEventListener === 'function') {
      host.addEventListener('meshclick', this.onMeshClickEvent);
    }
    if (typeof MutationObserver !== 'undefined' && typeof Node !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver(() => {
        if (!this.suppressAttrSync) this.syncAttributes();
      });
      this.observer.observe(host, {attributes: true, attributeFilter: OBSERVED_ATTRS});
    }
    if (host.viewer?.gltf) {
      this.refresh(host.viewer);
    } else {
      this.syncAttributes();
    }
  }

  /** Re-parses `extras.threeLive.robotics` from the loaded viewer scene. */
  public refresh(viewer: any): void {
    this.clearFrameOverlays(viewer, false);
    this.model = null;
    this.loadedGltfRef = null;
    this.jointValues = [];
    this.lastSolve = null;
    this.jointIndexById.clear();
    this.frameIndexById.clear();
    this.nodeIndexByName.clear();
    this.subtreeNodes = [];
    this.subtreeEntryByNode.clear();
    this.selectedLink = null;

    const gltf = viewer?.gltf;
    if (!gltf || !hasRoboticsMetadata(gltf)) {
      this.removeUI();
      return;
    }

    const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (typeof n?.name === 'string' && n.name && !this.nodeIndexByName.has(n.name)) {
        this.nodeIndexByName.set(n.name, i);
      }
      const sid = n?.extras?.semanticId;
      if (typeof sid === 'string' && sid && !this.nodeIndexByName.has(sid)) {
        this.nodeIndexByName.set(sid, i);
      }
    }

    let parsed: RobotModel;
    try {
      parsed = RobotModel.fromGltf(gltf);
    } catch (err) {
      console.warn('[three-live/robotics] failed to parse robotics metadata:', err);
      this.removeUI();
      return;
    }

    this.model = parsed;
    this.loadedGltfRef = gltf;
    this.buildSubtreeTable(nodes, parsed);
    const meta = parsed.metadata;
    for (let i = 0; i < meta.joints.length; i++) {
      const j = meta.joints[i];
      // Support both unqualified `id` (first robot wins) and qualified `robotId/id`.
      if (!this.jointIndexById.has(j.id)) this.jointIndexById.set(j.id, i);
      this.jointIndexById.set(`${j.robotId}/${j.id}`, i);
    }
    for (let i = 0; i < meta.frames.length; i++) {
      const f = meta.frames[i];
      if (!this.frameIndexById.has(f.id)) this.frameIndexById.set(f.id, i);
      this.frameIndexById.set(`${f.robotId}/${f.id}`, i);
    }

    this.jointValues = parsed.defaultJointValues();
    this.syncAttributes(viewer, false);
    this.applyPose(viewer, true);
    this.emit('robotics-ready', {
      robots: meta.robots,
      joints: this.getJoints(),
      frames: this.getFrames(),
    });
  }

  private buildSubtreeTable(nodes: any[], parsed: RobotModel): void {
    const nodeCount = nodes.length;
    const parentOf = new Int32Array(nodeCount).fill(-1);
    const childrenOf: number[][] = Array.from({length: nodeCount}, () => []);
    for (let i = 0; i < nodeCount; i++) {
      const ch = nodes[i]?.children;
      if (!Array.isArray(ch)) continue;
      for (const c of ch) {
        if (Number.isInteger(c) && c >= 0 && c < nodeCount && parentOf[c] === -1) {
          parentOf[c] = i;
          childrenOf[i].push(c);
        }
      }
    }
    const visited = new Uint8Array(nodeCount);
    for (const robot of parsed.metadata.robots) {
      const stack = [robot.nodeIndex];
      while (stack.length > 0) {
        const u = stack.pop()!;
        if (u < 0 || u >= nodeCount || visited[u]) continue;
        visited[u] = 1;
        const {localMat, scale} = extractNodeLocalMat4(nodes[u]);
        const entry: SubtreeNodeEntry = {
          nodeIndex: u,
          parentIndex: parentOf[u],
          bindLocalMat: localMat,
          bindScale: scale,
          worldMat: new Float64Array(16),
          localScratch: new Float64Array(16),
        };
        this.subtreeNodes.push(entry);
        this.subtreeEntryByNode.set(u, entry);
        const ch = childrenOf[u];
        for (let k = ch.length - 1; k >= 0; k--) stack.push(ch[k]);
      }
    }
  }

  public hasLoadedGltf(gltf: unknown): boolean {
    return this.model !== null && this.loadedGltfRef === gltf;
  }

  public clear(viewer?: any): void {
    this.clearFrameOverlays(viewer ?? this.host.viewer, true);
    this.model = null;
    this.loadedGltfRef = null;
    this.jointValues = [];
    this.lastSolve = null;
    this.subtreeNodes = [];
    this.subtreeEntryByNode.clear();
    this.selectedLink = null;
    this.removeUI();
  }

  public dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (typeof this.host.removeEventListener === 'function') {
      this.host.removeEventListener('meshclick', this.onMeshClickEvent);
    }
    this.clear();
  }

  public getJoints(): RobotJointState[] {
    if (!this.model) return [];
    const resolved = this.lastSolve?.resolvedJoints ?? this.jointValues;
    return this.model.metadata.joints.map((j, i) => ({
      id: j.id,
      robotId: j.robotId,
      linkSemanticId: j.linkSemanticId,
      kind: j.kind,
      value: resolved[i] ?? j.defaultValue,
      defaultValue: j.defaultValue,
      ...(j.lower !== undefined ? {lower: j.lower} : {}),
      ...(j.upper !== undefined ? {upper: j.upper} : {}),
      ...(j.mimic !== undefined ? {mimic: j.mimic} : {}),
    }));
  }

  public setJoint(id: string, value: number): boolean {
    if (!this.model || !Number.isFinite(value)) return false;
    const idx = this.jointIndexById.get(id);
    if (idx === undefined) return false;
    this.jointValues[idx] = value;
    this.applyPose(this.host.viewer, true);
    return true;
  }

  public setJoints(values: Record<string, number> | readonly number[]): boolean {
    if (!this.model) return false;
    let changed = false;
    if (Array.isArray(values)) {
      if (values.length !== this.jointValues.length) return false;
      for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) return false;
      }
      this.jointValues = [...values];
      changed = true;
    } else {
      for (const [k, v] of Object.entries(values)) {
        if (!Number.isFinite(v)) continue;
        const idx = this.jointIndexById.get(k);
        if (idx !== undefined) {
          this.jointValues[idx] = v;
          changed = true;
        }
      }
    }
    if (changed) this.applyPose(this.host.viewer, true);
    return changed;
  }

  public resetPose(): void {
    if (!this.model) return;
    this.jointValues = this.model.defaultJointValues();
    this.applyPose(this.host.viewer, true);
  }

  public getFrames(): RobotFrameState[] {
    if (!this.model) return [];
    return this.model.metadata.frames.map((f: RobotFrameMeta) => ({
      id: f.id,
      robotId: f.robotId,
      linkSemanticId: f.linkSemanticId,
      nodeIndex: f.nodeIndex,
    }));
  }

  public getFramePose(frameId: string): RobotFramePoseResult | null {
    if (!this.model || !this.lastSolve) return null;
    const idx = this.frameIndexById.get(frameId);
    if (idx === undefined) return null;
    const meta = this.model.metadata.frames[idx];
    const worldSpace = this.lastSolve.frameWorldTrs[idx];
    const robotSpace = this.model.worldPoseToRobotSpace(meta.robotId, worldSpace, this.lastSolve);
    return {
      id: meta.id,
      robotId: meta.robotId,
      linkSemanticId: meta.linkSemanticId,
      worldSpace,
      robotSpace,
    };
  }

  public getLinkForNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    if (!this.model) return null;
    let ni = -1;
    if (typeof nodeIndexOrName === 'number' && Number.isInteger(nodeIndexOrName)) {
      ni = nodeIndexOrName;
    } else if (typeof nodeIndexOrName === 'string') {
      const hit = this.nodeIndexByName.get(nodeIndexOrName);
      if (hit !== undefined) {
        ni = hit;
      } else {
        // Check viewer.meshes fallback by mesh name -> mesh.nodeIndex.
        const meshes: any[] = Array.isArray(this.host.viewer?.meshes) ? this.host.viewer.meshes : [];
        const m = meshes.find((x) => x?.name === nodeIndexOrName);
        if (typeof m?.nodeIndex === 'number') ni = m.nodeIndex;
      }
    }
    if (ni < 0) return null;
    const link = this.model.resolveLinkForNode(ni);
    if (!link) return null;
    const joints = this.getJoints();
    const joint = link.jointIndex !== null ? joints[link.jointIndex] ?? null : null;
    const frames = this.getFrames().filter(
      (f) => f.robotId === link.robotId && f.linkSemanticId === link.semanticId,
    );
    return {link, joint, frames};
  }

  public selectNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    const next = this.getLinkForNode(nodeIndexOrName);
    if (
      this.selectedLink?.link.nodeIndex === next?.link.nodeIndex &&
      this.selectedLink?.joint?.id === next?.joint?.id
    ) {
      return next;
    }
    this.selectedLink = next;
    if (this.uiRoot && !this.uiCollapsed) {
      this.renderUI();
    }
    return next;
  }

  public setFramesVisible(visible: boolean): void {
    this.showFrames = visible;
    if (typeof this.host.setAttribute === 'function' && typeof this.host.removeAttribute === 'function') {
      this.suppressAttrSync = true;
      try {
        if (visible) this.host.setAttribute('robotics-frames', '');
        else this.host.removeAttribute('robotics-frames');
      } finally {
        this.suppressAttrSync = false;
      }
    }
    this.syncFrameOverlays(this.host.viewer, true);
    if (this.uiRoot) this.renderUI();
  }

  private applyPose(viewer: any, emitEvent: boolean): void {
    if (!this.model) return;
    const solved = this.model.solve(this.jointValues);
    this.lastSolve = solved;
    this.jointValues = [...solved.resolvedJoints];

    this.propagateTransformsToViewer(viewer, solved);
    this.syncFrameOverlays(viewer, false);
    requestViewerRender(viewer);
    this.syncUIValues();
    if (emitEvent) {
      this.emit('robotics-pose-change', {
        joints: this.getJoints(),
        frames: this.model.metadata.frames.map((f, i) => ({
          id: f.id,
          robotId: f.robotId,
          worldSpace: solved.frameWorldTrs[i],
        })),
      });
    }
  }

  /**
   * Propagates solved FK transforms into `viewer.worldMatrices` and `viewer.meshes[i].transform`
   * across every node in every robot subtree (including visual/collision descendants).
   * `ThreeJsView.syncMeshesToThree()` consumes both in pre-order on desktop WebGL2, WebGPU, and
   * WebXR AR, updating Three.js objects, normal matrices, and shadows in one pass with 0 B added
   * to core viewer bundles.
   */
  private propagateTransformsToViewer(viewer: any, solved: SolveResult): void {
    if (!viewer || this.subtreeNodes.length === 0) return;
    const movableByNode = new Map<number, {translation: Vec3; rotation: Quat}>();
    for (let i = 0; i < solved.movableLocalTrs.length; i++) {
      const m = solved.movableLocalTrs[i];
      movableByNode.set(m.nodeIndex, m);
    }

    const worldMatrices: Float32Array[] | undefined = Array.isArray(viewer.worldMatrices)
      ? viewer.worldMatrices
      : undefined;

    for (let i = 0; i < this.subtreeNodes.length; i++) {
      const entry = this.subtreeNodes[i];
      const mov = movableByNode.get(entry.nodeIndex);
      let local: Float64Array;
      if (mov) {
        composeTrsMat4(mov.translation, mov.rotation, entry.bindScale, entry.localScratch);
        local = entry.localScratch;
      } else {
        local = entry.bindLocalMat;
      }

      if (entry.parentIndex >= 0) {
        const pEntry = this.subtreeEntryByNode.get(entry.parentIndex);
        if (pEntry) {
          mulMat4(pEntry.worldMat, local, entry.worldMat);
        } else {
          const extParent = worldMatrices?.[entry.parentIndex];
          if (extParent && extParent.length === 16) {
            mulMat4(extParent, local, entry.worldMat);
          } else {
            entry.worldMat.set(local);
          }
        }
      } else {
        entry.worldMat.set(local);
      }

      if (worldMatrices) {
        let dst = worldMatrices[entry.nodeIndex];
        if (!dst || dst.length !== 16) {
          dst = new Float32Array(16);
          worldMatrices[entry.nodeIndex] = dst;
        }
        dst.set(entry.worldMat);
      }
    }

    if (Array.isArray(viewer.meshes)) {
      for (let i = 0; i < viewer.meshes.length; i++) {
        const mesh = viewer.meshes[i];
        if (!mesh || mesh.isPluginMesh) continue;
        const ni = mesh.nodeIndex;
        if (typeof ni !== 'number') continue;
        const entry = this.subtreeEntryByNode.get(ni);
        if (!entry) continue;
        if (!mesh.transform || mesh.transform.length !== 16) {
          mesh.transform = new Float32Array(16);
        }
        mesh.transform.set(entry.worldMat);
      }
    }
  }

  private syncAttributes(viewer?: any, triggerRender = true): void {
    const hasUi = isAttrTruthy(this.host, 'robotics-ui');
    if (hasUi) {
      const opts = parseRoboticsUiOptions(this.host.getAttribute('robotics-ui'));
      this.uiPosition = opts.position;
      if (!this.uiRoot) this.uiCollapsed = opts.collapsed;
    }
    this.showFrames = isAttrTruthy(this.host, 'robotics-frames');
    const v = viewer ?? this.host.viewer;
    if (this.model) {
      this.syncFrameOverlays(v, triggerRender);
      if (hasUi) this.renderUI();
      else this.removeUI();
    } else {
      this.removeUI();
    }
  }

  private clearFrameOverlays(viewer: any, triggerRender = true): void {
    if (!this.frameMeshes.length) return;
    const meshes: any[] = Array.isArray(viewer?.meshes) ? viewer.meshes : [];
    for (const fm of this.frameMeshes) {
      const idx = meshes.indexOf(fm);
      if (idx >= 0) meshes.splice(idx, 1);
    }
    this.frameMeshes = [];
    if (triggerRender) requestViewerRender(viewer);
  }

  private syncFrameOverlays(viewer: any, triggerRender = true): void {
    if (!this.showFrames || !this.model || !this.lastSolve || this.lastSolve.frameWorldTrs.length === 0) {
      this.clearFrameOverlays(viewer, triggerRender);
      return;
    }
    if (!viewer || !Array.isArray(viewer.meshes)) return;
    installSyntheticMeshHost();
    const radius = Math.max(0.15, Number(viewer.bounds?.radius) || 0.6);
    const axisLen = Math.min(0.15, Math.max(0.03, radius * 0.12));
    const halfWidth = axisLen * 0.045;
    const frames = this.lastSolve.frameWorldTrs;
    const colors: Array<[number, number, number, number]> = [
      [0.95, 0.22, 0.22, 1],
      [0.2, 0.85, 0.35, 1],
      [0.22, 0.55, 0.98, 1],
    ];
    const axisNames = ['__robotics_frame_x', '__robotics_frame_y', '__robotics_frame_z'];

    if (this.frameMeshes.length !== 3) {
      this.clearFrameOverlays(viewer, false);
      for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
        const geo = buildFrameAxisGeometry(frames, a, axisLen, halfWidth);
        const m = makePluginAxisMesh(axisNames[a], geo, colors[a]);
        viewer.meshes.push(m);
        this.frameMeshes.push(m);
      }
    } else {
      for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
        const geo = buildFrameAxisGeometry(frames, a, axisLen, halfWidth);
        updatePluginAxisMesh(this.frameMeshes[a], geo);
        if (!viewer.meshes.includes(this.frameMeshes[a])) {
          viewer.meshes.push(this.frameMeshes[a]);
        }
      }
    }
    if (triggerRender) requestViewerRender(viewer);
  }

  private emit(name: string, detail: unknown): void {
    if (typeof CustomEvent !== 'function' || typeof this.host.dispatchEvent !== 'function') return;
    this.host.dispatchEvent(new CustomEvent(name, {bubbles: true, composed: true, detail}));
  }

  private removeUI(): void {
    this.uiRoot?.remove();
    this.uiRoot = null;
    this.uiModelRef = null;
    this.uiSliders.clear();
    this.uiValSpans.clear();
  }

  /** Updates slider positions and numeric labels in-place without recreating DOM controls. */
  private syncUIValues(): void {
    if (!this.uiRoot || this.uiModelRef !== this.model) {
      this.renderUI();
      return;
    }
    if (this.uiCollapsed) return;
    for (const j of this.getJoints()) {
      const key = `${j.robotId}/${j.id}`;
      const span = this.uiValSpans.get(key);
      if (span) {
        span.textContent = j.mimic
          ? `${formatJointValue(j.kind, j.value)} (mimic)`
          : formatJointValue(j.kind, j.value);
      }
      const slider = this.uiSliders.get(key);
      if (slider && slider.value !== String(j.value)) {
        slider.value = String(j.value);
      }
    }
  }

  private renderUI(): void {
    if (typeof document === 'undefined' || !this.model || !isAttrTruthy(this.host, 'robotics-ui')) {
      this.removeUI();
      return;
    }
    const mount =
      (this.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? this.host.shadowRoot ?? this.host;
    let panel = this.uiRoot;
    if (!panel || panel.parentNode !== mount) {
      panel?.remove();
      panel = document.createElement('div');
      panel.setAttribute('part', 'robotics-ui');
      mount.appendChild(panel);
      this.uiRoot = panel;
    }
    this.uiModelRef = this.model;
    this.uiSliders.clear();
    this.uiValSpans.clear();
    const posCss: Record<RoboticsUiPosition, string> = {
      'top-left': 'top:12px;left:12px;',
      'top-right': 'top:12px;right:12px;',
      'bottom-left': 'bottom:12px;left:12px;',
      'bottom-right': 'bottom:12px;right:12px;',
    };
    panel.style.cssText =
      `position:absolute;${posCss[this.uiPosition]}z-index:20;pointer-events:auto;` +
      'background:rgba(15,23,42,0.88);color:#f8fafc;border:1px solid rgba(148,163,184,0.28);' +
      'border-radius:10px;padding:8px 10px;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
      'min-width:220px;max-width:280px;max-height:70%;overflow-y:auto;backdrop-filter:blur(8px);' +
      'box-shadow:0 8px 24px rgba(0,0,0,0.35);';

    panel.textContent = '';

    const hdr = document.createElement('div');
    hdr.style.cssText =
      `display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:600;${this.uiCollapsed ? '' : 'margin-bottom:8px;'}`;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = `${this.uiCollapsed ? '\u25B8' : '\u25BE'} Joints (${this.model.metadata.joints.length})`;
    toggle.setAttribute('aria-expanded', String(!this.uiCollapsed));
    toggle.style.cssText =
      'background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer;';
    toggle.addEventListener('click', () => {
      this.uiCollapsed = !this.uiCollapsed;
      this.renderUI();
    });
    hdr.appendChild(toggle);

    if (!this.uiCollapsed) {
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:4px;align-items:center;';
      if (this.model.metadata.frames.length > 0) {
        const fBtn = document.createElement('button');
        fBtn.type = 'button';
        fBtn.textContent = this.showFrames ? 'Frames: On' : 'Frames';
        fBtn.style.cssText =
          `background:${this.showFrames ? '#0284c7' : '#1e293b'};color:#f8fafc;border:1px solid #334155;` +
          'border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer;';
        fBtn.addEventListener('click', () => this.setFramesVisible(!this.showFrames));
        actions.appendChild(fBtn);
      }
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.textContent = 'Reset';
      resetBtn.style.cssText =
        'background:#334155;color:#f8fafc;border:0;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer;';
      resetBtn.addEventListener('click', () => this.resetPose());
      actions.appendChild(resetBtn);
      hdr.appendChild(actions);
    }
    panel.appendChild(hdr);
    if (this.uiCollapsed) return;

    if (this.selectedLink) {
      const selBox = document.createElement('div');
      selBox.style.cssText =
        'background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.35);' +
        'border-radius:6px;padding:4px 6px;margin-bottom:8px;font-size:11px;';
      const jPart = this.selectedLink.joint ? ` · joint: ${this.selectedLink.joint.id}` : '';
      selBox.textContent = `Selected link: ${this.selectedLink.link.semanticId}${jPart}`;
      panel.appendChild(selBox);
    }

    for (const j of this.getJoints()) {
      const row = document.createElement('div');
      row.style.cssText = 'margin-bottom:6px;';
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:11px;';
      const lbl = document.createElement('span');
      lbl.textContent = j.id;
      lbl.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const valSpan = document.createElement('span');
      valSpan.textContent = j.mimic
        ? `${formatJointValue(j.kind, j.value)} (mimic)`
        : formatJointValue(j.kind, j.value);
      valSpan.style.cssText = 'font-variant-numeric:tabular-nums;color:#cbd5e1;flex-shrink:0;';
      const key = `${j.robotId}/${j.id}`;
      this.uiValSpans.set(key, valSpan);
      top.appendChild(lbl);
      top.appendChild(valSpan);
      row.appendChild(top);

      if (!j.mimic) {
        const lo = j.lower ?? -Math.PI;
        const hi = j.upper ?? Math.PI;
        if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
          const slider = document.createElement('input');
          slider.type = 'range';
          slider.min = String(lo);
          slider.max = String(hi);
          slider.step = 'any';
          slider.value = String(j.value);
          slider.style.cssText = 'width:100%;margin:2px 0 0;accent-color:#38bdf8;cursor:pointer;';
          slider.addEventListener('input', () => {
            const v = Number(slider.value);
            if (Number.isFinite(v)) {
              this.setJoint(key, v);
            }
          });
          this.uiSliders.set(key, slider);
          row.appendChild(slider);
        }
      }
      panel.appendChild(row);
    }
  }
}

const controllers = new WeakMap<object, RoboticsController>();
const viewerToHost = new WeakMap<object, RoboticsHostElement>();

function ensureController(el: RoboticsHostElement): RoboticsController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new RoboticsController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function activeController(el: RoboticsHostElement): RoboticsController | undefined {
  if (!el.__tlRoboticsInstalled) return undefined;
  return controllers.get(el);
}

function controllerForViewer(viewer: any): RoboticsController | null {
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
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => roboticsPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as RoboticsHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlRoboticsInstalled) return;
    el.__tlRoboticsInstalled = true;
    const ctrl = ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    Object.defineProperty(el, 'roboticsController', {
      configurable: true,
      get: () => activeController(el),
    });
    el.getRobotJoints = () => activeController(el)?.getJoints() ?? [];
    el.setRobotJoint = (id: string, value: number) =>
      activeController(el)?.setJoint(id, value) ?? false;
    el.setRobotJoints = (values: Record<string, number> | readonly number[]) =>
      activeController(el)?.setJoints(values) ?? false;
    el.resetRobotPose = () => {
      activeController(el)?.resetPose();
    };
    el.getRobotFrames = () => activeController(el)?.getFrames() ?? [];
    el.getRobotFramePose = (frameId: string) => activeController(el)?.getFramePose(frameId) ?? null;
    el.getRobotLinkForNode = (nodeIndexOrName: number | string) =>
      activeController(el)?.getLinkForNode(nodeIndexOrName) ?? null;
    if (el.viewer?.gltf && !ctrl.hasLoadedGltf(el.viewer.gltf)) {
      ctrl.refresh(el.viewer);
    }
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const el = host as RoboticsHostElement;
    el.__tlRoboticsInstalled = false;
    const ctrl = controllers.get(el);
    if (ctrl) {
      controllers.delete(el);
      ctrl.dispose();
    }
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.refresh(viewer);
  },
  onClearScene(viewer: any): void {
    controllerForViewer(viewer)?.clear(viewer);
  },
  onMeshSelect(viewer: any, hit: any): void {
    const target = hit?.nodeIndex ?? hit?.meshName ?? hit?.name;
    if (target !== undefined && target !== null) {
      controllerForViewer(viewer)?.selectNode(target);
    }
  },
};
