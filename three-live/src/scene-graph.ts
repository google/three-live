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
export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];
export interface Vector2DInterface { u: number; v: number; }
export interface Vector2D extends Vector2DInterface { toString(): string; }
export type TextureSlot =
  | 'baseColor' | 'metallicRoughness' | 'normal' | 'occlusion' | 'emissive'
  | 'clearcoat' | 'clearcoatRoughness' | 'clearcoatNormal'
  | 'sheenColor' | 'sheenRoughness' | 'transmission' | 'thickness'
  | 'specular' | 'specularColor' | 'iridescence' | 'iridescenceThickness' | 'anisotropy';
export type TextureRasterizer = (tex: THREE.Texture, w: number, h: number) => HTMLCanvasElement | null;

// Contiguous Three.js r187 enum offsets: wrap 1000..1002, filter 1003..1008.
const W: readonly WrapMode[] = [10497, 33071, 33648];
const F: readonly MinFilter[] = [9728, 9984, 9986, 9729, 9985, 9987];
const KHR = 'KHR_materials_';
const EXT_SUFS = 'emissive_strength,clearcoat,ior,sheen,transmission,volume,specular,iridescence,anisotropy'.split(',');
// [slot, extIdx (-1=core), flags (1=sRGB, 2=setsSheen), threePropOverride?]
const MAT_TEX: ReadonlyArray<readonly [TextureSlot, number, number?, string?]> = [
  ['normal', -1, 0], ['occlusion', -1, 0, 'aoMap'], ['emissive', -1, 1],
  ['clearcoat', 1], ['clearcoatRoughness', 1], ['clearcoatNormal', 1],
  ['sheenColor', 3, 3], ['sheenRoughness', 3, 2],
  ['transmission', 4], ['thickness', 5],
  ['specular', 6, 0, 'specularIntensityMap'], ['specularColor', 6, 1],
  ['iridescence', 7], ['iridescenceThickness', 7], ['anisotropy', 8],
];
const SLOT_PROPS: Record<string, readonly string[]> = {
  baseColor: ['map'], metallicRoughness: ['metalnessMap', 'roughnessMap'],
};
// bit 0 = sRGB, bit 1 = setsSheen, bit 2 = physical extension
const SLOT_FL: Record<string, number> = {baseColor: 1};
for (const [s, ei, fl = 0, tp] of MAT_TEX) {
  SLOT_PROPS[s] = [tp ?? `${s}Map`];
  SLOT_FL[s] = fl | (ei >= 0 ? 4 : 0);
}
// [prop, def, mode, extIdx, threePropOverride?]
// mode: 0=[0,1] phys, 1=>=0 std, 2=>=0 phys, 3=finite phys, 4=>0|Inf phys, 5=sheen [0,1] phys,
//       6=clearcoatNormalScale Vector2, 7=iridescenceThicknessMin, 8=iridescenceThicknessMax
const SCALARS: ReadonlyArray<readonly [string, number, number, number, string?]> = [
  ['emissiveStrength', 1, 1, 0, 'emissiveIntensity'],
  ['clearcoatFactor', 0, 0, 1],
  ['clearcoatRoughnessFactor', 0, 0, 1],
  ['clearcoatNormalScale', 1, 6, 1],
  ['ior', 1.5, 2, 2],
  ['sheenRoughnessFactor', 0, 5, 3],
  ['transmissionFactor', 0, 0, 4],
  ['thicknessFactor', 0, 2, 5],
  ['attenuationDistance', Infinity, 4, 5],
  ['specularFactor', 1, 0, 6, 'specularIntensity'],
  ['iridescenceFactor', 0, 0, 7],
  ['iridescenceIor', 1.3, 2, 7, 'iridescenceIOR'],
  ['iridescenceThicknessMinimum', 100, 7, 7],
  ['iridescenceThicknessMaximum', 400, 8, 7],
  ['anisotropyStrength', 0, 0, 8, 'anisotropy'],
  ['anisotropyRotation', 0, 3, 8],
];
// [prop, defVal (0=[0,0,0], 1=[1,1,1]), extIdx, setsSheen?]
const COLORS: ReadonlyArray<readonly [string, number, number, number?]> = [
  ['emissiveFactor', 0, -1],
  ['sheenColorFactor', 0, 3, 1],
  ['attenuationColor', 1, 5],
  ['specularColorFactor', 1, 6],
];
const threeKey = (p: string, ov?: string) => ov ?? p.replace('Factor', '');
const setterKey = (p: string) => `set${p[0].toUpperCase()}${p.slice(1)}`;
const validRgb = (v: unknown): v is RGB | number[] | string =>
  typeof v === 'string' ? !!v : Array.isArray(v) && v.length > 2 && (+v[0] * 0 + +v[1] * 0 + +v[2] * 0) === 0;
const rgbDiff = (a: RGB, b: number): boolean => a[0] !== b || a[1] !== b || a[2] !== b;
// tslint:disable-next-line:no-any
const isStdMat = (m: any): boolean => Boolean(m && (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial));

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
  private _up?: () => void;
  private _tf?: [number, number, number, number, number];
  private _vg = 0;
  private _vl = false;
  private _la: {removeEventListener?: (e: string, cb: () => void) => void} | null = null;

  constructor(c: TextureInfoContext, s: TextureSlot, init: Texture | null, m: Set<THREE.MeshStandardMaterial>, up?: () => void) {
    this._c = c; this._s = s; this._m = m; this._tx = init; this._up = up;
    if (init) {
      const t = init._t;
      if (t.rotation || t.repeat.x !== 1 || t.repeat.y !== 1 || t.offset.x || t.offset.y) {
        this._tf = [t.rotation, t.repeat.x, t.repeat.y, t.offset.x, t.offset.y];
      }
    }
  }

  get texture(): Texture | null { return this._tx; }

  setTexture(tx: Texture | null): void {
    const fl = SLOT_FL[this._s] || 0;
    if ((fl & 4) && !isStdMat(this._m.values().next().value)) return;
    this._stop();
    this._tx = tx;
    this._d = true;
    const t = tx ? tx._t : null;
    if (t) {
      if (fl & 4) this._up?.();
      t.colorSpace = (fl & 1 ? 'srgb' : '') as THREE.ColorSpace;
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
      const a = mat as any;
      if ((fl & 4) && !a.isMeshStandardMaterial && !a.isMeshPhysicalMaterial) return;
      for (const p of SLOT_PROPS[this._s]) a[p] = t;
      if (t && (fl & 2)) {
        if (!(a.sheen > 0)) a.sheenRoughness = 0;
        a.sheen = 1;
      }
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
type UpgradeSetFn = (set: Set<THREE.MeshStandardMaterial>) => void;

export interface Material {
  readonly normalTexture: TextureInfo;
  readonly occlusionTexture: TextureInfo;
  readonly emissiveTexture: TextureInfo;
  readonly emissiveFactor: RGB;
  setEmissiveFactor(rgb: RGB | number[] | string): void;
  readonly emissiveStrength: number;
  setEmissiveStrength(emissiveStrength: number): void;
  readonly clearcoatFactor: number;
  readonly clearcoatRoughnessFactor: number;
  readonly clearcoatTexture: TextureInfo;
  readonly clearcoatRoughnessTexture: TextureInfo;
  readonly clearcoatNormalTexture: TextureInfo;
  readonly clearcoatNormalScale: number;
  setClearcoatFactor(clearcoatFactor: number): void;
  setClearcoatRoughnessFactor(clearcoatRoughnessFactor: number): void;
  setClearcoatNormalScale(clearcoatNormalScale: number): void;
  readonly ior: number;
  setIor(ior: number): void;
  readonly sheenColorFactor: RGB;
  readonly sheenColorTexture: TextureInfo;
  readonly sheenRoughnessFactor: number;
  readonly sheenRoughnessTexture: TextureInfo;
  setSheenColorFactor(rgb: RGB | number[] | string): void;
  setSheenRoughnessFactor(roughness: number): void;
  readonly transmissionFactor: number;
  readonly transmissionTexture: TextureInfo;
  setTransmissionFactor(transmission: number): void;
  readonly thicknessFactor: number;
  readonly thicknessTexture: TextureInfo;
  readonly attenuationDistance: number;
  readonly attenuationColor: RGB;
  setThicknessFactor(thickness: number): void;
  setAttenuationDistance(attenuationDistance: number): void;
  setAttenuationColor(rgb: RGB | number[] | string): void;
  readonly specularFactor: number;
  readonly specularTexture: TextureInfo;
  readonly specularColorFactor: RGB;
  readonly specularColorTexture: TextureInfo;
  setSpecularFactor(specularFactor: number): void;
  setSpecularColorFactor(rgb: RGB | number[] | string): void;
  readonly iridescenceFactor: number;
  readonly iridescenceTexture: TextureInfo;
  readonly iridescenceIor: number;
  readonly iridescenceThicknessMinimum: number;
  readonly iridescenceThicknessMaximum: number;
  readonly iridescenceThicknessTexture: TextureInfo;
  setIridescenceFactor(iridescence: number): void;
  setIridescenceIor(ior: number): void;
  setIridescenceThicknessMinimum(thicknessMin: number): void;
  setIridescenceThicknessMaximum(thicknessMax: number): void;
  readonly anisotropyStrength: number;
  readonly anisotropyRotation: number;
  readonly anisotropyTexture: TextureInfo;
  setAnisotropyStrength(strength: number): void;
  setAnisotropyRotation(rotation: number): void;
}

export class Material {
  /** @internal */ _m: Set<THREE.MeshStandardMaterial>;
  /** @internal */ _vi = new Set<number>();
  /** @internal */ _a: boolean;
  /** @internal */ _si?: number;
  /** @internal */ _ed = 0;
  /** @internal */ _xt: Partial<Record<TextureSlot, TextureInfo>> = {};
  private _c: TextureInfoContext;
  private _mv: Map<string, VariantData>;
  private _i: number;
  private _n: string;
  private _l?: () => Promise<THREE.Material>;
  private _lp?: Promise<void>;
  private _w: TexWrapFn;
  private _up?: UpgradeSetFn;
  private _pbr!: PBRMetallicRoughness;

  constructor(
    c: TextureInfoContext, i: number, a: boolean, mv: Map<string, VariantData>,
    m: Set<THREE.MeshStandardMaterial>, n: string, w: TexWrapFn,
    l?: () => Promise<THREE.Material>, up?: UpgradeSetFn,
  ) {
    this._c = c; this._i = i; this._a = a; this._mv = mv; this._m = m; this._n = n; this._w = w; this._up = up;
    if (l && m.size === 0) this._l = l;
    else this._init();
  }

  private _init(): void {
    // tslint:disable-next-line:no-any
    const p = this._p as any;
    this._pbr = new PBRMetallicRoughness(this._c, this._m, this._w(p?.map), this._w(p?.metalnessMap ?? p?.roughnessMap));
    const up = () => this._phys();
    for (const [slot] of MAT_TEX) {
      this._xt[slot] = new TextureInfo(this._c, slot, this._w(p?.[SLOT_PROPS[slot][0]]), this._m, up);
    }
  }

  /** @internal */ get _p(): THREE.MeshStandardMaterial | undefined { return this._m.values().next().value; }
  /** @internal */ _ok(): void { if (this._l) throw new Error(`Material "${this._n}" unloaded; call ensureLoaded().`); }
  /** @internal */ _phys(): void { this._up?.(this._m); }
  /** @internal */ _set(fn: (m: THREE.MeshStandardMaterial) => void): void { this._ok(); applyAll(this._m, fn, this._c.onUpdate); }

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
    if (!this._l) {
      this._pbr?.dispose();
      for (const k in this._xt) this._xt[k as TextureSlot]?.dispose();
    }
  }
}

// tslint:disable-next-line:no-any
const mp: any = Material.prototype;
const defG = (k: string, get: (this: Material) => unknown) =>
  Object.defineProperty(mp, k, {configurable: true, enumerable: true, get});

for (const [slot] of MAT_TEX) defG(`${slot}Texture`, function() { this._ok(); return this._xt[slot]!; });

for (const [prop, def, mode, ei, ov] of SCALARS) {
  const tp = threeKey(prop, ov);
  defG(prop, function() {
    this._ok();
    // tslint:disable-next-line:no-any
    const m = this._p as any;
    if (!isStdMat(m)) return def;
    return mode === 6 ? (m.clearcoatNormalScale?.x ?? def)
      : mode > 6 ? (m[tp] ?? m.iridescenceThicknessRange?.[mode - 7] ?? def)
      : mode === 5 ? (m.sheen > 0 ? (m[tp] ?? def) : def)
      : (m[tp] ?? def);
  });
  mp[setterKey(prop)] = function(this: Material, v: number): void {
    this._ok();
    const n = +v;
    if (mode === 4 ? !(n > 0) : !Number.isFinite(n) || ((mode === 1 || mode === 2 || mode > 6) && n < 0)) return;
    if (!isStdMat(this._p)) return;
    const val = mode === 0 || mode === 5 ? Math.max(0, Math.min(1, n)) : n;
    if (mode !== 1) this._phys();
    this._ed |= 2 << ei;
    this._set((mat) => {
      // tslint:disable-next-line:no-any
      const a = mat as any;
      if (!isStdMat(a)) return;
      if (mode === 6) a.clearcoatNormalScale?.set ? a.clearcoatNormalScale.set(val, val) : (a.clearcoatNormalScale = {x: val, y: val});
      else if (mode > 6 && !(tp in a) && a.iridescenceThicknessRange) a.iridescenceThicknessRange[mode - 7] = val;
      else { a[tp] = val; if (mode === 5) a.sheen = 1; }
    });
  };
}

for (const [prop, d, ei, setsSheen] of COLORS) {
  const tp = threeKey(prop);
  defG(prop, function() {
    this._ok();
    // tslint:disable-next-line:no-any
    const m = this._p as any;
    const c = isStdMat(m) ? m[tp] : null;
    return c ? [c.r, c.g, c.b] : [d, d, d];
  });
  mp[setterKey(prop)] = function(this: Material, rgb: RGB | number[] | string): void {
    this._ok();
    if (!validRgb(rgb) || !isStdMat(this._p)) return;
    if (ei >= 0) this._phys();
    this._ed |= ei < 0 ? 1 : 2 << ei;
    this._set((mat) => {
      // tslint:disable-next-line:no-any
      const a = mat as any;
      if (!isStdMat(a)) return;
      if (!a[tp] && a.color?.clone) a[tp] = a.color.clone();
      if (a[tp]) Array.isArray(rgb) ? a[tp].setRGB(+rgb[0], +rgb[1], +rgb[2]) : a[tp].set(rgb);
      if (setsSheen) {
        if (!(a.sheen > 0)) a.sheenRoughness = 0;
        a.sheen = 1;
      }
    });
  };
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
  upgradeMaterial?: (m: THREE.MeshStandardMaterial) => THREE.MeshPhysicalMaterial;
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
  private _um?: (m: THREE.MeshStandardMaterial) => THREE.MeshPhysicalMaterial;

  private _upMat: UpgradeSetFn = (set) => {
    if (!this._um) return;
    const assoc = this._pa?.associations;
    for (const old of Array.from(set)) {
      // tslint:disable-next-line:no-any
      const a = old as any;
      if (!a?.isMeshStandardMaterial || a.isMeshPhysicalMaterial) continue;
      const phys = this._um(old);
      set.delete(old);
      set.add(phys);
      for (const p of this._p) {
        if (p.mesh.material === old) p.mesh.material = phys;
        else if (Array.isArray(p.mesh.material)) {
          for (let k = 0; k < p.mesh.material.length; k++) {
            if (p.mesh.material[k] === old) p.mesh.material[k] = phys;
          }
        }
      }
      const ref = assoc?.get?.(old);
      if (ref) assoc.set(phys, ref);
      old.dispose?.();
    }
  };

  constructor(b?: ModelBuildContext) {
    if (!b) { this._c = {onUpdate: () => {}}; this._w = () => null; return; }
    this._c = {onUpdate: b.onUpdate, onVideoActiveChange: b.onVideoActiveChange};
    this._pa = b.parser; this._vc = b.onVariantStateChange; this._r = b.rasterizeTexture; this._um = b.upgradeMaterial;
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
        this._upMat,
      ));
    }
    for (const mesh of b.meshes) {
      for (const tm of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!tm || seen.has(tm)) continue;
        seen.add(tm);
        this.materials.push(new Material(this._c, this.materials.length, true, this._v, new Set([tm as THREE.MeshStandardMaterial]), tm.name || 'Default', this._w, undefined, this._upMat));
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
        created = new Material(this._c, this.materials.length, false, this._v, cloned, newMaterialName, this._w, undefined, this._upMat);
        created._si = src._si ?? src.index;
        created._ed = src._ed;
        created.pbrMetallicRoughness.baseColorTexture._d = src.pbrMetallicRoughness.baseColorTexture._d;
        created.pbrMetallicRoughness.metallicRoughnessTexture._d = src.pbrMetallicRoughness.metallicRoughnessTexture._d;
        for (const [slot] of MAT_TEX) if (src._xt[slot]?._d && created._xt[slot]) created._xt[slot]!._d = true;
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
      // tslint:disable-next-line:no-any
      const img = tx._t.image as any;
      const sw = Number(img?.videoWidth || img?.width || 256), sh = Number(img?.videoHeight || img?.height || 256);
      const needsDownscale = Number.isFinite(maxTex) && maxTex > 0 && Math.max(sw, sh) > maxTex;
      if (typeof tx._gi === 'number' && gltf.textures?.[tx._gi] && !needsDownscale) {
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

    const writeTex = async (
      // tslint:disable-next-line:no-any
      parent: any, key: string, info: TextureInfo | undefined, scale?: number,
    ): Promise<boolean> => {
      if (!parent || !info) return false;
      const tx = info.texture;
      if (!tx) { if (info._d) delete parent[key]; return false; }
      const idx = await resolveTex(tx);
      if (idx === null) return false;
      const slot = parent[key] && typeof parent[key] === 'object' ? {...parent[key], index: idx} : {index: idx};
      if (scale !== undefined) {
        if (scale !== 1) slot.scale = scale;
        else delete slot.scale;
      }
      const s = tx.sampler, {u: ou, v: ov} = s.offset, {u: su, v: sv} = s.scale, rot = s.rotation;
      setExt(slot, 'KHR_texture_transform', rot || ou || ov || su !== 1 || sv !== 1 ? {offset: [ou, ov], rotation: rot, scale: [su, sv]} : null);
      parent[key] = slot;
      return true;
    };

    const origMats = Array.isArray(gltf.materials) ? gltf.materials : [];
    const outMats = [...origMats];
    for (let i = 0; i < this.materials.length; i++) {
      const mat = this.materials[i];
      if (mat.isLoaded === false) await mat.ensureLoaded();
      const matIdx = typeof mat.index === 'number' ? mat.index : i;
      const baseMat = origMats[matIdx] ?? (mat._si != null ? origMats[mat._si] : null);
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
      await writeTex(o.pbrMetallicRoughness, 'baseColorTexture', pbr?.baseColorTexture);
      await writeTex(o.pbrMetallicRoughness, 'metallicRoughnessTexture', pbr?.metallicRoughnessTexture);
      if (mat._xt) {
        for (const [slot, e] of MAT_TEX) if (e < 0) await writeTex(o, `${slot}Texture`, mat._xt[slot]);
        const ef = mat.emissiveFactor;
        if (rgbDiff(ef, 0)) o.emissiveFactor = ef;
        else if (mat._ed & 1) delete o.emissiveFactor;

        for (let ei = 0; ei < EXT_SUFS.length; ei++) {
          const extName = KHR + EXT_SUFS[ei];
          // tslint:disable-next-line:no-any
          const ex: any = o.extensions?.[extName] ? {...o.extensions[extName]} : {};
          let active = false;
          let dirty = Boolean(mat._ed & (2 << ei));
          for (const [slot, e] of MAT_TEX) {
            if (e !== ei) continue;
            const ti = mat._xt[slot];
            if (ti?._d) dirty = true;
            if (await writeTex(ex, `${slot}Texture`, ti, slot === 'clearcoatNormal' ? mat.clearcoatNormalScale : undefined)) active = true;
          }
          for (const [prop, def, mode, e] of SCALARS) {
            if (e !== ei || mode === 6) continue;
            // tslint:disable-next-line:no-any
            const v = (mat as any)[prop] as number;
            if (v !== def) active = true;
            if (mode === 4 && !Number.isFinite(v)) delete ex[prop];
            else ex[prop] = v;
          }
          for (const [prop, d, e] of COLORS) {
            if (e !== ei) continue;
            // tslint:disable-next-line:no-any
            const v = (mat as any)[prop] as RGB;
            if (rgbDiff(v, d)) active = true;
            ex[prop] = v;
          }
          if (active) setExt(o, extName, ex);
          else if (dirty) setExt(o, extName, null);
        }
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
    for (const k of ['extensionsUsed', 'extensionsRequired'] as const) {
      if (!Array.isArray(gltf[k])) continue;
      gltf[k] = gltf[k].filter((e: string) =>
        e === 'KHR_materials_variants'
          ? vars.length > 0
          : !EXT_SUFS.some((s) => KHR + s === e) || outMats.some((m) => m?.extensions?.[e]),
      );
      if (!gltf[k].length) delete gltf[k];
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
