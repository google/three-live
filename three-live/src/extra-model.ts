// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Declarative `<extra-model>` child element (`<model-viewer>`
 * v4.4.0 parity), transform parsers, and multi-model GLB merger.
 */

import {evaluateCssTerms} from './css-expr';
import type {GLBData} from './glb-utils';
import {materializeRawImages} from './raw-image';
import type {Model} from './scene-graph';

export interface ExtraModelChangedDetail {
  srcChanged: boolean;
  src: string | null;
  offset: string;
  orientation: string;
  scale: string;
  animationName: string | null;
  background: boolean;
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

export function parseExtraVec3(
  raw: string | null | undefined,
  def: number,
  allowScalar = false,
): [number, number, number] {
  if (!raw) return [def, def, def];
  const t = evaluateCssTerms(raw);
  if (allowScalar && t.length === 1 && Number.isFinite(t[0].n)) {
    return [t[0].n, t[0].n, t[0].n];
  }
  return t.length >= 3
    ? [
        Number.isFinite(t[0].n) ? t[0].n : def,
        Number.isFinite(t[1].n) ? t[1].n : def,
        Number.isFinite(t[2].n) ? t[2].n : def,
      ]
    : [def, def, def];
}

export function eulerYXZToQuat(
  r: number,
  p: number,
  y: number,
): [number, number, number, number] {
  const c1 = Math.cos(p / 2), s1 = Math.sin(p / 2);
  const c2 = Math.cos(y / 2), s2 = Math.sin(y / 2);
  const c3 = Math.cos(r / 2), s3 = Math.sin(r / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3,
  ];
}

const ATTRS = ['src', 'offset', 'orientation', 'scale', 'animation-name', 'background'];

export class ExtraModelElement extends BaseHTMLElement {
  static get is(): string { return 'extra-model'; }
  static get observedAttributes(): string[] { return ATTRS; }
  public model?: Model;
  public declare src: string | null;
  public declare offset: string;
  public declare orientation: string;
  public declare scale: string;
  public declare animationName: string | null;
  public declare background: boolean;

  public attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal || typeof CustomEvent === 'undefined') return;
    this.dispatchEvent(
      new CustomEvent<ExtraModelChangedDetail>('extra-model-changed', {
        bubbles: true,
        composed: true,
        detail: {
          srcChanged: name === 'src',
          src: this.src,
          offset: this.offset,
          orientation: this.orientation,
          scale: this.scale,
          animationName: this.animationName,
          background: this.background,
        },
      }),
    );
  }
}

for (const [prop, attr, def] of [
  ['src', 'src', null],
  ['offset', 'offset', '0m 0m 0m'],
  ['orientation', 'orientation', '0deg 0deg 0deg'],
  ['scale', 'scale', '1 1 1'],
  ['animationName', 'animation-name', null],
] as const) {
  Object.defineProperty(ExtraModelElement.prototype, prop, {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute(attr) ?? def; },
    set(this: HTMLElement, v: string | null) {
      if (v == null) this.removeAttribute(attr);
      else this.setAttribute(attr, v);
    },
  });
}
Object.defineProperty(ExtraModelElement.prototype, 'background', {
  configurable: true,
  get(this: HTMLElement) {
    return this.hasAttribute('background') && this.getAttribute('background') !== 'false';
  },
  set(this: HTMLElement, v: boolean) {
    if (v) this.setAttribute('background', '');
    else this.removeAttribute('background');
  },
});

export function defineExtraModel(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('extra-model')) {
    customElements.define('extra-model', ExtraModelElement);
  }
}
defineExtraModel();

function decodeDataUriBytes(uri: string): Uint8Array | null {
  const m = /^data:[^,]*?(;base64)?,(.*)$/is.exec(uri);
  if (!m) return null;
  const s = m[1] ? atob(m[2]) : decodeURIComponent(m[2]);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Merges multiple `GLBData` models (with optional TRS wrappers) into one `GLBData`. */
export function mergeGLBModels(
  entries: Array<{
    glb: GLBData;
    offset?: [number, number, number];
    orientation?: [number, number, number];
    scale?: [number, number, number];
  }>,
): GLBData {
  // tslint:disable-next-line:no-any
  const out: any = {
    asset: {version: '2.0', generator: 'three-live'},
    scene: 0,
    scenes: [{nodes: [] as number[]}],
    nodes: [], meshes: [], materials: [], textures: [], images: [],
    samplers: [], accessors: [], bufferViews: [],
  };
  const binParts: Uint8Array[] = [];
  let binLen = 0;
  const exU = new Set<string>(), exR = new Set<string>();
  const varNames: string[] = [];
  const pushBin = (raw: Uint8Array | null): number => {
    const pad = (4 - (binLen % 4)) % 4;
    if (pad) { binParts.push(new Uint8Array(pad)); binLen += pad; }
    const base = binLen;
    if (raw?.byteLength) { binParts.push(raw); binLen += raw.byteLength; }
    return base;
  };
  // tslint:disable-next-line:no-any
  const add = (o: any, k: string, b: number) => { if (o && typeof o[k] === 'number') o[k] += b; };
  const addA = (a: number[] | undefined, b: number) => (a ? a.map((v) => v + b) : a);

  for (let ei = 0; ei < entries.length; ei++) {
    const {glb: rawGlb, offset, orientation, scale} = entries[ei];
    const glb = materializeRawImages(rawGlb);
    // tslint:disable-next-line:no-any
    const g: any = JSON.parse(JSON.stringify(glb.gltf || {}));
    const binRaw = glb.bin instanceof Uint8Array
      ? glb.bin
      : glb.bin
        ? new Uint8Array(glb.bin as ArrayBuffer)
        : null;
    const bufOffs: number[] = [];
    const gBufs = Array.isArray(g.buffers) && g.buffers.length ? g.buffers : [{}];
    for (let bi = 0; bi < gBufs.length; bi++) {
      const u = typeof gBufs[bi]?.uri === 'string' ? gBufs[bi].uri : null;
      const bytes = u ? decodeDataUriBytes(u) : bi === 0 ? binRaw : null;
      bufOffs.push(pushBin(bytes));
    }

    const bvB = out.bufferViews.length, acB = out.accessors.length, imB = out.images.length;
    const saB = out.samplers.length, txB = out.textures.length, mtB = out.materials.length;
    const msB = out.meshes.length, ndB = out.nodes.length, skB = out.skins?.length ?? 0;

    const varMap: number[] = [];
    const localVars = g.extensions?.KHR_materials_variants?.variants;
    if (Array.isArray(localVars)) {
      for (const v of localVars) {
        const nm = String(v?.name ?? '');
        let vi = varNames.indexOf(nm);
        if (vi < 0) { vi = varNames.length; varNames.push(nm); }
        varMap.push(vi);
      }
    }

    for (const e of g.extensionsUsed || []) if (e !== 'KHR_lights_punctual') exU.add(e);
    for (const e of g.extensionsRequired || []) if (e !== 'KHR_lights_punctual') exR.add(e);
    for (const x of g.bufferViews || []) {
      const off = bufOffs[x.buffer ?? 0] ?? 0;
      const mo = x.extensions?.EXT_meshopt_compression;
      if (mo) {
        const moOff = bufOffs[mo.buffer ?? 0] ?? 0;
        mo.buffer = 0;
        mo.byteOffset = (mo.byteOffset || 0) + moOff;
      }
      out.bufferViews.push({...x, buffer: 0, byteOffset: (x.byteOffset || 0) + off});
    }
    for (const x of g.accessors || []) { add(x, 'bufferView', bvB); add(x.sparse?.indices, 'bufferView', bvB); add(x.sparse?.values, 'bufferView', bvB); out.accessors.push(x); }
    for (const x of g.images || []) { add(x, 'bufferView', bvB); out.images.push(x); }
    for (const x of g.samplers || []) out.samplers.push(x);
    for (const x of g.textures || []) {
      add(x, 'source', imB);
      add(x, 'sampler', saB);
      add(x.extensions?.KHR_texture_basisu, 'source', imB);
      add(x.extensions?.EXT_texture_webp, 'source', imB);
      out.textures.push(x);
    }
    for (const m of g.materials || []) {
      for (const k of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) add(m[k], 'index', txB);
      add(m.pbrMetallicRoughness?.baseColorTexture, 'index', txB);
      add(m.pbrMetallicRoughness?.metallicRoughnessTexture, 'index', txB);
      for (const ex of Object.values(m.extensions || {})) {
        if (ex && typeof ex === 'object') for (const [k, v] of Object.entries(ex as Record<string, unknown>)) if (k.endsWith('Texture')) add(v, 'index', txB);
      }
      out.materials.push(m);
    }
    for (const ms of g.meshes || []) {
      for (const p of ms.primitives || []) {
        for (const k of Object.keys(p.attributes || {})) p.attributes[k] += acB;
        add(p, 'indices', acB); add(p, 'material', mtB);
        for (const tg of p.targets || []) for (const k of Object.keys(tg)) tg[k] += acB;
        add(p.extensions?.KHR_draco_mesh_compression, 'bufferView', bvB);
        const vm = p.extensions?.KHR_materials_variants?.mappings;
        if (Array.isArray(vm)) {
          for (const mp of vm) {
            add(mp, 'material', mtB);
            if (Array.isArray(mp.variants)) mp.variants = mp.variants.map((v: number) => varMap[v] ?? v);
          }
        }
      }
      out.meshes.push(ms);
    }
    if (g.skins?.length) {
      out.skins = out.skins || [];
      for (const sk of g.skins) { add(sk, 'inverseBindMatrices', acB); add(sk, 'skeleton', ndB); sk.joints = addA(sk.joints, ndB); out.skins.push(sk); }
    }
    for (const n of g.nodes || []) {
      add(n, 'mesh', msB); add(n, 'skin', skB); n.children = addA(n.children, ndB);
      delete n.camera;
      if (n.extensions) {
        delete n.extensions.KHR_lights_punctual;
        const inst = n.extensions.EXT_mesh_gpu_instancing?.attributes;
        if (inst) for (const k of Object.keys(inst)) inst[k] += acB;
        if (!Object.keys(n.extensions).length) delete n.extensions;
      }
      out.nodes.push(n);
    }
    if (g.animations?.length) {
      out.animations = out.animations || [];
      for (const an of g.animations) {
        for (const s of an.samplers || []) { add(s, 'input', acB); add(s, 'output', acB); }
        for (const ch of an.channels || []) add(ch.target, 'node', ndB);
        out.animations.push(an);
      }
    }
    const sc = g.scenes?.[g.scene ?? 0] ?? g.scenes?.[0];
    const roots = addA(sc?.nodes, ndB) || [];
    const hasT = offset?.some((v) => v !== 0), hasR = orientation?.some((v) => v !== 0), hasS = scale?.some((v) => v !== 1);
    if (hasT || hasR || hasS) {
      // tslint:disable-next-line:no-any
      const w: any = {name: `model_${ei}`, children: roots};
      if (hasT) w.translation = [...offset!];
      if (hasR) w.rotation = eulerYXZToQuat(orientation![0], orientation![1], orientation![2]);
      if (hasS) w.scale = [...scale!];
      out.scenes[0].nodes.push(out.nodes.push(w) - 1);
    } else out.scenes[0].nodes.push(...roots);
  }
  for (const k of ['nodes', 'meshes', 'materials', 'textures', 'images', 'samplers', 'accessors', 'bufferViews']) {
    if (!out[k].length) delete out[k];
  }
  if (varNames.length) {
    out.extensions = {KHR_materials_variants: {variants: varNames.map((name) => ({name}))}};
    exU.add('KHR_materials_variants');
  }
  if (exU.size) out.extensionsUsed = [...exU];
  if (exR.size) out.extensionsRequired = [...exR];
  const bin = new Uint8Array(binLen);
  for (let o = 0, i = 0; i < binParts.length; o += binParts[i++].byteLength) bin.set(binParts[i], o);
  if (binLen) out.buffers = [{byteLength: binLen}];
  return {gltf: out, bin: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)};
}

/** Module-scoped WeakMap state for ThreeLiveElement PR 5 (mangled cleanly by esbuild). */
export interface ElPr5State {
  a: HTMLAnchorElement | null;
  am: ((ev: Event) => void) | null;
  ab: AbortController | null;
  tk: number;
  lp: boolean;
  els: ExtraModelElement[];
  srcs: string[];
  cb: ((ev: Event) => void) | null;
  ec: unknown;
  er: unknown;
}

const elPr5Map = new WeakMap<object, ElPr5State>();
export function getElPr5(el: object): ElPr5State {
  let s = elPr5Map.get(el);
  if (!s) {
    s = {a: null, am: null, ab: null, tk: 0, lp: false, els: [], srcs: [], cb: null, ec: null, er: null};
    elPr5Map.set(el, s);
  }
  return s;
}
