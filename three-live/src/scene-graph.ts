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
 * @fileoverview `<model-viewer>` v4.4.0 scene-graph classes (`Model`,
 * `Material`, `PBRMetallicRoughness`, `TextureInfo`, `Texture`, `Sampler`,
 * `Image`), `KHR_materials_variants` authoring, and glTF/GLB export syncing.
 */

import type * as THREE from 'three';

export type AlphaMode = 'OPAQUE' | 'MASK' | 'BLEND';
export type MinFilter = 9728 | 9729 | 9984 | 9985 | 9986 | 9987;
export type MagFilter = 9728 | 9729;
export type WrapMode = 33071 | 33648 | 10497;
export type RGBA = [number, number, number, number];
export interface Vector2DInterface { u: number; v: number; }
export interface Vector2D extends Vector2DInterface { toString(): string; }
export type TextureSlot = 'baseColor' | 'metallicRoughness' | 'normal' | 'occlusion' | 'emissive';
export type TextureRasterizer = (tex: THREE.Texture, w: number, h: number) => HTMLCanvasElement | null;

// Contiguous Three.js r187 enum offsets: wrap 1000..1002, filter 1003..1008.
const W: readonly WrapMode[] = [10497, 33071, 33648];
const F: readonly MinFilter[] = [9728, 9984, 9986, 9729, 9985, 9987];
const SLOT_PROPS: Record<TextureSlot, readonly string[]> = {
  baseColor: ['map'], metallicRoughness: ['metalnessMap', 'roughnessMap'],
  normal: ['normalMap'], occlusion: ['aoMap'], emissive: ['emissiveMap'],
};

const v2 = (u: number, v: number): Vector2D => ({u, v, toString() { return `${this.u} ${this.v}`; }});
const applyAll = (s: Set<THREE.MeshStandardMaterial>, fn: (m: THREE.MeshStandardMaterial) => void, u: () => void) => {
  for (const m of s) { fn(m); m.needsUpdate = true; }
  u();
};
const canvasToBlob = (c: HTMLCanvasElement, mime: string): Promise<Blob | null> =>
  typeof c.toBlob === 'function' ? new Promise((r) => c.toBlob(r, mime)) : Promise.resolve(null);
let imgSeq = 0;

// tslint:disable-next-line:no-any
const is2D = (o: any): boolean =>
  Boolean(o && typeof o === 'object' && typeof o.width === 'number' && typeof o.height === 'number' && !ArrayBuffer.isView(o.data));

function toCanvas(tex: THREE.Texture, w: number, h: number, gpu?: TextureRasterizer): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  // tslint:disable-next-line:no-any
  const img = tex.image as any;
  if (gpu && ((tex as {isCompressedTexture?: boolean}).isCompressedTexture || !is2D(img))) {
    const out = gpu(tex, w, h);
    if (out) return out;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext?.('2d');
  if (!ctx || !is2D(img)) return null;
  try { ctx.drawImage(img, 0, 0, w, h); return c; } catch { return null; }
}

async function canvasBytes(c: HTMLCanvasElement, mime: string): Promise<Uint8Array | null> {
  const b = await canvasToBlob(c, mime);
  if (b) return new Uint8Array(await b.arrayBuffer());
  const b64 = c.toDataURL?.(mime).split(',')[1];
  return b64 ? Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)) : null;
}

export interface ImageMetadata {
  name?: string; uri?: string; bufferView?: number; mimeType?: string; rasterizeTexture?: TextureRasterizer;
}

export class Sampler {
  /** @internal */ _t: THREE.Texture;
  /** @internal */ _d = false;
  private _u: () => void;
  private _n: string;

  constructor(u: () => void, t: THREE.Texture, n = '') {
    this._u = u; this._t = t; this._n = n || t.name || '';
  }

  get name(): string { return this._n || this._t.name || ''; }
  get minFilter(): MinFilter { return F[(this._t.minFilter as number) - 1003] ?? 9987; }
  get magFilter(): MagFilter { return (this._t.magFilter as number) === 1003 ? 9728 : 9729; }
  get wrapS(): WrapMode { return W[(this._t.wrapS as number) - 1000] ?? 10497; }
  get wrapT(): WrapMode { return W[(this._t.wrapT as number) - 1000] ?? 10497; }
  get rotation(): number { return this._t.rotation; }
  get scale(): Vector2D { return v2(this._t.repeat.x, this._t.repeat.y); }
  get offset(): Vector2D { return v2(this._t.offset.x, this._t.offset.y); }

  private _dirty(): void { this._d = true; this._t.needsUpdate = true; this._u(); }
  private _tx(): void { this._t.matrixAutoUpdate = true; this._t.updateMatrix?.(); this._dirty(); }

  setMinFilter(f: MinFilter): void {
    const i = F.indexOf(f);
    if (i < 0) return;
    const v = 1003 + i;
    this._t.minFilter = v as THREE.MinificationTextureFilter;
    this._t.generateMipmaps = !(this._t as {isCompressedTexture?: boolean}).isCompressedTexture && v !== 1003 && v !== 1006;
    this._dirty();
  }
  setMagFilter(f: MagFilter): void {
    if (f !== 9728 && f !== 9729) return;
    this._t.magFilter = (f === 9728 ? 1003 : 1006) as THREE.MagnificationTextureFilter;
    this._dirty();
  }
  setWrapS(m: WrapMode): void { const i = W.indexOf(m); if (i >= 0) { this._t.wrapS = (1000 + i) as THREE.Wrapping; this._dirty(); } }
  setWrapT(m: WrapMode): void { const i = W.indexOf(m); if (i >= 0) { this._t.wrapT = (1000 + i) as THREE.Wrapping; this._dirty(); } }
  setRotation(r: number | null): void { this._t.rotation = r == null ? 0 : Number(r) || 0; this._tx(); }
  setScale(s: Vector2DInterface | null): void { this._t.repeat.set(s == null ? 1 : Number(s.u), s == null ? 1 : Number(s.v)); this._tx(); }
  setOffset(o: Vector2DInterface | null): void { this._t.offset.set(o == null ? 0 : Number(o.u), o == null ? 0 : Number(o.v)); this._tx(); }
}

export class Image {
  /** @internal */ _t: THREE.Texture;
  private _u: () => void;
  private _n: string;
  private _uri?: string;
  private _bv?: number;
  private _r?: TextureRasterizer;

  constructor(u: () => void, t: THREE.Texture, meta: ImageMetadata = {}) {
    this._u = u; this._t = t; this._bv = meta.bufferView; this._r = meta.rasterizeTexture;
    // tslint:disable-next-line:no-any
    const img = t.image as any;
    this._uri = meta.uri ?? (meta.bufferView == null
      ? (typeof img?.src === 'string' && img.src) || (/^(https?:|blob:|data:|\/|\.)/.test(t.name || '') ? t.name : undefined)
      : undefined);
    this._n = meta.name || (typeof img?.name === 'string' && img.name) ||
      this._uri?.split('/').pop()?.split(/[?#]/)[0] || t.name || `adhoc_image${imgSeq++}`;
  }

  get name(): string { return this._n; }
  set name(v: string) { this._n = String(v ?? ''); }
  get type(): 'embedded' | 'external' { return this._uri != null && this._bv == null ? 'external' : 'embedded'; }
  get uri(): string | undefined { return this._uri; }
  get bufferView(): number | undefined { return this._bv; }
  get element(): HTMLVideoElement | HTMLCanvasElement | undefined {
    // tslint:disable-next-line:no-any
    const t = this._t as any;
    return t && (t.isCanvasTexture || t.isVideoTexture) ? t.image : undefined;
  }
  // tslint:disable-next-line:no-any
  get animation(): any | undefined { return (this._t as any)?.animation; }
  update(): void {
    // tslint:disable-next-line:no-any
    const t = this._t as any;
    if (t?.isCanvasTexture && !t.animation) { this._t.needsUpdate = true; this._u(); }
  }

  async createThumbnail(width: number, height: number): Promise<string> {
    const c = toCanvas(this._t, width, height, this._r);
    if (!c) throw new Error('Thumbnail failed.');
    if (typeof URL?.createObjectURL === 'function') {
      const b = await canvasToBlob(c, 'image/png');
      if (b) return URL.createObjectURL(b);
    }
    if (typeof c.toDataURL === 'function') return c.toDataURL('image/png');
    throw new Error('Thumbnail failed.');
  }
}

export class Texture {
  /** @internal */ _t: THREE.Texture;
  /** @internal */ _gi?: number;
  readonly sampler: Sampler;
  readonly source: Image;

  constructor(
    u: () => void,
    t: THREE.Texture,
    opts: {name?: string; samplerName?: string; imageMeta?: ImageMetadata; gltfTextureIndex?: number} = {},
  ) {
    this._t = t;
    this._gi = opts.gltfTextureIndex;
    if (opts.name && !t.name) t.name = opts.name;
    this.sampler = new Sampler(u, t, opts.samplerName);
    this.source = new Image(u, t, opts.imageMeta);
  }

  get name(): string { return this._t.name || ''; }
  set name(v: string) { this._t.name = String(v ?? ''); }
}

export interface TextureInfoContext {
  onUpdate: () => void;
  onVideoActiveChange?: (delta: number) => void;
}

export class TextureInfo {
  /** @internal */ _tx: Texture | null = null;
  /** @internal */ _d = false;
  private _s: TextureSlot;
  private _m: Set<THREE.MeshStandardMaterial>;
  private _c: TextureInfoContext;
  private _tf?: [number, number, number, number, number];
  private _vg = 0;
  private _vl = false;
  private _la: {removeEventListener?: (e: string, cb: () => void) => void} | null = null;

  constructor(c: TextureInfoContext, s: TextureSlot, init: Texture | null, m: Set<THREE.MeshStandardMaterial>) {
    this._c = c; this._s = s; this._m = m; this._tx = init;
    if (init) {
      const t = init._t;
      if (t.rotation || t.repeat.x !== 1 || t.repeat.y !== 1 || t.offset.x || t.offset.y) {
        this._tf = [t.rotation, t.repeat.x, t.repeat.y, t.offset.x, t.offset.y];
      }
    }
  }

  get texture(): Texture | null { return this._tx; }

  setTexture(tx: Texture | null): void {
    this._stop();
    this._tx = tx;
    this._d = true;
    const t = tx ? tx._t : null;
    if (t) {
      t.colorSpace = (this._s === 'baseColor' || this._s === 'emissive' ? 'srgb' : '') as THREE.ColorSpace;
      if (this._tf && !t.rotation && t.repeat.x === 1 && t.repeat.y === 1 && !t.offset.x && !t.offset.y) {
        t.rotation = this._tf[0];
        t.repeat.set(this._tf[1], this._tf[2]);
        t.offset.set(this._tf[3], this._tf[4]);
      }
      t.needsUpdate = true;
      // tslint:disable-next-line:no-any
      if ((t as any).isVideoTexture) {
        const gen = ++this._vg;
        // tslint:disable-next-line:no-any
        const v = t.image as any;
        if (typeof v?.requestVideoFrameCallback === 'function') {
          const tick = () => { if (this._vg === gen) { t.needsUpdate = true; this._c.onUpdate(); v.requestVideoFrameCallback(tick); } };
          v.requestVideoFrameCallback(tick);
        } else if (this._c.onVideoActiveChange) {
          this._vl = true;
          this._c.onVideoActiveChange(1);
        }
      } else if (tx?.source.animation?.addEventListener) {
        this._la = tx.source.animation;
        tx.source.animation.addEventListener('enterFrame', this._c.onUpdate);
      }
    }
    applyAll(this._m, (mat) => {
      // tslint:disable-next-line:no-any
      for (const p of SLOT_PROPS[this._s]) (mat as any)[p] = t;
    }, this._c.onUpdate);
  }

  /** @internal */
  dispose(): void { this._stop(); }

  private _stop(): void {
    this._vg++;
    if (this._vl) { this._vl = false; this._c.onVideoActiveChange?.(-1); }
    this._la?.removeEventListener?.('enterFrame', this._c.onUpdate);
    this._la = null;
  }
}

export class PBRMetallicRoughness {
  private _m: Set<THREE.MeshStandardMaterial>;
  private _u: () => void;
  readonly baseColorTexture: TextureInfo;
  readonly metallicRoughnessTexture: TextureInfo;

  constructor(c: TextureInfoContext, m: Set<THREE.MeshStandardMaterial>, base: Texture | null, mr: Texture | null) {
    this._u = c.onUpdate; this._m = m;
    this.baseColorTexture = new TextureInfo(c, 'baseColor', base, m);
    this.metallicRoughnessTexture = new TextureInfo(c, 'metallicRoughness', mr, m);
  }

  private get _p(): THREE.MeshStandardMaterial | undefined { return this._m.values().next().value; }

  get baseColorFactor(): RGBA {
    const m = this._p;
    return m?.color ? [m.color.r, m.color.g, m.color.b, m.opacity ?? 1] : [1, 1, 1, 1];
  }
  get metallicFactor(): number { return this._p?.metalness ?? 0; }
  get roughnessFactor(): number { return this._p?.roughness ?? 1; }

  setBaseColorFactor(rgba: RGBA | number[] | string): void {
    const arr = Array.isArray(rgba);
    if ((arr && rgba.length < 3) || (!arr && typeof rgba !== 'string')) return;
    applyAll(this._m, (m) => {
      if (m.color) arr ? m.color.setRGB(rgba[0], rgba[1], rgba[2]) : m.color.set(rgba);
      if (arr && rgba.length >= 4) m.opacity = rgba[3];
    }, this._u);
  }
  setMetallicFactor(v: number): void { const n = Math.max(0, Math.min(1, Number(v) || 0)); applyAll(this._m, (m) => { m.metalness = n; }, this._u); }
  setRoughnessFactor(v: number): void { const n = Math.max(0, Math.min(1, Number(v) || 0)); applyAll(this._m, (m) => { m.roughness = n; }, this._u); }
  /** @internal */ dispose(): void { this.baseColorTexture.dispose(); this.metallicRoughnessTexture.dispose(); }
}

export interface VariantData { name: string; index: number; }
type TexWrapFn = (t: THREE.Texture | null | undefined) => Texture | null;

export class Material {
  /** @internal */ _m: Set<THREE.MeshStandardMaterial>;
  /** @internal */ _vi = new Set<number>();
  /** @internal */ _a: boolean;
  /** @internal */ _si?: number;
  private _c: TextureInfoContext;
  private _mv: Map<string, VariantData>;
  private _i: number;
  private _n: string;
  private _l?: () => Promise<THREE.Material>;
  private _lp?: Promise<void>;
  private _w: TexWrapFn;
  private _pbr!: PBRMetallicRoughness;
  private _nt!: TextureInfo;
  private _ot!: TextureInfo;
  private _et!: TextureInfo;

  constructor(
    c: TextureInfoContext, i: number, a: boolean, mv: Map<string, VariantData>,
    m: Set<THREE.MeshStandardMaterial>, n: string, w: TexWrapFn, l?: () => Promise<THREE.Material>,
  ) {
    this._c = c; this._i = i; this._a = a; this._mv = mv; this._m = m; this._n = n; this._w = w;
    if (l && m.size === 0) this._l = l;
    else this._init();
  }

  private _init(): void {
    const p = this._p;
    this._pbr = new PBRMetallicRoughness(this._c, this._m, this._w(p?.map), this._w(p?.metalnessMap ?? p?.roughnessMap));
    this._nt = new TextureInfo(this._c, 'normal', this._w(p?.normalMap), this._m);
    this._ot = new TextureInfo(this._c, 'occlusion', this._w(p?.aoMap), this._m);
    this._et = new TextureInfo(this._c, 'emissive', this._w(p?.emissiveMap), this._m);
  }

  private get _p(): THREE.MeshStandardMaterial | undefined { return this._m.values().next().value; }
  private _ok(): void { if (this._l) throw new Error(`Material "${this._n}" unloaded; call ensureLoaded().`); }
  private _set(fn: (m: THREE.MeshStandardMaterial) => void): void { this._ok(); applyAll(this._m, fn, this._c.onUpdate); }

  get index(): number { return this._i; }
  get name(): string { return this._n; }
  set name(v: string) { this._n = String(v ?? ''); for (const m of this._m) m.name = this._n; }
  get isLoaded(): boolean { return !this._l; }
  get isActive(): boolean { return this._a; }

  ensureLoaded(): Promise<void> {
    if (!this._l) return Promise.resolve();
    if (!this._lp) {
      const load = this._l;
      this._lp = load().then((mat) => {
        if (mat) this._m.add(mat as THREE.MeshStandardMaterial);
        this._l = undefined;
        this._lp = undefined;
        this._init();
      }, (err) => {
        this._lp = undefined;
        throw err;
      });
    }
    return this._lp;
  }

  hasVariant(name: string): boolean {
    const vd = this._mv.get(name);
    return vd != null && this._vi.has(vd.index);
  }

  get pbrMetallicRoughness(): PBRMetallicRoughness { this._ok(); return this._pbr; }
  get normalTexture(): TextureInfo { this._ok(); return this._nt; }
  get occlusionTexture(): TextureInfo { this._ok(); return this._ot; }
  get emissiveTexture(): TextureInfo { this._ok(); return this._et; }
  get baseColorFactor(): RGBA | undefined { this._ok(); return this._p?.color ? this._pbr.baseColorFactor : undefined; }
  get metallicFactor(): number { this._ok(); return this._pbr.metallicFactor; }
  get roughnessFactor(): number { this._ok(); return this._pbr.roughnessFactor; }

  getAlphaMode(): AlphaMode {
    this._ok();
    const m = this._p;
    return !m ? 'OPAQUE' : m.transparent ? 'BLEND' : m.alphaTest > 0 ? 'MASK' : 'OPAQUE';
  }
  get alphaMode(): AlphaMode { return this.getAlphaMode(); }
  setAlphaMode(mode: AlphaMode): void {
    const b = mode === 'BLEND';
    this._set((m) => { m.transparent = b; m.depthWrite = !b; m.alphaTest = mode === 'MASK' ? (m.alphaTest > 0 ? m.alphaTest : 0.5) : 0; });
  }
  getAlphaCutoff(): number { this._ok(); return this._p?.alphaTest ?? 0; }
  get alphaCutoff(): number { return this.getAlphaCutoff(); }
  setAlphaCutoff(cutoff: number): void {
    this._ok();
    const v = this.getAlphaMode() === 'MASK' ? Math.max(0, Number(cutoff) || 0) : 0;
    this._set((m) => { m.alphaTest = v; });
  }
  getDoubleSided(): boolean { this._ok(); return this._p?.side === 2; }
  get doubleSided(): boolean { return this.getDoubleSided(); }
  setDoubleSided(ds: boolean): void { this._set((m) => { m.side = (ds ? 2 : 0) as THREE.Side; }); }

  /** @internal */
  dispose(): void {
    if (!this._l) { this._pbr?.dispose(); this._nt?.dispose(); this._ot?.dispose(); this._et?.dispose(); }
  }
}

interface PrimRec {
  mesh: THREE.Mesh; gm: number; gp: number; init: number; act: number;
  mats: Map<number, Material>; v2m: Map<number, Material>;
}

export interface ModelBuildContext {
  // tslint:disable-next-line:no-any
  gltf: any; meshes: THREE.Mesh[]; gltfMaterials?: THREE.Material[]; parser?: any;
  onUpdate: () => void; onVideoActiveChange?: (d: number) => void;
  onVariantStateChange?: (n: string | null) => void; rasterizeTexture?: TextureRasterizer;
}

export class Model {
  readonly materials: Material[] = [];
  private _v = new Map<string, VariantData>();
  private _p: PrimRec[] = [];
  private _nv = 0;
  private _c: TextureInfoContext;
  private _w: TexWrapFn;
  // tslint:disable-next-line:no-any
  private _pa?: any;
  private _vc?: (name: string | null) => void;
  private _av: string | null = null;
  private _vseq = 0;
  private _vp: Promise<void> = Promise.resolve();
  private _r?: TextureRasterizer;

  constructor(b?: ModelBuildContext) {
    if (!b) { this._c = {onUpdate: () => {}}; this._w = () => null; return; }
    this._c = {onUpdate: b.onUpdate, onVideoActiveChange: b.onVideoActiveChange};
    this._pa = b.parser; this._vc = b.onVariantStateChange; this._r = b.rasterizeTexture;
    const gltf = b.gltf, assoc = b.parser?.associations, gMats = b.gltfMaterials ?? [], tCache = new Map<THREE.Texture, Texture>();

    this._w = (tex) => {
      if (!tex) return null;
      let w = tCache.get(tex);
      if (w) return w;
      const ti: number | undefined = typeof assoc?.get(tex)?.textures === 'number' ? assoc.get(tex).textures : undefined;
      const gt = ti != null ? gltf?.textures?.[ti] : null;
      const gs = typeof gt?.sampler === 'number' ? gltf?.samplers?.[gt.sampler] : null;
      const gi = typeof gt?.source === 'number' ? gltf?.images?.[gt.source] : null;
      w = new Texture(b.onUpdate, tex, {
        name: gt?.name || tex.name || '', samplerName: gs?.name || '', gltfTextureIndex: ti,
        imageMeta: {name: gi?.name, uri: gi?.uri, bufferView: typeof gi?.bufferView === 'number' ? gi.bufferView : undefined, mimeType: gi?.mimeType, rasterizeTexture: b.rasterizeTexture},
      });
      tCache.set(tex, w);
      return w;
    };

    const rawVars = gltf?.extensions?.KHR_materials_variants?.variants;
    if (Array.isArray(rawVars)) {
      rawVars.forEach((v: {name?: string}, i: number) => {
        const n = v?.name || `Variant ${i}`;
        if (!this._v.has(n)) this._v.set(n, {name: n, index: i});
      });
      this._nv = rawVars.length;
    }

    const rawMats = Array.isArray(gltf?.materials) ? gltf.materials : [];
    const byIdx = new Map<number, Set<THREE.MeshStandardMaterial>>();
    const active = new Set<number>();
    const addM = (idx: number, m: THREE.Material) => {
      let s = byIdx.get(idx);
      if (!s) byIdx.set(idx, (s = new Set()));
      s.add(m as THREE.MeshStandardMaterial);
    };
    for (const mesh of b.meshes) {
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!m) continue;
        const a = assoc?.get(m);
        const idx = typeof a?.materials === 'number' ? a.materials : gMats.indexOf(m);
        if (idx >= 0) { addM(idx, m); active.add(idx); }
      }
    }
    gMats.forEach((m, i) => { if (m) addM(i, m); });

    const seen = new Set<THREE.Material>();
    for (let i = 0; i < Math.max(rawMats.length, gMats.length); i++) {
      const s = byIdx.get(i) ?? new Set<THREE.MeshStandardMaterial>();
      for (const tm of s) seen.add(tm);
      this.materials.push(new Material(
        this._c, i, active.has(i), this._v, s,
        rawMats[i]?.name ?? s.values().next().value?.name ?? '', this._w,
        s.size === 0 && typeof b.parser?.getDependency === 'function' ? () => b.parser.getDependency('material', i) : undefined,
      ));
    }
    for (const mesh of b.meshes) {
      for (const tm of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!tm || seen.has(tm)) continue;
        seen.add(tm);
        this.materials.push(new Material(this._c, this.materials.length, true, this._v, new Set([tm as THREE.MeshStandardMaterial]), tm.name || 'Default', this._w));
      }
    }

    for (const mesh of b.meshes) {
      const gm = typeof mesh.userData?.__tlGltfMesh === 'number' ? mesh.userData.__tlGltfMesh : -1;
      const gp = typeof mesh.userData?.__tlGltfPrim === 'number' ? mesh.userData.__tlGltfPrim : 0;
      const pd = gm >= 0 ? gltf?.meshes?.[gm]?.primitives?.[gp] : null;
      const cur = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      let init = typeof pd?.material === 'number' ? pd.material : cur ? this.findMaterialForThreeMaterial(cur)?.index ?? -1 : -1;
      if (init < 0 && this.materials.length > 0) init = 0;
      const mats = new Map<number, Material>();
      if (init >= 0 && this.materials[init]) mats.set(init, this.materials[init]);
      const v2m = new Map<number, Material>();
      for (const mp of pd?.extensions?.KHR_materials_variants?.mappings ?? []) {
        const mv = typeof mp?.material === 'number' ? this.materials[mp.material] : undefined;
        if (!mv) continue;
        mats.set(mp.material, mv);
        for (const vi of mp.variants ?? []) if (typeof vi === 'number') { v2m.set(vi, mv); mv._vi.add(vi); }
      }
      this._p.push({mesh, gm, gp, init, act: init, mats, v2m});
    }
  }

  getMaterialByName(name: string): Material | null { return this.materials.find((m) => m.name === name) ?? null; }
  /** @internal */ findMaterialForThreeMaterial(mat: THREE.Material): Material | null {
    return this.materials.find((m) => m._m.has(mat as THREE.MeshStandardMaterial)) ?? null;
  }
  /** @internal */ getAvailableVariants(): string[] {
    return Array.from(this._v.values()).sort((a, b) => a.index - b.index).map((v) => v.name);
  }
  /** @internal */ whenVariantReady(): Promise<void> { return this._vp; }
  hasVariant(name: string): boolean { return this._v.has(name); }
  createVariant(name: string): void { if (name && !this._v.has(name)) this._v.set(name, {name, index: this._nv++}); }

  setMaterialToVariant(materialIndex: number, targetVariantName: string): void {
    const vd = this._v.get(targetVariantName);
    if (!vd) return;
    for (const p of this._p) {
      const mat = p.mats.get(materialIndex);
      if (mat && !p.v2m.has(vd.index)) { mat._vi.add(vd.index); p.v2m.set(vd.index, mat); }
    }
  }

  updateVariantName(currentName: string, newName: string): void {
    const vd = this._v.get(currentName);
    if (!vd || !newName || currentName === newName || this._v.has(newName)) return;
    vd.name = newName;
    this._v.delete(currentName);
    this._v.set(newName, vd);
    if (this._av === currentName) { this._av = newName; this._vc?.(newName); }
  }

  deleteVariant(name: string): void {
    const vd = this._v.get(name);
    if (!vd) return;
    for (const m of this.materials) m._vi.delete(vd.index);
    for (const p of this._p) p.v2m.delete(vd.index);
    this._v.delete(name);
    if (this._av === name) { this._av = null; this._vc?.(null); }
  }

  createMaterialInstanceForVariant(
    originalMaterialIndex: number, newMaterialName: string, variantName: string, activateVariant = true,
  ): Material | null {
    const src = this.materials[originalMaterialIndex];
    if (!src?.isLoaded) return null;
    let created: Material | null = null;
    for (const p of this._p) {
      const ex = this._v.get(variantName);
      if ((ex && p.v2m.has(ex.index)) || !p.mats.has(originalMaterialIndex)) continue;
      if (!this._v.has(variantName)) this.createVariant(variantName);
      const vd = this._v.get(variantName)!;
      if (!created) {
        const cloned = new Set<THREE.MeshStandardMaterial>();
        let k = 0;
        for (const tm of src._m) {
          const c = tm.clone() as THREE.MeshStandardMaterial;
          c.name = newMaterialName + (src._m.size > 1 ? `_inst${k++}` : '');
          cloned.add(c);
        }
        created = new Material(this._c, this.materials.length, false, this._v, cloned, newMaterialName, this._w);
        created._si = src._si ?? src.index;
        this.materials.push(created);
      }
      created._vi.add(vd.index);
      p.v2m.set(vd.index, created);
      p.mats.set(created.index, created);
    }
    if (activateVariant && created) this.switchVariant(variantName);
    return created;
  }

  /** @internal */
  switchVariant(name: string | null): boolean {
    if (name !== null && !this._v.has(name)) return false;
    this._av = name;
    this._vc?.(name);
    const seq = ++this._vseq;
    const vd = name !== null ? this._v.get(name) : undefined;
    const loads: Promise<void>[] = [];
    for (const p of this._p) {
      const ti = name === null ? p.init : vd ? p.v2m.get(vd.index)?.index ?? -1 : -1;
      if (ti < 0 || ti === p.act) continue;
      const mat = this.materials[ti];
      if (!mat) continue;
      const apply = () => {
        if (seq !== this._vseq) return;
        const tm = mat._m.values().next().value;
        if (!tm) return;
        p.mesh.material = tm;
        try { this._pa?.assignFinalMaterial?.(p.mesh); mat._m.add(p.mesh.material as THREE.MeshStandardMaterial); } catch {}
        p.act = ti;
      };
      if (mat.isLoaded) apply();
      else loads.push(mat.ensureLoaded().then(apply));
    }
    const done = () => {
      if (seq !== this._vseq) return;
      for (const m of this.materials) m._a = false;
      for (const p of this._p) if (this.materials[p.act]) this.materials[p.act]._a = true;
      this._c.onUpdate();
    };
    this._vp = loads.length ? Promise.all(loads).then(done).catch(() => {}) : (done(), Promise.resolve());
    return true;
  }

  /** @internal */
  // tslint:disable-next-line:no-any
  async exportToGltf(baseGltf: any, baseBin: Uint8Array | undefined, maxTex = Infinity): Promise<{gltf: any; bin: Uint8Array}> {
    // tslint:disable-next-line:no-any
    const gltf: any = JSON.parse(JSON.stringify(baseGltf ?? {}));
    const initBinLen = baseBin?.byteLength ?? 0;
    const parts: Uint8Array[] = initBinLen ? [baseBin!] : [];
    let binLen = initBinLen;
    const newTexIdx = new Map<THREE.Texture, number>();
    const patchedSamplers = new Set<number>();
    const addExt = (ext: string) => {
      gltf.extensionsUsed = gltf.extensionsUsed || [];
      if (!gltf.extensionsUsed.includes(ext)) gltf.extensionsUsed.push(ext);
    };
    // tslint:disable-next-line:no-any
    const setExt = (obj: any, key: string, val: unknown) => {
      if (val != null) {
        obj.extensions = {...(obj.extensions || {}), [key]: val};
        addExt(key);
      } else if (obj.extensions?.[key]) {
        delete obj.extensions[key];
        if (!Object.keys(obj.extensions).length) delete obj.extensions;
      }
    };
    const wSamp = (s: Sampler) => ({minFilter: s.minFilter, magFilter: s.magFilter, wrapS: s.wrapS, wrapT: s.wrapT});

    const resolveTex = async (tx: Texture): Promise<number | null> => {
      if (typeof tx._gi === 'number' && gltf.textures?.[tx._gi]) {
        if (tx.sampler._d && !patchedSamplers.has(tx._gi)) {
          patchedSamplers.add(tx._gi);
          gltf.textures[tx._gi] = {
            ...gltf.textures[tx._gi],
            sampler: (gltf.samplers = gltf.samplers || []).push(wSamp(tx.sampler)) - 1,
          };
        }
        return tx._gi;
      }
      const hit = newTexIdx.get(tx._t);
      if (hit !== undefined) return hit;
      // tslint:disable-next-line:no-any
      const img = tx._t.image as any;
      const sw = Number(img?.videoWidth || img?.width || 256), sh = Number(img?.videoHeight || img?.height || 256);
      const sc = Number.isFinite(maxTex) && maxTex > 0 ? Math.min(1, maxTex / Math.max(sw, sh, 1)) : 1;
      const mime = tx._t.userData?.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const c = toCanvas(tx._t, sw * sc, sh * sc, this._r);
      const bytes = c ? await canvasBytes(c, mime) : null;
      if (!bytes?.byteLength) return null;
      const pad = (4 - (binLen % 4)) % 4;
      if (pad) { parts.push(new Uint8Array(pad)); binLen += pad; }
      const byteOffset = binLen;
      parts.push(bytes);
      binLen += bytes.byteLength;
      const bvIdx = (gltf.bufferViews = gltf.bufferViews || []).push({buffer: 0, byteOffset, byteLength: bytes.byteLength}) - 1;
      const imgIdx = (gltf.images = gltf.images || []).push({bufferView: bvIdx, mimeType: mime, ...(tx.source.name ? {name: tx.source.name} : {})}) - 1;
      const sIdx = (gltf.samplers = gltf.samplers || []).push(wSamp(tx.sampler)) - 1;
      const tIdx = (gltf.textures = gltf.textures || []).push({source: imgIdx, sampler: sIdx, ...(tx.name ? {name: tx.name} : {})}) - 1;
      newTexIdx.set(tx._t, tIdx);
      return tIdx;
    };

    const outMats = Array.isArray(gltf.materials) ? [...gltf.materials] : [];
    for (let i = 0; i < this.materials.length; i++) {
      const mat = this.materials[i];
      if (mat.isLoaded === false) await mat.ensureLoaded();
      const matIdx = typeof mat.index === 'number' ? mat.index : i;
      const baseMat = outMats[matIdx] ?? (mat._si != null ? outMats[mat._si] : null);
      const o = baseMat ? JSON.parse(JSON.stringify(baseMat)) : {};
      if (mat.name) o.name = mat.name;
      const pbr = mat.pbrMetallicRoughness;
      if (pbr) {
        o.pbrMetallicRoughness = {
          ...(o.pbrMetallicRoughness || {}),
          baseColorFactor: pbr.baseColorFactor,
          metallicFactor: pbr.metallicFactor,
          roughnessFactor: pbr.roughnessFactor,
        };
      }
      for (const [parent, key, info] of [
        [o.pbrMetallicRoughness, 'baseColorTexture', pbr?.baseColorTexture],
        [o.pbrMetallicRoughness, 'metallicRoughnessTexture', pbr?.metallicRoughnessTexture],
        [o, 'normalTexture', mat.normalTexture],
        [o, 'occlusionTexture', mat.occlusionTexture],
        [o, 'emissiveTexture', mat.emissiveTexture],
      ] as const) {
        if (!parent || !info) continue;
        const tx = info.texture;
        if (!tx) { if (info._d) delete parent[key]; continue; }
        const idx = await resolveTex(tx);
        if (idx === null) continue;
        const slot = parent[key] && typeof parent[key] === 'object' ? {...parent[key], index: idx} : {index: idx};
        const s = tx.sampler, {u: ou, v: ov} = s.offset, {u: su, v: sv} = s.scale, rot = s.rotation;
        setExt(slot, 'KHR_texture_transform', rot || ou || ov || su !== 1 || sv !== 1 ? {offset: [ou, ov], rotation: rot, scale: [su, sv]} : null);
        parent[key] = slot;
      }
      if (typeof mat.getAlphaMode === 'function') {
        const mode = mat.getAlphaMode();
        if (mode !== 'OPAQUE' || o.alphaMode) o.alphaMode = mode;
        if (mode === 'MASK') o.alphaCutoff = mat.getAlphaCutoff();
        else delete o.alphaCutoff;
      }
      if (typeof mat.getDoubleSided === 'function') {
        const ds = mat.getDoubleSided();
        if (ds || o.doubleSided !== undefined) o.doubleSided = ds;
      }
      outMats[matIdx] = o;
    }
    if (outMats.length) gltf.materials = outMats;

    const vars = Array.from(this._v.values()).sort((a, b) => a.index - b.index);
    const reIdx = new Map(vars.map((v, i) => [v.index, i]));
    setExt(gltf, 'KHR_materials_variants', vars.length ? {variants: vars.map((v) => ({name: v.name}))} : null);
    if (!vars.length && Array.isArray(gltf.extensionsUsed)) {
      gltf.extensionsUsed = gltf.extensionsUsed.filter((e: string) => e !== 'KHR_materials_variants');
    }

    for (const p of this._p) {
      const pd = p.gm >= 0 ? gltf.meshes?.[p.gm]?.primitives?.[p.gp] : null;
      if (!pd) continue;
      if (p.init >= 0) pd.material = p.init;
      const byM = new Map<number, number[]>();
      for (const [oldV, m] of p.v2m) {
        const nv = reIdx.get(oldV);
        if (nv !== undefined) { const a = byM.get(m.index) ?? []; a.push(nv); byM.set(m.index, a); }
      }
      const mappings = Array.from(byM.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([material, variants]) => ({material, variants: variants.sort((a, b) => a - b)}));
      setExt(pd, 'KHR_materials_variants', mappings.length ? {mappings} : null);
    }

    let bin = parts[0] ?? new Uint8Array(0);
    if (binLen !== initBinLen) {
      if (parts.length > 1) {
        bin = new Uint8Array(binLen);
        let off = 0;
        for (const p of parts) { bin.set(p, off); off += p.byteLength; }
      }
      gltf.buffers = gltf.buffers?.length ? [{...gltf.buffers[0], byteLength: binLen}, ...gltf.buffers.slice(1)] : [{byteLength: binLen}];
      delete gltf.buffers[0].uri;
    }
    return {gltf, bin};
  }

  /** @internal */ dispose(): void { for (const m of this.materials) m.dispose(); }
}
