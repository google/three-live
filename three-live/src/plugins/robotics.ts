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

interface ControllerState {
  host: RoboticsHostElement;
  model: RobotModel | null;
  loadedGltfRef: unknown;
  jointValues: number[];
  lastSolve: SolveResult | null;
  jointIndexById: Map<string, number>;
  frameIndexById: Map<string, number>;
  nodeIndexByName: Map<string, number>;
  subtreeNodes: SubtreeNodeEntry[];
  subtreeEntryByNode: Map<number, SubtreeNodeEntry>;
  uiRoot: HTMLElement | null;
  uiModelRef: RobotModel | null;
  uiSliders: Map<string, HTMLInputElement>;
  uiValSpans: Map<string, HTMLElement>;
  panelCollapsed: boolean;
  uiPosition: RoboticsUiPosition;
  showFrames: boolean;
  suppressAttrSync: boolean;
  frameMeshes: any[];
  selectedLink: RobotLinkSelection | null;
  observer: MutationObserver | null;
  onMeshClickEvent: (e: Event) => void;
}

function buildSubtreeTable(s: ControllerState, nodes: any[], parsed: RobotModel): void {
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
      s.subtreeNodes.push(entry);
      s.subtreeEntryByNode.set(u, entry);
      const ch = childrenOf[u];
      for (let k = ch.length - 1; k >= 0; k--) stack.push(ch[k]);
    }
  }
}

function emitHostEvent(s: ControllerState, name: string, detail: unknown): void {
  if (typeof CustomEvent !== 'function' || typeof s.host.dispatchEvent !== 'function') return;
  s.host.dispatchEvent(new CustomEvent(name, {bubbles: true, composed: true, detail}));
}

function removeUiPanel(s: ControllerState): void {
  s.uiRoot?.remove();
  s.uiRoot = null;
  s.uiModelRef = null;
  s.uiSliders.clear();
  s.uiValSpans.clear();
}

function clearOverlays(s: ControllerState, viewer: any, triggerRender = true): void {
  if (!s.frameMeshes.length) return;
  const meshes: any[] = Array.isArray(viewer?.meshes) ? viewer.meshes : [];
  for (const fm of s.frameMeshes) {
    const idx = meshes.indexOf(fm);
    if (idx >= 0) meshes.splice(idx, 1);
  }
  s.frameMeshes = [];
  if (triggerRender) requestViewerRender(viewer);
}

function syncOverlays(s: ControllerState, viewer: any, triggerRender = true): void {
  if (!s.showFrames || !s.model || !s.lastSolve || s.lastSolve.frameWorldTrs.length === 0) {
    clearOverlays(s, viewer, triggerRender);
    return;
  }
  if (!viewer || !Array.isArray(viewer.meshes)) return;
  installSyntheticMeshHost();
  const radius = Math.max(0.15, Number(viewer.bounds?.radius) || 0.6);
  const axisLen = Math.min(0.15, Math.max(0.03, radius * 0.12));
  const halfWidth = axisLen * 0.045;
  const frames = s.lastSolve.frameWorldTrs;
  const colors: Array<[number, number, number, number]> = [
    [0.95, 0.22, 0.22, 1],
    [0.2, 0.85, 0.35, 1],
    [0.22, 0.55, 0.98, 1],
  ];
  const axisNames = ['__robotics_frame_x', '__robotics_frame_y', '__robotics_frame_z'];

  if (s.frameMeshes.length !== 3) {
    clearOverlays(s, viewer, false);
    for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
      const geo = buildFrameAxisGeometry(frames, a, axisLen, halfWidth);
      const m = makePluginAxisMesh(axisNames[a], geo, colors[a]);
      viewer.meshes.push(m);
      s.frameMeshes.push(m);
    }
  } else {
    for (let a = 0 as 0 | 1 | 2; a < 3; a = (a + 1) as 0 | 1 | 2) {
      const geo = buildFrameAxisGeometry(frames, a, axisLen, halfWidth);
      updatePluginAxisMesh(s.frameMeshes[a], geo);
      if (!viewer.meshes.includes(s.frameMeshes[a])) {
        viewer.meshes.push(s.frameMeshes[a]);
      }
    }
  }
  if (triggerRender) requestViewerRender(viewer);
}

function propagateToViewer(s: ControllerState, viewer: any, solved: SolveResult): void {
  if (!viewer || s.subtreeNodes.length === 0) return;
  const movableByNode = new Map<number, {translation: Vec3; rotation: Quat}>();
  for (let i = 0; i < solved.movableLocalTrs.length; i++) {
    const m = solved.movableLocalTrs[i];
    movableByNode.set(m.nodeIndex, m);
  }

  const worldMatrices: Float32Array[] | undefined = Array.isArray(viewer.worldMatrices)
    ? viewer.worldMatrices
    : undefined;

  for (let i = 0; i < s.subtreeNodes.length; i++) {
    const entry = s.subtreeNodes[i];
    const mov = movableByNode.get(entry.nodeIndex);
    let local: Float64Array;
    if (mov) {
      composeTrsMat4(mov.translation, mov.rotation, entry.bindScale, entry.localScratch);
      local = entry.localScratch;
    } else {
      local = entry.bindLocalMat;
    }

    if (entry.parentIndex >= 0) {
      const pEntry = s.subtreeEntryByNode.get(entry.parentIndex);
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
      const entry = s.subtreeEntryByNode.get(ni);
      if (!entry) continue;
      if (!mesh.transform || mesh.transform.length !== 16) {
        mesh.transform = new Float32Array(16);
      }
      mesh.transform.set(entry.worldMat);
    }
  }
}

function renderUiPanel(ctrl: RoboticsController, s: ControllerState): void {
  if (typeof document === 'undefined' || !s.model || !isAttrTruthy(s.host, 'robotics-ui')) {
    removeUiPanel(s);
    return;
  }
  const mount =
    (s.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? s.host.shadowRoot ?? s.host;
  let panel = s.uiRoot;
  if (!panel || panel.parentNode !== mount) {
    panel?.remove();
    panel = document.createElement('div');
    panel.setAttribute('part', 'robotics-ui');
    mount.appendChild(panel);
    s.uiRoot = panel;
  }
  s.uiModelRef = s.model;
  s.uiSliders.clear();
  s.uiValSpans.clear();
  const posCss: Record<RoboticsUiPosition, string> = {
    'top-left': 'top:12px;left:12px;',
    'top-right': 'top:12px;right:12px;',
    'bottom-left': 'bottom:12px;left:12px;',
    'bottom-right': 'bottom:12px;right:12px;',
  };
  panel.style.cssText =
    `position:absolute;${posCss[s.uiPosition]}z-index:20;pointer-events:auto;` +
    'background:rgba(15,23,42,0.88);color:#f8fafc;border:1px solid rgba(148,163,184,0.28);' +
    'border-radius:10px;padding:8px 10px;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
    'min-width:220px;max-width:280px;max-height:70%;overflow-y:auto;backdrop-filter:blur(8px);' +
    'box-shadow:0 8px 24px rgba(0,0,0,0.35);';

  panel.textContent = '';

  const hdr = document.createElement('div');
  hdr.style.cssText =
    `display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:600;${s.panelCollapsed ? '' : 'margin-bottom:8px;'}`;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = `${s.panelCollapsed ? '\u25B8' : '\u25BE'} Joints (${s.model.metadata.joints.length})`;
  toggle.setAttribute('aria-expanded', String(!s.panelCollapsed));
  toggle.style.cssText =
    'background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer;';
  toggle.addEventListener('click', () => {
    s.panelCollapsed = !s.panelCollapsed;
    renderUiPanel(ctrl, s);
  });
  hdr.appendChild(toggle);

  if (!s.panelCollapsed) {
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:4px;align-items:center;';
    if (s.model.metadata.frames.length > 0) {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.textContent = s.showFrames ? 'Frames: On' : 'Frames';
      fBtn.style.cssText =
        `background:${s.showFrames ? '#0284c7' : '#1e293b'};color:#f8fafc;border:1px solid #334155;` +
        'border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer;';
      fBtn.addEventListener('click', () => ctrl.setFramesVisible(!s.showFrames));
      actions.appendChild(fBtn);
    }
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = 'Reset';
    resetBtn.style.cssText =
      'background:#334155;color:#f8fafc;border:0;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer;';
    resetBtn.addEventListener('click', () => ctrl.resetPose());
    actions.appendChild(resetBtn);
    hdr.appendChild(actions);
  }
  panel.appendChild(hdr);
  if (s.panelCollapsed) return;

  if (s.selectedLink) {
    const selBox = document.createElement('div');
    selBox.style.cssText =
      'background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.35);' +
      'border-radius:6px;padding:4px 6px;margin-bottom:8px;font-size:11px;';
    const jPart = s.selectedLink.joint ? ` · joint: ${s.selectedLink.joint.id}` : '';
    selBox.textContent = `Selected link: ${s.selectedLink.link.semanticId}${jPart}`;
    panel.appendChild(selBox);
  }

  for (const j of ctrl.getJoints()) {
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
    s.uiValSpans.set(key, valSpan);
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
            ctrl.setJoint(key, v);
          }
        });
        s.uiSliders.set(key, slider);
        row.appendChild(slider);
      }
    }
    panel.appendChild(row);
  }
}

function syncUiInPlace(ctrl: RoboticsController, s: ControllerState): void {
  if (!s.uiRoot || s.uiModelRef !== s.model) {
    renderUiPanel(ctrl, s);
    return;
  }
  if (s.panelCollapsed) return;
  for (const j of ctrl.getJoints()) {
    const key = `${j.robotId}/${j.id}`;
    const span = s.uiValSpans.get(key);
    if (span) {
      span.textContent = j.mimic
        ? `${formatJointValue(j.kind, j.value)} (mimic)`
        : formatJointValue(j.kind, j.value);
    }
    const slider = s.uiSliders.get(key);
    if (slider && slider.value !== String(j.value)) {
      slider.value = String(j.value);
    }
  }
}

function syncHostAttributes(ctrl: RoboticsController, s: ControllerState, viewer?: any, triggerRender = true): void {
  const hasUi = isAttrTruthy(s.host, 'robotics-ui');
  if (hasUi) {
    const opts = parseRoboticsUiOptions(s.host.getAttribute('robotics-ui'));
    s.uiPosition = opts.position;
    if (!s.uiRoot) s.panelCollapsed = opts.collapsed;
  }
  s.showFrames = isAttrTruthy(s.host, 'robotics-frames');
  const v = viewer ?? s.host.viewer;
  if (s.model) {
    syncOverlays(s, v, triggerRender);
    if (hasUi) renderUiPanel(ctrl, s);
    else removeUiPanel(s);
  } else {
    removeUiPanel(s);
  }
}

function applyRobotPose(ctrl: RoboticsController, s: ControllerState, viewer: any, emitEvent: boolean): void {
  if (!s.model) return;
  const solved = s.model.solve(s.jointValues);
  s.lastSolve = solved;
  s.jointValues = [...solved.resolvedJoints];

  propagateToViewer(s, viewer, solved);
  syncOverlays(s, viewer, false);
  requestViewerRender(viewer);
  syncUiInPlace(ctrl, s);
  if (emitEvent) {
    emitHostEvent(s, 'robotics-pose-change', {
      joints: ctrl.getJoints(),
      frames: s.model.metadata.frames.map((f, i) => ({
        id: f.id,
        robotId: f.robotId,
        worldSpace: solved.frameWorldTrs[i],
      })),
    });
  }
}

/**
 * Per-element articulated robotics controller & optional joint-slider UI.
 */
export class RoboticsController {
  // Single dunder-prefixed state field so `scripts/mangle-privates.js` adds zero names to
  // the global private-mangling pool and keeps core bundles byte-for-byte untouched.
  private readonly __c: ControllerState;

  constructor(host: RoboticsHostElement) {
    const s: ControllerState = {
      host,
      model: null,
      loadedGltfRef: null,
      jointValues: [],
      lastSolve: null,
      jointIndexById: new Map(),
      frameIndexById: new Map(),
      nodeIndexByName: new Map(),
      subtreeNodes: [],
      subtreeEntryByNode: new Map(),
      uiRoot: null,
      uiModelRef: null,
      uiSliders: new Map(),
      uiValSpans: new Map(),
      panelCollapsed: false,
      uiPosition: 'top-right',
      showFrames: false,
      suppressAttrSync: false,
      frameMeshes: [],
      selectedLink: null,
      observer: null,
      onMeshClickEvent: (e: Event) => {
        const detail = (e as CustomEvent)?.detail;
        const target = detail?.nodeIndex ?? detail?.meshName ?? detail?.name;
        if (target !== undefined && target !== null) {
          this.selectNode(target);
        }
      },
    };
    this.__c = s;
    if (typeof host.addEventListener === 'function') {
      host.addEventListener('meshclick', s.onMeshClickEvent);
    }
    if (typeof MutationObserver !== 'undefined' && typeof Node !== 'undefined' && host instanceof Node) {
      s.observer = new MutationObserver(() => {
        if (!s.suppressAttrSync) syncHostAttributes(this, s);
      });
      s.observer.observe(host, {attributes: true, attributeFilter: OBSERVED_ATTRS});
    }
    if (host.viewer?.gltf) {
      this.refresh(host.viewer);
    } else {
      syncHostAttributes(this, s);
    }
  }

  /** Re-parses `extras.threeLive.robotics` from the loaded viewer scene. */
  public refresh(viewer: any): void {
    const s = this.__c;
    clearOverlays(s, viewer, false);
    s.model = null;
    s.loadedGltfRef = null;
    s.jointValues = [];
    s.lastSolve = null;
    s.jointIndexById.clear();
    s.frameIndexById.clear();
    s.nodeIndexByName.clear();
    s.subtreeNodes = [];
    s.subtreeEntryByNode.clear();
    s.selectedLink = null;

    const gltf = viewer?.gltf;
    if (!gltf || !hasRoboticsMetadata(gltf)) {
      removeUiPanel(s);
      return;
    }

    const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (typeof n?.name === 'string' && n.name && !s.nodeIndexByName.has(n.name)) {
        s.nodeIndexByName.set(n.name, i);
      }
      const sid = n?.extras?.semanticId;
      if (typeof sid === 'string' && sid && !s.nodeIndexByName.has(sid)) {
        s.nodeIndexByName.set(sid, i);
      }
    }

    let parsed: RobotModel;
    try {
      parsed = RobotModel.fromGltf(gltf);
    } catch (err) {
      console.warn('[three-live/robotics] failed to parse robotics metadata:', err);
      removeUiPanel(s);
      return;
    }

    s.model = parsed;
    s.loadedGltfRef = gltf;
    buildSubtreeTable(s, nodes, parsed);
    const meta = parsed.metadata;
    for (let i = 0; i < meta.joints.length; i++) {
      const j = meta.joints[i];
      if (!s.jointIndexById.has(j.id)) s.jointIndexById.set(j.id, i);
      s.jointIndexById.set(`${j.robotId}/${j.id}`, i);
    }
    for (let i = 0; i < meta.frames.length; i++) {
      const f = meta.frames[i];
      if (!s.frameIndexById.has(f.id)) s.frameIndexById.set(f.id, i);
      s.frameIndexById.set(`${f.robotId}/${f.id}`, i);
    }

    s.jointValues = parsed.defaultJointValues();
    syncHostAttributes(this, s, viewer, false);
    applyRobotPose(this, s, viewer, true);
    emitHostEvent(s, 'robotics-ready', {
      robots: meta.robots,
      joints: this.getJoints(),
      frames: this.getFrames(),
    });
  }

  public hasLoadedGltf(gltf: unknown): boolean {
    const s = this.__c;
    return s.model !== null && s.loadedGltfRef === gltf;
  }

  public clear(viewer?: any): void {
    const s = this.__c;
    clearOverlays(s, viewer ?? s.host.viewer, true);
    s.model = null;
    s.loadedGltfRef = null;
    s.jointValues = [];
    s.lastSolve = null;
    s.subtreeNodes = [];
    s.subtreeEntryByNode.clear();
    s.selectedLink = null;
    removeUiPanel(s);
  }

  public dispose(): void {
    const s = this.__c;
    s.observer?.disconnect();
    s.observer = null;
    if (typeof s.host.removeEventListener === 'function') {
      s.host.removeEventListener('meshclick', s.onMeshClickEvent);
    }
    this.clear();
  }

  public getJoints(): RobotJointState[] {
    const s = this.__c;
    if (!s.model) return [];
    const resolved = s.lastSolve?.resolvedJoints ?? s.jointValues;
    return s.model.metadata.joints.map((j, i) => ({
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
    const s = this.__c;
    if (!s.model || !Number.isFinite(value)) return false;
    const idx = s.jointIndexById.get(id);
    if (idx === undefined) return false;
    s.jointValues[idx] = value;
    applyRobotPose(this, s, s.host.viewer, true);
    return true;
  }

  public setJoints(values: Record<string, number> | readonly number[]): boolean {
    const s = this.__c;
    if (!s.model) return false;
    let changed = false;
    if (Array.isArray(values)) {
      if (values.length !== s.jointValues.length) return false;
      for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) return false;
      }
      s.jointValues = [...values];
      changed = true;
    } else {
      for (const [k, v] of Object.entries(values)) {
        if (!Number.isFinite(v)) continue;
        const idx = s.jointIndexById.get(k);
        if (idx !== undefined) {
          s.jointValues[idx] = v;
          changed = true;
        }
      }
    }
    if (changed) applyRobotPose(this, s, s.host.viewer, true);
    return changed;
  }

  public resetPose(): void {
    const s = this.__c;
    if (!s.model) return;
    s.jointValues = s.model.defaultJointValues();
    applyRobotPose(this, s, s.host.viewer, true);
  }

  public getFrames(): RobotFrameState[] {
    const s = this.__c;
    if (!s.model) return [];
    return s.model.metadata.frames.map((f: RobotFrameMeta) => ({
      id: f.id,
      robotId: f.robotId,
      linkSemanticId: f.linkSemanticId,
      nodeIndex: f.nodeIndex,
    }));
  }

  public getFramePose(frameId: string): RobotFramePoseResult | null {
    const s = this.__c;
    if (!s.model || !s.lastSolve) return null;
    const idx = s.frameIndexById.get(frameId);
    if (idx === undefined) return null;
    const meta = s.model.metadata.frames[idx];
    const worldSpace = s.lastSolve.frameWorldTrs[idx];
    const robotSpace = s.model.worldPoseToRobotSpace(meta.robotId, worldSpace, s.lastSolve);
    return {
      id: meta.id,
      robotId: meta.robotId,
      linkSemanticId: meta.linkSemanticId,
      worldSpace,
      robotSpace,
    };
  }

  public getLinkForNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    const s = this.__c;
    if (!s.model) return null;
    let ni = -1;
    if (typeof nodeIndexOrName === 'number' && Number.isInteger(nodeIndexOrName)) {
      ni = nodeIndexOrName;
    } else if (typeof nodeIndexOrName === 'string') {
      const hit = s.nodeIndexByName.get(nodeIndexOrName);
      if (hit !== undefined) {
        ni = hit;
      } else {
        const meshes: any[] = Array.isArray(s.host.viewer?.meshes) ? s.host.viewer.meshes : [];
        const m = meshes.find((x) => x?.name === nodeIndexOrName);
        if (typeof m?.nodeIndex === 'number') ni = m.nodeIndex;
      }
    }
    if (ni < 0) return null;
    const link = s.model.resolveLinkForNode(ni);
    if (!link) return null;
    const joints = this.getJoints();
    const joint = link.jointIndex !== null ? joints[link.jointIndex] ?? null : null;
    const frames = this.getFrames().filter(
      (f) => f.robotId === link.robotId && f.linkSemanticId === link.semanticId,
    );
    return {link, joint, frames};
  }

  public selectNode(nodeIndexOrName: number | string): RobotLinkSelection | null {
    const s = this.__c;
    const next = this.getLinkForNode(nodeIndexOrName);
    if (
      s.selectedLink?.link.nodeIndex === next?.link.nodeIndex &&
      s.selectedLink?.joint?.id === next?.joint?.id
    ) {
      return next;
    }
    s.selectedLink = next;
    if (s.uiRoot && !s.panelCollapsed) {
      renderUiPanel(this, s);
    }
    return next;
  }

  public setFramesVisible(visible: boolean): void {
    const s = this.__c;
    s.showFrames = visible;
    if (typeof s.host.setAttribute === 'function' && typeof s.host.removeAttribute === 'function') {
      s.suppressAttrSync = true;
      try {
        if (visible) s.host.setAttribute('robotics-frames', '');
        else s.host.removeAttribute('robotics-frames');
      } finally {
        s.suppressAttrSync = false;
      }
    }
    syncOverlays(s, s.host.viewer, true);
    if (s.uiRoot) renderUiPanel(this, s);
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
