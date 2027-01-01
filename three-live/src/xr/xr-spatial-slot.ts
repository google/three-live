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
 * @fileoverview Spatial UI Panel & Slot Host (`<div slot="spatial">` and programmatic
 * `mountSpatialPanel` / `updateSpatialPanel` / `unmountSpatialPanel`).
 * Converts HTML/CSS elements into interactive 3D stereo quads in `ThreeView` (WebGL2 & WebGPU)
 * with cross-platform `head` / `world` / `node` / `slot` anchoring, `userData.xr`
 * manipulation/billboard/follow traits, and a UV-to-DOM synthetic pointer/click event bridge.
 */

import {
  mat3NormalFromMat4,
  mat4Create,
  mat4FromRotationTranslationScale,
  mat4Invert,
  mat4Multiply,
} from '../math';
import type {XRMeshTraits} from '../three-convert';
import type {XRInputHit} from './xr-input';
import {
  extractPosition,
  extractQuaternion,
  extractScale,
  quatFromEulerYXZ,
  type XRPose6DoF,
} from './xr-traits';

export const MAX_SPATIAL_SLOT_DIMENSION = 2048;
export const MIN_SPATIAL_PANEL_METERS = 0.05;
export const MAX_SPATIAL_PANEL_METERS = 4.0;
export const DEFAULT_SPATIAL_PANEL_WIDTH_METERS = 0.48;
export const DEFAULT_SPATIAL_PANEL_MAX_HEIGHT_METERS = 0.6;
export const DEFAULT_SPATIAL_PANEL_DPI = 1000;

/** Cross-platform spatial anchor for a 3D panel (parity with Swift & Kotlin). */
export type SpatialPanelAnchor =
  | {
      kind: 'head';
      distance?: number;
      offset?: [number, number, number];
      lazy?: boolean;
    }
  | {
      kind: 'world';
      position: [number, number, number];
      rotation?: [number, number, number];
    }
  | {
      kind: 'node';
      name: string;
      offset?: [number, number, number];
    }
  | {
      kind: 'slot';
      name: string;
      offset?: [number, number, number];
    };

/** Facing behavior for a spatial panel (matches Swift & Kotlin enums). */
export type SpatialPanelBillboard =
  | 'none'
  | 'y'
  | 'full'
  | 'capsule'
  | 'cylindrical'
  | 'spherical';

/** Framework-agnostic descriptor for mounting a UI panel in 3D space. */
export interface SpatialPanelSpec {
  id: string;
  anchor: SpatialPanelAnchor;
  widthMeters?: number;
  maxHeightMeters?: number;
  billboard?: SpatialPanelBillboard;
  movable?: boolean;
  dpi?: number;
}

/** Normalized panel spec with clamped dimensions and defaulted fields. */
export interface NormalizedSpatialPanelSpec {
  id: string;
  anchor: SpatialPanelAnchor;
  widthMeters: number;
  maxHeightMeters: number;
  billboard: SpatialPanelBillboard;
  movable: boolean;
  dpi: number;
}

/** Returned by `mountSpatialPanel()` to mutate or tear down a mounted panel. */
export interface SpatialPanelHandle {
  readonly id: string;
  readonly element: HTMLElement;
  update(patch: Partial<Omit<SpatialPanelSpec, 'id'>>): void;
  markDirty(): void;
  unmount(): void;
}

/** Projected 2D viewport coordinates for a 3D node or world point. */
export interface ProjectedScreenPoint {
  x: number;
  y: number;
  z: number;
  visible: boolean;
}

export interface SpatialSlotEntry {
  id: string;
  programmatic: boolean;
  spec?: NormalizedSpatialPanelSpec;
  element: HTMLElement;
  meshGpu: any;
  widthPx: number;
  heightPx: number;
  widthMeters: number;
  heightMeters: number;
  dirty: boolean;
  observer: MutationObserver | null;
  canvas?: HTMLCanvasElement | null;
  texAllocated?: boolean;
  wasGrabbing?: boolean;
  userLocalOffset?: [number, number, number];
}

function clampFinite(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeVec3(
  raw: readonly number[] | undefined,
  fallback: [number, number, number],
): [number, number, number] {
  if (!raw || raw.length < 3) return [...fallback] as [number, number, number];
  return [
    Number.isFinite(raw[0]) ? raw[0] : fallback[0],
    Number.isFinite(raw[1]) ? raw[1] : fallback[1],
    Number.isFinite(raw[2]) ? raw[2] : fallback[2],
  ];
}

function parseVec3Attr(raw: string | null, fallback: [number, number, number]): [number, number, number] {
  if (!raw) return [...fallback] as [number, number, number];
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  return sanitizeVec3(parts, fallback);
}

/** Normalizes and clamps a `SpatialPanelSpec` for deterministic cross-platform parity. */
export function normalizeSpatialPanelSpec(spec: SpatialPanelSpec): NormalizedSpatialPanelSpec {
  const id = String(spec.id || '').trim() || 'spatial-panel';
  const widthMeters = clampFinite(
    spec.widthMeters,
    DEFAULT_SPATIAL_PANEL_WIDTH_METERS,
    MIN_SPATIAL_PANEL_METERS,
    MAX_SPATIAL_PANEL_METERS,
  );
  const maxHeightMeters = clampFinite(
    spec.maxHeightMeters,
    DEFAULT_SPATIAL_PANEL_MAX_HEIGHT_METERS,
    MIN_SPATIAL_PANEL_METERS,
    MAX_SPATIAL_PANEL_METERS,
  );
  const dpi = Math.round(clampFinite(spec.dpi, DEFAULT_SPATIAL_PANEL_DPI, 100, 4096));
  const billboard: SpatialPanelBillboard = spec.billboard ?? 'y';
  const movable = Boolean(spec.movable);

  let anchor: SpatialPanelAnchor;
  switch (spec.anchor?.kind) {
    case 'head':
      anchor = {
        kind: 'head',
        distance: clampFinite(spec.anchor.distance, 1.2, 0.25, 10.0),
        offset: sanitizeVec3(spec.anchor.offset, [0, 0, 0]),
        lazy: spec.anchor.lazy !== false,
      };
      break;
    case 'node':
      anchor = {
        kind: 'node',
        name: String(spec.anchor.name || '').trim(),
        offset: sanitizeVec3(spec.anchor.offset, [0, 0, 0]),
      };
      break;
    case 'slot':
      anchor = {
        kind: 'slot',
        name: String(spec.anchor.name || '').trim(),
        offset: sanitizeVec3(spec.anchor.offset, [0, 0, 0]),
      };
      break;
    case 'world':
    default: {
      const worldAnchor = spec.anchor?.kind === 'world' ? spec.anchor : undefined;
      anchor = {
        kind: 'world',
        position: sanitizeVec3(worldAnchor?.position, [0, 1.4, -0.8]),
        rotation: sanitizeVec3(worldAnchor?.rotation, [0, 0, 0]),
      };
      break;
    }
  }

  return {
    id,
    anchor,
    widthMeters,
    maxHeightMeters,
    billboard,
    movable,
    dpi,
  };
}

function billboardToTrait(
  mode: SpatialPanelBillboard,
): XRMeshTraits['billboard'] {
  switch (mode) {
    case 'none':
      return false;
    case 'y':
    case 'cylindrical':
      return 'cylindrical';
    case 'full':
    case 'spherical':
      return 'spherical';
    case 'capsule':
      return 'capsule';
    default:
      return 'cylindrical';
  }
}

function buildTraitsForPanelSpec(spec: NormalizedSpatialPanelSpec): XRMeshTraits {
  const traits: XRMeshTraits = {};
  const bb = billboardToTrait(spec.billboard);
  if (bb) traits.billboard = bb;
  if (spec.movable) traits.grab = true;
  if (spec.anchor.kind === 'head') {
    const dist = spec.anchor.distance ?? 1.2;
    traits.follow = spec.anchor.lazy
      ? {
          mode: 'head',
          lazy: true,
          distance: dist,
          height: spec.anchor.offset?.[1] ?? 0,
          faceUser: spec.billboard !== 'none',
        }
      : 'head';
  }
  return traits;
}

function transformPointByMat4(
  m: ArrayLike<number>,
  pt: [number, number, number],
): [number, number, number] {
  return [
    m[0] * pt[0] + m[4] * pt[1] + m[8] * pt[2] + m[12],
    m[1] * pt[0] + m[5] * pt[1] + m[9] * pt[2] + m[13],
    m[2] * pt[0] + m[6] * pt[1] + m[10] * pt[2] + m[14],
  ];
}

function rotateVec3ByQuat(
  v: [number, number, number],
  q: readonly number[],
): [number, number, number] {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

function cloneSpatialPanelAnchor(anchor: SpatialPanelAnchor): SpatialPanelAnchor {
  switch (anchor.kind) {
    case 'head':
      return {
        kind: 'head',
        distance: anchor.distance,
        offset: anchor.offset ? ([...anchor.offset] as [number, number, number]) : undefined,
        lazy: anchor.lazy,
      };
    case 'world':
      return {
        kind: 'world',
        position: [...anchor.position] as [number, number, number],
        rotation: anchor.rotation
          ? ([...anchor.rotation] as [number, number, number])
          : undefined,
      };
    case 'node':
      return {
        kind: 'node',
        name: anchor.name,
        offset: anchor.offset ? ([...anchor.offset] as [number, number, number]) : undefined,
      };
    case 'slot':
      return {
        kind: 'slot',
        name: anchor.name,
        offset: anchor.offset ? ([...anchor.offset] as [number, number, number]) : undefined,
      };
  }
}

function worldMatToModelLocal(
  worldMat: ArrayLike<number>,
  viewer?: any,
): Float32Array {
  const root = viewer?.modelRootMatrix as Float32Array | undefined;
  if (root && root.length === 16) {
    const invRoot = mat4Create();
    if (mat4Invert(invRoot, root)) {
      const out = mat4Create();
      const wm =
        worldMat instanceof Float32Array ? worldMat : new Float32Array(worldMat);
      return mat4Multiply(out, invRoot, wm);
    }
  }
  return worldMat instanceof Float32Array ? worldMat : new Float32Array(worldMat);
}

function resolveSpatialAnchorLocalMatrix(
  anchor: Extract<SpatialPanelAnchor, {kind: 'node' | 'slot'}>,
  meshes: readonly any[],
  viewer?: any,
): ArrayLike<number> | null {
  const target = findSpatialAnchorMesh(anchor, meshes);
  if (target) {
    if (target.transform && target.transform.length === 16) {
      return target.transform;
    }
    if (target.worldMatrix && target.worldMatrix.length === 16) {
      return worldMatToModelLocal(target.worldMatrix, viewer);
    }
    return mat4Create();
  }
  // Fall back to empty glTF transform nodes stored in model-local space (`viewer.worldMatrices`).
  const nodes: any[] | undefined = viewer?.gltf?.nodes;
  const worldMatrices: ArrayLike<number>[] | undefined = viewer?.worldMatrices;
  if (Array.isArray(nodes) && Array.isArray(worldMatrices) && anchor.name) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node) continue;
      const matches =
        anchor.kind === 'node'
          ? node.name === anchor.name
          : (node.extras?.xr?.spatialSlot ??
              node.extensions?.ANDROID_xr_scenecore?.spatialPanel?.slot) ===
            anchor.name;
      if (matches && worldMatrices[i] && worldMatrices[i].length === 16) {
        return worldMatrices[i];
      }
    }
  }
  return null;
}

/**
 * Finds the scene mesh matching a `node` or `slot` anchor (ignoring spatial quads themselves).
 */
export function findSpatialAnchorMesh(
  anchor: Extract<SpatialPanelAnchor, {kind: 'node' | 'slot'}>,
  meshes: readonly any[],
): any | null {
  if (!anchor.name || !Array.isArray(meshes)) return null;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    if (!mesh || mesh.isSpatialSlot) continue;
    if (anchor.kind === 'node') {
      if (mesh.name === anchor.name) return mesh;
    } else {
      const slotName =
        mesh.userData?.xr?.spatialSlot ?? mesh.extras?.xr?.spatialSlot;
      if (slotName === anchor.name) return mesh;
    }
  }
  return null;
}

/**
 * Computes the anchor target position (model-local space) and Euler rotation (radians)
 * for a panel spec. Returns `null` when a `node` or `slot` anchor has not resolved yet.
 */
export function resolveSpatialPanelAnchorPose(
  anchor: SpatialPanelAnchor,
  meshes: readonly any[],
  headPose?: XRPose6DoF,
  viewer?: any,
): {position: [number, number, number]; rotation: [number, number, number]} | null {
  if (anchor.kind === 'world') {
    return {
      position: sanitizeVec3(anchor.position, [0, 1.4, -0.8]),
      rotation: sanitizeVec3(anchor.rotation, [0, 0, 0]),
    };
  }
  if (anchor.kind === 'head') {
    const dist = clampFinite(anchor.distance, 1.2, 0.25, 10.0);
    const offset = sanitizeVec3(anchor.offset, [0, 0, 0]);
    const hp = headPose?.position ?? [0, 1.5, 0];
    const rel: [number, number, number] = [offset[0], offset[1], -dist + offset[2]];
    const rotated =
      headPose?.quaternion && headPose.quaternion.length >= 4
        ? rotateVec3ByQuat(rel, headPose.quaternion)
        : rel;
    return {
      position: [hp[0] + rotated[0], hp[1] + rotated[1], hp[2] + rotated[2]],
      rotation: [0, 0, 0],
    };
  }
  const mat = resolveSpatialAnchorLocalMatrix(anchor, meshes, viewer);
  if (!mat) return null;
  const offset = sanitizeVec3(anchor.offset, [0, 0, 0]);
  return {position: transformPointByMat4(mat, offset), rotation: [0, 0, 0]};
}

/**
 * Projects a named scene node (plus optional local-space offset) onto 2D viewport coordinates.
 * Works with both WebGL2 and WebGPU `ThreeJsView` instances.
 */
export function projectSceneNodeToScreen(
  viewer: any,
  nodeName: string,
  offset: [number, number, number] = [0, 0, 0],
): ProjectedScreenPoint | null {
  if (!viewer || !nodeName) return null;
  const trimmed = String(nodeName).trim();
  if (!trimmed) return null;
  const safeOffset = sanitizeVec3(offset, [0, 0, 0]);
  let localPos: [number, number, number] | null = null;

  const localMat = resolveSpatialAnchorLocalMatrix(
    {kind: 'node', name: trimmed},
    viewer.meshes || [],
    viewer,
  );
  if (localMat) {
    localPos = transformPointByMat4(localMat, safeOffset);
  } else if (typeof viewer.scene?.getObjectByName === 'function') {
    const obj = viewer.scene.getObjectByName(trimmed);
    if (obj) {
      obj.updateWorldMatrix?.(true, false);
      const e = obj.matrixWorld?.elements;
      if (e && e.length === 16) {
        const worldPos = transformPointByMat4(e, safeOffset);
        const root = viewer.modelRootMatrix as Float32Array | undefined;
        if (root && root.length === 16) {
          const invRoot = mat4Create();
          localPos = mat4Invert(invRoot, root)
            ? transformPointByMat4(invRoot, worldPos)
            : worldPos;
        } else {
          localPos = worldPos;
        }
      }
    }
  }

  if (!localPos || typeof viewer.projectPointToScreen !== 'function') {
    return null;
  }
  const proj = viewer.projectPointToScreen(localPos);
  if (!proj || !Number.isFinite(proj.x + proj.y)) return null;
  return {
    x: proj.x,
    y: proj.y,
    z: Number.isFinite(proj.z) ? proj.z : 0,
    visible: Boolean(proj.visible),
  };
}

export function parseSlotAttributes(el: HTMLElement): {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  dpi: number;
  traits: XRMeshTraits;
  anchor?: SpatialPanelAnchor;
  widthMeters?: number;
  maxHeightMeters?: number;
} {
  const position = parseVec3Attr(el.getAttribute('data-xr-position'), [0, 1.4, -0.8]);

  const rotParts = parseVec3Attr(el.getAttribute('data-xr-rotation'), [0, 0, 0]);
  const rotation: [number, number, number] = [
    (rotParts[0] * Math.PI) / 180,
    (rotParts[1] * Math.PI) / 180,
    (rotParts[2] * Math.PI) / 180,
  ];

  const scaleAttr = el.getAttribute('data-xr-scale') || '1';
  const scaleParts = scaleAttr
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const sVal = Number.isFinite(scaleParts[0]) ? scaleParts[0] : 1;
  const scale: [number, number, number] = [sVal, sVal, sVal];

  const dpi = Math.max(100, Number(el.getAttribute('data-xr-dpi')) || DEFAULT_SPATIAL_PANEL_DPI);

  const traits: XRMeshTraits = {};
  if (
    typeof el.hasAttribute === 'function' &&
    el.hasAttribute('data-xr-grab')
  ) {
    const val = el.getAttribute('data-xr-grab');
    traits.grab = val === '1-hand' || val === '2-hand' ? val : val !== 'false';
  }
  if (el.hasAttribute?.('data-xr-billboard')) {
    const val = el.getAttribute('data-xr-billboard') as any;
    traits.billboard =
      val === 'cylindrical' || val === 'spherical' || val === 'capsule'
        ? val
        : val !== 'false'
          ? 'capsule'
          : false;
  }
  if (el.hasAttribute?.('data-xr-follow')) {
    traits.follow = el.getAttribute('data-xr-follow') || 'head';
  }
  if (el.hasAttribute?.('data-xr-anchor')) {
    traits.anchor = (el.getAttribute('data-xr-anchor') as any) || 'horizontal';
  }
  if (scaleParts.length >= 2) {
    traits.scale = {min: scaleParts[0], max: scaleParts[1]};
  }

  let anchor: SpatialPanelAnchor | undefined;
  const anchorNode = el.getAttribute?.('data-xr-anchor-node')?.trim();
  const anchorSlot = el.getAttribute?.('data-xr-anchor-slot')?.trim();
  const offset = parseVec3Attr(el.getAttribute?.('data-xr-offset') ?? null, [0, 0, 0]);
  if (anchorNode) {
    anchor = {kind: 'node', name: anchorNode, offset};
  } else if (anchorSlot) {
    anchor = {kind: 'slot', name: anchorSlot, offset};
  }

  const rawWidthM = Number(el.getAttribute?.('data-xr-width-meters'));
  const rawMaxHeightM = Number(el.getAttribute?.('data-xr-max-height-meters'));
  const widthMeters = Number.isFinite(rawWidthM) && rawWidthM > 0
    ? clampFinite(rawWidthM, DEFAULT_SPATIAL_PANEL_WIDTH_METERS, MIN_SPATIAL_PANEL_METERS, MAX_SPATIAL_PANEL_METERS)
    : undefined;
  const maxHeightMeters = Number.isFinite(rawMaxHeightM) && rawMaxHeightM > 0
    ? clampFinite(rawMaxHeightM, DEFAULT_SPATIAL_PANEL_MAX_HEIGHT_METERS, MIN_SPATIAL_PANEL_METERS, MAX_SPATIAL_PANEL_METERS)
    : undefined;

  return {position, rotation, scale, dpi, traits, anchor, widthMeters, maxHeightMeters};
}

function buildQuadPositions(widthMeters: number, heightMeters: number): Float32Array {
  const hw = widthMeters * 0.5;
  const hh = heightMeters * 0.5;
  return new Float32Array([
    -hw, -hh, 0,
    hw, -hh, 0,
    hw, hh, 0,
    -hw, hh, 0,
  ]);
}

function measureElementDimensions(
  el: HTMLElement,
  dpi: number,
  widthMetersOverride?: number,
  maxHeightMetersOverride?: number,
): {widthPx: number; heightPx: number; widthMeters: number; heightMeters: number} {
  const rect =
    typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : {width: 0, height: 0};
  const styleWidth = parseInt(el.style?.width || '0', 10);
  const styleHeight = parseInt(el.style?.height || '0', 10);
  const rawWidthPx = Math.max(64, rect.width || styleWidth || 320);
  const rawHeightPx = Math.max(48, rect.height || styleHeight || 180);

  let widthMeters = widthMetersOverride ?? rawWidthPx / dpi;
  let heightMeters: number;
  if (widthMetersOverride !== undefined) {
    const aspect = rawHeightPx / Math.max(1, rawWidthPx);
    heightMeters = Math.min(
      maxHeightMetersOverride ?? MAX_SPATIAL_PANEL_METERS,
      Math.max(MIN_SPATIAL_PANEL_METERS, widthMeters * aspect),
    );
  } else {
    heightMeters = rawHeightPx / dpi;
    if (maxHeightMetersOverride !== undefined) {
      heightMeters = Math.min(maxHeightMetersOverride, heightMeters);
    }
  }

  const targetWidthPx = widthMetersOverride !== undefined
    ? Math.max(64, Math.round(widthMeters * dpi))
    : rawWidthPx;
  const targetHeightPx = widthMetersOverride !== undefined
    ? Math.max(48, Math.round(heightMeters * dpi))
    : rawHeightPx;

  return {
    widthPx: Math.min(MAX_SPATIAL_SLOT_DIMENSION, targetWidthPx),
    heightPx: Math.min(MAX_SPATIAL_SLOT_DIMENSION, targetHeightPx),
    widthMeters,
    heightMeters,
  };
}

export class XRSpatialSlotManager {
  private entries: SpatialSlotEntry[] = [];
  private lastViewer: any = null;
  private nextAutoId = 0;
  public onPanelTraitsChanged?: (mesh: any) => void;

  public get hasSlots(): boolean {
    return this.entries.length > 0;
  }

  /** Returns `true` only when at least one slot needs per-frame updates or re-rasterization. */
  public hasDynamicWork(): boolean {
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.dirty) return true;
      const spec = e.spec;
      if (spec) {
        if (spec.anchor.kind !== 'world') return true;
        if (spec.billboard !== 'none' || spec.movable) return true;
      }
      const xr = e.meshGpu?.userData?.xr ?? e.meshGpu?.extras?.xr;
      if (xr && (xr.billboard || xr.follow || xr.grab || xr.anchor)) return true;
    }
    return false;
  }

  public getPanel(id: string): SpatialSlotEntry | undefined {
    const key = String(id || '').trim();
    if (!key) return undefined;
    return this.entries.find((e) => e.id === key);
  }

  public listPanels(): NormalizedSpatialPanelSpec[] {
    return this.entries
      .filter((e): e is SpatialSlotEntry & {spec: NormalizedSpatialPanelSpec} =>
        Boolean(e.programmatic && e.spec),
      )
      .map((e) => ({
        ...e.spec,
        anchor: cloneSpatialPanelAnchor(e.spec.anchor),
      }));
  }

  /**
   * Programmatically mounts any DOM element (e.g. an Aether container, React/Vue root, or
   * plain HTML card) as a 3D stereo spatial panel in the scene.
   */
  public mountPanel(
    spec: SpatialPanelSpec,
    element: HTMLElement,
    viewer?: any,
  ): SpatialPanelHandle {
    const normalized = normalizeSpatialPanelSpec(spec);
    const activeViewer = viewer ?? this.lastViewer;
    if (activeViewer) this.lastViewer = activeViewer;

    // Replace any existing panel with the same id cleanly so repeated mounts never leak GPU memory.
    const existingIdx = this.entries.findIndex((e) => e.id === normalized.id);
    if (existingIdx !== -1) {
      const prev = this.entries[existingIdx];
      this.removeEntry(prev, activeViewer);
      this.entries.splice(existingIdx, 1);
    }

    const entry = this.createProgrammaticEntry(normalized, element, activeViewer);
    this.entries.push(entry);
    if (activeViewer) {
      this.attachEntryToViewer(entry, activeViewer);
      this.rasterizeSlotToTexture(entry, activeViewer.gl);
      entry.dirty = false;
      activeViewer.requestRender?.();
    }

    return {
      id: normalized.id,
      element,
      update: (patch) => {
        if (!this.entries.includes(entry)) return;
        this.updatePanel(normalized.id, patch, activeViewer ?? this.lastViewer);
      },
      markDirty: () => {
        if (!this.entries.includes(entry)) return;
        entry.dirty = true;
        (activeViewer ?? this.lastViewer)?.requestRender?.();
      },
      unmount: () => {
        if (!this.entries.includes(entry)) return;
        this.unmountPanel(normalized.id, activeViewer ?? this.lastViewer);
      },
    };
  }

  /** Updates a programmatically mounted spatial panel's spec in place. */
  public updatePanel(
    id: string,
    patch: Partial<Omit<SpatialPanelSpec, 'id'>>,
    viewer?: any,
  ): boolean {
    const key = String(id || '').trim();
    const entry = this.entries.find((e) => e.id === key && e.programmatic && e.spec);
    if (!entry || !entry.spec) return false;
    const activeViewer = viewer ?? this.lastViewer;
    if (activeViewer) this.lastViewer = activeViewer;

    const next = normalizeSpatialPanelSpec({
      ...entry.spec,
      ...patch,
      id: entry.spec.id,
      anchor: patch.anchor ?? entry.spec.anchor,
    });
    entry.spec = next;
    if (patch.anchor !== undefined) {
      entry.userLocalOffset = undefined;
      entry.wasGrabbing = false;
    }

    const traits = buildTraitsForPanelSpec(next);
    entry.meshGpu.extras = {xr: traits};
    entry.meshGpu.userData = {xr: traits};
    this.onPanelTraitsChanged?.(entry.meshGpu);

    const dims = measureElementDimensions(
      entry.element,
      next.dpi,
      next.widthMeters,
      next.maxHeightMeters,
    );
    const sizeChanged =
      Math.abs(dims.widthMeters - entry.widthMeters) > 1e-4 ||
      Math.abs(dims.heightMeters - entry.heightMeters) > 1e-4 ||
      dims.widthPx !== entry.widthPx ||
      dims.heightPx !== entry.heightPx;
    if (sizeChanged) {
      entry.widthPx = dims.widthPx;
      entry.heightPx = dims.heightPx;
      entry.widthMeters = dims.widthMeters;
      entry.heightMeters = dims.heightMeters;
      const prim = entry.meshGpu.primitives?.[0];
      if (prim) {
        prim.positions = buildQuadPositions(dims.widthMeters, dims.heightMeters);
        prim._boundingSphere = undefined;
        prim._threeDirty = true;
        const gl = activeViewer?.gl as WebGL2RenderingContext | undefined;
        if (gl && prim.buffers?.[0]) {
          try {
            gl.bindBuffer(gl.ARRAY_BUFFER, prim.buffers[0]);
            gl.bufferData(gl.ARRAY_BUFFER, prim.positions, gl.STATIC_DRAW);
          } catch (_) {}
        }
      }
      entry.dirty = true;
    }

    if (next.anchor.kind === 'world') {
      entry.meshGpu.visible = true;
      this.applyPoseToMesh(
        entry.meshGpu,
        next.anchor.position,
        next.anchor.rotation ?? [0, 0, 0],
        extractScale(entry.meshGpu.transform),
      );
    } else if (next.anchor.kind === 'head') {
      entry.meshGpu.visible = true;
      const resolved = resolveSpatialPanelAnchorPose(
        next.anchor,
        activeViewer?.meshes || [],
        undefined,
        activeViewer,
      );
      if (resolved) {
        this.applyPositionPreservingOrientation(entry.meshGpu, resolved.position);
      }
    } else if (activeViewer) {
      const resolved = resolveSpatialPanelAnchorPose(
        next.anchor,
        activeViewer.meshes || [],
        undefined,
        activeViewer,
      );
      if (resolved) {
        entry.meshGpu.visible = true;
        this.applyPositionPreservingOrientation(entry.meshGpu, resolved.position);
      } else {
        entry.meshGpu.visible = false;
      }
    }

    if (entry.dirty && activeViewer) {
      this.rasterizeSlotToTexture(entry, activeViewer.gl);
      entry.dirty = false;
    }

    activeViewer?.requestRender?.();
    return true;
  }

  /** Unmounts a programmatically mounted spatial panel and releases its GPU resources. */
  public unmountPanel(id: string, viewer?: any): boolean {
    const key = String(id || '').trim();
    const idx = this.entries.findIndex((e) => e.id === key && e.programmatic);
    if (idx === -1) return false;
    const activeViewer = viewer ?? this.lastViewer;
    const [entry] = this.entries.splice(idx, 1);
    this.removeEntry(entry, activeViewer);
    activeViewer?.requestRender?.();
    return true;
  }

  /**
   * Updates transforms of `node`- and `slot`-anchored panels from target scene nodes each frame.
   * Preserves rotation (so billboard slerp reaches target) and scale, and retains any user
   * release offset when a `movable` panel is dragged and let go.
   */
  public updateAnchoredTransforms(
    viewer: any,
    _headPose?: XRPose6DoF,
    isGrabbing?: (mesh: any) => boolean,
  ): void {
    if (!viewer || this.entries.length === 0) return;
    const meshes: any[] = viewer.meshes || [];
    for (const entry of this.entries) {
      const anchor = entry.spec?.anchor;
      if (!anchor || (anchor.kind !== 'node' && anchor.kind !== 'slot')) continue;
      const mat = resolveSpatialAnchorLocalMatrix(anchor, meshes, viewer);
      if (!mat) {
        entry.meshGpu.visible = false;
        continue;
      }
      entry.meshGpu.visible = true;

      const nowGrabbing = Boolean(isGrabbing?.(entry.meshGpu));
      if (nowGrabbing) {
        entry.wasGrabbing = true;
        continue;
      }
      if (entry.wasGrabbing) {
        entry.wasGrabbing = false;
        const curPos = extractPosition(entry.meshGpu.transform);
        const invMat = mat4Create();
        const matF32 = mat instanceof Float32Array ? mat : new Float32Array(mat);
        if (mat4Invert(invMat, matF32)) {
          entry.userLocalOffset = transformPointByMat4(invMat, curPos);
        }
      }

      const effectiveOffset =
        entry.userLocalOffset ?? sanitizeVec3(anchor.offset, [0, 0, 0]);
      const pos = transformPointByMat4(mat, effectiveOffset);
      this.applyPositionPreservingOrientation(entry.meshGpu, pos);
    }
  }

  public syncSlots(hostElement: any, viewer: any): SpatialSlotEntry[] {
    if (!viewer) return [];
    this.lastViewer = viewer;
    const slotElements: HTMLElement[] = Array.from(
      hostElement?.querySelectorAll?.('[slot="spatial"]') || [],
    );

    // Clean up removed declarative DOM slots (keep programmatically mounted panels intact).
    this.entries = this.entries.filter((entry) => {
      if (!entry.programmatic && !slotElements.includes(entry.element)) {
        this.removeEntry(entry, viewer);
        return false;
      }
      return true;
    });

    for (const el of slotElements) {
      let existing = this.entries.find((e) => !e.programmatic && e.element === el);
      if (!existing) {
        existing = this.createSlotEntry(el, viewer);
        this.entries.push(existing);
      } else {
        this.attachEntryToViewer(existing, viewer);
      }
    }

    // Ensure every entry (both declarative and programmatic) is attached & rasterized.
    for (const entry of this.entries) {
      this.attachEntryToViewer(entry, viewer);
      if (entry.dirty) {
        this.rasterizeSlotToTexture(entry, viewer.gl);
        entry.dirty = false;
      }
    }

    return this.entries;
  }

  private attachEntryToViewer(entry: SpatialSlotEntry, viewer: any): void {
    if (Array.isArray(viewer?.meshes) && !viewer.meshes.includes(entry.meshGpu)) {
      viewer.meshes.push(entry.meshGpu);
    }
  }

  private removeEntry(entry: SpatialSlotEntry, viewer: any): void {
    this.deleteEntryGpuResources(entry, viewer?.gl);
    const idx = viewer?.meshes?.indexOf(entry.meshGpu) ?? -1;
    if (idx !== -1) viewer.meshes.splice(idx, 1);
  }

  private applyPoseToMesh(
    meshGpu: any,
    position: [number, number, number],
    rotation: [number, number, number],
    scale: [number, number, number] = [1, 1, 1],
  ): void {
    const quat = quatFromEulerYXZ(rotation[0], rotation[1], rotation[2]);
    mat4FromRotationTranslationScale(meshGpu.transform, quat, position, scale);
    mat3NormalFromMat4(meshGpu.normalMatrix, meshGpu.transform);
  }

  private applyPositionPreservingOrientation(
    meshGpu: any,
    position: [number, number, number],
  ): void {
    const quat = extractQuaternion(meshGpu.transform);
    const scale = extractScale(meshGpu.transform);
    mat4FromRotationTranslationScale(meshGpu.transform, quat, position, scale);
    mat3NormalFromMat4(meshGpu.normalMatrix, meshGpu.transform);
  }

  private buildMeshGpu(
    name: string,
    el: HTMLElement,
    widthMeters: number,
    heightMeters: number,
    position: [number, number, number],
    rotation: [number, number, number],
    scale: [number, number, number],
    traits: XRMeshTraits,
    gl: WebGL2RenderingContext | undefined,
  ): any {
    const positions = buildQuadPositions(widthMeters, heightMeters);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

    let vao: WebGLVertexArrayObject | null = null;
    let tex: WebGLTexture | null = null;
    const buffers: WebGLBuffer[] = [];

    if (gl && typeof gl.createVertexArray === 'function') {
      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const posBuf = gl.createBuffer()!;
      buffers.push(posBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

      const normBuf = gl.createBuffer()!;
      buffers.push(normBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

      const uvBuf = gl.createBuffer()!;
      buffers.push(uvBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

      const idxBuf = gl.createBuffer()!;
      buffers.push(idxBuf);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      gl.bindVertexArray(null);

      tex = gl.createTexture();
      if (tex) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([30, 35, 45, 235]),
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
    }

    const transform = mat4Create();
    const quat = quatFromEulerYXZ(rotation[0], rotation[1], rotation[2]);
    mat4FromRotationTranslationScale(transform, quat, position, scale);
    const normalMatrix = new Float32Array(9);
    mat3NormalFromMat4(normalMatrix, transform);

    return {
      name,
      nodeIndex: -1,
      visible: true,
      isSpatialSlot: true,
      spatialElement: el,
      transform,
      normalMatrix,
      extras: {xr: traits},
      userData: {xr: traits},
      primitives: [
        {
          vao,
          indexCount: indices.length,
          indexType: gl ? gl.UNSIGNED_SHORT : 5123,
          baseColor: [1, 1, 1, 0.96] as [number, number, number, number],
          metallic: 0.0,
          roughness: 0.4,
          clearcoat: 0.0,
          clearcoatRoughness: 0.04,
          positions,
          normals,
          uvs,
          indices,
          texture: tex,
          metallicRoughnessTexture: null,
          normalTexture: null,
          occlusionTexture: null,
          emissiveTexture: null,
          emissiveFactor: [0, 0, 0] as [number, number, number],
          normalScale: 1.0,
          occlusionStrength: 1.0,
          alphaMode: 'BLEND',
          doubleSided: true,
          buffers,
        },
      ],
    };
  }

  private attachMutationObserver(entry: SpatialSlotEntry): void {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      entry.dirty = true;
    });
    try {
      observer.observe(entry.element, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    } catch (_) {}
    entry.observer = observer;
  }

  private createProgrammaticEntry(
    spec: NormalizedSpatialPanelSpec,
    el: HTMLElement,
    viewer: any,
  ): SpatialSlotEntry {
    const dims = measureElementDimensions(
      el,
      spec.dpi,
      spec.widthMeters,
      spec.maxHeightMeters,
    );
    const traits = buildTraitsForPanelSpec(spec);
    const resolved = resolveSpatialPanelAnchorPose(
      spec.anchor,
      viewer?.meshes || [],
      undefined,
      viewer,
    );
    const initialPose = resolved ?? {
      position: [0, 1.4, -0.8] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
    };

    const meshGpu = this.buildMeshGpu(
      `spatial_panel_${spec.id}`,
      el,
      dims.widthMeters,
      dims.heightMeters,
      initialPose.position,
      initialPose.rotation,
      [1, 1, 1],
      traits,
      viewer?.gl,
    );
    if (
      (spec.anchor.kind === 'node' || spec.anchor.kind === 'slot') &&
      resolved === null
    ) {
      meshGpu.visible = false;
    }

    const entry: SpatialSlotEntry = {
      id: spec.id,
      programmatic: true,
      spec,
      element: el,
      meshGpu,
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      widthMeters: dims.widthMeters,
      heightMeters: dims.heightMeters,
      dirty: true,
      observer: null,
    };
    this.attachMutationObserver(entry);
    return entry;
  }

  private createSlotEntry(el: HTMLElement, viewer: any): SpatialSlotEntry {
    const {
      position,
      rotation,
      scale,
      dpi,
      traits,
      anchor,
      widthMeters: widthOverride,
      maxHeightMeters: maxHeightOverride,
    } = parseSlotAttributes(el);
    const dims = measureElementDimensions(el, dpi, widthOverride, maxHeightOverride);
    const autoIdx = this.nextAutoId++;
    const id = el.id || `spatial_slot_${autoIdx}`;
    const meshName = el.id ? `spatial_slot_${el.id}` : `spatial_slot_${autoIdx}`;

    let initialPos = position;
    let initialRot = rotation;
    let anchorResolved = true;
    if (anchor) {
      const resolved = resolveSpatialPanelAnchorPose(
        anchor,
        viewer?.meshes || [],
        undefined,
        viewer,
      );
      if (resolved) {
        initialPos = resolved.position;
        initialRot = resolved.rotation;
      } else {
        anchorResolved = false;
      }
    }

    const meshGpu = this.buildMeshGpu(
      meshName,
      el,
      dims.widthMeters,
      dims.heightMeters,
      initialPos,
      initialRot,
      scale,
      traits,
      viewer?.gl,
    );
    if (!anchorResolved) {
      meshGpu.visible = false;
    }

    if (Array.isArray(viewer?.meshes)) {
      viewer.meshes.push(meshGpu);
    }

    const entry: SpatialSlotEntry = {
      id,
      programmatic: false,
      spec: anchor
        ? normalizeSpatialPanelSpec({
            id,
            anchor,
            widthMeters: dims.widthMeters,
            maxHeightMeters: dims.heightMeters,
            dpi,
            movable: Boolean(traits.grab),
          })
        : undefined,
      element: el,
      meshGpu,
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      widthMeters: dims.widthMeters,
      heightMeters: dims.heightMeters,
      dirty: true,
      observer: null,
    };
    this.attachMutationObserver(entry);
    return entry;
  }

  private rasterizeSlotToTexture(
    entry: SpatialSlotEntry,
    gl: WebGL2RenderingContext | undefined,
  ): void {
    if (typeof document === 'undefined') return;
    const tex = entry.meshGpu.primitives?.[0]?.texture;

    const targetW = Math.min(
      MAX_SPATIAL_SLOT_DIMENSION,
      Math.max(64, entry.widthPx),
    );
    const targetH = Math.min(
      MAX_SPATIAL_SLOT_DIMENSION,
      Math.max(48, entry.heightPx),
    );

    let canvas = entry.canvas;
    let sizeChanged = false;
    if (!canvas || canvas.width !== targetW || canvas.height !== targetH) {
      // Allocate a fresh canvas on resize so ThreeJsView (WebGL2 & WebGPU) disposes
      // and recreates its immutable GPU texture cleanly instead of uploading mismatched dimensions.
      canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      entry.canvas = canvas;
      sizeChanged = true;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 1. Immediate procedural 2D canvas render of card background & child text/buttons
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(22, 26, 36, 0.92)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = 'rgba(120, 160, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px sans-serif';
    const textLines = (entry.element.textContent || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    let y = 28;
    for (const line of textLines.slice(0, 6)) {
      ctx.fillText(line.slice(0, 42), 16, y);
      y += 24;
    }

    // Expose rasterized 2D canvas for ThreeJsView CanvasTexture syncing (WebGL2 & WebGPU).
    entry.meshGpu.spatialCanvas = canvas;
    entry.meshGpu.spatialCanvasDirty = true;

    if (!gl || !tex) return;
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (
        !entry.texAllocated ||
        sizeChanged ||
        typeof gl.texSubImage2D !== 'function'
      ) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          canvas,
        );
        entry.texAllocated = true;
      } else {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          canvas,
        );
      }
    } catch (_) {}
  }

  /**
   * Maps a 3D raycast UV hit `(u, v)` on a spatial quad to the corresponding child DOM element
   * and dispatches synthetic pointer/click events.
   */
  public handleHit(
    hit: XRInputHit,
    eventType: 'pointerdown' | 'pointerup' | 'pointermove' | 'click' = 'click',
  ): HTMLElement | null {
    const entry = this.entries.find((e) => e.meshGpu === hit.mesh);
    if (!entry) return null;

    const [u, v] = hit.uv;
    const parentRect =
      typeof entry.element.getBoundingClientRect === 'function'
        ? entry.element.getBoundingClientRect()
        : {left: 0, top: 0, width: entry.widthPx, height: entry.heightPx};
    const cssW = parentRect.width > 0 ? parentRect.width : entry.widthPx;
    const cssH = parentRect.height > 0 ? parentRect.height : entry.heightPx;
    const localX = u * cssW;
    const localY = (1 - v) * cssH;

    const interactiveChildren = Array.from(
      entry.element.querySelectorAll?.(
        'button, input, select, a, [role="button"], [data-xr-action]',
      ) || [],
    ) as HTMLElement[];

    let targetEl: HTMLElement = entry.element;
    if (interactiveChildren.length > 0) {
      for (const child of interactiveChildren) {
        const r =
          typeof child.getBoundingClientRect === 'function'
            ? child.getBoundingClientRect()
            : null;
        if (r && r.width > 0 && r.height > 0) {
          const cx = r.left - parentRect.left;
          const cy = r.top - parentRect.top;
          if (
            localX >= cx &&
            localX <= cx + r.width &&
            localY >= cy &&
            localY <= cy + r.height
          ) {
            targetEl = child;
            break;
          }
        } else {
          const idx = Math.min(
            interactiveChildren.length - 1,
            Math.floor((1 - v) * interactiveChildren.length),
          );
          targetEl = interactiveChildren[Math.max(0, idx)];
          break;
        }
      }
    }

    if (typeof targetEl.click === 'function' && eventType === 'click') {
      targetEl.click();
    } else if (
      typeof targetEl.dispatchEvent === 'function' &&
      typeof Event !== 'undefined'
    ) {
      targetEl.dispatchEvent(new Event(eventType, {bubbles: true}));
    }

    if (eventType !== 'pointermove') {
      entry.dirty = true;
    }
    return targetEl;
  }

  private deleteEntryGpuResources(
    entry: SpatialSlotEntry,
    gl?: WebGL2RenderingContext | null,
  ): void {
    entry.observer?.disconnect();
    entry.observer = null;
    entry.canvas = null;
    if (entry.meshGpu) {
      entry.meshGpu.spatialCanvas = null;
      entry.meshGpu.spatialCanvasDirty = false;
    }
    if (!gl) return;
    const prim = entry.meshGpu?.primitives?.[0];
    if (!prim) return;
    if (prim.texture && typeof gl.deleteTexture === 'function') {
      gl.deleteTexture(prim.texture);
      prim.texture = null;
    }
    if (Array.isArray(prim.buffers) && typeof gl.deleteBuffer === 'function') {
      for (const buf of prim.buffers) {
        if (buf) gl.deleteBuffer(buf);
      }
      prim.buffers = [];
    }
    if (prim.vao && typeof gl.deleteVertexArray === 'function') {
      gl.deleteVertexArray(prim.vao);
      prim.vao = null;
    }
  }

  public dispose(gl?: WebGL2RenderingContext | null): void {
    const meshes: any[] | undefined = this.lastViewer?.meshes;
    for (const entry of this.entries) {
      this.deleteEntryGpuResources(entry, gl ?? this.lastViewer?.gl);
      if (Array.isArray(meshes)) {
        const idx = meshes.indexOf(entry.meshGpu);
        if (idx !== -1) meshes.splice(idx, 1);
      }
    }
    this.entries = [];
    this.lastViewer = null;
  }
}
