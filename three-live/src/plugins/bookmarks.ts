/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional mode-aware camera bookmarks controller & `Views`
 * popover plugin (`three-live/bookmarks`, `dist/three-live-bookmarks.min.js`).
 *
 * Built on the shared `ThreeLivePlugin` contract with 0 B added to core
 * `<three-live>` viewer bundles. Reads strictly `scenes[i].extras.threeLive.bookmarks`
 * (authored via `scene.userData.threeLive.bookmarks`).
 *
 * - `mode: 'orbit'` (default): moves the orbit camera directly (never loading
 *   or activating the `walkthrough` plugin).
 * - `mode: 'walk' | 'fly'`: delegates to `WalkthroughController.goToPose(...)`
 *   (and emits `three-live-load-plugin` with `{plugin: 'walkthrough'}` if the
 *   walkthrough plugin has not been loaded yet, applying the pending pose once
 *   it connects).
 * - Keyboard stepping: `[` (previous) and `]` (next), wrapping around.
 * - Optional `bookmarks-ui` attribute: compact `Views ▾` button + popover.
 */

import {type ThreeLivePlugin} from '../plugin';

// tslint:disable:no-any Viewer/DOM interop types.

export type BookmarkMode = 'orbit' | 'walk' | 'fly';

export interface CameraBookmark {
  name: string;
  mode: BookmarkMode;
  /** Camera eye position `[x, y, z]` in world meters. */
  eye: [number, number, number];
  /** Optional world-space look-at point (also orbit pivot when `mode === 'orbit'`). */
  target?: [number, number, number];
  /** Horizontal yaw in degrees (`0` faces `-Z`, `+90` faces `-X`). */
  yawDeg?: number;
  /** Vertical pitch in degrees (`[-85, +85]`, positive looks up). */
  pitchDeg?: number;
  /** Optional standing eye height in meters (`[0.2, 4.0]`), used by `walk` mode. */
  eyeHeight?: number;
  /** Optional vertical field of view in degrees (`[12, 110]`). */
  fovDeg?: number;
  /** Optional vertical architectural lens shift (`[-0.35, 0.35]`). */
  lensShift?: number;
}

export type CameraBookmarkInput = Omit<CameraBookmark, 'mode'> & {
  mode?: BookmarkMode;
};

export interface OrbitBookmarkPose {
  target: [number, number, number];
  thetaDeg: number;
  phiDeg: number;
  distance: number;
}

export interface BookmarksHostElement extends HTMLElement {
  viewer?: any;
  walkthroughController?: any;
  bookmarksController?: BookmarksController;
  getBookmarks?: () => CameraBookmark[];
  setBookmarks?: (bookmarks: readonly CameraBookmarkInput[]) => void;
  goToBookmark?: (
    nameOrIndex: string | number,
    options?: {duration?: number},
  ) => boolean;
  nextBookmark?: (options?: {duration?: number}) => boolean;
  prevBookmark?: (options?: {duration?: number}) => boolean;
  __tlBookmarksInstalled?: boolean;
}

export const MAX_BOOKMARKS = 64;
export const MAX_BOOKMARK_NAME_LEN = 120;
const MIN_DURATION = 0.05;
const MAX_DURATION = 4.0;
const MAX_PITCH_DEG = 85;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const VALID_MODES = new Set<BookmarkMode>(['orbit', 'walk', 'fly']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const OBSERVED_ATTRS = ['bookmarks-ui'];

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function readFinite(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function readVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const x = v[0];
  const y = v[1];
  const z = v[2];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  return [x, y, z];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normZero(v: number): number {
  return v === 0 ? 0 : v;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg + 180) % 360) + 360) % 360) - 180;
}

function cloneBookmark(bm: CameraBookmark): CameraBookmark {
  const out: CameraBookmark = {
    name: bm.name,
    mode: bm.mode,
    eye: [bm.eye[0], bm.eye[1], bm.eye[2]],
  };
  if (bm.target) out.target = [bm.target[0], bm.target[1], bm.target[2]];
  if (bm.yawDeg !== undefined) out.yawDeg = bm.yawDeg;
  if (bm.pitchDeg !== undefined) out.pitchDeg = bm.pitchDeg;
  if (bm.eyeHeight !== undefined) out.eyeHeight = bm.eyeHeight;
  if (bm.fovDeg !== undefined) out.fovDeg = bm.fovDeg;
  if (bm.lensShift !== undefined) out.lensShift = bm.lensShift;
  return out;
}

/** Validates and normalizes a raw bookmark entry against the canonical schema. */
export function normalizeBookmark(raw: unknown): CameraBookmark | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (!hasOwn(rec, 'name') || typeof rec.name !== 'string') return null;
  const name = rec.name.trim().slice(0, MAX_BOOKMARK_NAME_LEN);
  if (!name) return null;

  let mode: BookmarkMode = 'orbit';
  if (hasOwn(rec, 'mode') && rec.mode !== undefined) {
    if (typeof rec.mode !== 'string') return null;
    const m = rec.mode.trim().toLowerCase() as BookmarkMode;
    if (!VALID_MODES.has(m)) return null;
    mode = m;
  }

  const eye = hasOwn(rec, 'eye') ? readVec3(rec.eye) : null;
  if (!eye) return null;

  const bm: CameraBookmark = {name, mode, eye};
  if (hasOwn(rec, 'target') && rec.target !== undefined) {
    const t = readVec3(rec.target);
    if (!t) return null;
    bm.target = t;
  }
  if (hasOwn(rec, 'yawDeg') && rec.yawDeg !== undefined) {
    const y = readFinite(rec.yawDeg);
    if (y !== undefined) bm.yawDeg = normZero(y);
  }
  if (hasOwn(rec, 'pitchDeg') && rec.pitchDeg !== undefined) {
    const p = readFinite(rec.pitchDeg);
    if (p !== undefined) bm.pitchDeg = normZero(clamp(p, -MAX_PITCH_DEG, MAX_PITCH_DEG));
  }
  if (hasOwn(rec, 'eyeHeight') && rec.eyeHeight !== undefined) {
    const eh = readFinite(rec.eyeHeight);
    if (eh !== undefined && eh > 0) bm.eyeHeight = clamp(eh, 0.2, 4.0);
  }
  if (hasOwn(rec, 'fovDeg') && rec.fovDeg !== undefined) {
    const f = readFinite(rec.fovDeg);
    if (f !== undefined && f > 0) bm.fovDeg = clamp(f, 12, 110);
  }
  if (hasOwn(rec, 'lensShift') && rec.lensShift !== undefined) {
    const ls = readFinite(rec.lensShift);
    if (ls !== undefined) bm.lensShift = normZero(clamp(ls, -0.35, 0.35));
  }
  return bm;
}

/** Extracts normalized camera bookmarks from `scenes[i].extras.threeLive.bookmarks`. */
export function extractBookmarks(gltf: any): CameraBookmark[] {
  const out: CameraBookmark[] = [];
  if (!gltf || typeof gltf !== 'object') return out;
  const scenes = Array.isArray(gltf.scenes) ? gltf.scenes : [];
  const activeIdx = Number.isInteger(gltf.scene) ? gltf.scene : 0;
  const activeScene = scenes[activeIdx] ?? scenes[0];
  const list = activeScene?.extras?.threeLive?.bookmarks;
  if (!Array.isArray(list)) return out;
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_BOOKMARKS) break;
    const bm = normalizeBookmark(item);
    if (!bm) continue;
    const key = bm.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(bm);
  }
  return out;
}

/** Converts a `CameraBookmark` into spherical orbit camera coordinates (`degrees`, `meters`). */
export function bookmarkToOrbitPose(
  bm: Pick<CameraBookmark, 'eye' | 'target' | 'yawDeg' | 'pitchDeg'>,
): OrbitBookmarkPose {
  const [ex, ey, ez] = bm.eye;
  let target: [number, number, number];
  if (bm.target) {
    target = [bm.target[0], bm.target[1], bm.target[2]];
  } else if (bm.yawDeg !== undefined || bm.pitchDeg !== undefined) {
    const yaw = (bm.yawDeg ?? 0) * DEG2RAD;
    const pitch = clamp(bm.pitchDeg ?? 0, -MAX_PITCH_DEG, MAX_PITCH_DEG) * DEG2RAD;
    const cp = Math.cos(pitch);
    const fx = -Math.sin(yaw) * cp;
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * cp;
    target = [ex + fx, ey + fy, ez + fz];
  } else {
    target = [0, 0, 0];
  }
  const ox = ex - target[0];
  const oy = ey - target[1];
  const oz = ez - target[2];
  const rawDist = Math.hypot(ox, oy, oz);
  const distance = Math.max(0.05, rawDist);
  const thetaDeg = rawDist > 1e-6 ? normZero(Math.atan2(ox, oz) * RAD2DEG) : 0;
  const phiDeg =
    rawDist > 1e-6 ? normZero(Math.acos(clamp(oy / rawDist, -1, 1)) * RAD2DEG) : 90;
  return {target, thetaDeg, phiDeg, distance};
}

function clampDuration(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? clamp(raw, MIN_DURATION, MAX_DURATION)
    : 0;
}

function isOffAttr(raw: string | null | undefined): boolean {
  const s = String(raw ?? '').trim().toLowerCase();
  return s === 'false' || s === '0' || s === 'off' || s === 'none';
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName ? el.tagName.toUpperCase() : '';
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(el.isContentEditable)
  );
}

interface OrbitTransition {
  fromTarget: [number, number, number];
  toTarget: [number, number, number];
  fromTheta: number;
  deltaTheta: number;
  fromPhi: number;
  toPhi: number;
  fromDist: number;
  toDist: number;
  elapsed: number;
  duration: number;
}

interface PendingWalkRequest {
  index: number;
  bookmark: CameraBookmark;
  duration: number;
  token: number;
}

const activeControllers = new Set<BookmarksController>();
let lastActiveController: BookmarksController | null = null;

/** Per-element mode-aware camera bookmarks controller & optional `Views` popover. */
export class BookmarksController {
  private bookmarks: CameraBookmark[] = [];
  private customBookmarks = false;
  private activeIndex = -1;
  private showUi = false;
  private popoverOpen = false;
  private disposed = false;
  private orbitTransition: OrbitTransition | null = null;
  private pendingWalk: PendingWalkRequest | null = null;
  private pendingWalkToken = 0;
  private uiRoot: HTMLElement | null = null;
  private uiMount: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private listenersAttached = false;

  constructor(private readonly host: BookmarksHostElement) {
    activeControllers.add(this);
    if (!lastActiveController) lastActiveController = this;
    this.syncFromAttributes();
    if (typeof MutationObserver !== 'undefined' && typeof Node !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver(() => this.syncFromAttributes());
      this.observer.observe(host, {attributes: true, attributeFilter: OBSERVED_ATTRS});
    }
    this.attachListeners();
    if (host.viewer?.gltf) {
      this.onModelLoaded(host.viewer);
    }
  }

  public getBookmarks(): CameraBookmark[] {
    return this.bookmarks.map(cloneBookmark);
  }

  public getActiveBookmarkIndex(): number {
    return this.activeIndex;
  }

  public getActiveBookmark(): CameraBookmark | null {
    return this.activeIndex >= 0 && this.activeIndex < this.bookmarks.length
      ? cloneBookmark(this.bookmarks[this.activeIndex])
      : null;
  }

  public setBookmarks(bookmarks: readonly CameraBookmarkInput[]): void {
    this.customBookmarks = true;
    const next: CameraBookmark[] = [];
    const seen = new Set<string>();
    for (const raw of bookmarks ?? []) {
      if (next.length >= MAX_BOOKMARKS) break;
      const bm = normalizeBookmark(raw);
      if (!bm) continue;
      const key = bm.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(bm);
    }
    this.bookmarks = next;
    if (this.activeIndex >= next.length) this.activeIndex = -1;
    this.orbitTransition = null;
    this.pendingWalk = null;
    this.renderUi();
  }

  public onModelLoaded(viewer: any): void {
    if (this.disposed) return;
    this.orbitTransition = null;
    this.pendingWalk = null;
    if (!this.customBookmarks) {
      this.bookmarks = extractBookmarks(viewer?.gltf);
      this.activeIndex = -1;
    }
    this.renderUi();
  }

  public onClearScene(): void {
    if (this.disposed) return;
    this.orbitTransition = null;
    this.pendingWalk = null;
    if (!this.customBookmarks) {
      this.bookmarks = [];
    }
    this.activeIndex = -1;
    this.popoverOpen = false;
    this.renderUi();
  }

  public goToBookmark(
    nameOrIndex: string | number,
    options?: {duration?: number},
  ): boolean {
    if (this.disposed) return false;
    let idx = -1;
    if (typeof nameOrIndex === 'number') {
      if (Number.isInteger(nameOrIndex) && nameOrIndex >= 0 && nameOrIndex < this.bookmarks.length) {
        idx = nameOrIndex;
      }
    } else if (typeof nameOrIndex === 'string') {
      const q = nameOrIndex.trim().toLowerCase();
      if (q) idx = this.bookmarks.findIndex((b) => b.name.toLowerCase() === q);
    }
    if (idx < 0) return false;
    const bm = this.bookmarks[idx];
    const dur = clampDuration(options?.duration);
    this.orbitTransition = null;
    this.pendingWalk = null;
    this.pendingWalkToken++;

    if (bm.mode === 'orbit') {
      this.applyOrbitBookmark(bm, dur);
      this.commitSelection(idx, bm);
      return true;
    }

    const wt = this.host.walkthroughController;
    const targetMode = bm.mode === 'fly' ? 'fly' : 'walkthrough';
    if (wt && typeof wt.goToPose === 'function') {
      const ok = Boolean(
        wt.goToPose(
          {
            eye: bm.eye,
            target: bm.target,
            yawDeg: bm.yawDeg,
            pitchDeg: bm.pitchDeg,
            eyeHeight: bm.eyeHeight,
            fovDeg: bm.fovDeg,
            lensShift: bm.lensShift,
            mode: targetMode,
          },
          {duration: dur},
        ),
      );
      if (!ok) return false;
      this.commitSelection(idx, bm);
      return true;
    }

    // Walkthrough plugin is not loaded yet: request it lazily and apply once ready.
    const token = this.pendingWalkToken;
    this.pendingWalk = {index: idx, bookmark: cloneBookmark(bm), duration: dur, token};
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('three-live-load-plugin', {
          bubbles: true,
          composed: true,
          detail: {plugin: 'walkthrough'},
        }),
      );
    }
    return this.pendingWalk === null && this.activeIndex === idx;
  }

  public nextBookmark(options?: {duration?: number}): boolean {
    const n = this.bookmarks.length;
    if (n === 0) return false;
    const next = this.activeIndex < 0 ? 0 : (this.activeIndex + 1) % n;
    return this.goToBookmark(next, options);
  }

  public prevBookmark(options?: {duration?: number}): boolean {
    const n = this.bookmarks.length;
    if (n === 0) return false;
    const prev = this.activeIndex < 0 ? n - 1 : (this.activeIndex - 1 + n) % n;
    return this.goToBookmark(prev, options);
  }

  /** Called from `ThreeLivePlugin.onUpdate` to drive orbit transitions and flush pending walk loads. */
  public step(viewer: any, dtSeconds: number): void {
    if (this.disposed || !viewer) return;
    if (this.pendingWalk) {
      const wt = this.host.walkthroughController;
      if (wt && typeof wt.goToPose === 'function') {
        const req = this.pendingWalk;
        this.pendingWalk = null;
        if (req.token === this.pendingWalkToken) {
          const targetMode = req.bookmark.mode === 'fly' ? 'fly' : 'walkthrough';
          const ok = Boolean(
            wt.goToPose(
              {
                eye: req.bookmark.eye,
                target: req.bookmark.target,
                yawDeg: req.bookmark.yawDeg,
                pitchDeg: req.bookmark.pitchDeg,
                eyeHeight: req.bookmark.eyeHeight,
                fovDeg: req.bookmark.fovDeg,
                lensShift: req.bookmark.lensShift,
                mode: targetMode,
              },
              {duration: 0},
            ),
          );
          if (ok && req.index < this.bookmarks.length) {
            this.commitSelection(req.index, req.bookmark);
          }
        }
      }
    }

    const tr = this.orbitTransition;
    if (!tr || dtSeconds <= 0) return;
    tr.elapsed += dtSeconds;
    const u = Math.min(1, tr.elapsed / tr.duration);
    const e = 1 - Math.pow(1 - u, 3);
    const tx = tr.fromTarget[0] + (tr.toTarget[0] - tr.fromTarget[0]) * e;
    const ty = tr.fromTarget[1] + (tr.toTarget[1] - tr.fromTarget[1]) * e;
    const tz = tr.fromTarget[2] + (tr.toTarget[2] - tr.fromTarget[2]) * e;
    const theta = tr.fromTheta + tr.deltaTheta * e;
    const phi = tr.fromPhi + (tr.toPhi - tr.fromPhi) * e;
    const dist = tr.fromDist + (tr.toDist - tr.fromDist) * e;
    viewer.setTarget?.(tx, ty, tz);
    viewer.setCamera?.(theta, phi, dist);
    viewer.jumpCameraToGoal?.({render: false});
    viewer.requestRender?.();
    if (u >= 1) this.orbitTransition = null;
  }

  public needsContinuousFrame(): boolean {
    return this.orbitTransition !== null;
  }

  public flushPendingWalk(): void {
    if (this.pendingWalk && this.host.viewer) {
      this.step(this.host.viewer, 0);
    }
  }

  public dispose(): void {
    this.disposed = true;
    activeControllers.delete(this);
    if (lastActiveController === this) {
      lastActiveController = activeControllers.values().next().value ?? null;
    }
    this.orbitTransition = null;
    this.pendingWalk = null;
    this.observer?.disconnect();
    this.observer = null;
    this.detachListeners();
    this.removeUi();
  }

  private applyOrbitBookmark(bm: CameraBookmark, duration: number): void {
    const wt = this.host.walkthroughController;
    const currentMode = typeof wt?.getMode === 'function' ? wt.getMode() : 'orbit';
    const crossingMode = currentMode !== 'orbit';
    if (crossingMode && typeof wt?.setNavigationMode === 'function') {
      // Exit walkthrough BEFORE writing the new orbit target/camera so
      // walkthrough's savedOrbit restore does not clobber our destination.
      wt.setNavigationMode('orbit');
    }

    const v = this.host.viewer;
    if (!v) return;
    const pose = bookmarkToOrbitPose(bm);

    if (bm.fovDeg !== undefined && typeof v.setFieldOfView === 'function') {
      v.setFieldOfView(bm.fovDeg);
    }
    v.setCameraLensShift?.(bm.lensShift ?? 0);

    const canAnimate =
      duration > 0 &&
      !crossingMode &&
      typeof v.getCameraOrbit === 'function' &&
      typeof v.getCameraTarget === 'function';
    if (canAnimate) {
      const curO = v.getCameraOrbit();
      const curT = v.getCameraTarget();
      if (
        curO &&
        curT &&
        Number.isFinite(curO.theta) &&
        Number.isFinite(curO.phi) &&
        Number.isFinite(curO.radius) &&
        Number.isFinite(curT.x) &&
        Number.isFinite(curT.y) &&
        Number.isFinite(curT.z)
      ) {
        const fromTheta = curO.theta * RAD2DEG;
        const fromPhi = curO.phi * RAD2DEG;
        const fromDist = Math.max(0.05, curO.radius);
        const deltaTheta = shortestAngleDeltaDeg(fromTheta, pose.thetaDeg);
        const same =
          Math.abs(curT.x - pose.target[0]) < 1e-4 &&
          Math.abs(curT.y - pose.target[1]) < 1e-4 &&
          Math.abs(curT.z - pose.target[2]) < 1e-4 &&
          Math.abs(deltaTheta) < 1e-3 &&
          Math.abs(fromPhi - pose.phiDeg) < 1e-3 &&
          Math.abs(fromDist - pose.distance) < 1e-4;
        if (!same) {
          this.orbitTransition = {
            fromTarget: [curT.x, curT.y, curT.z],
            toTarget: pose.target,
            fromTheta,
            deltaTheta,
            fromPhi,
            toPhi: pose.phiDeg,
            fromDist,
            toDist: pose.distance,
            elapsed: 0,
            duration,
          };
          v.requestRender?.();
          return;
        }
      }
    }

    v.setTarget?.(pose.target[0], pose.target[1], pose.target[2]);
    v.setCamera?.(pose.thetaDeg, pose.phiDeg, pose.distance);
    v.jumpCameraToGoal?.({render: false});
    v.requestRender?.();
  }

  private commitSelection(index: number, bm: CameraBookmark): void {
    this.activeIndex = index;
    this.renderUi();
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('bookmark-change', {
          bubbles: true,
          composed: true,
          detail: {index, bookmark: cloneBookmark(bm)},
        }),
      );
    }
  }

  private syncFromAttributes(): void {
    if (this.disposed) return;
    const raw = this.host.getAttribute?.('bookmarks-ui');
    const next = raw !== null && raw !== undefined && !isOffAttr(raw);
    if (next !== this.showUi) {
      this.showUi = next;
      if (!next) this.popoverOpen = false;
      this.renderUi();
    }
  }

  private readonly onHostPointerOrWheel = (): void => {
    lastActiveController = this;
    this.orbitTransition = null;
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.disposed || this.host.isConnected === false) return;
    if (e.key === 'Escape' && this.popoverOpen) {
      this.popoverOpen = false;
      this.renderUi();
      return;
    }
    if (this.bookmarks.length === 0) return;
    if (e.key !== '[' && e.key !== ']') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const rawTarget =
      typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
    if (isTypingTarget(rawTarget)) return;
    if (this.host.hasAttribute?.('disable-bookmark-keys')) return;
    if (typeof document !== 'undefined') {
      const ae = document.activeElement;
      const focusedHere =
        ae === this.host || (Boolean(ae) && Boolean(this.host.contains?.(ae as Node)));
      const focusedElsewhere =
        Boolean(ae) &&
        ae !== document.body &&
        ae !== document.documentElement &&
        !focusedHere;
      if (focusedElsewhere) return;
      if (!focusedHere && activeControllers.size > 1 && lastActiveController !== this) return;
    }
    e.preventDefault?.();
    if (e.key === '[') this.prevBookmark({duration: 0.35});
    else this.nextBookmark({duration: 0.35});
  };

  private readonly onDocumentPointerDown = (e: Event): void => {
    if (!this.popoverOpen || !this.uiRoot) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const target = e.target as Node | null;
    if (path.includes(this.uiRoot) || (target && this.uiRoot.contains?.(target))) return;
    this.popoverOpen = false;
    this.renderUi();
  };

  private attachListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    this.host.addEventListener?.('pointerdown', this.onHostPointerOrWheel);
    this.host.addEventListener?.('wheel', this.onHostPointerOrWheel, {passive: true});
    if (typeof window !== 'undefined') {
      window.addEventListener?.('keydown', this.onKeyDown as EventListener);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener?.('pointerdown', this.onDocumentPointerDown);
    }
  }

  private detachListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.host.removeEventListener?.('pointerdown', this.onHostPointerOrWheel);
    this.host.removeEventListener?.('wheel', this.onHostPointerOrWheel);
    if (typeof window !== 'undefined') {
      window.removeEventListener?.('keydown', this.onKeyDown as EventListener);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener?.('pointerdown', this.onDocumentPointerDown);
    }
  }

  private get uiMountRoot(): HTMLElement | null {
    return (this.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? this.host;
  }

  private renderUi(): void {
    const mount = this.uiMountRoot;
    if (
      this.disposed ||
      !this.showUi ||
      this.bookmarks.length === 0 ||
      typeof document === 'undefined' ||
      !mount?.appendChild
    ) {
      this.removeUi();
      return;
    }
    if (!this.uiRoot) {
      const root = document.createElement('div');
      root.setAttribute('data-tl-bookmarks-ui', '');
      root.style.cssText =
        'position:absolute;left:50%;bottom:12px;transform:translateX(-50%);z-index:26;display:flex;flex-direction:column;align-items:center;gap:6px;font:500 12px/1.2 system-ui,sans-serif';
      mount.appendChild(root);
      this.uiRoot = root;
      this.uiMount = mount;
    }
    while (this.uiRoot.firstChild) {
      this.uiRoot.removeChild(this.uiRoot.firstChild);
    }

    if (this.popoverOpen) {
      const list = document.createElement('div');
      list.setAttribute('role', 'menu');
      list.style.cssText =
        'display:flex;flex-direction:column;gap:2px;min-width:160px;max-width:260px;max-height:220px;overflow-y:auto;padding:6px;border-radius:12px;background:rgba(15,23,42,.88);backdrop-filter:blur(10px);border:1px solid rgba(148,163,184,.28)';
      const hasMixed =
        this.bookmarks.some((b) => b.mode === 'orbit') &&
        this.bookmarks.some((b) => b.mode !== 'orbit');
      for (let i = 0; i < this.bookmarks.length; i++) {
        const bm = this.bookmarks[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        btn.setAttribute('data-bookmark-index', String(i));
        const active = i === this.activeIndex;
        btn.style.cssText = `display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;text-align:left;cursor:pointer;border:none;border-radius:8px;padding:6px 10px;font:inherit;color:${active ? '#7dd3fc' : '#f8fafc'};background:${active ? 'rgba(56,189,248,.2)' : 'transparent'}`;
        const label = document.createElement('span');
        label.textContent = bm.name;
        btn.appendChild(label);
        if (hasMixed) {
          const tag = document.createElement('span');
          tag.textContent = bm.mode === 'orbit' ? 'Orbit' : bm.mode === 'fly' ? 'Fly' : 'Walk';
          tag.style.cssText = 'font-size:10px;color:#94a3b8;text-transform:uppercase';
          btn.appendChild(tag);
        }
        btn.addEventListener?.('click', (ev: Event) => {
          ev.stopPropagation?.();
          this.popoverOpen = false;
          if (!this.goToBookmark(i, {duration: 0.35})) this.renderUi();
        });
        list.appendChild(btn);
      }
      this.uiRoot.appendChild(list);
    }

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', String(this.popoverOpen));
    trigger.textContent = this.popoverOpen ? 'Views ▴' : 'Views ▾';
    trigger.style.cssText =
      'cursor:pointer;border:1px solid rgba(148,163,184,.3);background:rgba(15,23,42,.76);backdrop-filter:blur(8px);color:#f8fafc;border-radius:999px;padding:6px 12px;font:inherit';
    trigger.addEventListener?.('click', (ev: Event) => {
      ev.stopPropagation?.();
      this.popoverOpen = !this.popoverOpen;
      this.renderUi();
    });
    this.uiRoot.appendChild(trigger);
    mount.style?.setProperty?.('--tl-bottom-inset', '52px');
  }

  private removeUi(): void {
    const mount =
      this.uiMount ?? (this.uiRoot?.parentElement as HTMLElement | null) ?? null;
    mount?.style?.removeProperty?.('--tl-bottom-inset');
    this.uiMount = null;
    this.uiRoot?.remove?.();
    this.uiRoot = null;
  }
}

const controllers = new WeakMap<object, BookmarksController>();
const viewerToHost = new WeakMap<object, BookmarksHostElement>();

function ensureController(el: BookmarksHostElement): BookmarksController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new BookmarksController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): BookmarksController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as BookmarksHostElement | undefined;
  if (host && typeof host === 'object') {
    const ctrl = controllers.get(host);
    if (ctrl) {
      viewerToHost.set(viewer, host);
      return ctrl;
    }
  }
  return null;
}

/** Optional `<three-live>` / `<xr-live>` mode-aware camera bookmarks plugin. */
export const bookmarksPlugin: ThreeLivePlugin = {
  name: 'three-live-bookmarks',
  observedAttributes: OBSERVED_ATTRS,
  onRegister(): void {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => bookmarksPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as BookmarksHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlBookmarksInstalled) return;
    el.__tlBookmarksInstalled = true;
    const existed = controllers.has(el);
    const ctrl = ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    const c = () => ensureController(el);
    Object.defineProperty(el, 'bookmarksController', {
      configurable: true,
      get: c,
    });
    el.getBookmarks = () => c().getBookmarks();
    el.setBookmarks = (bms) => c().setBookmarks(bms);
    el.goToBookmark = (id, opts) => c().goToBookmark(id, opts);
    el.nextBookmark = (opts) => c().nextBookmark(opts);
    el.prevBookmark = (opts) => c().prevBookmark(opts);
    if (existed && el.viewer?.gltf) ctrl.onModelLoaded(el.viewer);
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const ctrl = controllers.get(host);
    if (ctrl) {
      controllers.delete(host);
      ctrl.dispose();
    }
    (host as BookmarksHostElement).__tlBookmarksInstalled = false;
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.onModelLoaded(viewer);
  },
  onClearScene(viewer: any): void {
    controllerForViewer(viewer)?.onClearScene();
  },
  onUpdate(viewer: any, dt: number): void {
    controllerForViewer(viewer)?.step(viewer, dt);
  },
  needsContinuousFrame(viewer: any): boolean {
    return controllerForViewer(viewer)?.needsContinuousFrame() ?? false;
  },
};
