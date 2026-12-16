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
 * @fileoverview Runtime evaluator for glTF 2.0 `KHR_animation_pointer` tracks.
 *
 * Parses pointer animation channels from glTF JSON + binary buffers and applies
 * interpolated values (`STEP`, `LINEAR`, `CUBICSPLINE`) onto Three.js scene
 * nodes, materials, and punctual lights in sync with `AnimationMixer`.
 */

import {
  gltfHasOnTickInteractivity,
  INTERACTIVITY_MAX_GRAPH_NODES,
  INTERACTIVITY_MAX_VARIABLES,
  isAnimationSupersededByInteractivity,
} from './interactivity-supersede';
import {getSharedRegistry, wakeLiveViewers} from './plugin';

export {
  gltfHasOnTickInteractivity,
  INTERACTIVITY_MAX_GRAPH_NODES,
  INTERACTIVITY_MAX_VARIABLES,
  isAnimationSupersededByInteractivity,
};

export type KhrPointerKind =
  | 'nodeVisibility'
  | 'matBaseColor'
  | 'matRoughness'
  | 'matMetallic'
  | 'matEmissive'
  | 'matEmissiveStrength'
  | 'matBaseTexOffset'
  | 'lightIntensity'
  | 'lightColor';

export interface KhrPointerChannel {
  readonly pointer: string;
  readonly kind: KhrPointerKind;
  readonly index: number;
  readonly components: 1 | 2 | 3 | 4;
  readonly interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE';
  readonly times: Float32Array;
  readonly values: Float32Array;
}

export interface KhrPointerClip {
  readonly name: string;
  /**
   * Full glTF animation duration: max input time over ALL channels of the
   * animation (TRS / weights included), so pointer tracks hold their final
   * value until the whole clip ends instead of wrapping early.
   */
  readonly duration: number;
  readonly channels: readonly KhrPointerChannel[];
  /** Index of the source animation in `gltf.animations` (defaults to the clip's array index). */
  readonly animIndex?: number;
}

export interface KhrPointerTargets {
  // tslint:disable-next-line:no-any
  readonly nodes: ReadonlyArray<any>;
  // tslint:disable-next-line:no-any
  readonly materials: ReadonlyArray<any>;
  // tslint:disable-next-line:no-any
  readonly lights: ReadonlyArray<any>;
}

const COMP_COUNTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
};

const MAX_POINTER_CHANNELS = 512;
const MAX_POINTER_KEYFRAMES = 16384;

function parsePointerTarget(
  pointer: string,
): {kind: KhrPointerKind; index: number; components: 1 | 2 | 3 | 4} | null {
  let m = pointer.match(
    /^\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible$/,
  );
  if (m) {
    return {kind: 'nodeVisibility', index: Number(m[1]), components: 1};
  }
  m = pointer.match(/^\/materials\/(\d+)\/(.+)$/);
  if (m) {
    const index = Number(m[1]);
    const rest = m[2];
    if (rest === 'pbrMetallicRoughness/baseColorFactor') {
      return {kind: 'matBaseColor', index, components: 4};
    }
    if (rest === 'pbrMetallicRoughness/roughnessFactor') {
      return {kind: 'matRoughness', index, components: 1};
    }
    if (rest === 'pbrMetallicRoughness/metallicFactor') {
      return {kind: 'matMetallic', index, components: 1};
    }
    if (rest === 'emissiveFactor') {
      return {kind: 'matEmissive', index, components: 3};
    }
    if (rest === 'extensions/KHR_materials_emissive_strength/emissiveStrength') {
      return {kind: 'matEmissiveStrength', index, components: 1};
    }
    if (
      rest ===
      'pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset'
    ) {
      return {kind: 'matBaseTexOffset', index, components: 2};
    }
    return null;
  }
  m = pointer.match(
    /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/(intensity|color)$/,
  );
  if (m) {
    const index = Number(m[1]);
    return m[2] === 'intensity'
      ? {kind: 'lightIntensity', index, components: 1}
      : {kind: 'lightColor', index, components: 3};
  }
  return null;
}

function safeNonNegInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return null;
  return v;
}

// tslint:disable-next-line:no-any
function readFloatAccessor(
  // tslint:disable-next-line:no-any
  gltf: any,
  bin: Uint8Array,
  accIdx: number,
  expectedComps: number,
  maxFloats: number,
): Float32Array | null {
  const acc = gltf?.accessors?.[accIdx];
  if (!acc || typeof acc.bufferView !== 'number') return null;
  const bv = gltf?.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  if (bv.buffer !== undefined && bv.buffer !== 0) return null;
  const comps = COMP_COUNTS[acc.type] ?? 0;
  if (comps !== expectedComps) return null;
  const count = safeNonNegInt(acc.count);
  if (count === null || count <= 0 || count * comps > maxFloats) return null;
  const ct = acc.componentType;
  const bpe =
    ct === 5126 ? 4 : ct === 5123 || ct === 5122 ? 2 : ct === 5121 || ct === 5120 ? 1 : 0;
  if (bpe === 0) return null;
  const elemBytes = comps * bpe;
  const bvOff = bv.byteOffset === undefined ? 0 : safeNonNegInt(bv.byteOffset);
  const bvLen = safeNonNegInt(bv.byteLength);
  const accOff = acc.byteOffset === undefined ? 0 : safeNonNegInt(acc.byteOffset);
  if (bvOff === null || bvLen === null || bvLen <= 0 || accOff === null) return null;
  const stride =
    bv.byteStride === undefined ? elemBytes : safeNonNegInt(bv.byteStride);
  if (stride === null || stride < elemBytes) return null;
  const bvEnd = bvOff + bvLen;
  if (bvEnd > bin.byteLength) return null;
  const relEnd = accOff + (count - 1) * stride + elemBytes;
  if (relEnd > bvLen) return null;
  const base = bvOff + accOff;
  if (base + (count - 1) * stride + elemBytes > bin.byteLength) return null;

  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(count * comps);
  const norm = Boolean(acc.normalized);
  for (let i = 0; i < count; i++) {
    const row = base + i * stride;
    for (let c = 0; c < comps; c++) {
      const off = row + c * bpe;
      let v = 0;
      if (ct === 5126) v = dv.getFloat32(off, true);
      else if (ct === 5121) v = norm ? dv.getUint8(off) / 255 : dv.getUint8(off);
      else if (ct === 5120) v = norm ? Math.max(-1, dv.getInt8(off) / 127) : dv.getInt8(off);
      else if (ct === 5123) v = norm ? dv.getUint16(off, true) / 65535 : dv.getUint16(off, true);
      else if (ct === 5122) v = norm ? Math.max(-1, dv.getInt16(off, true) / 32767) : dv.getInt16(off, true);
      out[i * comps + c] = Number.isFinite(v) ? v : 0;
    }
  }
  return out;
}

/** End time of an animation sampler input (accessor `max[0]`, else the last keyframe). */
function samplerEndTime(
  // tslint:disable-next-line:no-any
  gltf: any,
  bin: Uint8Array,
  // tslint:disable-next-line:no-any
  samp: any,
): number {
  if (!samp || typeof samp.input !== 'number') return 0;
  const acc = gltf?.accessors?.[samp.input];
  const mx = Array.isArray(acc?.max) ? Number(acc.max[0]) : NaN;
  if (Number.isFinite(mx)) return Math.max(0, mx);
  const times = readFloatAccessor(gltf, bin, samp.input, 1, MAX_POINTER_KEYFRAMES);
  const last = times && times.length > 0 ? times[times.length - 1]! : 0;
  return Number.isFinite(last) ? Math.max(0, last) : 0;
}

function isMonotonicTimes(times: Float32Array): boolean {
  let prev = -Infinity;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    if (!Number.isFinite(t) || t < prev) return false;
    prev = t;
  }
  return true;
}

/** Parses all `KHR_animation_pointer` channels across `gltf.animations`. */
export function parseKhrAnimationPointerClips(
  // tslint:disable-next-line:no-any
  gltf: any,
  binData: ArrayBuffer | Uint8Array | null | undefined,
  options?: {skipSuperseded?: boolean},
): KhrPointerClip[] {
  if (!gltf || !Array.isArray(gltf.animations) || !binData) return [];
  const bin = binData instanceof Uint8Array ? binData : new Uint8Array(binData);
  const skipSuperseded =
    Boolean(options?.skipSuperseded) && gltfHasOnTickInteractivity(gltf);
  const clips: KhrPointerClip[] = [];
  let totalChannels = 0;
  for (let ai = 0; ai < gltf.animations.length; ai++) {
    if (totalChannels >= MAX_POINTER_CHANNELS) break;
    const anim = gltf.animations[ai];
    if (!anim || !Array.isArray(anim.channels) || !Array.isArray(anim.samplers)) {
      continue;
    }
    if (skipSuperseded && anim.extras?.supersededByInteractivity === true) {
      continue;
    }
    const channels: KhrPointerChannel[] = [];
    let duration = 0;
    for (const ch of anim.channels) {
      if (ch?.target?.path !== 'pointer') {
        // Non-pointer (TRS / weights) channels still extend the clip duration.
        const end = samplerEndTime(gltf, bin, anim.samplers[ch?.sampler]);
        if (end > duration) duration = end;
        continue;
      }
      if (totalChannels >= MAX_POINTER_CHANNELS) continue;
      const pointer = ch?.target?.extensions?.KHR_animation_pointer?.pointer;
      if (typeof pointer !== 'string') continue;
      const parsed = parsePointerTarget(pointer);
      if (!parsed) continue;
      const samp = anim.samplers[ch.sampler];
      if (!samp || typeof samp.input !== 'number' || typeof samp.output !== 'number') {
        continue;
      }
      const times = readFloatAccessor(gltf, bin, samp.input, 1, MAX_POINTER_KEYFRAMES);
      if (!times || times.length === 0 || !isMonotonicTimes(times)) continue;
      const interp =
        samp.interpolation === 'STEP'
          ? 'STEP'
          : samp.interpolation === 'CUBICSPLINE'
            ? 'CUBICSPLINE'
            : 'LINEAR';
      const minVals = times.length * parsed.components * (interp === 'CUBICSPLINE' ? 3 : 1);
      const values = readFloatAccessor(
        gltf,
        bin,
        samp.output,
        parsed.components,
        MAX_POINTER_KEYFRAMES * 4 * 3,
      );
      if (!values || values.length < minVals) continue;
      const lastT = times[times.length - 1]!;
      if (Number.isFinite(lastT) && lastT > duration) duration = lastT;
      channels.push({
        pointer,
        kind: parsed.kind,
        index: parsed.index,
        components: parsed.components,
        interpolation: interp,
        times,
        values,
      });
      totalChannels++;
    }
    if (channels.length > 0) {
      clips.push({
        // Matches three.js GLTFLoader default clip naming (`animation_${index}`).
        name: typeof anim.name === 'string' && anim.name ? anim.name : `animation_${ai}`,
        duration,
        channels,
        animIndex: ai,
      });
    }
  }
  return clips;
}

/** Evaluates a single `KhrPointerChannel` at `timeSec` into `out` (length >= components). */
export function evaluateKhrPointerChannel(
  ch: KhrPointerChannel,
  timeSec: number,
  out: Float32Array,
): void {
  const n = ch.times.length;
  const c = ch.components;
  const isCubic = ch.interpolation === 'CUBICSPLINE';
  const valAt = (k: number, comp: number) =>
    ch.values[(isCubic ? k * 3 + 1 : k) * c + comp]!;
  const safeT = Number.isFinite(timeSec) ? timeSec : 0;
  if (n <= 1 || safeT <= ch.times[0]!) {
    for (let j = 0; j < c; j++) out[j] = valAt(0, j);
    return;
  }
  if (safeT >= ch.times[n - 1]!) {
    for (let j = 0; j < c; j++) out[j] = valAt(n - 1, j);
    return;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (ch.times[mid]! <= safeT) lo = mid;
    else hi = mid;
  }
  if (ch.interpolation === 'STEP') {
    for (let j = 0; j < c; j++) out[j] = valAt(lo, j);
    return;
  }
  const dt = ch.times[hi]! - ch.times[lo]!;
  const s = dt > 1e-7 ? Math.max(0, Math.min(1, (safeT - ch.times[lo]!) / dt)) : 0;
  if (!isCubic) {
    for (let j = 0; j < c; j++) {
      const v0 = valAt(lo, j);
      out[j] = v0 + (valAt(hi, j) - v0) * s;
    }
    return;
  }
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  for (let j = 0; j < c; j++) {
    const v0 = ch.values[(lo * 3 + 1) * c + j]!;
    const outTan = ch.values[(lo * 3 + 2) * c + j]!;
    const inTan = ch.values[hi * 3 * c + j]!;
    const v1 = ch.values[(hi * 3 + 1) * c + j]!;
    const v = h00 * v0 + h10 * dt * outTan + h01 * v1 + h11 * dt * inTan;
    out[j] = Number.isFinite(v) ? v : v0;
  }
}

// tslint:disable-next-line:no-any
function forEachTarget(entry: any, fn: (item: any) => void): void {
  if (!entry) return;
  if (Array.isArray(entry)) {
    for (let i = 0; i < entry.length; i++) {
      if (entry[i]) fn(entry[i]);
    }
  } else {
    fn(entry);
  }
}

/** Applies `KHR_animation_pointer` clips onto live Three.js objects each frame. */
export class KhrAnimationPointerPlayer {
  public readonly clips: readonly KhrPointerClip[];
  private readonly targets: KhrPointerTargets;
  private readonly scratch = new Float32Array(4);

  private defaultAnimIndex: number | null;

  /**
   * @param defaultAnimIndex glTF animation index played when no clip is named
   *     (the clip the mixer would autoplay). When omitted, the first parsed
   *     pointer clip is used.
   */
  constructor(
    clips: readonly KhrPointerClip[],
    targets: KhrPointerTargets,
    defaultAnimIndex?: number | null,
  ) {
    this.clips = clips;
    this.targets = targets;
    this.defaultAnimIndex =
      typeof defaultAnimIndex === 'number' && Number.isInteger(defaultAnimIndex)
        ? defaultAnimIndex
        : null;
  }

  /** Updates the glTF animation index used when no clip is named (e.g. late interactivity). */
  public setDefaultAnimIndex(ai: number | null): void {
    this.defaultAnimIndex = typeof ai === 'number' && Number.isInteger(ai) ? ai : null;
  }

  private clipForAnimIndex(ai: number): KhrPointerClip | null {
    for (let i = 0; i < this.clips.length; i++) {
      const c = this.clips[i]!;
      if ((c.animIndex ?? i) === ai) return c;
    }
    return null;
  }

  /**
   * Resolves the pointer clip for a glTF animation index or name. Returns
   * `null` (apply nothing) when the requested animation has no pointer
   * channels, rather than falling back to another animation's tracks.
   */
  public getClip(nameOrIndex?: string | number | null): KhrPointerClip | null {
    if (this.clips.length === 0) return null;
    if (typeof nameOrIndex === 'number') {
      return Number.isInteger(nameOrIndex) ? this.clipForAnimIndex(nameOrIndex) : null;
    }
    if (typeof nameOrIndex === 'string' && nameOrIndex) {
      const byName = this.clips.find((c) => c.name === nameOrIndex);
      if (byName) return byName;
      const idx = Number(nameOrIndex);
      return Number.isInteger(idx) && idx >= 0 ? this.clipForAnimIndex(idx) : null;
    }
    if (this.defaultAnimIndex !== null) return this.clipForAnimIndex(this.defaultAnimIndex);
    return this.clips[0] ?? null;
  }

  public apply(
    timeSec: number,
    nameOrIndex?: string | number | null,
    loop = true,
  ): boolean {
    const clip = this.getClip(nameOrIndex);
    if (!clip) return false;
    const safeT = Number.isFinite(timeSec) ? timeSec : 0;
    const t =
      clip.duration > 1e-6
        ? loop
          ? ((safeT % clip.duration) + clip.duration) % clip.duration
          : Math.max(0, Math.min(clip.duration, safeT))
        : 0;
    const buf = this.scratch;
    let changed = false;
    for (let i = 0; i < clip.channels.length; i++) {
      const ch = clip.channels[i]!;
      evaluateKhrPointerChannel(ch, t, buf);
      switch (ch.kind) {
        case 'nodeVisibility': {
          const node = this.targets.nodes[ch.index];
          if (node) {
            const vis = buf[0]! >= 0.5;
            if (node.visible !== vis) {
              node.visible = vis;
              changed = true;
            }
          }
          break;
        }
        case 'matBaseColor': {
          const a = Math.max(0, Math.min(1, buf[3]!));
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            mat.color?.setRGB?.(buf[0]!, buf[1]!, buf[2]!);
            // glTF `alphaMode` (mirrored by GLTFLoader into `transparent` /
            // `alphaTest`) decides blending: OPAQUE ignores alpha, BLEND keeps
            // texture alpha. Never toggle `transparent` from the factor.
            if (typeof mat.opacity === 'number') mat.opacity = a;
            changed = true;
          });
          break;
        }
        case 'matRoughness': {
          const r = Math.max(0, Math.min(1, buf[0]!));
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            if (typeof mat.roughness === 'number') {
              mat.roughness = r;
              changed = true;
            }
          });
          break;
        }
        case 'matMetallic': {
          const m = Math.max(0, Math.min(1, buf[0]!));
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            if (typeof mat.metalness === 'number') {
              mat.metalness = m;
              changed = true;
            }
          });
          break;
        }
        case 'matEmissive': {
          const r = Math.max(0, buf[0]!);
          const g = Math.max(0, buf[1]!);
          const b = Math.max(0, buf[2]!);
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            if (mat?.emissive?.setRGB) {
              mat.emissive.setRGB(r, g, b);
              changed = true;
            }
          });
          break;
        }
        case 'matEmissiveStrength': {
          const s = Math.max(0, buf[0]!);
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            if (typeof mat.emissiveIntensity === 'number') {
              mat.emissiveIntensity = s;
              changed = true;
            }
          });
          break;
        }
        case 'matBaseTexOffset': {
          forEachTarget(this.targets.materials[ch.index], (mat) => {
            if (mat?.map?.offset?.set) {
              mat.map.offset.set(buf[0]!, buf[1]!);
              mat.map.matrixAutoUpdate = true;
              mat.map.updateMatrix?.();
              changed = true;
            }
          });
          break;
        }
        case 'lightIntensity': {
          const inten = Math.max(0, buf[0]!);
          forEachTarget(this.targets.lights[ch.index], (light) => {
            if (typeof light.intensity === 'number') {
              light.intensity = inten;
              changed = true;
            }
          });
          break;
        }
        case 'lightColor': {
          const r = Math.max(0, Math.min(1, buf[0]!));
          const g = Math.max(0, Math.min(1, buf[1]!));
          const b = Math.max(0, Math.min(1, buf[2]!));
          forEachTarget(this.targets.lights[ch.index], (light) => {
            if (light?.color?.setRGB) {
              light.color.setRGB(r, g, b);
              changed = true;
            }
          });
          break;
        }
      }
    }
    return changed;
  }
}

/** Viewer animation listing entry (`ThreeJsView.animations`). */
export interface PointerAnimListing {
  name: string;
  duration: number;
  channels: unknown[];
}

/**
 * Parses pointer clips for a loaded glTF and binds a player to its live
 * Three.js nodes, materials (via `GLTFLoader` `parser.associations`), and
 * punctual lights. Stretches mixer clips / viewer listings to each pointer
 * clip's full duration. Returns `null` when the asset has no pointer clips.
 */
export function setupKhrAnimationPointer(
  // tslint:disable-next-line:no-any glTF JSON.
  gltf: any,
  bin: ArrayBuffer | Uint8Array,
  // tslint:disable-next-line:no-any GLTFLoader associations.
  associations: Map<any, any> | null | undefined,
  // tslint:disable-next-line:no-any Live Three.js nodes by glTF node index.
  nodeObjects: ReadonlyArray<any>,
  threeClips: ReadonlyArray<{duration: number}>,
  animations: PointerAnimListing[],
  skipSuperseded: boolean,
  defaultAnimIndex: () => number,
): KhrAnimationPointerPlayer | null {
  const ptrClips = parseKhrAnimationPointerClips(gltf, bin, {skipSuperseded});
  if (!ptrClips.length) return null;
  // tslint:disable-next-line:no-any
  const matList: any[][] = Array.from(
    {length: Array.isArray(gltf.materials) ? gltf.materials.length : 0},
    () => [],
  );
  // tslint:disable-next-line:no-any
  associations?.forEach((assoc: any, key: any) => {
    if (typeof assoc?.materials === 'number' && assoc.materials >= 0 && assoc.materials < matList.length && key) {
      matList[assoc.materials]!.push(key);
    }
  });
  // tslint:disable-next-line:no-any
  const lightList: any[][] = [];
  const rawNodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  for (let ni = 0; ni < rawNodes.length; ni++) {
    const lIdx = rawNodes[ni]?.extensions?.KHR_lights_punctual?.light;
    if (typeof lIdx === 'number' && lIdx >= 0) {
      const obj = nodeObjects[ni];
      // tslint:disable-next-line:no-any
      const lightObj = obj && (obj.isLight ? obj : obj.children?.find((c: any) => c?.isLight));
      if (lightObj) (lightList[lIdx] ??= []).push(lightObj);
    }
  }
  const player = new KhrAnimationPointerPlayer(
    ptrClips,
    {nodes: nodeObjects, materials: matList, lights: lightList},
    defaultAnimIndex(),
  );
  for (const pc of ptrClips) {
    // GLTFLoader clips omit pointer tracks; stretch the mixer clip to the
    // full glTF animation duration so pointer tracks don't loop early.
    const tc = typeof pc.animIndex === 'number' ? threeClips[pc.animIndex] : undefined;
    if (tc && Number.isFinite(pc.duration) && pc.duration > tc.duration) tc.duration = pc.duration;
    const existing = animations.find((a) => a.name === pc.name);
    if (existing) {
      if (pc.duration > existing.duration) existing.duration = pc.duration;
    } else {
      animations.push({name: pc.name, duration: pc.duration, channels: []});
    }
  }
  return player;
}

/** Shared `KHR_animation_pointer` runtime host (see `SharedThreeLiveRegistry.animationPointer`). */
export const animationPointerHost = {
  parse: parseKhrAnimationPointerClips,
  Player: KhrAnimationPointerPlayer,
  setup: setupKhrAnimationPointer,
};

/**
 * Installs the `KHR_animation_pointer` runtime (material, visibility, and
 * punctual-light tracks) on the shared registry so `ThreeJsView` evaluates
 * pointer clips, and re-hydrates already-loaded viewers. Idempotent.
 */
export function installAnimationPointer(): void {
  const reg = getSharedRegistry();
  if (reg.animationPointer) return;
  reg.animationPointer = animationPointerHost;
  wakeLiveViewers();
}
