/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional ergonomic section-plane controller & UI add-on
 * (`three-live/section`, `dist/three-live-section.min.js`) built on the shared
 * `ThreeLivePlugin` contract with 0 B added to core `<three-live>` bundles.
 *
 * Drives `<three-live>`'s canonical `section-plane` attribute (so WebGL2,
 * WebGPU, shadow maps, picking, and `section-cap="solid"` poché caps stay in
 * lockstep) while adding normalized `section-offset="0..1"` or meter offsets,
 * a compact `section-ui` axis + slider overlay, and a clean programmatic API.
 */

import {type ThreeLivePlugin} from '../plugin';
import {installSectionPlane} from '../section-plane';

// tslint:disable:no-any Viewer/DOM interop types.

export type SectionAxis = 'none' | 'x' | 'y' | 'z' | '-x' | '-y' | '-z';

export interface SectionState {
  axis: SectionAxis;
  /** World/model-space cut coordinate in meters along the axis (`0` when `axis === 'none'`). */
  offsetMeters: number;
  /** Normalized `[0..1]` fraction across the model's axis bounding span. */
  normalized: number;
}

export interface SectionHostElement extends HTMLElement {
  viewer?: any;
  sectionController?: SectionController;
  setSectionPlane?: (axis: SectionAxis, offset?: number | string) => void;
  clearSectionPlane?: () => void;
  getSectionPlane?: () => SectionState;
  __tlSectionInstalled?: boolean;
}

const OBSERVED_ATTRS = ['section-axis', 'section-offset', 'section-ui', 'section-plane'];
const VALID_AXES = new Set<SectionAxis>(['none', 'x', 'y', 'z', '-x', '-y', '-z']);

function axisIndex(axis: SectionAxis): 0 | 1 | 2 {
  const bare = axis.replace(/^-/, '');
  return bare === 'x' ? 0 : bare === 'y' ? 1 : 2;
}

/**
 * Parses `section-offset` as either explicit meters (`"1.2m"`, `"120cm"`) or
 * normalized `[0..1]` fraction of `[min, max]` along the active axis.
 */
export function resolveSectionOffset(
  raw: number | string | null | undefined,
  min: number,
  max: number,
): {meters: number; normalized: number} {
  const span = Math.max(1e-4, max - min);
  if (raw === null || raw === undefined || raw === '') {
    return {meters: min + span * 0.5, normalized: 0.5};
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const norm = Math.max(0, Math.min(1, (raw - min) / span));
    return {meters: raw, normalized: norm};
  }
  const s = String(raw).trim().toLowerCase();
  const unitMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))(mm|cm|m|ft|in)$/.exec(s);
  if (unitMatch) {
    let meters = Number(unitMatch[1]);
    const u = unitMatch[2];
    if (u === 'cm') meters *= 0.01;
    else if (u === 'mm') meters *= 0.001;
    else if (u === 'ft') meters *= 0.3048;
    else if (u === 'in') meters *= 0.0254;
    const norm = Math.max(0, Math.min(1, (meters - min) / span));
    return {meters, normalized: norm};
  }
  const num = Number(s);
  if (Number.isFinite(num)) {
    const norm = Math.max(0, Math.min(1, num));
    return {meters: min + span * norm, normalized: norm};
  }
  return {meters: min + span * 0.5, normalized: 0.5};
}

function getAxisBounds(viewer: any, axis: SectionAxis): [number, number] {
  const idx = axisIndex(axis);
  const b = viewer?.bounds;
  if (b?.min && b?.max && Number.isFinite(b.min[idx]) && Number.isFinite(b.max[idx])) {
    return [b.min[idx], b.max[idx]];
  }
  const c = b?.center?.[idx] ?? 0;
  const r = Math.max(0.5, b?.radius ?? 2);
  return [c - r, c + r];
}

/**
 * Per-element section-plane controller & optional compact UI overlay.
 */
export class SectionController {
  private axis: SectionAxis = 'none';
  private offsetMeters = 0;
  private normalized = 0.5;
  private internalWrite = false;
  private lastWrittenPlane: string | null = null;
  private uiRoot: HTMLElement | null = null;
  private observer: MutationObserver | null = null;

  constructor(private readonly host: SectionHostElement) {
    if (typeof MutationObserver !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver((records) => {
        if (this.internalWrite) return;
        // MutationObserver delivers records asynchronously (after `finally`
        // clears `internalWrite`), so ignore `section-plane` records that only
        // reflect our own last write while preserving any external mutations.
        const hasExternal = records.some(
          (r) =>
            r.attributeName !== 'section-plane' ||
            this.host.getAttribute?.('section-plane') !== this.lastWrittenPlane,
        );
        if (hasExternal) this.syncFromAttributes();
      });
      this.observer.observe(host, {
        attributes: true,
        attributeFilter: OBSERVED_ATTRS,
      });
    }
    this.syncFromAttributes();
  }

  public getState(): SectionState {
    return {
      axis: this.axis,
      offsetMeters: this.offsetMeters,
      normalized: this.normalized,
    };
  }

  /**
   * Sets the active section plane. `offset` may be a meter number, a unit
   * string (`"1.2m"`, `"120cm"`), or a normalized string (`"0.5"`).
   */
  public setSectionPlane(axis: SectionAxis, offset?: number | string): void {
    const normAxis = (String(axis ?? 'none').trim().toLowerCase() ||
      'none') as SectionAxis;
    if (!VALID_AXES.has(normAxis)) return;
    this.axis = normAxis;
    if (normAxis === 'none') {
      this.offsetMeters = 0;
      this.writeHostAttr('none');
    } else {
      const [lo, hi] = getAxisBounds(this.host.viewer, normAxis);
      const resolved = resolveSectionOffset(
        offset !== undefined ? offset : this.normalized.toFixed(4),
        lo,
        hi,
      );
      this.offsetMeters = resolved.meters;
      this.normalized = resolved.normalized;
      this.writeHostAttr(`${normAxis}:${resolved.meters.toFixed(4)}`);
    }
    this.renderUI();
    this.emitChange();
  }

  public clearSectionPlane(): void {
    this.setSectionPlane('none');
  }

  public onModelLoaded(): void {
    this.syncFromAttributes();
  }

  public dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.removeUI();
  }

  private writeHostAttr(val: string): void {
    this.lastWrittenPlane = val;
    if (this.host.getAttribute?.('section-plane') !== val) {
      this.internalWrite = true;
      try {
        this.host.setAttribute?.('section-plane', val);
      } finally {
        this.internalWrite = false;
      }
    }
    this.host.viewer?.render?.();
  }

  private syncFromAttributes(): void {
    const getA = (k: string) => this.host.getAttribute?.(k);
    const rawPlane = getA('section-plane')?.trim().toLowerCase() ?? '';
    const rawAxis = getA('section-axis')?.trim().toLowerCase() ?? '';
    const rawOffset = getA('section-offset');

    // If `section-axis` is set and `section-plane` only reflects our own previous
    // normalized write (e.g. before the real model bounds loaded), re-resolve
    // against the latest bounds instead of treating it as a manual meter pin.
    const isSelfWritten =
      this.lastWrittenPlane !== null && rawPlane === this.lastWrittenPlane.toLowerCase();

    // Support shorthand `section-plane="y"` + `section-offset="0.5"` OR canonical `section-plane="y:1.2"`.
    const explicitMatch =
      !(rawAxis && isSelfWritten)
        ? /^([+-]?[xyz])\s*:\s*([+-]?(?:\d+\.?\d*|\.\d+))$/.exec(rawPlane)
        : null;
    if (explicitMatch) {
      const ax = explicitMatch[1].replace(/^\+/, '') as SectionAxis;
      const meters = Number(explicitMatch[2]);
      if (VALID_AXES.has(ax) && Number.isFinite(meters)) {
        const [lo, hi] = getAxisBounds(this.host.viewer, ax);
        const span = Math.max(1e-4, hi - lo);
        this.axis = ax;
        this.offsetMeters = meters;
        this.normalized = Math.max(0, Math.min(1, (meters - lo) / span));
      }
    } else {
      const bare = (rawAxis || rawPlane).replace(/^\+/, '') as SectionAxis;
      if (VALID_AXES.has(bare) && bare !== 'none') {
        const [lo, hi] = getAxisBounds(this.host.viewer, bare);
        const res = resolveSectionOffset(rawOffset, lo, hi);
        this.axis = bare;
        this.offsetMeters = res.meters;
        this.normalized = res.normalized;
        this.writeHostAttr(`${bare}:${res.meters.toFixed(4)}`);
      } else if (rawPlane === '' || rawPlane === 'none' || rawPlane === 'false') {
        this.axis = 'none';
      }
    }
    this.renderUI();
  }

  private emitChange(): void {
    if (typeof CustomEvent === 'undefined') return;
    this.host.dispatchEvent?.(
      new CustomEvent('section-change', {
        bubbles: true,
        composed: true,
        detail: this.getState(),
      }),
    );
  }

  private removeUI(): void {
    this.uiRoot?.remove?.();
    this.uiRoot = null;
  }

  private renderUI(): void {
    const mount =
      (this.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? this.host;
    if (typeof document === 'undefined' || !mount.appendChild) return;
    const wantUI =
      this.host.hasAttribute?.('section-ui') &&
      this.host.getAttribute?.('section-ui')?.trim().toLowerCase() !== 'false';
    if (!wantUI) {
      this.removeUI();
      return;
    }
    if (!this.uiRoot) {
      const panel = document.createElement('div');
      panel.setAttribute('data-tl-section-ui', '');
      // Dock bottom-left so it never overlaps `layers-ui` (top-left).
      panel.style.cssText =
        'position:absolute;bottom:12px;left:12px;z-index:20;background:rgba(15,23,42,.86);color:#f1f5f9;font:12px/1.4 system-ui,sans-serif;padding:8px 10px;border-radius:8px;backdrop-filter:blur(6px);min-width:190px;pointer-events:auto';
      mount.appendChild(panel);
      this.uiRoot = panel;
    }
    const panel = this.uiRoot;
    panel.innerHTML = '';

    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:4px;align-items:center;margin-bottom:6px';
    const baseAxes: Array<[string, SectionAxis]> = [
      ['Off', 'none'],
      ['X', 'x'],
      ['Y', 'y'],
      ['Z', 'z'],
    ];
    for (const [label, ax] of baseAxes) {
      const active =
        ax === 'none'
          ? this.axis === 'none'
          : this.axis === ax || this.axis === (`-${ax}` as SectionAxis);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText = `background:${active ? '#38bdf8' : '#1e293b'};color:${active ? '#0f172a' : '#e2e8f0'};border:0;border-radius:4px;padding:2px 7px;font-size:11px;font-weight:600;cursor:pointer`;
      btn.addEventListener('click', () => this.setSectionPlane(ax));
      bar.appendChild(btn);
    }
    if (this.axis !== 'none') {
      const flip = document.createElement('button');
      flip.type = 'button';
      flip.textContent = '±';
      flip.title = 'Flip cut direction';
      flip.style.cssText =
        'background:#334155;color:#f8fafc;border:0;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer;margin-left:auto';
      flip.addEventListener('click', () => {
        const flipped = (
          this.axis.startsWith('-') ? this.axis.slice(1) : `-${this.axis}`
        ) as SectionAxis;
        this.setSectionPlane(flipped, this.offsetMeters);
      });
      bar.appendChild(flip);
    }
    panel.appendChild(bar);

    if (this.axis !== 'none') {
      const [lo, hi] = getAxisBounds(this.host.viewer, this.axis);
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = String(lo);
      slider.max = String(hi);
      slider.step = String(Math.max(0.005, (hi - lo) / 200));
      slider.value = String(this.offsetMeters);
      slider.style.cssText = 'width:100%;cursor:pointer';
      const readout = document.createElement('div');
      readout.style.cssText = 'font-size:11px;color:#cbd5e1;text-align:right';
      readout.textContent = `${this.axis.toUpperCase()} = ${this.offsetMeters.toFixed(2)} m`;
      slider.addEventListener('input', () => {
        const v = Number(slider.value);
        this.offsetMeters = v;
        this.normalized = Math.max(0, Math.min(1, (v - lo) / Math.max(1e-4, hi - lo)));
        readout.textContent = `${this.axis.toUpperCase()} = ${v.toFixed(2)} m`;
        this.writeHostAttr(`${this.axis}:${v.toFixed(4)}`);
        this.emitChange();
      });
      panel.appendChild(slider);
      panel.appendChild(readout);
    }
  }
}

const controllers = new WeakMap<object, SectionController>();
const viewerToHost = new WeakMap<object, SectionHostElement>();

function ensureController(el: SectionHostElement): SectionController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new SectionController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): SectionController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as SectionHostElement | undefined;
  if (host && typeof host === 'object') {
    const ctrl = controllers.get(host);
    if (ctrl) {
      viewerToHost.set(viewer, host);
      return ctrl;
    }
  }
  return null;
}

/**
 * Optional `<three-live>` / `<xr-live>` interactive section-plane plugin.
 */
export const sectionPlugin: ThreeLivePlugin = {
  name: 'three-live-section',
  onRegister(): void {
    installSectionPlane();
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => sectionPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as SectionHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlSectionInstalled) return;
    el.__tlSectionInstalled = true;
    ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    Object.defineProperty(el, 'sectionController', {
      configurable: true,
      get: () => ensureController(el),
    });
    el.setSectionPlane = (axis: SectionAxis, offset?: number | string) =>
      ensureController(el).setSectionPlane(axis, offset);
    el.clearSectionPlane = () => ensureController(el).clearSectionPlane();
    el.getSectionPlane = () => ensureController(el).getState();
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const ctrl = controllers.get(host);
    if (ctrl) {
      controllers.delete(host);
      ctrl.dispose();
    }
    (host as SectionHostElement).__tlSectionInstalled = false;
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.onModelLoaded();
  },
};
