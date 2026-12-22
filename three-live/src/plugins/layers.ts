/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional domain-agnostic named layer visibility plugin
 * (`three-live/layers`, `dist/three-live-layers.min.js`) built on the shared
 * `ThreeLivePlugin` contract with 0 B added to core `<three-live>` bundles.
 *
 * Discovers layers from `extras.layer` / `userData.layer` (including parent
 * glTF node ancestors), falling back to top-level named groups/nodes so
 * multi-floor buildings (`Floor 1`, `Floor 2`, `Roof`) and mechanical CAD
 * assemblies (`Housing`, `PCB`, `Fasteners`) work out of the box with zero
 * mandatory schema.
 */

import {type ThreeLivePlugin} from '../plugin';

// tslint:disable:no-any Viewer/DOM/glTF interop types.

export interface LayerInfo {
  name: string;
  visible: boolean;
  meshCount: number;
}

export type PartIdentifier = string | number;

export interface LayersHostElement extends HTMLElement {
  viewer?: any;
  layersController?: LayersController;
  getLayers?: () => LayerInfo[];
  setLayerVisible?: (name: string, visible: boolean) => boolean;
  soloLayer?: (name: string | null) => void;
  hidePart?: (id: PartIdentifier) => boolean;
  showPart?: (id: PartIdentifier) => boolean;
  isolatePart?: (id: PartIdentifier | null) => boolean;
  isolateParts?: (ids: readonly PartIdentifier[]) => boolean;
  restoreParts?: () => void;
  __tlLayersInstalled?: boolean;
}

const OBSERVED_ATTRS = ['layers-ui', 'hidden-layers', 'solo-layer'];

function buildParentMap(gltf: any): Int32Array {
  const nodes: any[] = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const parent = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    const ch = nodes[i]?.children;
    if (!Array.isArray(ch)) continue;
    for (const c of ch) {
      if (typeof c === 'number' && c >= 0 && c < nodes.length) parent[c] = i;
    }
  }
  return parent;
}

/**
 * Resolves the canonical layer name for a `ThreeView` mesh using:
 * 1. Explicit `layer` metadata on mesh or ancestor glTF nodes (`extras.layer` / `userData.layer`)
 * 2. Top-level named ancestor node in `gltf.nodes` (e.g., `Floor 1`, `Housing`)
 * 3. `mesh.name` fallback
 */
export function resolveMeshLayerName(
  mesh: any,
  gltf: any,
  parentMap?: Int32Array,
): string | null {
  if (!mesh || mesh.isPluginMesh) return null;
  const rawMeshName = String(mesh.name ?? '').trim();
  if (rawMeshName.startsWith('__')) return null;

  const direct =
    mesh.extras?.layer ??
    mesh.userData?.layer ??
    mesh.extras?.xr?.layer ??
    mesh.userData?.xr?.layer;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const nodes: any[] = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const pMap = parentMap ?? buildParentMap(gltf);
  let cur = typeof mesh.nodeIndex === 'number' ? mesh.nodeIndex : -1;
  let topNamed: string | null = null;
  let guard = 0;
  while (cur >= 0 && cur < nodes.length && guard++ < 64) {
    const node = nodes[cur];
    const explicit = node?.extras?.layer ?? node?.extras?.xr?.layer;
    if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
    const nName = typeof node?.name === 'string' ? node.name.trim() : '';
    if (nName && !nName.startsWith('__')) {
      topNamed = nName;
    }
    cur = pMap[cur];
  }
  if (topNamed) return topNamed;
  return rawMeshName || null;
}

/**
 * Per-element layer discovery, visibility, soloing, and optional compact UI.
 */
export class LayersController {
  private layerOrder: string[] = [];
  private layerMeshes = new Map<string, any[]>();
  private layerVisible = new Map<string, boolean>();
  private initialMeshVis = new WeakMap<object, boolean>();
  private soloed: string | null = null;
  private hiddenParts = new Set<object>();
  private isolatedParts: Set<object> | null = null;
  private uiRoot: HTMLElement | null = null;
  private observer: MutationObserver | null = null;

  constructor(private readonly host: LayersHostElement) {
    if (typeof MutationObserver !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver((records) => {
        const changed = new Set<string>();
        for (const r of records) {
          if (r.attributeName) changed.add(r.attributeName);
        }
        this.syncAttributes(undefined, changed);
      });
      this.observer.observe(host, {
        attributes: true,
        attributeFilter: OBSERVED_ATTRS,
      });
    }
    if (host.viewer?.meshes?.length) {
      this.refresh(host.viewer);
    } else {
      this.syncAttributes();
    }
  }

  /** Re-indexes layers from `viewer.meshes` + `viewer.gltf`. */
  public refresh(viewer: any): void {
    this.layerOrder = [];
    this.layerMeshes.clear();
    const meshes: any[] = Array.isArray(viewer?.meshes) ? viewer.meshes : [];
    const gltf = viewer?.gltf;
    const parentMap = buildParentMap(gltf);

    for (const mesh of meshes) {
      const name = resolveMeshLayerName(mesh, gltf, parentMap);
      if (!name) continue;
      if (!this.initialMeshVis.has(mesh)) {
        this.initialMeshVis.set(mesh, mesh.visible !== false);
      }
      let list = this.layerMeshes.get(name);
      if (!list) {
        list = [];
        this.layerMeshes.set(name, list);
        this.layerOrder.push(name);
        if (!this.layerVisible.has(name)) this.layerVisible.set(name, true);
      }
      list.push(mesh);
    }
    // Prune stale layer visibility entries no longer present in the new model.
    for (const key of Array.from(this.layerVisible.keys())) {
      if (!this.layerMeshes.has(key)) this.layerVisible.delete(key);
    }
    if (this.soloed && !this.layerMeshes.has(this.soloed)) {
      this.soloed = null;
    }
    this.syncAttributes(viewer);
    this.applyVisibility(viewer);
    this.renderUI();
  }

  public getLayers(): LayerInfo[] {
    return this.layerOrder.map((name) => ({
      name,
      visible: this.soloed ? this.soloed === name : this.layerVisible.get(name) !== false,
      meshCount: this.layerMeshes.get(name)?.length ?? 0,
    }));
  }

  public setLayerVisible(name: string, visible: boolean): boolean {
    if (!this.layerMeshes.has(name)) return false;
    this.soloed = null;
    this.layerVisible.set(name, Boolean(visible));
    this.applyVisibility(this.host.viewer);
    this.renderUI();
    this.emitChange();
    return true;
  }

  public soloLayer(name: string | null): void {
    if (name === null || name === '') {
      this.soloed = null;
      for (const l of this.layerOrder) this.layerVisible.set(l, true);
    } else if (this.layerMeshes.has(name)) {
      this.soloed = name;
    } else {
      return;
    }
    this.applyVisibility(this.host.viewer);
    this.renderUI();
    this.emitChange();
  }

  private matchPartMeshes(id: PartIdentifier): any[] {
    const out: any[] = [];
    const seen = new Set<object>();
    const isNum = typeof id === 'number' && Number.isFinite(id);
    const key = isNum ? '' : String(id ?? '').trim();
    if (!isNum && !key) return out;
    for (const list of this.layerMeshes.values()) {
      for (const mesh of list) {
        if (seen.has(mesh)) continue;
        const matched = isNum
          ? mesh.nodeIndex === id || mesh.meshIndex === id
          : String(mesh.name ?? '').trim() === key;
        if (matched) {
          seen.add(mesh);
          out.push(mesh);
        }
      }
    }
    return out;
  }

  /** Hides an individual part by node/mesh name or nodeIndex without affecting siblings. */
  public hidePart(id: PartIdentifier): boolean {
    const matches = this.matchPartMeshes(id);
    if (matches.length === 0) return false;
    for (const m of matches) this.hiddenParts.add(m);
    this.applyVisibility(this.host.viewer);
    this.emitChange();
    return true;
  }

  /** Restores visibility of a previously hidden part by node/mesh name or nodeIndex. */
  public showPart(id: PartIdentifier): boolean {
    const matches = this.matchPartMeshes(id);
    if (matches.length === 0) return false;
    for (const m of matches) {
      this.hiddenParts.delete(m);
      if (this.isolatedParts) this.isolatedParts.add(m);
    }
    this.applyVisibility(this.host.viewer);
    this.emitChange();
    return true;
  }

  /** Isolates a single part (or restores all parts when `null` / empty). */
  public isolatePart(id: PartIdentifier | null): boolean {
    if (id === null || id === '') {
      this.restoreParts();
      return true;
    }
    return this.isolateParts([id]);
  }

  /** Isolates one or more parts by name or nodeIndex while preserving layer & initial visibility. */
  public isolateParts(ids: readonly PartIdentifier[]): boolean {
    const matched = new Set<object>();
    for (const id of ids) {
      for (const m of this.matchPartMeshes(id)) matched.add(m);
    }
    if (matched.size === 0) return false;
    this.isolatedParts = matched;
    for (const m of matched) this.hiddenParts.delete(m);
    this.applyVisibility(this.host.viewer);
    this.emitChange();
    return true;
  }

  /** Clears all part-level hides and isolation, restoring exact layer + initial visibility. */
  public restoreParts(): void {
    this.hiddenParts.clear();
    this.isolatedParts = null;
    this.applyVisibility(this.host.viewer);
    this.emitChange();
  }

  public clear(): void {
    this.layerOrder = [];
    this.layerMeshes.clear();
    this.layerVisible.clear();
    this.soloed = null;
    this.hiddenParts.clear();
    this.isolatedParts = null;
    this.renderUI();
  }

  public dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    for (const list of this.layerMeshes.values()) {
      for (const mesh of list) {
        mesh.visible = this.initialMeshVis.get(mesh) ?? true;
      }
    }
    this.host.viewer?.render?.();
    this.removeUI();
    this.clear();
  }

  private syncAttributes(viewerOverride?: any, changed?: Set<string>): void {
    const getA = (k: string) => this.host.getAttribute?.(k);
    if (!changed || changed.has('hidden-layers')) {
      const hiddenRaw = getA('hidden-layers');
      if (hiddenRaw !== null && hiddenRaw !== undefined) {
        const hiddenSet = new Set(
          hiddenRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
        for (const name of this.layerOrder) {
          this.layerVisible.set(name, !hiddenSet.has(name));
        }
        this.soloed = null;
      } else if (changed && changed.has('hidden-layers')) {
        for (const name of this.layerOrder) {
          this.layerVisible.set(name, true);
        }
        this.soloed = null;
      }
    }
    if (!changed || changed.has('solo-layer')) {
      const soloRaw = getA('solo-layer')?.trim();
      if (soloRaw) {
        if (this.layerMeshes.has(soloRaw)) this.soloed = soloRaw;
      } else if (soloRaw === '' || (changed && changed.has('solo-layer'))) {
        this.soloed = null;
      }
    }
    this.applyVisibility(viewerOverride ?? this.host.viewer);
    const wantUI =
      this.host.hasAttribute?.('layers-ui') &&
      getA('layers-ui')?.trim().toLowerCase() !== 'false';
    if (wantUI) this.renderUI();
    else this.removeUI();
  }

  private applyVisibility(viewer: any): void {
    for (const [name, list] of this.layerMeshes) {
      const showLayer = this.soloed
        ? this.soloed === name
        : this.layerVisible.get(name) !== false;
      for (const mesh of list) {
        const orig = this.initialMeshVis.get(mesh) ?? true;
        const partAllowed =
          !this.hiddenParts.has(mesh) &&
          (this.isolatedParts === null || this.isolatedParts.has(mesh));
        mesh.visible = showLayer && partAllowed && orig;
      }
    }
    viewer?.render?.();
  }

  private emitChange(): void {
    if (typeof CustomEvent === 'undefined') return;
    this.host.dispatchEvent?.(
      new CustomEvent('layers-change', {
        bubbles: true,
        composed: true,
        detail: {layers: this.getLayers(), solo: this.soloed},
      }),
    );
  }

  private uiCollapsed = false;

  private removeUI(): void {
    this.uiRoot?.remove?.();
    this.uiRoot = null;
  }

  private renderUI(): void {
    const mount =
      (this.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? this.host;
    if (typeof document === 'undefined' || !mount.appendChild) return;
    const wantUI =
      this.host.hasAttribute?.('layers-ui') &&
      this.host.getAttribute?.('layers-ui')?.trim().toLowerCase() !== 'false';
    if (!wantUI || this.layerOrder.length === 0) {
      this.removeUI();
      return;
    }
    const opts = parseLayersUiOptions(this.host.getAttribute?.('layers-ui'));
    if (!this.uiRoot) {
      const panel = document.createElement('div');
      panel.setAttribute('data-tl-layers-ui', '');
      panel.setAttribute('part', 'layers-ui');
      mount.appendChild(panel);
      this.uiRoot = panel;
      this.uiCollapsed = opts.collapsed;
    }
    const panel = this.uiRoot;
    const [vy, vx] = opts.position.split('-');
    panel.style.cssText =
      `position:absolute;${vy}:var(--tl-layers-ui-inset,12px);${vx}:var(--tl-layers-ui-inset,12px);z-index:20;background:rgba(15,23,42,.86);color:#f1f5f9;font:12px/1.4 system-ui,sans-serif;padding:8px 10px;border-radius:8px;backdrop-filter:blur(6px);max-height:55%;overflow:auto;min-width:140px;pointer-events:auto`;
    panel.setAttribute('data-position', opts.position);
    panel.toggleAttribute?.('data-collapsed', this.uiCollapsed);
    panel.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.style.cssText =
      `display:flex;justify-content:space-between;align-items:center;${this.uiCollapsed ? '' : 'margin-bottom:6px;'}font-weight:600;gap:8px`;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = `${this.uiCollapsed ? '\u25B8' : '\u25BE'} Layers`;
    toggle.setAttribute('aria-expanded', String(!this.uiCollapsed));
    toggle.style.cssText =
      'background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer';
    toggle.addEventListener('click', () => {
      this.uiCollapsed = !this.uiCollapsed;
      this.renderUI();
    });
    hdr.appendChild(toggle);
    if (this.uiCollapsed) {
      panel.appendChild(hdr);
      return;
    }
    if (this.soloed) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.textContent = 'All';
      resetBtn.style.cssText =
        'background:#334155;color:#f8fafc;border:0;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer';
      resetBtn.addEventListener('click', () => this.soloLayer(null));
      hdr.appendChild(resetBtn);
    }
    panel.appendChild(hdr);
    for (const info of this.getLayers()) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 0';
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;flex:1';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = info.visible;
      cb.addEventListener('change', () =>
        this.setLayerVisible(info.name, cb.checked),
      );
      label.appendChild(cb);
      label.appendChild(document.createTextNode(info.name));
      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.textContent = this.soloed === info.name ? 'All' : 'Solo';
      soloBtn.style.cssText =
        'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:1px 5px;font-size:10px;cursor:pointer';
      soloBtn.addEventListener('click', () =>
        this.soloLayer(this.soloed === info.name ? null : info.name),
      );
      row.appendChild(label);
      row.appendChild(soloBtn);
      panel.appendChild(row);
    }
  }
}

export type LayersUiPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/**
 * Parses `layers-ui` tokens: an optional corner (`top-left` default,
 * `top-right`, `bottom-left`, `bottom-right`) and optional `collapsed`, e.g.
 * `layers-ui="top-right collapsed"`. `""`/`true` keep the defaults.
 */
export function parseLayersUiOptions(raw: string | null | undefined): {
  position: LayersUiPosition;
  collapsed: boolean;
} {
  const tokens = String(raw ?? '').trim().toLowerCase().split(/[\s,]+/);
  const position =
    (tokens.find((t) =>
      ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(t),
    ) as LayersUiPosition | undefined) ?? 'top-left';
  return {position, collapsed: tokens.includes('collapsed')};
}

const controllers = new WeakMap<object, LayersController>();
const viewerToHost = new WeakMap<object, LayersHostElement>();

function ensureController(el: LayersHostElement): LayersController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new LayersController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): LayersController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as LayersHostElement | undefined;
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
 * Optional `<three-live>` / `<xr-live>` domain-agnostic named layers plugin.
 */
export const layersPlugin: ThreeLivePlugin = {
  name: 'three-live-layers',
  onRegister(): void {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => layersPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as LayersHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlLayersInstalled) return;
    el.__tlLayersInstalled = true;
    const ctrl = ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    Object.defineProperty(el, 'layersController', {
      configurable: true,
      get: () => ensureController(el),
    });
    el.getLayers = () => ensureController(el).getLayers();
    el.setLayerVisible = (name: string, visible: boolean) =>
      ensureController(el).setLayerVisible(name, visible);
    el.soloLayer = (name: string | null) =>
      ensureController(el).soloLayer(name);
    el.hidePart = (id: PartIdentifier) => ensureController(el).hidePart(id);
    el.showPart = (id: PartIdentifier) => ensureController(el).showPart(id);
    el.isolatePart = (id: PartIdentifier | null) =>
      ensureController(el).isolatePart(id);
    el.isolateParts = (ids: readonly PartIdentifier[]) =>
      ensureController(el).isolateParts(ids);
    el.restoreParts = () => ensureController(el).restoreParts();
    if (el.viewer?.meshes?.length) ctrl.refresh(el.viewer);
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const ctrl = controllers.get(host);
    if (ctrl) {
      controllers.delete(host);
      ctrl.dispose();
    }
    (host as LayersHostElement).__tlLayersInstalled = false;
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.refresh(viewer);
  },
  onClearScene(viewer: any): void {
    controllerForViewer(viewer)?.clear();
  },
};
