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
import type {XRInputHit, XRSpatialPointerContext} from './xr-input';
import {paintSpatialPanelDOM} from './xr-spatial-painter';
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
  /** Prefer WebXR compositor `XRQuadLayer` when available (default `true`). */
  preferQuadLayer?: boolean;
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
  preferQuadLayer: boolean;
}

/** Model-local position and unit quaternion of a mounted spatial panel. */
export interface SpatialPanelPose {
  position: [number, number, number];
  quaternion: [number, number, number, number];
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
  cssWidthPx: number;
  cssHeightPx: number;
  widthMeters: number;
  heightMeters: number;
  dirty: boolean;
  observer: MutationObserver | null;
  domCleanup?: () => void;
  canvas?: HTMLCanvasElement | null;
  texAllocated?: boolean;
  wasGrabbing?: boolean;
  userLocalOffset?: [number, number, number];
  hoveredElement?: HTMLElement | null;
  activeElement?: HTMLElement | null;
  hoverUV?: [number, number] | null;
  hoverByHand?: Map<string, {el: HTMLElement | null; uv: [number, number]}>;
  activeByHand?: Map<string, HTMLElement>;
  lastControlFingerprint?: string;
  lastFingerprintCheckMs?: number;
  quadLayer?: any | null;
  quadLayerW?: number;
  quadLayerH?: number;
  quadLayerDirty?: boolean;
  quadLayerReady?: boolean;
  logicalVisible?: boolean;
  declarativeDpi?: number;
  declarativeWidthOverride?: number;
  declarativeMaxHeightOverride?: number;
}

/**
 * Computes auto-fitted physical panel height in meters from content aspect ratio,
 * clamped to `[MIN_SPATIAL_PANEL_METERS, maxHeightMeters]` (parity with Swift & Kotlin).
 */
export function fitPanelHeightMeters(
  widthMeters: number,
  maxHeightMeters: number,
  contentWidthPx: number,
  contentHeightPx: number,
): number {
  const safeW = clampFinite(
    widthMeters,
    DEFAULT_SPATIAL_PANEL_WIDTH_METERS,
    MIN_SPATIAL_PANEL_METERS,
    MAX_SPATIAL_PANEL_METERS,
  );
  const safeMaxH = clampFinite(
    maxHeightMeters,
    DEFAULT_SPATIAL_PANEL_MAX_HEIGHT_METERS,
    MIN_SPATIAL_PANEL_METERS,
    MAX_SPATIAL_PANEL_METERS,
  );
  if (
    !Number.isFinite(contentWidthPx) ||
    !Number.isFinite(contentHeightPx) ||
    contentWidthPx <= 0 ||
    contentHeightPx <= 0
  ) {
    return safeMaxH;
  }
  const aspect = contentHeightPx / contentWidthPx;
  return Math.min(safeMaxH, Math.max(MIN_SPATIAL_PANEL_METERS, safeW * aspect));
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
  const preferQuadLayer = spec.preferQuadLayer !== false;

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
    preferQuadLayer,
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
): {
  widthPx: number;
  heightPx: number;
  cssWidthPx: number;
  cssHeightPx: number;
  widthMeters: number;
  heightMeters: number;
} {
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
    heightMeters = fitPanelHeightMeters(
      widthMeters,
      maxHeightMetersOverride ?? MAX_SPATIAL_PANEL_METERS,
      rawWidthPx,
      rawHeightPx,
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
    cssWidthPx: rawWidthPx,
    cssHeightPx: rawHeightPx,
    widthMeters,
    heightMeters,
  };
}

interface PointerCaptureState {
  entry: SpatialSlotEntry;
  targetEl: HTMLElement;
  isInteractive: boolean;
  isSlider: boolean;
  initialSliderValue: string;
  scrollContainer: HTMLElement | null;
  startLocalY: number;
  lastLocalY: number;
  scrolled: boolean;
}

const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, [role="button"], [role="slider"], [role="switch"], [data-xr-action]';
const SCROLL_DRAG_THRESHOLD_PX = 6;
const INTERACTIVE_SCROLL_DRAG_THRESHOLD_PX = 14;
const THUMBSTICK_SCROLL_PX_PER_SEC = 360;
const FINGERPRINT_POLL_INTERVAL_MS = 100;

function isRangeInput(el: any): boolean {
  return (
    String(el?.tagName || '').toUpperCase() === 'INPUT' &&
    String(el?.type || '').toLowerCase() === 'range'
  );
}

function isScrollableElement(el: any): boolean {
  if (!el || typeof el !== 'object') return false;
  const sh = Number(el.scrollHeight || 0);
  const ch = Number(el.clientHeight || 0);
  if (!(sh > ch + 1)) return false;
  if (typeof getComputedStyle === 'function') {
    try {
      const cs = getComputedStyle(el);
      const oy = cs?.overflowY || cs?.overflow || '';
      return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
    } catch (_) {}
  }
  const oy = el.style?.overflowY || el.style?.overflow || '';
  return !oy || oy === 'auto' || oy === 'scroll' || oy === 'overlay';
}

function computeControlFingerprint(el: HTMLElement): string {
  const rect =
    typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : null;
  let fp = `${Math.round(rect?.width || 0)}x${Math.round(rect?.height || 0)}:${Math.round((el as any).scrollTop || 0)}`;
  const controls = el.querySelectorAll?.('input, select, textarea, [role="switch"]');
  if (controls && controls.length > 0) {
    const count = Math.min(controls.length, 64);
    for (let i = 0; i < count; i++) {
      const c = controls[i] as any;
      const aria = c.getAttribute?.('aria-checked') ?? '';
      fp += `|${c.value ?? ''}:${c.checked ? 1 : 0}:${c.disabled ? 1 : 0}:${aria}`;
    }
  }
  return fp;
}

function dispatchSyntheticDOMEvent(target: any, type: string): void {
  if (!target || typeof target.dispatchEvent !== 'function' || typeof Event === 'undefined') {
    return;
  }
  const bubbles = type !== 'pointerenter' && type !== 'pointerleave';
  try {
    target.dispatchEvent(new Event(type, {bubbles, composed: true}));
  } catch (_) {
    try {
      target.dispatchEvent(new Event(type, {bubbles}));
    } catch (_) {}
  }
}

function formatSliderNumber(val: number, step: number): string {
  if (step > 0 && Math.abs(val) < step * 1e-6) return '0';
  if (Math.abs(val) < 1e-12) return '0';
  if (step > 0) {
    const stepStr = String(step);
    const dot = stepStr.indexOf('.');
    const decimals = dot >= 0 ? Math.min(10, stepStr.length - dot - 1) : 0;
    if (decimals > 0) {
      return String(parseFloat(val.toFixed(decimals)));
    }
    return String(Math.round(val));
  }
  return String(parseFloat(val.toPrecision(12)));
}

function updateRangeSliderValue(
  slider: any,
  localX: number,
  parentRect: {left: number; width: number},
): boolean {
  const r =
    typeof slider.getBoundingClientRect === 'function'
      ? slider.getBoundingClientRect()
      : null;
  const sx = r && r.width > 0 ? r.left - parentRect.left : 0;
  const sw = r && r.width > 0 ? r.width : Math.max(1, parentRect.width);
  const sh = r && r.height > 0 ? r.height : 20;
  // Align horizontal track endpoints with paintSlider's thumb radius inset.
  const thumbR = Math.max(5, Math.min(10, sh * 0.42));
  const trackX = sw > thumbR * 2 + 4 ? sx + thumbR : sx;
  const trackW = sw > thumbR * 2 + 4 ? sw - thumbR * 2 : sw;
  const t = Math.max(0, Math.min(1, (localX - trackX) / Math.max(1, trackW)));

  const min = Number.isFinite(parseFloat(slider.min)) ? parseFloat(slider.min) : 0;
  const max = Number.isFinite(parseFloat(slider.max)) ? parseFloat(slider.max) : 100;
  const span = max > min ? max - min : 1;
  let nextVal = min + t * span;
  const rawStep = String(slider.step ?? '').trim().toLowerCase();
  let effectiveStep = 0;
  if (rawStep !== 'any') {
    const parsed = rawStep ? parseFloat(rawStep) : 1;
    effectiveStep = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    const maxStepped = min + Math.floor((max - min + 1e-9) / effectiveStep) * effectiveStep;
    nextVal = min + Math.round((nextVal - min) / effectiveStep) * effectiveStep;
    nextVal = Math.min(maxStepped >= min ? maxStepped : max, Math.max(min, nextVal));
  } else {
    nextVal = Math.min(max, Math.max(min, nextVal));
  }
  const formatted = formatSliderNumber(nextVal, effectiveStep);
  if (String(slider.value) === formatted) return false;
  slider.value = formatted;
  dispatchSyntheticDOMEvent(slider, 'input');
  return true;
}

function activateInteractiveControl(targetEl: any): void {
  if (!targetEl) return;
  // Native `<select>` popups cannot open inside immersive WebXR; cycle options cleanly.
  if (String(targetEl.tagName || '').toUpperCase() === 'SELECT') {
    const opts = targetEl.options;
    const len = opts?.length ?? 0;
    if (len > 0) {
      const cur = typeof targetEl.selectedIndex === 'number' ? targetEl.selectedIndex : 0;
      targetEl.selectedIndex = (cur + 1) % len;
      if (opts[targetEl.selectedIndex]?.value !== undefined) {
        targetEl.value = opts[targetEl.selectedIndex].value;
      }
      dispatchSyntheticDOMEvent(targetEl, 'input');
      dispatchSyntheticDOMEvent(targetEl, 'change');
      return;
    }
  }
  if (typeof targetEl.click === 'function') {
    targetEl.click();
  } else {
    dispatchSyntheticDOMEvent(targetEl, 'click');
  }
}

interface SlotManagerRuntime {
  pointerCaptures: Map<string, PointerCaptureState>;
  hoverHands: Map<string, SpatialSlotEntry>;
  quadBindingSession: any;
  quadBinding: any;
  quadLayersUnsupported: boolean;
  activeQuadLayers: any[];
  quadScratchCanvas: HTMLCanvasElement | null;
}

const slotRuntimeState = new WeakMap<XRSpatialSlotManager, SlotManagerRuntime>();

function getSlotRuntime(mgr: XRSpatialSlotManager): SlotManagerRuntime {
  let st = slotRuntimeState.get(mgr);
  if (!st) {
    st = {
      pointerCaptures: new Map(),
      hoverHands: new Map(),
      quadBindingSession: null,
      quadBinding: null,
      quadLayersUnsupported: false,
      activeQuadLayers: [],
      quadScratchCanvas: null,
    };
    slotRuntimeState.set(mgr, st);
  }
  return st;
}

function getPanelCssMetrics(entry: SpatialSlotEntry): {
  parentRect: {left: number; top: number; width: number; height: number};
  cssW: number;
  cssH: number;
} {
  const raw =
    typeof entry.element.getBoundingClientRect === 'function'
      ? entry.element.getBoundingClientRect()
      : {left: 0, top: 0, width: entry.cssWidthPx || entry.widthPx, height: entry.cssHeightPx || entry.heightPx};
  const cssW = raw.width > 0 ? raw.width : entry.cssWidthPx || entry.widthPx;
  const rawH = raw.height > 0 ? raw.height : entry.cssHeightPx || entry.heightPx;
  const aspectMaxH = cssW * (entry.heightMeters / Math.max(1e-4, entry.widthMeters));
  const cssH = Math.max(48, Math.min(rawH, aspectMaxH > 1 ? aspectMaxH + 0.5 : rawH));
  return {
    parentRect: {
      left: Number.isFinite(raw.left) ? raw.left : 0,
      top: Number.isFinite(raw.top) ? raw.top : 0,
      width: cssW,
      height: cssH,
    },
    cssW,
    cssH,
  };
}

function readElementStyle(el: any): Record<string, string> {
  if (typeof getComputedStyle === 'function') {
    try {
      return getComputedStyle(el) as unknown as Record<string, string>;
    } catch (_) {}
  }
  return (el?.style as Record<string, string>) || {};
}

function isPointVisibleInAncestors(
  el: any,
  rootEl: any,
  localX: number,
  localY: number,
  parentRect: {left: number; top: number; width: number; height: number},
): boolean {
  const rootCs = readElementStyle(rootEl);
  const rootInheritedPeNone = rootCs.pointerEvents === 'none';
  let cur = el;
  let depth = 0;
  while (cur && depth < 48) {
    if (cur.hidden) return false;
    const cs = readElementStyle(cur);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (
      (!rootInheritedPeNone && cs.pointerEvents === 'none') ||
      (cur !== rootEl && cur.style?.pointerEvents === 'none')
    ) {
      return false;
    }
    if (cur !== rootEl) {
      const op = parseFloat(cs.opacity);
      if (Number.isFinite(op) && op <= 0.001) return false;
    }

    if (cur !== el && typeof cur.getBoundingClientRect === 'function') {
      const ox = cs.overflowX || cs.overflow || '';
      const oy = cs.overflowY || cs.overflow || '';
      const clipX = ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll' || ox === 'overlay';
      const clipY = oy === 'hidden' || oy === 'clip' || oy === 'auto' || oy === 'scroll' || oy === 'overlay';
      if (clipX || clipY) {
        const cr = cur.getBoundingClientRect();
        if (cr && cr.width > 0 && cr.height > 0) {
          const cx = cr.left - parentRect.left;
          const cy = cr.top - parentRect.top;
          if (clipX && (localX < cx || localX > cx + cr.width)) return false;
          if (clipY && (localY < cy || localY > cy + cr.height)) return false;
        }
      }
    }
    if (cur === rootEl) break;
    cur = cur.parentElement ?? cur.parentNode;
    depth++;
  }
  return true;
}

function hitTestInteractive(
  entry: SpatialSlotEntry,
  localX: number,
  localY: number,
  parentRect: {left: number; top: number; width: number; height: number},
  vCoord: number,
): HTMLElement {
  const interactiveChildren = Array.from(
    entry.element.querySelectorAll?.(INTERACTIVE_SELECTOR) || [],
  ) as HTMLElement[];
  if (interactiveChildren.length === 0) return entry.element;

  let anyHasRect = false;
  // Walk in reverse DOM (paint) order so topmost/deepest visible control wins.
  for (let i = interactiveChildren.length - 1; i >= 0; i--) {
    const child = interactiveChildren[i];
    if ((child as any).disabled || (child as any).hidden) continue;
    const r =
      typeof child.getBoundingClientRect === 'function'
        ? child.getBoundingClientRect()
        : null;
    if (r && r.width > 0 && r.height > 0) {
      anyHasRect = true;
      const cx = r.left - parentRect.left;
      const cy = r.top - parentRect.top;
      if (
        localX >= cx &&
        localX <= cx + r.width &&
        localY >= cy &&
        localY <= cy + r.height &&
        isPointVisibleInAncestors(child, entry.element, localX, localY, parentRect)
      ) {
        return child;
      }
    }
  }
  if (anyHasRect) return entry.element;

  const idx = Math.min(
    interactiveChildren.length - 1,
    Math.floor((1 - vCoord) * interactiveChildren.length),
  );
  return interactiveChildren[Math.max(0, idx)] || entry.element;
}

function findScrollableAt(
  entry: SpatialSlotEntry,
  localX: number,
  localY: number,
  parentRect: {left: number; top: number; width: number; height: number},
): HTMLElement | null {
  const all = Array.from(entry.element.querySelectorAll?.('*') || []) as HTMLElement[];
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i];
    if (!isScrollableElement(el)) continue;
    const r =
      typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0) {
      const cx = r.left - parentRect.left;
      const cy = r.top - parentRect.top;
      if (
        localX >= cx &&
        localX <= cx + r.width &&
        localY >= cy &&
        localY <= cy + r.height &&
        isPointVisibleInAncestors(el, entry.element, localX, localY, parentRect)
      ) {
        return el;
      }
    }
  }
  return isScrollableElement(entry.element) ? entry.element : null;
}

function setEntryLogicalVisible(entry: SpatialSlotEntry, visible: boolean): void {
  entry.logicalVisible = visible;
  if (entry.meshGpu) {
    if (!visible) entry.meshGpu.renderViaQuadLayer = false;
    entry.meshGpu.visible = visible && !entry.meshGpu.renderViaQuadLayer;
  }
}

function destroyEntryQuadLayer(entry: SpatialSlotEntry): void {
  if (entry.quadLayer) {
    try {
      entry.quadLayer.destroy?.();
    } catch (_) {}
    entry.quadLayer = null;
    entry.quadLayerW = undefined;
    entry.quadLayerH = undefined;
    entry.quadLayerDirty = false;
    entry.quadLayerReady = false;
  }
}

function syncDerivedPointerFields(entry: SpatialSlotEntry): void {
  let latestHoverEl: HTMLElement | null = null;
  let latestHoverUV: [number, number] | null = null;
  if (entry.hoverByHand) {
    for (const h of entry.hoverByHand.values()) {
      latestHoverEl = h.el;
      latestHoverUV = h.uv;
    }
  }
  entry.hoveredElement = latestHoverEl;
  entry.hoverUV = latestHoverUV;

  let latestActiveEl: HTMLElement | null = null;
  if (entry.activeByHand) {
    for (const a of entry.activeByHand.values()) {
      latestActiveEl = a;
    }
  }
  entry.activeElement = latestActiveEl;
}

function isElementHoveredByAnyHand(entry: SpatialSlotEntry, el: HTMLElement | null): boolean {
  if (!el || !entry.hoverByHand) return false;
  for (const h of entry.hoverByHand.values()) {
    if (h.el === el) return true;
  }
  return false;
}

function clearHandActive(entry: SpatialSlotEntry, hand: string): void {
  if (entry.activeByHand?.delete(hand)) {
    syncDerivedPointerFields(entry);
  }
}

function setHandActive(entry: SpatialSlotEntry, hand: string, el: HTMLElement): void {
  if (!entry.activeByHand) entry.activeByHand = new Map();
  entry.activeByHand.set(hand, el);
  syncDerivedPointerFields(entry);
}

function updateHandHover(
  entry: SpatialSlotEntry,
  hand: string,
  el: HTMLElement | null,
  uv: [number, number],
): boolean {
  if (!entry.hoverByHand) entry.hoverByHand = new Map();
  const prev = entry.hoverByHand.get(hand);
  const prevEl = prev?.el ?? null;
  const wasNextHovered = isElementHoveredByAnyHand(entry, el);
  const uvMoved =
    !prev ||
    Math.abs(prev.uv[0] - uv[0]) > 0.004 ||
    Math.abs(prev.uv[1] - uv[1]) > 0.004;

  entry.hoverByHand.set(hand, {el, uv});
  let changed = uvMoved;
  if (prevEl !== el) {
    if (prevEl && !isElementHoveredByAnyHand(entry, prevEl)) {
      dispatchSyntheticDOMEvent(prevEl, 'pointerleave');
    }
    if (el && !wasNextHovered) {
      dispatchSyntheticDOMEvent(el, 'pointerenter');
    }
    changed = true;
  }
  syncDerivedPointerFields(entry);
  return changed;
}

function applyEntryResize(
  entry: SpatialSlotEntry,
  dims: {
    widthPx: number;
    heightPx: number;
    cssWidthPx: number;
    cssHeightPx: number;
    widthMeters: number;
    heightMeters: number;
  },
  viewer?: any,
): void {
  entry.widthPx = dims.widthPx;
  entry.heightPx = dims.heightPx;
  entry.cssWidthPx = dims.cssWidthPx;
  entry.cssHeightPx = dims.cssHeightPx;
  entry.widthMeters = dims.widthMeters;
  entry.heightMeters = dims.heightMeters;
  const prim = entry.meshGpu.primitives?.[0];
  if (prim) {
    prim.positions = buildQuadPositions(dims.widthMeters, dims.heightMeters);
    prim._boundingSphere = undefined;
    prim._threeDirty = true;
    const gl = viewer?.gl as WebGL2RenderingContext | undefined;
    if (gl && prim.buffers?.[0]) {
      try {
        gl.bindBuffer(gl.ARRAY_BUFFER, prim.buffers[0]);
        gl.bufferData(gl.ARRAY_BUFFER, prim.positions, gl.STATIC_DRAW);
      } catch (_) {}
    }
  }
  entry.dirty = true;
}

function clearHoverForHand(
  rt: SlotManagerRuntime,
  hand: string,
  viewer: any,
): void {
  const prevEntry = rt.hoverHands.get(hand);
  if (!prevEntry) return;
  rt.hoverHands.delete(hand);
  const prev = prevEntry.hoverByHand?.get(hand);
  prevEntry.hoverByHand?.delete(hand);
  const prevEl = prev?.el ?? null;
  if (prevEl && !isElementHoveredByAnyHand(prevEntry, prevEl)) {
    dispatchSyntheticDOMEvent(prevEl, 'pointerleave');
  }
  syncDerivedPointerFields(prevEntry);
  if (prev) {
    prevEntry.dirty = true;
    viewer?.requestRender?.();
  }
}

function ensureDeclarativeSpatialSlotLayout(hostElement: any): void {
  const slot = hostElement?.shadowRoot?.querySelector?.('slot[name="spatial"]') as
    | HTMLElement
    | null
    | undefined;
  if (slot && slot.hidden) {
    slot.hidden = false;
    if (slot.style) {
      slot.style.position = 'fixed';
      slot.style.left = '-100000px';
      slot.style.top = '0';
      slot.style.opacity = '0';
      slot.style.pointerEvents = 'none';
      slot.style.visibility = 'visible';
    }
  }
}

function isCompositionBaseLayer(layer: any): boolean {
  if (!layer) return false;
  const WebGLLayerCtor = (globalThis as any)?.XRWebGLLayer;
  if (typeof WebGLLayerCtor === 'function' && layer instanceof WebGLLayerCtor) {
    return false;
  }
  return true;
}

function uploadCanvasToQuadSubImage(
  gl: any,
  subImage: any,
  canvas: HTMLCanvasElement,
  rt: SlotManagerRuntime,
  viewer: any,
): boolean {
  if (!subImage?.colorTexture) return false;
  const vpX = subImage.viewport?.x ?? 0;
  const vpY = subImage.viewport?.y ?? 0;
  const vpW = subImage.viewport?.width ?? canvas.width;
  const vpH = subImage.viewport?.height ?? canvas.height;
  if (!(vpW > 0 && vpH > 0)) return false;

  let uploadSource: HTMLCanvasElement = canvas;
  if (vpW !== canvas.width || vpH !== canvas.height) {
    if (typeof document === 'undefined') return false;
    if (
      !rt.quadScratchCanvas ||
      rt.quadScratchCanvas.width !== vpW ||
      rt.quadScratchCanvas.height !== vpH
    ) {
      rt.quadScratchCanvas = document.createElement('canvas');
      rt.quadScratchCanvas.width = vpW;
      rt.quadScratchCanvas.height = vpH;
    }
    const sctx = rt.quadScratchCanvas.getContext('2d');
    if (!sctx) return false;
    sctx.clearRect(0, 0, vpW, vpH);
    sctx.drawImage(canvas, 0, 0, vpW, vpH);
    uploadSource = rt.quadScratchCanvas;
  }

  const getP = typeof gl.getParameter === 'function' ? (p: number) => gl.getParameter(p) : null;
  const prevTex = getP && gl.TEXTURE_BINDING_2D ? getP(gl.TEXTURE_BINDING_2D) : undefined;
  const prevFlip = getP && gl.UNPACK_FLIP_Y_WEBGL ? getP(gl.UNPACK_FLIP_Y_WEBGL) : false;
  const prevPremul =
    getP && gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL ? getP(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) : false;
  const prevAlign = getP && gl.UNPACK_ALIGNMENT ? getP(gl.UNPACK_ALIGNMENT) : 4;
  const prevRowLen = getP && gl.UNPACK_ROW_LENGTH ? getP(gl.UNPACK_ROW_LENGTH) : 0;
  const prevSkipPix = getP && gl.UNPACK_SKIP_PIXELS ? getP(gl.UNPACK_SKIP_PIXELS) : 0;
  const prevSkipRows = getP && gl.UNPACK_SKIP_ROWS ? getP(gl.UNPACK_SKIP_ROWS) : 0;
  const prevPbo =
    getP && gl.PIXEL_UNPACK_BUFFER_BINDING ? getP(gl.PIXEL_UNPACK_BUFFER_BINDING) : null;

  try {
    if (gl.PIXEL_UNPACK_BUFFER && prevPbo) gl.bindBuffer?.(gl.PIXEL_UNPACK_BUFFER, null);
    if (gl.UNPACK_ALIGNMENT) gl.pixelStorei?.(gl.UNPACK_ALIGNMENT, 4);
    if (gl.UNPACK_ROW_LENGTH) gl.pixelStorei?.(gl.UNPACK_ROW_LENGTH, 0);
    if (gl.UNPACK_SKIP_PIXELS) gl.pixelStorei?.(gl.UNPACK_SKIP_PIXELS, 0);
    if (gl.UNPACK_SKIP_ROWS) gl.pixelStorei?.(gl.UNPACK_SKIP_ROWS, 0);
    if (gl.UNPACK_FLIP_Y_WEBGL) gl.pixelStorei?.(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) {
      gl.pixelStorei?.(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }
    gl.bindTexture(gl.TEXTURE_2D, subImage.colorTexture);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      vpX,
      vpY,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      uploadSource,
    );
    return true;
  } finally {
    try {
      if (gl.UNPACK_FLIP_Y_WEBGL) gl.pixelStorei?.(gl.UNPACK_FLIP_Y_WEBGL, Boolean(prevFlip));
      if (gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) {
        gl.pixelStorei?.(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, Boolean(prevPremul));
      }
      if (gl.UNPACK_ALIGNMENT) gl.pixelStorei?.(gl.UNPACK_ALIGNMENT, prevAlign);
      if (gl.UNPACK_ROW_LENGTH) gl.pixelStorei?.(gl.UNPACK_ROW_LENGTH, prevRowLen);
      if (gl.UNPACK_SKIP_PIXELS) gl.pixelStorei?.(gl.UNPACK_SKIP_PIXELS, prevSkipPix);
      if (gl.UNPACK_SKIP_ROWS) gl.pixelStorei?.(gl.UNPACK_SKIP_ROWS, prevSkipRows);
      if (gl.PIXEL_UNPACK_BUFFER && prevPbo) gl.bindBuffer?.(gl.PIXEL_UNPACK_BUFFER, prevPbo);
      if (prevTex !== undefined) gl.bindTexture(gl.TEXTURE_2D, prevTex);
      viewer?.renderer?.resetState?.();
    } catch (_) {}
  }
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
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.dirty) return true;
      if (
        e.lastFingerprintCheckMs === undefined ||
        now - e.lastFingerprintCheckMs >= FINGERPRINT_POLL_INTERVAL_MS
      ) {
        e.lastFingerprintCheckMs = now;
        const fp = computeControlFingerprint(e.element);
        if (fp !== e.lastControlFingerprint) {
          e.dirty = true;
          return true;
        }
      }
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

  /** Returns the current model-local position and quaternion of a mounted spatial panel. */
  public getPanelPose(id: string): SpatialPanelPose | null {
    const entry = this.getPanel(id);
    const m = entry?.meshGpu?.transform;
    if (!m || m.length < 16) return null;
    return {
      position: extractPosition(m),
      quaternion: extractQuaternion(m),
    };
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
      entry.lastControlFingerprint = computeControlFingerprint(entry.element);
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
      dims.heightPx !== entry.heightPx ||
      Math.abs(dims.cssWidthPx - entry.cssWidthPx) > 1 ||
      Math.abs(dims.cssHeightPx - entry.cssHeightPx) > 1;
    if (sizeChanged) {
      applyEntryResize(entry, dims, activeViewer);
    }

    if (next.anchor.kind === 'world') {
      setEntryLogicalVisible(entry, true);
      this.applyPoseToMesh(
        entry.meshGpu,
        next.anchor.position,
        next.anchor.rotation ?? [0, 0, 0],
        extractScale(entry.meshGpu.transform),
      );
    } else if (next.anchor.kind === 'head') {
      setEntryLogicalVisible(entry, true);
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
        setEntryLogicalVisible(entry, true);
        this.applyPositionPreservingOrientation(entry.meshGpu, resolved.position);
      } else {
        setEntryLogicalVisible(entry, false);
      }
    }

    if (entry.dirty && activeViewer) {
      this.rasterizeSlotToTexture(entry, activeViewer.gl);
      entry.lastControlFingerprint = computeControlFingerprint(entry.element);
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
        setEntryLogicalVisible(entry, false);
        continue;
      }
      setEntryLogicalVisible(entry, true);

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
    if (slotElements.length > 0) {
      ensureDeclarativeSpatialSlotLayout(hostElement);
    }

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
      const fp = computeControlFingerprint(entry.element);
      if (fp !== entry.lastControlFingerprint) {
        entry.dirty = true;
      }
      if (entry.dirty) {
        const dims = entry.spec
          ? measureElementDimensions(
              entry.element,
              entry.spec.dpi,
              entry.spec.widthMeters,
              entry.spec.maxHeightMeters,
            )
          : measureElementDimensions(
              entry.element,
              entry.declarativeDpi ?? DEFAULT_SPATIAL_PANEL_DPI,
              entry.declarativeWidthOverride,
              entry.declarativeMaxHeightOverride,
            );
        if (
          Math.abs(dims.widthMeters - entry.widthMeters) > 1e-3 ||
          Math.abs(dims.heightMeters - entry.heightMeters) > 1e-3 ||
          Math.abs(dims.cssWidthPx - entry.cssWidthPx) > 1 ||
          Math.abs(dims.cssHeightPx - entry.cssHeightPx) > 1
        ) {
          applyEntryResize(entry, dims, viewer);
        }
        this.rasterizeSlotToTexture(entry, viewer.gl);
        entry.lastControlFingerprint = computeControlFingerprint(entry.element);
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
    const markDirty = () => {
      if (!this.entries.includes(entry)) return;
      entry.dirty = true;
      this.lastViewer?.requestRender?.();
    };
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(markDirty);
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
    if (typeof entry.element?.addEventListener === 'function') {
      const events = ['input', 'change', 'scroll'] as const;
      const opts: AddEventListenerOptions = {capture: true, passive: true};
      for (const ev of events) {
        try {
          entry.element.addEventListener(ev, markDirty, opts);
        } catch (_) {}
      }
      entry.domCleanup = () => {
        for (const ev of events) {
          try {
            entry.element.removeEventListener(ev, markDirty, opts);
          } catch (_) {}
        }
      };
    }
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
    const initialVisible = !(
      (spec.anchor.kind === 'node' || spec.anchor.kind === 'slot') &&
      resolved === null
    );
    meshGpu.visible = initialVisible;

    const entry: SpatialSlotEntry = {
      id: spec.id,
      programmatic: true,
      spec,
      element: el,
      meshGpu,
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
      cssWidthPx: dims.cssWidthPx,
      cssHeightPx: dims.cssHeightPx,
      widthMeters: dims.widthMeters,
      heightMeters: dims.heightMeters,
      dirty: true,
      observer: null,
      logicalVisible: initialVisible,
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
      cssWidthPx: dims.cssWidthPx,
      cssHeightPx: dims.cssHeightPx,
      widthMeters: dims.widthMeters,
      heightMeters: dims.heightMeters,
      dirty: true,
      observer: null,
      logicalVisible: anchorResolved,
      declarativeDpi: dpi,
      declarativeWidthOverride: widthOverride,
      declarativeMaxHeightOverride: maxHeightOverride,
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

    const {cssW, cssH} = getPanelCssMetrics(entry);
    entry.cssWidthPx = cssW;
    entry.cssHeightPx = cssH;

    // 2x HiDPI backing scale (honoring spec.dpi when higher), capped at MAX_SPATIAL_SLOT_DIMENSION (2048).
    const dpiScale = entry.spec
      ? (entry.widthMeters * entry.spec.dpi) / Math.max(1, cssW)
      : 2;
    const desiredScale = Math.max(2, Number.isFinite(dpiScale) ? dpiScale : 2);
    const hiDpiScale = Math.min(
      desiredScale,
      MAX_SPATIAL_SLOT_DIMENSION / Math.max(1, cssW),
      MAX_SPATIAL_SLOT_DIMENSION / Math.max(1, cssH),
    );
    const targetW = Math.min(
      MAX_SPATIAL_SLOT_DIMENSION,
      Math.max(64, Math.round(cssW * hiDpiScale)),
    );
    const targetH = Math.min(
      MAX_SPATIAL_SLOT_DIMENSION,
      Math.max(48, Math.round(cssH * hiDpiScale)),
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

    const sx = targetW / cssW;
    const sy = targetH / cssH;
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
    } else if (typeof ctx.scale === 'function') {
      ctx.save?.();
      ctx.scale(sx, sy);
    }

    const hoveredElements = new Set<HTMLElement>();
    const hoverUVs: Array<[number, number]> = [];
    if (entry.hoverByHand && entry.hoverByHand.size > 0) {
      for (const h of entry.hoverByHand.values()) {
        if (h.el) hoveredElements.add(h.el);
        hoverUVs.push(h.uv);
      }
    } else if (entry.hoveredElement || entry.hoverUV) {
      if (entry.hoveredElement) hoveredElements.add(entry.hoveredElement);
      if (entry.hoverUV) hoverUVs.push(entry.hoverUV);
    }
    const activeElements = new Set<HTMLElement>();
    if (entry.activeByHand && entry.activeByHand.size > 0) {
      for (const a of entry.activeByHand.values()) activeElements.add(a);
    } else if (entry.activeElement) {
      activeElements.add(entry.activeElement);
    }

    paintSpatialPanelDOM(ctx, entry.element, cssW, cssH, {
      hoveredElement: entry.hoveredElement,
      activeElement: entry.activeElement,
      hoverUV: entry.hoverUV,
      hoveredElements,
      activeElements,
      hoverUVs,
      onAsyncAssetReady: () => {
        if (!this.entries.includes(entry)) return;
        entry.dirty = true;
        this.lastViewer?.requestRender?.();
      },
    });

    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else if (typeof ctx.restore === 'function') {
      ctx.restore();
    }

    // Expose rasterized 2D canvas for ThreeJsView CanvasTexture & XRQuadLayer syncing.
    entry.meshGpu.spatialCanvas = canvas;
    entry.meshGpu.spatialCanvasDirty = true;
    entry.quadLayerDirty = true;

    // Skip raw WebGL2 uploads when ThreeJsView (`viewer.renderer`) manages THREE.CanvasTexture
    // so we avoid duplicate 2048px GPU uploads and Three.js WebGLState texture clobbering.
    if (!gl || !tex || this.lastViewer?.renderer) return;
    const prevTex =
      typeof gl.getParameter === 'function' ? gl.getParameter(gl.TEXTURE_BINDING_2D) : undefined;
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
    } catch (_) {
    } finally {
      if (prevTex !== undefined) {
        try {
          gl.bindTexture(gl.TEXTURE_2D, prevTex);
        } catch (_) {}
      }
    }
  }

  /**
   * Projects a 3D world ray onto a panel's plane (clamping UV to `[0, 1]`) so dragging
   * a `<input type="range">` slider past the left/right edge smoothly pins to `min`/`max`.
   */
  public projectRayToPanelUV(
    entry: SpatialSlotEntry,
    rayOrigin: [number, number, number],
    rayDirection: [number, number, number],
    viewer?: any,
  ): [number, number] | null {
    const v = viewer ?? this.lastViewer;
    const mesh = entry.meshGpu;
    if (!mesh?.transform || mesh.transform.length < 16) return null;
    const worldMat = mat4Create();
    if (!mesh.worldSpace && v?.modelRootMatrix && v.modelRootMatrix.length === 16) {
      mat4Multiply(worldMat, v.modelRootMatrix, mesh.transform);
    } else if (mesh.worldSpace && mesh.worldMatrix?.length === 16) {
      worldMat.set(mesh.worldMatrix);
    } else {
      worldMat.set(mesh.transform);
    }
    const inv = mat4Create();
    if (!mat4Invert(inv, worldMat)) return null;

    const lo = transformPointByMat4(inv, rayOrigin);
    const ldX = inv[0] * rayDirection[0] + inv[4] * rayDirection[1] + inv[8] * rayDirection[2];
    const ldY = inv[1] * rayDirection[0] + inv[5] * rayDirection[1] + inv[9] * rayDirection[2];
    const ldZ = inv[2] * rayDirection[0] + inv[6] * rayDirection[1] + inv[10] * rayDirection[2];
    if (Math.abs(ldZ) < 1e-6) return null;
    const t = -lo[2] / ldZ;
    if (t <= 0) return null;
    const lx = lo[0] + ldX * t;
    const ly = lo[1] + ldY * t;
    const u = Math.max(0, Math.min(1, lx / Math.max(1e-4, entry.widthMeters) + 0.5));
    const vCoord = Math.max(0, Math.min(1, ly / Math.max(1e-4, entry.heightMeters) + 0.5));
    return [u, vCoord];
  }

  /**
   * Full pointer state machine for stereoscopic WebXR interaction:
   * hover reticle + highlight, `<input type="range">` live dragging, vertical drag &
   * thumbstick scrolling, button/switch/checkbox clicks, and `pointercancel` cleanup.
   *
   * Returns `{target, captured}`. When `captured` is `true` on `'pointerdown'`, the
   * input manager skips grabbing the panel so interacting with controls on a `movable`
   * panel never yanks the panel away.
   */
  public handlePointerInteraction(
    hit: XRInputHit | null,
    eventType: 'pointerdown' | 'pointerup' | 'pointermove' | 'pointercancel' | 'click' = 'click',
    ctx?: XRSpatialPointerContext,
  ): {target: HTMLElement | null; captured: boolean} {
    const rt = getSlotRuntime(this);
    const hand = ctx?.hand ?? 'screen';
    const viewer = this.lastViewer;

    if (eventType === 'pointercancel') {
      const cap = rt.pointerCaptures.get(hand);
      rt.pointerCaptures.delete(hand);
      clearHoverForHand(rt, hand, viewer);
      if (cap) {
        clearHandActive(cap.entry, hand);
        dispatchSyntheticDOMEvent(cap.targetEl, 'pointercancel');
        cap.entry.dirty = true;
        viewer?.requestRender?.();
        return {target: cap.targetEl, captured: false};
      }
      return {target: null, captured: false};
    }

    if (eventType === 'pointerup') {
      const cap = rt.pointerCaptures.get(hand);
      rt.pointerCaptures.delete(hand);
      if (!cap) {
        if (!hit) {
          clearHoverForHand(rt, hand, viewer);
          return {target: null, captured: false};
        }
        const entry = this.entries.find((e) => e.meshGpu === hit.mesh);
        if (!entry) return {target: null, captured: false};
        const [u, v] = Array.isArray(hit.uv) ? hit.uv : [0.5, 0.5];
        const {parentRect, cssW, cssH} = getPanelCssMetrics(entry);
        const target = hitTestInteractive(entry, u * cssW, (1 - v) * cssH, parentRect, v);
        dispatchSyntheticDOMEvent(target, 'pointerup');
        entry.dirty = true;
        return {target, captured: false};
      }

      const {entry, targetEl, isInteractive, isSlider, initialSliderValue, scrolled} = cap;
      clearHandActive(entry, hand);
      dispatchSyntheticDOMEvent(targetEl, 'pointerup');

      const releasedOnPanel = Boolean(hit && hit.mesh === entry.meshGpu);
      if (!releasedOnPanel) {
        clearHoverForHand(rt, hand, viewer);
      }

      if (isSlider) {
        if (String((targetEl as any).value) !== initialSliderValue) {
          dispatchSyntheticDOMEvent(targetEl, 'change');
        }
      } else if (!scrolled && isInteractive && releasedOnPanel) {
        const [ru, rv] = Array.isArray(hit!.uv) ? hit!.uv : [0.5, 0.5];
        const {parentRect, cssW, cssH} = getPanelCssMetrics(entry);
        const releaseTarget = hitTestInteractive(entry, ru * cssW, (1 - rv) * cssH, parentRect, rv);
        const stillInside =
          releaseTarget === targetEl ||
          (typeof targetEl.contains === 'function' && targetEl.contains(releaseTarget));
        if (stillInside) {
          activateInteractiveControl(targetEl);
        }
      }
      entry.dirty = true;
      viewer?.requestRender?.();
      return {target: targetEl, captured: false};
    }

    // Active drag continuation (`pointermove` while captured)
    if (eventType === 'pointermove' && (ctx?.buttons ?? 0) > 0) {
      const cap = rt.pointerCaptures.get(hand);
      if (cap) {
        const entry = cap.entry;
        let uv: [number, number] | null = null;
        if (hit && hit.mesh === entry.meshGpu && Array.isArray(hit.uv)) {
          uv = [hit.uv[0], hit.uv[1]];
        } else if (ctx?.rayOrigin && ctx?.rayDirection) {
          uv = this.projectRayToPanelUV(entry, ctx.rayOrigin, ctx.rayDirection);
        }
        if (uv) {
          const {parentRect, cssW, cssH} = getPanelCssMetrics(entry);
          const localX = uv[0] * cssW;
          const localY = (1 - uv[1]) * cssH;
          const hoverChanged = updateHandHover(entry, hand, cap.isInteractive ? cap.targetEl : null, uv);
          let mutated = hoverChanged;

          if (cap.isSlider) {
            if (updateRangeSliderValue(cap.targetEl, localX, parentRect)) {
              mutated = true;
            }
          } else if (cap.scrollContainer) {
            const threshold = cap.isInteractive
              ? INTERACTIVE_SCROLL_DRAG_THRESHOLD_PX
              : SCROLL_DRAG_THRESHOLD_PX;
            const totalTravel = Math.abs(localY - cap.startLocalY);
            if (cap.scrolled || totalTravel >= threshold) {
              const sc = cap.scrollContainer as any;
              const maxScroll = Math.max(0, (sc.scrollHeight || 0) - (sc.clientHeight || 0));
              const dy = localY - cap.lastLocalY;
              const nextTop = Math.max(0, Math.min(maxScroll, (sc.scrollTop || 0) - dy));
              if (Math.abs(nextTop - (sc.scrollTop || 0)) > 0.25) {
                if (!cap.scrolled && cap.isInteractive) {
                  clearHandActive(entry, hand);
                  dispatchSyntheticDOMEvent(cap.targetEl, 'pointercancel');
                }
                cap.scrolled = true;
                sc.scrollTop = nextTop;
                dispatchSyntheticDOMEvent(sc, 'scroll');
                mutated = true;
              }
            }
          }
          cap.lastLocalY = localY;
          if (mutated) {
            entry.dirty = true;
            viewer?.requestRender?.();
          }
        }
        dispatchSyntheticDOMEvent(cap.targetEl, 'pointermove');
        return {target: cap.targetEl, captured: true};
      }
    }

    // Hover leave (`hit == null` on `pointermove` with no buttons pressed)
    if (!hit) {
      if (eventType === 'pointermove') {
        clearHoverForHand(rt, hand, viewer);
      }
      return {target: null, captured: false};
    }

    const entry = this.entries.find((e) => e.meshGpu === hit.mesh);
    if (!entry) {
      if (eventType === 'pointermove') clearHoverForHand(rt, hand, viewer);
      return {target: null, captured: false};
    }

    const [u, v] = Array.isArray(hit.uv) ? hit.uv : [0.5, 0.5];
    const {parentRect, cssW, cssH} = getPanelCssMetrics(entry);
    const localX = u * cssW;
    const localY = (1 - v) * cssH;
    const targetEl = hitTestInteractive(entry, localX, localY, parentRect, v);
    const isInteractive = targetEl !== entry.element;

    if (eventType === 'pointermove') {
      const prevEntry = rt.hoverHands.get(hand);
      if (prevEntry && prevEntry !== entry) {
        clearHoverForHand(rt, hand, viewer);
      }
      rt.hoverHands.set(hand, entry);

      if (updateHandHover(entry, hand, isInteractive ? targetEl : null, [u, v])) {
        entry.dirty = true;
      }

      // Thumbstick vertical scroll while hovering over a scrollable container.
      const stickY = ctx?.thumbstickY ?? 0;
      if (Math.abs(stickY) > 0.15) {
        const scrollEl = findScrollableAt(entry, localX, localY, parentRect) as any;
        if (scrollEl) {
          const dt = Math.min(0.1, Math.max(1 / 120, ctx?.dt ?? 1 / 60));
          const maxScroll = Math.max(
            0,
            (scrollEl.scrollHeight || 0) - (scrollEl.clientHeight || 0),
          );
          const nextTop = Math.max(
            0,
            Math.min(maxScroll, (scrollEl.scrollTop || 0) + stickY * THUMBSTICK_SCROLL_PX_PER_SEC * dt),
          );
          if (Math.abs(nextTop - (scrollEl.scrollTop || 0)) > 0.25) {
            scrollEl.scrollTop = nextTop;
            dispatchSyntheticDOMEvent(scrollEl, 'scroll');
            entry.dirty = true;
          }
        }
      }

      dispatchSyntheticDOMEvent(targetEl, 'pointermove');
      if (entry.dirty) viewer?.requestRender?.();
      return {target: targetEl, captured: false};
    }

    if (eventType === 'pointerdown') {
      const prevEntry = rt.hoverHands.get(hand);
      if (prevEntry && prevEntry !== entry) {
        clearHoverForHand(rt, hand, viewer);
      }
      rt.hoverHands.set(hand, entry);
      updateHandHover(entry, hand, isInteractive ? targetEl : null, [u, v]);

      const scrollEl = findScrollableAt(entry, localX, localY, parentRect);
      const slider = isInteractive && isRangeInput(targetEl);
      const isMovablePanel = Boolean(
        entry.spec?.movable || entry.meshGpu?.userData?.xr?.grab || entry.meshGpu?.extras?.xr?.grab,
      );
      const captureScroll =
        !isInteractive &&
        scrollEl !== null &&
        (!isMovablePanel || scrollEl !== entry.element);

      if (isInteractive || captureScroll) {
        if (isInteractive) setHandActive(entry, hand, targetEl);
        const initialSliderValue = slider ? String((targetEl as any).value ?? '') : '';
        rt.pointerCaptures.set(hand, {
          entry,
          targetEl,
          isInteractive,
          isSlider: slider,
          initialSliderValue,
          scrollContainer: scrollEl,
          startLocalY: localY,
          lastLocalY: localY,
          scrolled: false,
        });
        dispatchSyntheticDOMEvent(targetEl, 'pointerdown');
        if (slider) {
          updateRangeSliderValue(targetEl, localX, parentRect);
        }
        entry.dirty = true;
        viewer?.requestRender?.();
        return {target: targetEl, captured: true};
      }

      // Non-interactive background chrome: allow `traitSystem.startGrab` if panel is movable.
      dispatchSyntheticDOMEvent(entry.element, 'pointerdown');
      return {target: entry.element, captured: false};
    }

    // Direct `'click'` (legacy callers, gaze-dwell, and handheld AR screen taps)
    activateInteractiveControl(targetEl);
    entry.dirty = true;
    viewer?.requestRender?.();
    return {target: targetEl, captured: isInteractive};
  }

  /**
   * Maps a 3D raycast UV hit `(u, v)` on a spatial quad to the corresponding child DOM element
   * and dispatches synthetic pointer/click events.
   */
  public handleHit(
    hit: XRInputHit,
    eventType: 'pointerdown' | 'pointerup' | 'pointermove' | 'pointercancel' | 'click' = 'click',
    ctx?: XRSpatialPointerContext,
  ): HTMLElement | null {
    return this.handlePointerInteraction(hit, eventType, ctx).target;
  }

  /**
   * Upgrades visible spatial panels to WebXR compositor `XRQuadLayer`s when the session
   * is running in WebXR Layers mode (`session.renderState.layers[0]` is an `XRProjectionLayer`,
   * never mixing a legacy `XRWebGLLayer` into `layers`) and `XRWebGLBinding.prototype.createQuadLayer`
   * is supported. Automatically falls back to the Three.js textured quad otherwise.
   */
  public syncQuadLayers(
    viewer: any,
    session: any,
    frame: any,
    refSpace: any,
  ): boolean {
    if (!viewer || !session || !frame || !refSpace) return false;
    if (viewer.isWebGPURenderer) return false;
    const gl = (viewer.getGLContext?.() || viewer.gl) as WebGL2RenderingContext | undefined;
    const BindingCtor = (globalThis as any)?.XRWebGLBinding;
    const RigidTransformCtor = (globalThis as any)?.XRRigidTransform;
    if (
      !gl ||
      typeof BindingCtor !== 'function' ||
      typeof BindingCtor.prototype?.createQuadLayer !== 'function' ||
      typeof RigidTransformCtor !== 'function' ||
      typeof session.updateRenderState !== 'function'
    ) {
      return false;
    }

    const renderState = session.renderState;
    const existingLayers = Array.isArray(renderState?.layers) ? renderState.layers : null;
    const baseLayer = existingLayers && existingLayers.length > 0 ? existingLayers[0] : null;
    // Per W3C WebXR Layers spec, never place an XRWebGLLayer into `renderState.layers`
    // (mixing throws NotSupportedError and blanks legacy baseLayer rendering).
    if (!isCompositionBaseLayer(baseLayer)) return false;

    const rt = getSlotRuntime(this);
    if (rt.quadBindingSession !== session) {
      this.clearQuadLayers(rt.quadBindingSession);
      rt.quadBindingSession = session;
      rt.quadBinding = null;
      rt.quadLayersUnsupported = false;
      rt.activeQuadLayers = [];
    }
    if (rt.quadLayersUnsupported) return false;

    if (!rt.quadBinding) {
      try {
        rt.quadBinding = new BindingCtor(session, gl);
      } catch (_) {
        rt.quadLayersUnsupported = true;
        return false;
      }
    }

    const nextQuadLayers: any[] = [];
    const tmpWorld = mat4Create();

    for (const entry of this.entries) {
      const logicalVis = entry.logicalVisible !== false;
      const wantsQuad =
        logicalVis &&
        entry.spec?.preferQuadLayer !== false &&
        Boolean(entry.canvas && entry.canvas.width > 0 && entry.canvas.height > 0);

      if (!wantsQuad) {
        if (entry.meshGpu) {
          entry.meshGpu.renderViaQuadLayer = false;
          entry.meshGpu.visible = logicalVis;
        }
        destroyEntryQuadLayer(entry);
        continue;
      }

      const canvas = entry.canvas!;
      const mesh = entry.meshGpu;
      if (!mesh.worldSpace && viewer.modelRootMatrix?.length === 16) {
        mat4Multiply(tmpWorld, viewer.modelRootMatrix, mesh.transform);
      } else if (mesh.worldSpace && mesh.worldMatrix?.length === 16) {
        tmpWorld.set(mesh.worldMatrix);
      } else {
        tmpWorld.set(mesh.transform);
      }

      const worldPos = extractPosition(tmpWorld);
      const worldQuat = extractQuaternion(tmpWorld);
      const worldScale = extractScale(tmpWorld);
      // W3C WebXR Layers spec: XRQuadLayer.width / height are HALF-EXTENTS in meters.
      const halfW = Math.max(0.01, 0.5 * entry.widthMeters * worldScale[0]);
      const halfH = Math.max(0.01, 0.5 * entry.heightMeters * worldScale[1]);

      if (
        !entry.quadLayer ||
        entry.quadLayerW !== canvas.width ||
        entry.quadLayerH !== canvas.height
      ) {
        destroyEntryQuadLayer(entry);
        try {
          entry.quadLayer = rt.quadBinding.createQuadLayer({
            space: refSpace,
            viewPixelWidth: canvas.width,
            viewPixelHeight: canvas.height,
            layout: 'mono',
            width: halfW,
            height: halfH,
            isStatic: false,
          });
          entry.quadLayerW = canvas.width;
          entry.quadLayerH = canvas.height;
          entry.quadLayerDirty = true;
          entry.quadLayerReady = false;
        } catch (_) {
          // Graceful per-session fallback if `layers` feature was not granted.
          this.clearQuadLayers(session, true);
          return false;
        }
      }

      const layer = entry.quadLayer;
      try {
        layer.transform = new RigidTransformCtor(
          {x: worldPos[0], y: worldPos[1], z: worldPos[2], w: 1},
          {x: worldQuat[0], y: worldQuat[1], z: worldQuat[2], w: worldQuat[3]},
        );
        if (Math.abs((layer.width ?? 0) - halfW) > 1e-4) layer.width = halfW;
        if (Math.abs((layer.height ?? 0) - halfH) > 1e-4) layer.height = halfH;
      } catch (_) {}

      const layerActiveInRenderState = existingLayers.includes(layer);
      if (layerActiveInRenderState && (entry.quadLayerDirty || layer.needsRedraw)) {
        try {
          const subImage = rt.quadBinding.getSubImage?.(layer, frame);
          if (uploadCanvasToQuadSubImage(gl, subImage, canvas, rt, viewer)) {
            entry.quadLayerDirty = false;
            entry.quadLayerReady = true;
          }
        } catch (_) {}
      }

      // Keep Three.js mesh visible until the quad layer is active in renderState AND uploaded at least once.
      const readyToComposite = Boolean(layerActiveInRenderState && entry.quadLayerReady);
      mesh.renderViaQuadLayer = readyToComposite;
      mesh.visible = logicalVis && !readyToComposite;
      nextQuadLayers.push(layer);
    }

    const changed =
      nextQuadLayers.length !== rt.activeQuadLayers.length ||
      nextQuadLayers.some((l, idx) => l !== rt.activeQuadLayers[idx]);
    if (changed) {
      rt.activeQuadLayers = nextQuadLayers;
      try {
        session.updateRenderState({layers: [baseLayer, ...nextQuadLayers]});
      } catch (_) {
        this.clearQuadLayers(session, true);
        return false;
      }
    }

    return nextQuadLayers.some((l) => existingLayers.includes(l));
  }

  /** Destroys active `XRQuadLayer`s and restores Three.js quad rendering cleanly. */
  public clearQuadLayers(session?: any, keepUnsupported = false): void {
    const rt = getSlotRuntime(this);
    const activeSession = session ?? rt.quadBindingSession;
    for (const entry of this.entries) {
      destroyEntryQuadLayer(entry);
      if (entry.meshGpu) {
        entry.meshGpu.renderViaQuadLayer = false;
        entry.meshGpu.visible = entry.logicalVisible !== false;
      }
    }
    if (rt.activeQuadLayers.length > 0 && activeSession?.updateRenderState) {
      const existingLayers = Array.isArray(activeSession.renderState?.layers)
        ? activeSession.renderState.layers
        : null;
      const baseLayer = existingLayers && existingLayers.length > 0 ? existingLayers[0] : null;
      if (isCompositionBaseLayer(baseLayer)) {
        try {
          activeSession.updateRenderState({layers: [baseLayer]});
        } catch (_) {}
      }
    }
    rt.activeQuadLayers = [];
    rt.quadScratchCanvas = null;
    if (keepUnsupported && activeSession) {
      rt.quadBindingSession = activeSession;
      rt.quadBinding = null;
      rt.quadLayersUnsupported = true;
    } else if (!session || session === rt.quadBindingSession) {
      rt.quadBindingSession = null;
      rt.quadBinding = null;
      rt.quadLayersUnsupported = false;
    }
  }

  private deleteEntryGpuResources(
    entry: SpatialSlotEntry,
    gl?: WebGL2RenderingContext | null,
  ): void {
    const rt = getSlotRuntime(this);
    for (const [hand, cap] of rt.pointerCaptures.entries()) {
      if (cap.entry === entry) rt.pointerCaptures.delete(hand);
    }
    for (const [hand, hovered] of rt.hoverHands.entries()) {
      if (hovered === entry) rt.hoverHands.delete(hand);
    }
    entry.hoverByHand?.clear();
    entry.activeByHand?.clear();
    entry.hoveredElement = null;
    entry.activeElement = null;
    entry.hoverUV = null;

    const hadQuad = Boolean(entry.quadLayer);
    const removedLayer = entry.quadLayer;
    destroyEntryQuadLayer(entry);
    if (hadQuad && removedLayer) {
      const next = rt.activeQuadLayers.filter((l) => l !== removedLayer);
      if (next.length !== rt.activeQuadLayers.length) {
        rt.activeQuadLayers = next;
        const activeSession = rt.quadBindingSession;
        const existingLayers = Array.isArray(activeSession?.renderState?.layers)
          ? activeSession.renderState.layers
          : null;
        const baseLayer = existingLayers && existingLayers.length > 0 ? existingLayers[0] : null;
        if (isCompositionBaseLayer(baseLayer) && typeof activeSession?.updateRenderState === 'function') {
          try {
            activeSession.updateRenderState({layers: [baseLayer, ...next]});
          } catch (_) {}
        }
      }
    }

    entry.observer?.disconnect();
    entry.observer = null;
    entry.domCleanup?.();
    entry.domCleanup = undefined;
    entry.canvas = null;
    if (entry.meshGpu) {
      entry.meshGpu.spatialCanvas = null;
      entry.meshGpu.spatialCanvasDirty = false;
      entry.meshGpu.renderViaQuadLayer = false;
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
    const rt = getSlotRuntime(this);
    this.clearQuadLayers();
    rt.pointerCaptures.clear();
    rt.hoverHands.clear();
    const viewer = this.lastViewer;
    const meshes: any[] | undefined = viewer?.meshes;
    for (const entry of this.entries) {
      this.deleteEntryGpuResources(entry, gl ?? viewer?.gl);
      if (Array.isArray(meshes)) {
        const idx = meshes.indexOf(entry.meshGpu);
        if (idx !== -1) meshes.splice(idx, 1);
      }
    }
    this.entries = [];
    this.lastViewer = null;
  }
}
