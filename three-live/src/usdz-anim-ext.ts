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
 * @fileoverview Opt-in animated / skinned USD writer extension for the shared
 * GLB -> USDA/USDZ lowering in `three-convert.ts`.
 *
 * The lean `<three-live>` viewer (`three-live-viewer.min.js`) exports static
 * USDZ for AR Quick Look (geometry, PBR `UsdPreviewSurface` materials and
 * textures, hierarchy / transforms, anchoring, lights) exactly like
 * `<model-viewer>`. Installing this extension (via `three-live/animation`,
 * `three-live`, `three-live-full`, `three-live-webgpu`, `three-author`, the
 * compiler bundle, or `three-convert.js`) restores the full animated writer:
 * UsdSkel skinning (`Skeleton`, joint bind / rest transforms, `SkelAnimation`),
 * BlendShapes / morph targets, node TRS and visibility `timeSamples`, and
 * `KHR_animation_pointer` material `timeSamples`. Output with the extension
 * installed is byte-identical to the pre-split writer.
 */

import {
  mat4DecomposeTRS as decomposeMat4ToTRS,
  mat4FromRotationTranslationScale,
  mat4Invert,
  mat4Multiply,
} from './math';
import {getSharedRegistry} from './plugin';
import {
  MAX_BONES_PER_SKIN,
  MAX_MORPH_TARGETS_PER_MESH,
  MAX_SKINS_PER_SCENE,
} from './security-limits';
import type {
  UsdzAnimEmitter,
  UsdzAnimExt,
  UsdzGltfCtx,
  UsdzSceneAnim,
  USDAMaterialTimeSamples,
  USDAMeshData,
  USDAMeshTimeSamples,
  USDAMorphTarget,
  USDASkinAnim,
  USDASkinData,
} from './three-convert';
import {
  finUsd,
  formatFloatsArray,
  formatIndicesArray,
  formatNum,
  formatPointsArray,
  sanitizeUsdIdentifier,
  v3Usd as v3,
} from './usda-format';

/** Extracts glTF morph targets + top-4 renormalized skin joints/weights for one primitive. */
function extractPrimAnim(
  ctx: UsdzGltfCtx,
  // tslint:disable-next-line:no-any glTF primitive / mesh JSON.
  prim: any,
  // tslint:disable-next-line:no-any
  mesh: any,
  posCount: number,
): Partial<USDAMeshData> | undefined {
  const {slice} = ctx;
  const accessors = ctx.gltf.accessors || [];
    let morphTargets: USDAMorphTarget[] | undefined;
    let morphWeights: number[] | undefined;
    if (Array.isArray(prim.targets) && prim.targets.length > 0) {
      const cap = Math.min(MAX_MORPH_TARGETS_PER_MESH, prim.targets.length);
      const built: USDAMorphTarget[] = [];
      for (let ti = 0; ti < cap; ti++) {
        const tgt = prim.targets[ti];
        if (!tgt || tgt.POSITION === undefined) continue;
        const {acc: mpAcc, buffer: mpBuf, byteOffset: mpOff} =
          slice(tgt.POSITION);
        if (mpAcc.count !== posCount) continue;
        const offsets = new Float32Array(mpBuf, mpOff, mpAcc.count * 3);
        let normalOffsets: Float32Array | undefined;
        if (tgt.NORMAL !== undefined) {
          const {acc: mnAcc, buffer: mnBuf, byteOffset: mnOff} =
            slice(tgt.NORMAL);
          if (mnAcc.count === posCount) {
            normalOffsets = new Float32Array(mnBuf, mnOff, mnAcc.count * 3);
          }
        }
        built.push({
          name: `Morph_${ti}`,
          offsets,
          ...(normalOffsets ? {normalOffsets} : {}),
        });
      }
      if (built.length > 0) {
        morphTargets = built;
        const rawW = mesh.weights;
        morphWeights = built.map((_, idx) =>
          Array.isArray(rawW) ? finUsd(rawW[idx], 0) : 0,
        );
      }
    }

    let jointIndices: Uint16Array | undefined;
    let jointWeights: Float32Array | undefined;
    if (
      prim.attributes?.JOINTS_0 !== undefined &&
      prim.attributes?.WEIGHTS_0 !== undefined
    ) {
      const readJointWeightSet = (jIdxAttr: number, wIdxAttr: number) => {
        const jAcc = accessors[jIdxAttr];
        const wAcc = accessors[wIdxAttr];
        if (
          !jAcc ||
          !wAcc ||
          jAcc.type !== 'VEC4' ||
          wAcc.type !== 'VEC4' ||
          (jAcc.componentType !== 5121 && jAcc.componentType !== 5123) ||
          (wAcc.componentType !== 5121 &&
            wAcc.componentType !== 5123 &&
            wAcc.componentType !== 5126)
        ) {
          return null;
        }
        const {buffer: jBuf, byteOffset: jOff, byteLength: jLen} =
          slice(jIdxAttr);
        const {buffer: wBuf, byteOffset: wOff, byteLength: wLen} =
          slice(wIdxAttr);
        const vCnt = Math.min(posCount, Number(jAcc.count ?? 0), Number(wAcc.count ?? 0));
        const jElemBytes = jAcc.componentType === 5123 ? 8 : 4;
        const wElemBytes =
          wAcc.componentType === 5121 ? 4 : wAcc.componentType === 5123 ? 8 : 16;
        if (vCnt <= 0 || jLen < vCnt * jElemBytes || wLen < vCnt * wElemBytes) {
          return null;
        }
        const jRaw =
          jAcc.componentType === 5123
            ? new Uint16Array(jBuf, jOff, vCnt * 4)
            : new Uint8Array(jBuf, jOff, vCnt * 4);
        const wRaw =
          wAcc.componentType === 5121
            ? new Uint8Array(wBuf, wOff, vCnt * 4)
            : wAcc.componentType === 5123
              ? new Uint16Array(wBuf, wOff, vCnt * 4)
              : new Float32Array(wBuf, wOff, vCnt * 4);
        const wScale =
          wAcc.componentType === 5121
            ? 1 / 255
            : wAcc.componentType === 5123
              ? 1 / 65535
              : 1;
        return {vCnt, jRaw, wRaw, wScale};
      };
      const set0 = readJointWeightSet(prim.attributes.JOINTS_0, prim.attributes.WEIGHTS_0);
      if (set0) {
        const set1 =
          prim.attributes.JOINTS_1 !== undefined && prim.attributes.WEIGHTS_1 !== undefined
            ? readJointWeightSet(prim.attributes.JOINTS_1, prim.attributes.WEIGHTS_1)
            : null;
        const vCount = set0.vCnt;
        const jOut = new Uint16Array(vCount * 4);
        const wOut = new Float32Array(vCount * 4);
        const candJ = new Uint16Array(8);
        const candW = new Float32Array(8);
        for (let vi = 0; vi < vCount; vi++) {
          const base = vi * 4;
          if (set1 && vi < set1.vCnt) {
            // Pick top-4 influences across JOINTS_0/WEIGHTS_0 + JOINTS_1/WEIGHTS_1 and renormalize
            for (let k = 0; k < 4; k++) {
              candJ[k] = set0.jRaw[base + k]!;
              candW[k] = Math.max(0, finUsd(set0.wRaw[base + k]! * set0.wScale, 0));
              candJ[4 + k] = set1.jRaw[base + k]!;
              candW[4 + k] = Math.max(0, finUsd(set1.wRaw[base + k]! * set1.wScale, 0));
            }
            for (let k = 0; k < 4; k++) {
              let best = k;
              for (let m = k + 1; m < 8; m++) {
                if (candW[m]! > candW[best]!) best = m;
              }
              if (best !== k) {
                const tj = candJ[k]!; candJ[k] = candJ[best]!; candJ[best] = tj;
                const tw = candW[k]!; candW[k] = candW[best]!; candW[best] = tw;
              }
              jOut[base + k] = candJ[k]!;
              wOut[base + k] = candW[k]!;
            }
          } else {
            for (let k = 0; k < 4; k++) {
              jOut[base + k] = set0.jRaw[base + k]!;
              wOut[base + k] = Math.max(0, finUsd(set0.wRaw[base + k]! * set0.wScale, 0));
            }
          }
          const sum = wOut[base]! + wOut[base + 1]! + wOut[base + 2]! + wOut[base + 3]!;
          if (sum > 1e-8) {
            const inv = 1 / sum;
            for (let k = 0; k < 4; k++) wOut[base + k] *= inv;
          } else {
            jOut[base] = 0;
            wOut[base] = 1;
          }
        }
        jointIndices = jOut;
        jointWeights = wOut;
      }
    }
  return morphTargets || (jointIndices && jointWeights)
    ? {
        ...(morphTargets ? {morphTargets, morphWeights} : {}),
        ...(jointIndices && jointWeights ? {jointIndices, jointWeights} : {}),
      }
    : undefined;
}

/** Lowers animation 0 `KHR_animation_pointer` material tracks into USD material `timeSamples`. */
function extractMaterialAnims(ctx: UsdzGltfCtx): Map<number, USDAMaterialTimeSamples> {
  const {gltf, readVec} = ctx;
  const materials = gltf.materials || [];
  const matAnimByIndex = new Map<number, USDAMaterialTimeSamples>();
    const readSampledMatValues = (
      samp: any,
      stride: number,
    ): {times: number[]; vals: Float32Array} | null => {
      if (!samp || samp.input === undefined || samp.output === undefined) return null;
      const tBuf = readVec(samp.input, 1);
      const vBuf = readVec(samp.output, stride);
      if (!tBuf || !vBuf || tBuf.length === 0) return null;
      const isCubic = samp.interpolation === 'CUBICSPLINE';
      const n = tBuf.length;
      if (vBuf.length < n * stride * (isCubic ? 3 : 1)) return null;
      const out = isCubic ? new Float32Array(n * stride) : vBuf;
      if (isCubic) {
        for (let k = 0; k < n; k++) {
          const src = (k * 3 + 1) * stride;
          for (let c = 0; c < stride; c++) out[k * stride + c] = vBuf[src + c]!;
        }
      }
      return {times: Array.from(tBuf), vals: out};
    };
    const anim0Top = gltf.animations?.[0];
    const matEmissiveStrByIdx = new Map<number, {times: number[]; values: number[]}>();
    if (
      anim0Top &&
      Array.isArray(anim0Top.channels) &&
      Array.isArray(anim0Top.samplers)
    ) {
      for (const ch of anim0Top.channels) {
        const ptr = ch?.target?.extensions?.KHR_animation_pointer?.pointer;
        if (ch?.target?.path !== 'pointer' || typeof ptr !== 'string') continue;
        const samp = anim0Top.samplers[ch?.sampler];
        const matMatch = ptr.match(/^\/materials\/(\d+)\/(.+)$/);
        if (!matMatch) continue;
        const mIdx = Number(matMatch[1]);
        const rest = matMatch[2];
        let rec = matAnimByIndex.get(mIdx);
        if (!rec) {
          rec = {};
          matAnimByIndex.set(mIdx, rec);
        }
        if (rest === 'pbrMetallicRoughness/baseColorFactor') {
          const s = readSampledMatValues(samp, 4);
          if (s) {
            const cols: Array<[number, number, number]> = [];
            const ops: number[] = [];
            let opVaries = false;
            for (let k = 0; k < s.times.length; k++) {
              cols.push([s.vals[k * 4]!, s.vals[k * 4 + 1]!, s.vals[k * 4 + 2]!]);
              const op = s.vals[k * 4 + 3]!;
              ops.push(op);
              if (op < 0.999) opVaries = true;
            }
            rec.baseColor = {times: s.times, values: cols};
            if (opVaries) rec.opacity = {times: s.times, values: ops};
          }
        } else if (rest === 'emissiveFactor') {
          const s = readSampledMatValues(samp, 3);
          if (s) {
            const cols: Array<[number, number, number]> = [];
            for (let k = 0; k < s.times.length; k++) {
              cols.push([s.vals[k * 3]!, s.vals[k * 3 + 1]!, s.vals[k * 3 + 2]!]);
            }
            rec.emissive = {times: s.times, values: cols};
          }
        } else if (rest === 'extensions/KHR_materials_emissive_strength/emissiveStrength') {
          const s = readSampledMatValues(samp, 1);
          if (s) {
            matEmissiveStrByIdx.set(mIdx, {
              times: s.times,
              values: Array.from(s.vals.subarray(0, s.times.length)),
            });
          }
        } else if (rest === 'pbrMetallicRoughness/roughnessFactor') {
          const s = readSampledMatValues(samp, 1);
          if (s) rec.roughness = {times: s.times, values: Array.from(s.vals.subarray(0, s.times.length))};
        } else if (rest === 'pbrMetallicRoughness/metallicFactor') {
          const s = readSampledMatValues(samp, 1);
          if (s) rec.metallic = {times: s.times, values: Array.from(s.vals.subarray(0, s.times.length))};
        }
      }
      // Fold KHR_materials_emissive_strength into HDR USD inputs:emissiveColor.timeSamples
      const sampleScalar = (tr: {times: number[]; values: number[]}, t: number): number => {
        const n = tr.times.length;
        if (n <= 1 || t <= tr.times[0]!) return tr.values[0]!;
        if (t >= tr.times[n - 1]!) return tr.values[n - 1]!;
        let hi = 1;
        while (hi < n - 1 && tr.times[hi]! < t) hi++;
        const lo = hi - 1;
        const dt = Math.max(1e-6, tr.times[hi]! - tr.times[lo]!);
        const u = Math.max(0, Math.min(1, (t - tr.times[lo]!) / dt));
        return tr.values[lo]! + (tr.values[hi]! - tr.values[lo]!) * u;
      };
      const sampleColor = (
        tr: {times: number[]; values: Array<[number, number, number]>},
        t: number,
      ): [number, number, number] => {
        const n = tr.times.length;
        if (n <= 1 || t <= tr.times[0]!) return tr.values[0]!;
        if (t >= tr.times[n - 1]!) return tr.values[n - 1]!;
        let hi = 1;
        while (hi < n - 1 && tr.times[hi]! < t) hi++;
        const lo = hi - 1;
        const dt = Math.max(1e-6, tr.times[hi]! - tr.times[lo]!);
        const u = Math.max(0, Math.min(1, (t - tr.times[lo]!) / dt));
        const a = tr.values[lo]!;
        const b = tr.values[hi]!;
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
      };
      for (const [mIdx, strTr] of matEmissiveStrByIdx.entries()) {
        const rec = matAnimByIndex.get(mIdx) ?? {};
        matAnimByIndex.set(mIdx, rec);
        const staticEm: [number, number, number] = Array.isArray(materials[mIdx]?.emissiveFactor)
          ? [
              finUsd(materials[mIdx].emissiveFactor[0], 0),
              finUsd(materials[mIdx].emissiveFactor[1], 0),
              finUsd(materials[mIdx].emissiveFactor[2], 0),
            ]
          : [0, 0, 0];
        const baseTr = rec.emissive;
        const tSet = new Set<number>(strTr.times);
        if (baseTr) for (const t of baseTr.times) tSet.add(t);
        const mergedT = Array.from(tSet).sort((a, b) => a - b);
        const cols: Array<[number, number, number]> = mergedT.map((tm) => {
          const s = Math.max(0, sampleScalar(strTr, tm));
          const rgb = baseTr ? sampleColor(baseTr, tm) : staticEm;
          return [rgb[0] * s, rgb[1] * s, rgb[2] * s];
        });
        rec.emissive = {times: mergedT, values: cols};
      }
    }
  return matAnimByIndex;
}

/** Parses animation 0 node channels + glTF skins into per-node `timeSamples` and UsdSkel data. */
function createSceneAnim(ctx: UsdzGltfCtx): UsdzSceneAnim {
  const {gltf, readVec} = ctx;
  const nodes = gltf.nodes || [];
  const accessors = gltf.accessors || [];
    const evalVecTrack = (
      tBuf: Float32Array | null,
      vBuf: Float32Array | null,
      comps: number,
      time: number,
      fb: number[],
      isQuat: boolean,
      isStep: boolean,
      isCubic = false,
    ): number[] => {
      if (!tBuf || !vBuf || tBuf.length === 0) return fb;
      const n = tBuf.length;
      const strideMul = isCubic ? 3 : 1;
      if (vBuf.length < n * comps * strideMul) return fb;
      const valAt = (k: number, c: number) => vBuf[(isCubic ? k * 3 + 1 : k) * comps + c]!;
      const readAt = (k: number) => {
        const out = new Array<number>(comps);
        for (let c = 0; c < comps; c++) out[c] = valAt(k, c);
        return out;
      };
      if (time <= tBuf[0]! || n === 1) return readAt(0);
      if (time >= tBuf[n - 1]!) return readAt(n - 1);
      let hi = 1;
      while (hi < n - 1 && tBuf[hi]! <= time) hi++;
      const lo = hi - 1;
      if (isStep) {
        return readAt(time >= tBuf[hi]! ? hi : lo);
      }
      const dt = Math.max(1e-6, tBuf[hi]! - tBuf[lo]!);
      const u = Math.max(0, Math.min(1, (time - tBuf[lo]!) / dt));
      if (isCubic) {
        const s2 = u * u;
        const s3 = s2 * u;
        const h00 = 2 * s3 - 3 * s2 + 1;
        const h10 = s3 - 2 * s2 + u;
        const h01 = -2 * s3 + 3 * s2;
        const h11 = s3 - s2;
        const out = new Array<number>(comps);
        for (let c = 0; c < comps; c++) {
          const v0 = vBuf[(lo * 3 + 1) * comps + c]!;
          const outT = vBuf[(lo * 3 + 2) * comps + c]!;
          const inT = vBuf[hi * 3 * comps + c]!;
          const v1 = vBuf[(hi * 3 + 1) * comps + c]!;
          out[c] = h00 * v0 + h10 * dt * outT + h01 * v1 + h11 * dt * inT;
        }
        if (isQuat && comps === 4) {
          const l = Math.hypot(out[0]!, out[1]!, out[2]!, out[3]!) || 1;
          return [out[0]! / l, out[1]! / l, out[2]! / l, out[3]! / l];
        }
        return out;
      }
      if (isQuat && comps === 4) {
        let q1x = valAt(hi, 0), q1y = valAt(hi, 1), q1z = valAt(hi, 2), q1w = valAt(hi, 3);
        const q0x = valAt(lo, 0), q0y = valAt(lo, 1), q0z = valAt(lo, 2), q0w = valAt(lo, 3);
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) {
          q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w;
        }
        const rx = q0x + (q1x - q0x) * u;
        const ry = q0y + (q1y - q0y) * u;
        const rz = q0z + (q1z - q0z) * u;
        const rw = q0w + (q1w - q0w) * u;
        const l = Math.hypot(rx, ry, rz, rw) || 1;
        return [rx / l, ry / l, rz / l, rw / l];
      }
      const out = new Array<number>(comps);
      for (let c = 0; c < comps; c++) {
        out[c] = valAt(lo, c) + (valAt(hi, c) - valAt(lo, c)) * u;
      }
      return out;
    };

    const animByNode = new Map<
      number,
      {
        tIn?: number; t?: number; tStep?: boolean; tCubic?: boolean;
        rIn?: number; r?: number; rStep?: boolean; rCubic?: boolean;
        sIn?: number; s?: number; sStep?: boolean; sCubic?: boolean;
        wIn?: number; w?: number; wCubic?: boolean;
        visIn?: number; vis?: number; visCubic?: boolean;
      }
    >();
    const anim0 = gltf.animations?.[0];
    if (
      anim0 &&
      Array.isArray(anim0.channels) &&
      Array.isArray(anim0.samplers)
    ) {
      for (const ch of anim0.channels) {
        const samp = anim0.samplers[ch?.sampler];
        if (!samp || samp.input === undefined || samp.output === undefined) continue;
        const p = ch?.target?.path;
        const isStep = samp.interpolation === 'STEP';
        const isCubic = samp.interpolation === 'CUBICSPLINE';
        if (p === 'pointer') {
          const ptr = ch?.target?.extensions?.KHR_animation_pointer?.pointer;
          if (typeof ptr === 'string') {
            const vm = ptr.match(/^\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible$/);
            if (vm) {
              const nIdx = Number(vm[1]);
              let rec = animByNode.get(nIdx);
              if (!rec) { rec = {}; animByNode.set(nIdx, rec); }
              rec.visIn = samp.input;
              rec.vis = samp.output;
              rec.visCubic = isCubic;
            }
          }
          continue;
        }
        const nIdx = ch?.target?.node;
        if (typeof nIdx !== 'number') continue;
        let rec = animByNode.get(nIdx);
        if (!rec) { rec = {}; animByNode.set(nIdx, rec); }
        if (p === 'translation') { rec.tIn = samp.input; rec.t = samp.output; rec.tStep = isStep; rec.tCubic = isCubic; }
        else if (p === 'rotation') { rec.rIn = samp.input; rec.r = samp.output; rec.rStep = isStep; rec.rCubic = isCubic; }
        else if (p === 'scale') { rec.sIn = samp.input; rec.s = samp.output; rec.sStep = isStep; rec.sCubic = isCubic; }
        else if (p === 'weights') { rec.wIn = samp.input; rec.w = samp.output; rec.wCubic = isCubic; }
      }
    }

    // Parse glTF skins[] into topologically ordered OpenUSD UsdSkel Skeleton + SkelAnimation data
    const usdaSkins: USDASkinData[] = [];
    const skinOrigToTopo: Int32Array[] = [];
    const rawSkins = Array.isArray(gltf.skins) ? gltf.skins : [];
    const skinCap = Math.min(rawSkins.length, MAX_SKINS_PER_SCENE);
    const gltfSkinToUsdaSkin = new Int32Array(skinCap).fill(-1);
    const parentOfGltfNode = new Int32Array(nodes.length).fill(-1);
    for (let ni = 0; ni < nodes.length; ni++) {
      const ch = nodes[ni]?.children;
      if (Array.isArray(ch)) {
        for (const ci of ch) {
          if (typeof ci === 'number' && ci >= 0 && ci < nodes.length) {
            parentOfGltfNode[ci] = ni;
          }
        }
      }
    }
    const computeNodeLocalMat = (nIdx: number): Float32Array => {
      const nd = nodes[nIdx] || {};
      const m = new Float32Array(16);
      if (Array.isArray(nd.matrix) && nd.matrix.length === 16) {
        for (let k = 0; k < 16; k++) m[k] = finUsd(nd.matrix[k], k % 5 === 0 ? 1 : 0);
        return m;
      }
      const lt = v3(nd.translation, 0);
      const lr: [number, number, number, number] =
        Array.isArray(nd.rotation) && nd.rotation.length >= 4
          ? [
              finUsd(nd.rotation[0], 0),
              finUsd(nd.rotation[1], 0),
              finUsd(nd.rotation[2], 0),
              finUsd(nd.rotation[3], 1),
            ]
          : [0, 0, 0, 1];
      const ls = v3(nd.scale, 1);
      mat4FromRotationTranslationScale(m, lr, lt, ls);
      return m;
    };
    const isIdentityMat4 = (m: Float32Array): boolean => {
      for (let k = 0; k < 16; k++) {
        if (Math.abs(m[k]! - (k % 5 === 0 ? 1 : 0)) > 1e-6) return false;
      }
      return true;
    };
    for (let si = 0; si < skinCap; si++) {
      const sk = rawSkins[si];
      const origJointList: number[] = Array.isArray(sk?.joints)
        ? sk.joints
            .slice(0, MAX_BONES_PER_SKIN)
            .map((j: unknown) =>
              typeof j === 'number' && Number.isInteger(j) && j >= 0 && j < nodes.length
                ? j
                : -1,
            )
        : [];
      const validOrigIndices: number[] = [];
      const jointNodeToOrig = new Map<number, number>();
      for (let ji = 0; ji < origJointList.length; ji++) {
        const nIdx = origJointList[ji]!;
        if (nIdx >= 0) {
          validOrigIndices.push(ji);
          if (!jointNodeToOrig.has(nIdx)) jointNodeToOrig.set(nIdx, ji);
        }
      }
      if (validOrigIndices.length === 0) {
        continue;
      }
      // Walk up parentOfGltfNode past non-joint helper nodes to locate nearest joint ancestor
      const findNearestJointParent = (nIdx: number): {pOrig: number; interNodes: number[]} => {
        const interNodes: number[] = [];
        const seenW = new Set<number>([nIdx]);
        let cur = parentOfGltfNode[nIdx]!;
        while (cur >= 0 && cur < nodes.length && !seenW.has(cur) && interNodes.length < 128) {
          seenW.add(cur);
          const po = jointNodeToOrig.get(cur);
          if (po !== undefined) return {pOrig: po, interNodes};
          interNodes.push(cur);
          cur = parentOfGltfNode[cur]!;
        }
        return {pOrig: -1, interNodes};
      };
      // Compute parent-before-child topological ordering of skin joints while preserving original indices
      const visitedJ = new Uint8Array(origJointList.length);
      const topoOrig: number[] = [];
      const visitJoint = (origIdx: number, depth: number) => {
        if (visitedJ[origIdx] || depth > MAX_BONES_PER_SKIN) return;
        const nIdx = origJointList[origIdx]!;
        if (nIdx < 0) return;
        visitedJ[origIdx] = 1;
        const {pOrig} = findNearestJointParent(nIdx);
        if (pOrig >= 0 && !visitedJ[pOrig]) {
          visitJoint(pOrig, depth + 1);
        }
        topoOrig.push(origIdx);
      };
      for (const ji of validOrigIndices) visitJoint(ji, 0);
      const origToTopo = new Int32Array(origJointList.length).fill(-1);
      for (let ti = 0; ti < topoOrig.length; ti++) origToTopo[topoOrig[ti]!] = ti;
      const usdaSkinIdx = usdaSkins.length;
      gltfSkinToUsdaSkin[si] = usdaSkinIdx;
      skinOrigToTopo.push(origToTopo);

      // Build unique slash-delimited UsdSkel joint paths matching topological order
      const jointPaths: string[] = new Array(topoOrig.length);
      const rootAncestorWorld: Array<Float32Array | null> = new Array(topoOrig.length).fill(null);
      // Non-joint nodes folded into each joint (ancestors of root joints and
      // helpers between joints); animated ones are re-sampled per frame.
      const interNodesOf: number[][] = new Array(topoOrig.length);
      const usedSiblingsByParent = new Map<number, Set<string>>();
      for (let ti = 0; ti < topoOrig.length; ti++) {
        const origIdx = topoOrig[ti]!;
        const nIdx = origJointList[origIdx]!;
        const {pOrig, interNodes} = findNearestJointParent(nIdx);
        interNodesOf[ti] = interNodes;
        const rawPTopo = pOrig >= 0 ? origToTopo[pOrig]! : -1;
        // Guard against cycles in malformed glTF hierarchies so parent path always precedes child
        const pTopo = rawPTopo >= 0 && rawPTopo < ti ? rawPTopo : -1;
        if (interNodes.length > 0) {
          let aw = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
          for (let ii = interNodes.length - 1; ii >= 0; ii--) {
            const next = new Float32Array(16);
            mat4Multiply(next, aw, computeNodeLocalMat(interNodes[ii]!));
            aw = next;
          }
          if (!isIdentityMat4(aw)) rootAncestorWorld[ti] = aw;
        }
        let sibs = usedSiblingsByParent.get(pTopo);
        if (!sibs) {
          sibs = new Set<string>();
          usedSiblingsByParent.set(pTopo, sibs);
        }
        const baseTok = sanitizeUsdIdentifier(nodes[nIdx]?.name, `Joint_${ti}`);
        let tok = baseTok;
        let suffix = 1;
        while (sibs.has(tok)) tok = `${baseTok}_${suffix++}`;
        sibs.add(tok);
        jointPaths[ti] = pTopo >= 0 ? `${jointPaths[pTopo]}/${tok}` : tok;
      }

      const ibmAccObj =
        typeof sk.inverseBindMatrices === 'number'
          ? accessors[sk.inverseBindMatrices]
          : undefined;
      const rawIbms =
        ibmAccObj && ibmAccObj.type === 'MAT4' && ibmAccObj.componentType === 5126
          ? readVec(sk.inverseBindMatrices, 16)
          : null;
      const bindTransforms: Float32Array[] = [];
      const restTransforms: Float32Array[] = [];
      const jointRestTrs: Array<{
        t: [number, number, number];
        r: [number, number, number, number];
        s: [number, number, number];
      }> = [];
      const jointLocalRestTrs: Array<{
        t: [number, number, number];
        r: [number, number, number, number];
        s: [number, number, number];
      }> = [];
      for (let ti = 0; ti < topoOrig.length; ti++) {
        const origIdx = topoOrig[ti]!;
        const nIdx = origJointList[origIdx]!;
        const jNode = nodes[nIdx] || {};
        // Bind transform = inverse(IBM)
        const bt = new Float32Array(16);
        bt[0] = bt[5] = bt[10] = bt[15] = 1;
        if (rawIbms && rawIbms.length >= (origIdx + 1) * 16) {
          const ibm = rawIbms.subarray(origIdx * 16, (origIdx + 1) * 16);
          if (!mat4Invert(bt, ibm)) {
            bt.fill(0);
            bt[0] = bt[5] = bt[10] = bt[15] = 1;
          }
        }
        bindTransforms.push(bt);

        // Local rest transform from node TRS/matrix; fold non-joint ancestor world transform for root joints
        let jt: [number, number, number] = [0, 0, 0];
        let jr: [number, number, number, number] = [0, 0, 0, 1];
        let js: [number, number, number] = [1, 1, 1];
        if (Array.isArray(jNode.matrix) && jNode.matrix.length === 16) {
          const dec = decomposeMat4ToTRS(jNode.matrix, 0);
          jt = dec.t;
          jr = dec.r;
          js = dec.s;
        } else {
          jt = v3(jNode.translation, 0);
          if (Array.isArray(jNode.rotation) && jNode.rotation.length >= 4) {
            jr = [
              finUsd(jNode.rotation[0], 0),
              finUsd(jNode.rotation[1], 0),
              finUsd(jNode.rotation[2], 0),
              finUsd(jNode.rotation[3], 1),
            ];
          }
          js = v3(jNode.scale, 1);
        }
        jointLocalRestTrs.push({t: jt, r: jr, s: js});
        const rtLocal = new Float32Array(16);
        mat4FromRotationTranslationScale(rtLocal, jr, jt, js);
        const aw = rootAncestorWorld[ti];
        let rt = rtLocal;
        if (aw) {
          rt = new Float32Array(16);
          mat4Multiply(rt, aw, rtLocal);
          const decW = decomposeMat4ToTRS(rt, 0);
          jt = decW.t;
          jr = decW.r;
          js = decW.s;
        }
        jointRestTrs.push({t: jt, r: jr, s: js});
        restTransforms.push(rt);
      }

      // Collect joint TRS animation channels onto a merged timeline for UsdSkel SkelAnimation
      const skelTimeSet = new Set<number>();
      let hasJointAnim = false;
      const jointTracks = topoOrig.map((origIdx) => {
        const nIdx = origJointList[origIdx]!;
        const a = animByNode.get(nIdx);
        if (!a) return null;
        const tTimes = readVec(a.tIn, 1);
        const rTimes = readVec(a.rIn, 1);
        const sTimes = readVec(a.sIn, 1);
        const tBuf = readVec(a.t, 3);
        const rBuf = readVec(a.r, 4);
        const sBuf = readVec(a.s, 3);
        if (tTimes) { for (let k = 0; k < tTimes.length; k++) skelTimeSet.add(tTimes[k]!); hasJointAnim = true; }
        if (rTimes) { for (let k = 0; k < rTimes.length; k++) skelTimeSet.add(rTimes[k]!); hasJointAnim = true; }
        if (sTimes) { for (let k = 0; k < sTimes.length; k++) skelTimeSet.add(sTimes[k]!); hasJointAnim = true; }
        return {a, tTimes, rTimes, sTimes, tBuf, rBuf, sBuf};
      });
      // glTF skinning follows animated non-joint ancestors (e.g. a moving
      // character Group); the USD Skeleton sits at /Root, so sample their
      // transforms into the joint animation instead of folding the rest pose.
      const animatedInter = interNodesOf.map((list) =>
        (list ?? []).some((n) => {
          const a = animByNode.get(n);
          return Boolean(a && (a.tIn !== undefined || a.rIn !== undefined || a.sIn !== undefined));
        }),
      );
      for (let ti = 0; ti < topoOrig.length; ti++) {
        if (!animatedInter[ti]) continue;
        for (const n of interNodesOf[ti]!) {
          const a = animByNode.get(n);
          if (!a) continue;
          for (const inAcc of [a.tIn, a.rIn, a.sIn]) {
            const tt = readVec(inAcc, 1);
            if (tt) {
              for (let k = 0; k < tt.length; k++) skelTimeSet.add(tt[k]!);
              hasJointAnim = true;
            }
          }
        }
      }
      const interLocalAt = (n: number, tm: number): Float32Array => {
        const a = animByNode.get(n);
        if (!a) return computeNodeLocalMat(n);
        const rest = decomposeMat4ToTRS(computeNodeLocalMat(n), 0);
        const et = evalVecTrack(readVec(a.tIn, 1), readVec(a.t, 3), 3, tm, rest.t, false, Boolean(a.tStep), Boolean(a.tCubic)) as [number, number, number];
        const er = evalVecTrack(readVec(a.rIn, 1), readVec(a.r, 4), 4, tm, rest.r, true, Boolean(a.rStep), Boolean(a.rCubic)) as [number, number, number, number];
        const es = evalVecTrack(readVec(a.sIn, 1), readVec(a.s, 3), 3, tm, rest.s, false, Boolean(a.sStep), Boolean(a.sCubic)) as [number, number, number];
        const m = new Float32Array(16);
        mat4FromRotationTranslationScale(m, er, et, es);
        return m;
      };
      const interWorldAt = (ti: number, tm: number): Float32Array => {
        let aw = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        const list = interNodesOf[ti]!;
        for (let ii = list.length - 1; ii >= 0; ii--) {
          const next = new Float32Array(16);
          mat4Multiply(next, aw, interLocalAt(list[ii]!, tm));
          aw = next;
        }
        return aw;
      };
      let skelAnim: USDASkinAnim | undefined;
      if (hasJointAnim && skelTimeSet.size > 0) {
        const skTimes = Array.from(skelTimeSet).sort((a, b) => a - b);
        const translations: Array<Array<[number, number, number]>> = [];
        const rotations: Array<Array<[number, number, number, number]>> = [];
        const scales: Array<Array<[number, number, number]>> = [];
        const tmpLocal = new Float32Array(16);
        const tmpWorld = new Float32Array(16);
        for (let k = 0; k < skTimes.length; k++) {
          const tm = skTimes[k]!;
          const frameT: Array<[number, number, number]> = [];
          const frameR: Array<[number, number, number, number]> = [];
          const frameS: Array<[number, number, number]> = [];
          for (let ti = 0; ti < topoOrig.length; ti++) {
            const rest = jointRestTrs[ti]!;
            const localRest = jointLocalRestTrs[ti]!;
            const jt = jointTracks[ti];
            const aw = animatedInter[ti] ? interWorldAt(ti, tm) : rootAncestorWorld[ti];
            if (jt || animatedInter[ti]) {
              if (!jt) {
                mat4FromRotationTranslationScale(tmpLocal, localRest.r, localRest.t, localRest.s);
                mat4Multiply(tmpWorld, aw!, tmpLocal);
                const decA = decomposeMat4ToTRS(tmpWorld, 0);
                frameT.push(decA.t);
                frameR.push(decA.r);
                frameS.push(decA.s);
                continue;
              }
              const et = evalVecTrack(jt.tTimes, jt.tBuf, 3, tm, localRest.t, false, Boolean(jt.a.tStep), Boolean(jt.a.tCubic)) as [number, number, number];
              const er = evalVecTrack(jt.rTimes, jt.rBuf, 4, tm, localRest.r, true, Boolean(jt.a.rStep), Boolean(jt.a.rCubic)) as [number, number, number, number];
              const es = evalVecTrack(jt.sTimes, jt.sBuf, 3, tm, localRest.s, false, Boolean(jt.a.sStep), Boolean(jt.a.sCubic)) as [number, number, number];
              if (aw) {
                mat4FromRotationTranslationScale(tmpLocal, er, et, es);
                mat4Multiply(tmpWorld, aw, tmpLocal);
                const decW = decomposeMat4ToTRS(tmpWorld, 0);
                frameT.push(decW.t);
                frameR.push(decW.r);
                frameS.push(decW.s);
              } else {
                frameT.push(et);
                frameR.push(er);
                frameS.push(es);
              }
            } else {
              frameT.push(rest.t);
              frameR.push(rest.r);
              frameS.push(rest.s);
            }
          }
          translations.push(frameT);
          rotations.push(frameR);
          scales.push(frameS);
        }
        skelAnim = {times: skTimes, translations, rotations, scales};
      }
      usdaSkins.push({
        name: sanitizeUsdIdentifier(sk.name, `Skin_${si}`),
        joints: jointPaths,
        bindTransforms,
        restTransforms,
        ...(skelAnim ? {anim: skelAnim} : {}),
      });
    }
  return {
    skins: usdaSkins,
    node(
      nIdx: number,
      translation: [number, number, number],
      rotation: [number, number, number, number],
      scale: [number, number, number],
    ): USDAMeshTimeSamples | undefined {
        let timeSamples: USDAMeshTimeSamples | undefined;
        const anim = animByNode.get(nIdx);
        if (anim) {
          const tTimes = readVec(anim.tIn, 1);
          const rTimes = readVec(anim.rIn, 1);
          // When native visibility pointer + STEP scale-0 fallback coexist (e.g. from external GLB),
          // ignore the STEP scale fallback in USDZ so linear xformOp:scale doesn't shrink before hide.
          const ignoreStepScaleFallback = Boolean(anim.visIn !== undefined && anim.sStep);
          const sTimes = ignoreStepScaleFallback ? null : readVec(anim.sIn, 1);
          const tBuf = readVec(anim.t, 3);
          const rBuf = readVec(anim.r, 4);
          const sBuf = ignoreStepScaleFallback ? null : readVec(anim.s, 3);
          const trsTimeSet = new Set<number>();
          if (tTimes) for (let k = 0; k < tTimes.length; k++) trsTimeSet.add(tTimes[k]!);
          if (rTimes) for (let k = 0; k < rTimes.length; k++) trsTimeSet.add(rTimes[k]!);
          if (sTimes) for (let k = 0; k < sTimes.length; k++) trsTimeSet.add(sTimes[k]!);
          const trsTimes = Array.from(trsTimeSet).sort((a, b) => a - b);
          const translations: Array<[number, number, number]> = [];
          const rotations: Array<[number, number, number, number]> = [];
          const scales: Array<[number, number, number]> = [];
          for (let k = 0; k < trsTimes.length; k++) {
            const tm = trsTimes[k]!;
            translations.push(
              evalVecTrack(tTimes, tBuf, 3, tm, translation, false, Boolean(anim.tStep), Boolean(anim.tCubic)) as [
                number,
                number,
                number,
              ],
            );
            rotations.push(
              evalVecTrack(rTimes, rBuf, 4, tm, rotation, true, Boolean(anim.rStep), Boolean(anim.rCubic)) as [
                number,
                number,
                number,
                number,
              ],
            );
            scales.push(
              evalVecTrack(sTimes, sBuf, 3, tm, scale, false, Boolean(anim.sStep), Boolean(anim.sCubic)) as [
                number,
                number,
                number,
              ],
            );
          }
          let visTimes: number[] | undefined;
          let visibilities: boolean[] | undefined;
          if (anim.visIn !== undefined && anim.vis !== undefined) {
            const vt = readVec(anim.visIn, 1);
            const vv = readVec(anim.vis, 1);
            const vMul = anim.visCubic ? 3 : 1;
            if (vt && vv && vt.length > 0 && vv.length >= vt.length * vMul) {
              visTimes = Array.from(vt);
              visibilities = Array.from({length: vt.length}, (_, k) =>
                vv[anim.visCubic ? k * 3 + 1 : k]! >= 0.5,
              );
            }
          }
          let weightTimes: number[] | undefined;
          let weights: number[][] | undefined;
          if (anim.wIn !== undefined && anim.w !== undefined) {
            const wt = readVec(anim.wIn, 1);
            const wv = readVec(anim.w, 1);
            const wMul = anim.wCubic ? 3 : 1;
            if (wt && wv && wt.length > 0) {
              const nc = Math.floor(wv.length / (wt.length * wMul));
              if (nc > 0) {
                weightTimes = Array.from(wt);
                weights = Array.from({length: wt.length}, (_, k) =>
                  Array.from({length: nc}, (_, j) =>
                    finUsd(wv[(anim.wCubic ? k * 3 + 1 : k) * nc + j], 0),
                  ),
                );
              }
            }
          }
          if (trsTimes.length > 0 || visTimes || weightTimes) {
            timeSamples = {
              times: trsTimes,
              ...(trsTimes.length > 0 ? {translations, rotations, scales} : {}),
              ...(visTimes ? {visTimes, visibilities} : {}),
              ...(weightTimes ? {weightTimes, weights} : {}),
            };
          }
        }
      return timeSamples;
    },
    // tslint:disable-next-line:no-any glTF node JSON.
    skin(node: any, primMeshes: USDAMeshData[]): void {
        const mappedSkinIdx =
          typeof node.skin === 'number' &&
          Number.isInteger(node.skin) &&
          node.skin >= 0 &&
          node.skin < gltfSkinToUsdaSkin.length
            ? gltfSkinToUsdaSkin[node.skin]!
            : -1;
        if (mappedSkinIdx >= 0 && mappedSkinIdx < usdaSkins.length) {
          const remap = skinOrigToTopo[mappedSkinIdx];
          for (const pm of primMeshes) {
            if (pm.jointIndices && pm.jointWeights) {
              pm.skinIndex = mappedSkinIdx;
              if (remap && remap.length > 0) {
                const remappedJ = new Uint16Array(pm.jointIndices.length);
                const remappedW = new Float32Array(pm.jointWeights.length);
                const vCnt = Math.floor(pm.jointIndices.length / 4);
                for (let vi = 0; vi < vCnt; vi++) {
                  const base = vi * 4;
                  let sum = 0;
                  for (let k = 0; k < 4; k++) {
                    const orig = pm.jointIndices[base + k]!;
                    const mapped = orig < remap.length ? remap[orig]! : -1;
                    if (mapped >= 0) {
                      remappedJ[base + k] = mapped;
                      remappedW[base + k] = pm.jointWeights[base + k]!;
                      sum += remappedW[base + k]!;
                    } else {
                      remappedJ[base + k] = 0;
                      remappedW[base + k] = 0;
                    }
                  }
                  if (sum > 1e-8) {
                    const inv = 1 / sum;
                    for (let k = 0; k < 4; k++) remappedW[base + k] *= inv;
                  } else {
                    remappedJ[base] = 0;
                    remappedW[base] = 1;
                  }
                }
                pm.jointIndices = remappedJ;
                pm.jointWeights = remappedW;
              }
            }
          }
        }
    },
  };
}

/** Creates the per-document UsdSkel / BlendShape / `timeSamples` USDA emitter. */
function createEmitter(): UsdzAnimEmitter {
    let hasAnyMorphTargets = false;
    let allSkins: USDASkinData[] = [];
    const skinBlendAnimByIdx = new Map<
      number,
      {
        shapeNames: string[];
        weightTimes?: number[];
        weights?: number[][];
        staticWeights?: number[];
      }
    >();
  let skinPrimNames: string[] = [];
  const usedSkinNames = new Set<string>(['MorphSkeleton', 'Materials', 'Meshes', 'Lights', '_Prototypes']);
  // UsdSkelBindingAPI `skel:animationSource` only binds to Skeleton prims at
  // or beneath where it is authored, so each animated unskinned morph mesh
  // gets its own Skeleton carrying `skel:animationSource` + its SkelAnimation
  // (spliced into the header at MORPH_SKEL_PLACEHOLDER once meshes are emitted).
  const MORPH_SKEL_PLACEHOLDER = '\u0000TL_MORPH_SKELETONS\u0000';
    const formatMat4Usd = (m: Float32Array): string => {
      const r = (i: number) =>
        `(${formatNum(m[i]!)}, ${formatNum(m[i + 1]!)}, ${formatNum(m[i + 2]!)}, ${formatNum(m[i + 3]!)})`;
      return `( ${r(0)}, ${r(4)}, ${r(8)}, ${r(12)} )`;
    };
    // UsdSkelBindingAPI `skel:animationSource` only binds to Skeleton prims at
    // or beneath where it is authored, so each animated unskinned morph mesh
    // gets its own Skeleton carrying `skel:animationSource` + its SkelAnimation
    // (spliced into the header at MORPH_SKEL_PLACEHOLDER once meshes are emitted).
    const morphSkelDefs: string[] = [];
    const morphSkelNameByMesh = new Map<unknown, string>();
    const identSkel = `uniform token[] joints = ["root"]
uniform matrix4d[] bindTransforms = [ ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) ) ]
uniform matrix4d[] restTransforms = [ ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) ) ]
`;
    // Shared identity skeleton for unanimated, zero-weight morph meshes; only
    // emitted (at MORPH_SKEL_PLACEHOLDER) if some mesh actually binds it.
    let sharedMorphSkelUsed = false;
    const formatSkinAnimChannels = (sk: USDASkinData): string => {
      if (!sk.anim || sk.anim.times.length === 0) return '';
      const jointsList = sk.joints.map((j) => `"${j}"`).join(', ');
      const tSamples = sk.anim.times
        .map(
          (t, k) =>
            `${formatNum(t)}: [${sk.anim!.translations[k]!.map((v) => `(${formatNum(v[0])}, ${formatNum(v[1])}, ${formatNum(v[2])})`).join(', ')}]`,
        )
        .join(', ');
      // OpenUSD quatf is (w, x, y, z) whereas glTF quaternion is (x, y, z, w)
      const rSamples = sk.anim.times
        .map(
          (t, k) =>
            `${formatNum(t)}: [${sk.anim!.rotations[k]!.map((q) => `(${formatNum(q[3])}, ${formatNum(q[0])}, ${formatNum(q[1])}, ${formatNum(q[2])})`).join(', ')}]`,
        )
        .join(', ');
      const sSamples = sk.anim.times
        .map(
          (t, k) =>
            `${formatNum(t)}: [${sk.anim!.scales[k]!.map((v) => `(${formatNum(v[0])}, ${formatNum(v[1])}, ${formatNum(v[2])})`).join(', ')}]`,
        )
        .join(', ');
      return `uniform token[] joints = [${jointsList}]\nfloat3[] translations.timeSamples = { ${tSamples} }\nquatf[] rotations.timeSamples = { ${rSamples} }\nhalf3[] scales.timeSamples = { ${sSamples} }\n`;
    };
  return {
    scan(m: USDAMeshData, bumpTime: (arr?: number[]) => void): void {
        if (m.morphTargets && m.morphTargets.length > 0) {
          hasAnyMorphTargets = true;
          if (m.skinIndex !== undefined && !skinBlendAnimByIdx.has(m.skinIndex)) {
            const shapeNames = m.morphTargets.map((mt, idx) =>
              sanitizeUsdIdentifier(mt.name, `Morph_${idx}`),
            );
            const hasAnimW = Boolean(
              m.timeSamples?.weightTimes &&
                m.timeSamples.weights &&
                m.timeSamples.weightTimes.length > 0,
            );
            const hasStaticW = Boolean(
              !hasAnimW && m.morphWeights && m.morphWeights.some((w) => Math.abs(w) > 1e-6),
            );
            if (hasAnimW || hasStaticW) {
              skinBlendAnimByIdx.set(m.skinIndex, {
                shapeNames,
                ...(hasAnimW
                  ? {weightTimes: m.timeSamples!.weightTimes, weights: m.timeSamples!.weights}
                  : {staticWeights: m.morphWeights}),
              });
            }
          }
        }
        if (m.skins && m.skins.length > 0 && allSkins.length === 0) {
          allSkins = m.skins;
          for (const sk of allSkins) bumpTime(sk.anim?.times);
        }
    },
    skeletons(): string {
      // '' (plain `Xform` root, no placeholder) when nothing binds UsdSkel.
      if (!hasAnyMorphTargets && !allSkins.length) return '';
      skinPrimNames = allSkins.map((sk, idx) => {
        const base = sanitizeUsdIdentifier(sk.name, `Skin_${idx}`);
        let nm = base;
        let s = 1;
        while (usedSkinNames.has(nm)) nm = `${base}_${s++}`;
        usedSkinNames.add(nm);
        return nm;
      });
      let defs = '';
      for (let si = 0; si < allSkins.length; si++) {
        const sk = allSkins[si]!;
        const skName = skinPrimNames[si]!;
        const jointsList = sk.joints.map((j) => `"${j}"`).join(', ');
        const bindList = sk.bindTransforms.map(formatMat4Usd).join(', ');
        const restList = sk.restTransforms.map(formatMat4Usd).join(', ');
        let skAnimDef = '';
        let skAnimRel = '';
        let animChannels = formatSkinAnimChannels(sk);
        const blendAnim = skinBlendAnimByIdx.get(si);
        if (blendAnim) {
          animChannels += `uniform token[] blendShapes = [${blendAnim.shapeNames.map((s) => `"${s}"`).join(', ')}]\n`;
          if (blendAnim.weightTimes && blendAnim.weights) {
            const wPairs = blendAnim.weightTimes
              .map(
                (t, k) =>
                  `${formatNum(t)}: [${(blendAnim.weights![k] || []).map((v) => formatNum(v)).join(', ')}]`,
              )
              .join(', ');
            animChannels += `float[] blendShapeWeights.timeSamples = { ${wPairs} }\n`;
          } else if (blendAnim.staticWeights) {
            animChannels += `float[] blendShapeWeights = [${blendAnim.staticWeights.map((v) => formatNum(v)).join(', ')}]\n`;
          }
        }
        if (animChannels) {
          const animName = `${skName}_Anim`;
          skAnimRel = `rel skel:animationSource = <${animName}>\n`;
          skAnimDef = `def SkelAnimation "${animName}"\n{\n${animChannels}}\n`;
        }
        defs += `def Skeleton "${skName}" (\nprepend apiSchemas = ["SkelBindingAPI"]\n)\n{\nuniform token[] joints = [${jointsList}]\nuniform matrix4d[] bindTransforms = [${bindList}]\nuniform matrix4d[] restTransforms = [${restList}]\n${skAnimRel}${skAnimDef}}\n`;
      }
      return defs + MORPH_SKEL_PLACEHOLDER;
    },
    meshBody(mesh: USDAMeshData): string {
      let body = '';
      const hasSkin =
        typeof mesh.skinIndex === 'number' &&
        mesh.skinIndex >= 0 &&
        mesh.skinIndex < skinPrimNames.length &&
        Boolean(mesh.jointIndices && mesh.jointWeights);
      if (hasSkin) {
        const skName = skinPrimNames[mesh.skinIndex!]!;
        body += `rel skel:skeleton = </Root/${skName}>\n`;
        body += `matrix4d primvars:skel:geomBindTransform = ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) )\n`;
        body += `int[] primvars:skel:jointIndices = [${formatIndicesArray(mesh.jointIndices!)}] (\nelementSize = 4\ninterpolation = "vertex"\n)\n`;
        body += `float[] primvars:skel:jointWeights = [${formatFloatsArray(mesh.jointWeights!)}] (\nelementSize = 4\ninterpolation = "vertex"\n)\n`;
      }
      if (mesh.morphTargets && mesh.morphTargets.length > 0) {
        const shapeNames = mesh.morphTargets.map((mt, idx) =>
          sanitizeUsdIdentifier(mt.name, `Morph_${idx}`),
        );
        const hasAnimWeights = Boolean(
          mesh.timeSamples?.weightTimes &&
            mesh.timeSamples.weights &&
            mesh.timeSamples.weightTimes.length > 0,
        );
        const hasStaticWeights = Boolean(
          !hasAnimWeights &&
            mesh.morphWeights &&
            mesh.morphWeights.some((w) => Math.abs(w) > 1e-6),
        );
        const shapeTokens = shapeNames.map((s) => `"${s}"`).join(', ');
        if (!hasSkin) {
          let skelName = 'MorphSkeleton';
          if (hasAnimWeights || hasStaticWeights) {
            skelName = morphSkelNameByMesh.get(mesh) ?? '';
            if (!skelName) {
              const base = `${sanitizeUsdIdentifier(mesh.name, 'Mesh')}_MorphSkel`;
              skelName = base;
              for (let n = 1; usedSkinNames.has(skelName); n++) skelName = `${base}_${n}`;
              usedSkinNames.add(skelName);
              morphSkelNameByMesh.set(mesh, skelName);
              const ts = mesh.timeSamples;
              const weightsLine = hasAnimWeights
                ? `float[] blendShapeWeights.timeSamples = { ${ts!.weightTimes!.map((t, k) => `${formatNum(t)}: [${(ts!.weights![k] || []).map(formatNum).join(', ')}]`).join(', ')} }`
                : `float[] blendShapeWeights = [${mesh.morphWeights!.map(formatNum).join(', ')}]`;
              morphSkelDefs.push(
                `def Skeleton "${skelName}" (\nprepend apiSchemas = ["SkelBindingAPI"]\n)\n{\n${identSkel}rel skel:animationSource = <MorphAnim>\ndef SkelAnimation "MorphAnim"\n{\nuniform token[] blendShapes = [${shapeTokens}]\n${weightsLine}\n}\n}\n`,
              );
            }
          }
          if (skelName === 'MorphSkeleton') sharedMorphSkelUsed = true;
          body += `rel skel:skeleton = </Root/${skelName}>\n`;
        }
        body += `uniform token[] skel:blendShapes = [${shapeTokens}]\n`;
        body += `rel skel:blendShapeTargets = [${shapeNames.map((s) => `<${s}>`).join(', ')}]\n`;
        for (let ti = 0; ti < mesh.morphTargets.length; ti++) {
          const mt = mesh.morphTargets[ti]!;
          body += `def BlendShape "${shapeNames[ti]}"\n{\nuniform vector3f[] offsets = [${formatPointsArray(mt.offsets)}]\n`;
          if (mt.normalOffsets && mt.normalOffsets.length === mt.offsets.length) {
            body += `uniform vector3f[] normalOffsets = [${formatPointsArray(mt.normalOffsets)}]\n`;
          }
          body += `}\n`;
        }
      }
      return body;
    },
    finish: (head: string): string =>
      head.replace(
        MORPH_SKEL_PLACEHOLDER,
        () =>
          (sharedMorphSkelUsed ? `def Skeleton "MorphSkeleton"\n{\n${identSkel}}\n` : '') +
          morphSkelDefs.join(''),
      ),
  };
}

/** Shared animated / skinned USD writer extension (idempotent). */
export const usdzAnimExt: UsdzAnimExt = {
  // Terser inlines these single-use functions here, so property order is
  // bundle layout: emitter first sits next to the static USDA writer (end of
  // `three-convert.ts`) for slightly better gzip locality (not load-bearing).
  emitter: createEmitter,
  prim: extractPrimAnim,
  materials: extractMaterialAnims,
  scene: createSceneAnim,
};

/**
 * Installs the animated / skinned USD writer on the shared registry so
 * `glbToUSDZ` / `sceneToUSDZ` / `generateUSDA*` emit UsdSkel, BlendShapes and
 * `timeSamples`. Idempotent; safe to call from multiple bundles.
 */
export function installUsdzAnimExt(): void {
  const reg = getSharedRegistry();
  if (!reg.usdzAnimExt) reg.usdzAnimExt = usdzAnimExt;
}
