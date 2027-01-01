/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Zero-dependency hydrator that reconstructs validated `GLBData`
 * (or binary `.glb`) into standard upstream Three.js objects (`Group`, `Mesh`,
 * `InstancedMesh`, `Line`, `Points`, `BufferGeometry`, `MeshStandardMaterial`,
 * `MeshPhysicalMaterial`, `Light`, `PerspectiveCamera`, `AnimationClip`),
 * preserving semantic identities, `userData.xr`, `KHR_interactivity`, and
 * deterministic GPU resource disposal.
 */

import {denormalizeAccessorValue} from './accessor';
import {
  extractKhrLights,
  type GLBData,
  toGLBData,
} from './glb-utils';
import {
  applyLightMapMoodToMaterials,
  getLightMapMoodRecord,
  type LightMapMoodBinding,
  lightmapMoodEntries,
  materialHasTexCoord1,
  parseLightMapRole,
  resolveLightmapIntensity,
  resolveLightmapTexCoord,
  setElectricLightMapIntensity,
  setLightMapMoodRecord,
} from './lightmap-shadows';
import {getSharedRegistry} from './plugin';
import {
  createThreeInteractivityRuntime,
  type ThreeInteractivityRuntime,
} from './three-interactivity';

export interface HydrateOptions {
  /** Automatically call `interactivity.start()` after hydration (default `true`). */
  readonly autoStartInteractivity?: boolean;
  /** Maximum anisotropic texture filtering cap (1..16, default 8). */
  readonly maxAnisotropy?: number;
  /** Hydrate `extras.xr.material.deferred` textures when `proceduralMaterialHost` is registered (default `true`). */
  readonly hydrateDeferredProcedural?: boolean;
  /** Run deferred procedural texture synthesis synchronously (default `false`). */
  readonly syncProcedural?: boolean;
  /** Time budget (ms) per async deferred procedural hydration micro-batch (default `12`). */
  readonly maxProceduralBatchMs?: number;
  /** Invoked after each async deferred procedural hydration micro-batch. */
  readonly onProceduralBatch?: () => void;
  /** Optional custom texture decoder for embedded image bytes / data URIs. */
  readonly decodeTexture?: (
    source: {readonly uri?: string; readonly bytes?: Uint8Array; readonly mimeType?: string},
    // tslint:disable-next-line:no-any
    THREE: any,
    // tslint:disable-next-line:no-any
  ) => any;
}

export interface HydratedSceneStats {
  readonly nodeCount: number;
  readonly meshCount: number;
  readonly geometryCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly lightCount: number;
  readonly animationCount: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly hasInteractivity: boolean;
}

export interface HydratedThreeScene {
  /** Root `THREE.Group` ready to add to any `THREE.Scene` or R3F `<primitive>`. */
  // tslint:disable-next-line:no-any
  readonly scene: any;
  /** Indexed 1:1 with `glbData.gltf.nodes`. */
  // tslint:disable-next-line:no-any
  readonly nodes: readonly any[];
  /** Lookup map of named nodes (`obj.name` -> `THREE.Object3D`). */
  // tslint:disable-next-line:no-any
  readonly nodesByName: ReadonlyMap<string, any>;
  /** Indexed 1:1 with `glbData.gltf.materials`. */
  // tslint:disable-next-line:no-any
  readonly materials: readonly any[];
  /** Reconstructed `KHR_lights_punctual` lights (already attached to `scene`). */
  // tslint:disable-next-line:no-any
  readonly lights: readonly any[];
  /** Reconstructed cameras from `gltf.cameras` / nodes. */
  // tslint:disable-next-line:no-any
  readonly cameras: readonly any[];
  /** Reconstructed `THREE.AnimationClip` instances. */
  // tslint:disable-next-line:no-any
  readonly animations: readonly any[];
  /** Reconstructed `THREE.Fog` / `THREE.FogExp2` from `extras.xr.fog`, if present. */
  // tslint:disable-next-line:no-any
  readonly fog: any | null;
  /** Active `KHR_interactivity` runtime bound to this scene, if present. */
  readonly interactivity: ThreeInteractivityRuntime | null;
  /** Resolves with the number of deferred procedural materials hydrated, when triggered. */
  readonly proceduralReady?: Promise<number>;
  /** Underlying validated `GLBData` (for `SceneEditor` / `prepareSceneEdit` / GLB export). */
  readonly glbData: GLBData;
  /** Summary statistics for observability and telemetry. */
  readonly stats: HydratedSceneStats;
  /** Swaps `MOZ_lightmap` textures to `extras.xr.lightMapMoods[mood]` (or restores base when `null`/unlisted). */
  applyLightMapMood(mood: string | null): boolean;
  /** Disposes every geometry, material, texture, instanced mesh, and VM created here. */
  dispose(): void;
}

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

function readTypedAccessor(
  // tslint:disable-next-line:no-any
  gltf: any,
  bin: ArrayBuffer,
  accessorIndex: number,
): {array: ArrayBufferView & {length: number}; itemSize: number; normalized: boolean; componentType: number} | null {
  const acc = gltf?.accessors?.[accessorIndex];
  if (!acc || typeof acc.count !== 'number' || acc.count < 0) return null;
  const itemSize = TYPE_COMPONENTS[acc.type] ?? 0;
  if (itemSize === 0) return null;
  const bv = gltf?.bufferViews?.[acc.bufferView];
  if (!bv) return null;

  const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const totalComponents = acc.count * itemSize;

  let bpe = 4;
  // tslint:disable-next-line:no-any
  let Ctor: any = Float32Array;
  switch (acc.componentType) {
    case 5120:
      bpe = 1;
      Ctor = Int8Array;
      break;
    case 5121:
      bpe = 1;
      Ctor = Uint8Array;
      break;
    case 5122:
      bpe = 2;
      Ctor = Int16Array;
      break;
    case 5123:
      bpe = 2;
      Ctor = Uint16Array;
      break;
    case 5125:
      bpe = 4;
      Ctor = Uint32Array;
      break;
    case 5126:
      bpe = 4;
      Ctor = Float32Array;
      break;
    default:
      return null;
  }

  const elemBytes = itemSize * bpe;
  const byteStride = bv.byteStride || 0;
  if (byteStride > 0 && byteStride < elemBytes) {
    return null;
  }
  const byteLength =
    acc.count === 0
      ? 0
      : byteStride > 0
        ? (acc.count - 1) * byteStride + elemBytes
        : totalComponents * bpe;
  const bvEnd =
    typeof bv.byteLength === 'number'
      ? Math.min(bin.byteLength, (bv.byteOffset || 0) + bv.byteLength)
      : bin.byteLength;
  if (byteOffset < 0 || byteOffset + byteLength > bvEnd) {
    return null;
  }

  // Copy into a tightly-packed typed array when interleaved or unaligned;
  // otherwise create a zero-copy view directly over `bin`.
  let array: ArrayBufferView & {length: number};
  if (byteStride > 0 && byteStride !== itemSize * bpe) {
    const out = new Ctor(totalComponents);
    const dv = new DataView(bin);
    for (let i = 0; i < acc.count; i++) {
      const elemBase = byteOffset + i * byteStride;
      for (let c = 0; c < itemSize; c++) {
        const off = elemBase + c * bpe;
        switch (acc.componentType) {
          case 5120:
            out[i * itemSize + c] = dv.getInt8(off);
            break;
          case 5121:
            out[i * itemSize + c] = dv.getUint8(off);
            break;
          case 5122:
            out[i * itemSize + c] = dv.getInt16(off, true);
            break;
          case 5123:
            out[i * itemSize + c] = dv.getUint16(off, true);
            break;
          case 5125:
            out[i * itemSize + c] = dv.getUint32(off, true);
            break;
          default:
            out[i * itemSize + c] = dv.getFloat32(off, true);
            break;
        }
      }
    }
    array = out;
  } else if (byteOffset % bpe === 0) {
    array = new Ctor(bin, byteOffset, totalComponents);
  } else {
    array = new Ctor(bin.slice(byteOffset, byteOffset + byteLength));
  }

  return {array, itemSize, normalized: Boolean(acc.normalized), componentType: Number(acc.componentType)};
}

function typedAccToF32(acc: {
  array: ArrayBufferView & {length: number};
  normalized: boolean;
  componentType: number;
}): Float32Array {
  if (acc.array instanceof Float32Array) return acc.array;
  const src = acc.array as unknown as ArrayLike<number>;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    out[i] = denormalizeAccessorValue(src[i], acc.componentType, acc.normalized);
  }
  return out;
}

function applySampler(
  // tslint:disable-next-line:no-any
  gltf: any,
  // tslint:disable-next-line:no-any
  texDef: any,
  // tslint:disable-next-line:no-any
  texture: any,
  // tslint:disable-next-line:no-any
  THREE: any,
  maxAniso?: number,
): void {
  const s =
    typeof texDef?.sampler === 'number' ? gltf?.samplers?.[texDef.sampler] : null;
  if (s && THREE.RepeatWrapping !== undefined) {
    const w = (v?: number) =>
      v === 33071
        ? THREE.ClampToEdgeWrapping
        : v === 33648
          ? THREE.MirroredRepeatWrapping
          : THREE.RepeatWrapping;
    texture.wrapS = w(s.wrapS);
    texture.wrapT = w(s.wrapT);
  }
  const mn = s?.minFilter ?? 9987;
  const tm = texture.minFilter ?? 1008;
  if (
    !texture.isRenderTargetTexture &&
    !texture.isCubeTexture &&
    !texture.isData3DTexture &&
    !texture.isDataArrayTexture &&
    (texture.generateMipmaps !== false || texture.mipmaps?.length > 1) &&
    (s?.magFilter ?? 9729) === 9729 &&
    (mn === 9987 || mn === 9985 || mn === 9986) &&
    (tm === 1008 || tm === 1007 || tm === 1005)
  ) {
    texture.anisotropy =
      maxAniso! > 0 && Number.isFinite(maxAniso)
        ? Math.round(Math.max(1, Math.min(16, maxAniso!)))
        : 8;
  }
}

function createTextureFromGltfImage(
  // tslint:disable-next-line:no-any
  gltf: any,
  bin: ArrayBuffer,
  textureIndex: number,
  // tslint:disable-next-line:no-any
  THREE: any,
  options?: HydrateOptions,
  rawImages?: GLBData['rawImages'],
  // tslint:disable-next-line:no-any
): any {
  const texDef = gltf?.textures?.[textureIndex];
  const webpSrc = texDef?.extensions?.EXT_texture_webp?.source;
  const srcIdx =
    typeof webpSrc === 'number' &&
    Number.isInteger(webpSrc) &&
    gltf?.images?.[webpSrc]
      ? webpSrc
      : texDef?.source;
  if (typeof srcIdx !== 'number') return null;
  const imgDef = gltf?.images?.[srcIdx];
  if (!imgDef) return null;

  // Raw RGBA8 from a structured sandbox payload: upload synchronously.
  const raw = rawImages?.[srcIdx];
  if (raw && typeof THREE.DataTexture === 'function') {
    const texture = new THREE.DataTexture(
      raw.data,
      raw.width,
      raw.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.flipY = false;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
  }

  let uri: string | undefined;
  let bytes: Uint8Array | undefined;
  const mimeType: string = imgDef.mimeType || 'image/png';

  if (typeof imgDef.uri === 'string' && imgDef.uri.startsWith('data:image/')) {
    uri = imgDef.uri;
  } else if (typeof imgDef.bufferView === 'number') {
    const bv = gltf?.bufferViews?.[imgDef.bufferView];
    if (bv) {
      const off = bv.byteOffset || 0;
      const len = bv.byteLength || 0;
      if (off >= 0 && off + len <= bin.byteLength) {
        bytes = new Uint8Array(bin, off, len);
      }
    }
  } else {
    // Reject non-data external image URIs to preserve sandbox network isolation.
    return null;
  }

  if (options?.decodeTexture) {
    return options.decodeTexture({uri, bytes, mimeType}, THREE);
  }

  // Browser path: decode via Image or Blob URL into standard `THREE.Texture`.
  const texture = new THREE.Texture();
  texture.flipY = false;
  if (typeof Image !== 'undefined') {
    // tslint:disable-next-line:no-any
    const clones: any[] = [];
    (texture as {__clones?: unknown[]}).__clones = clones;
    const img = new Image();
    let blobUrl: string | null = null;
    img.onload = () => {
      texture.image = img;
      texture.needsUpdate = true;
      for (const cl of clones) cl.needsUpdate = true;
      clones.length = 0;
      if (blobUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
      }
    };
    if (uri) {
      img.src = uri;
    } else if (bytes && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      blobUrl = URL.createObjectURL(new Blob([copy], {type: mimeType}));
      img.src = blobUrl;
    }
  } else {
    // Headless Node path: retain raw metadata on `userData` for inspection/testing.
    texture.userData = {mimeType, byteLength: bytes?.byteLength ?? uri?.length ?? 0};
  }

  return texture;
}

/**
 * Reconstructs validated `GLBData` (or binary `.glb` bytes) into standard
 * upstream Three.js scene objects with deterministic `dispose()`.
 */
export function hydrateGLBDataToThree(
  input: GLBData | ArrayBuffer | ArrayBufferView,
  // tslint:disable-next-line:no-any
  THREE: any,
  options?: HydrateOptions,
): HydratedThreeScene {
  const glbData = toGLBData(input);
  const {gltf, bin} = glbData;

  // Track every GPU resource we allocate so `dispose()` is 100% leak-free.
  // tslint:disable-next-line:no-any
  const ownedGeometries: any[] = [];
  // tslint:disable-next-line:no-any
  const ownedMaterials: any[] = [];
  // tslint:disable-next-line:no-any
  const ownedTextures: any[] = [];
  // tslint:disable-next-line:no-any
  const ownedInstancedMeshes: any[] = [];

  // 1. Textures (cached by glTF texture index)
  // tslint:disable-next-line:no-any
  const textureCache = new Map<number, any>();
  const gltfTexCount = Array.isArray(gltf?.textures) ? gltf.textures.length : 0;
  // tslint:disable-next-line:no-any
  const cloneTex = (t: any, texIdx: number) => {
    if (typeof t?.clone !== 'function') return t;
    // `Texture.prototype.clone()` marks `needsUpdate = true` unconditionally;
    // when async `Image` data is still null, reset `version = 0` so Frame 1
    // avoids a WebGLRenderer warning and flush via `img.onload`.
    const src = t.source;
    const prevVer = src?.version;
    const c = t.clone();
    if (src ? src.data == null : t.image == null) {
      c.version = 0;
      if (src && prevVer !== undefined) src.version = prevVer;
      if (t.__clones) {
        t.__clones.push(c);
        c.__clones = t.__clones;
      }
    }
    applySampler(gltf, gltf?.textures?.[texIdx], c, THREE, options?.maxAnisotropy);
    ownedTextures.push(c);
    return c;
  };
  const getTexture = (
    texInfo:
      | {
          index?: number;
          texCoord?: number;
          extensions?: {
            KHR_texture_transform?: {
              offset?: number[];
              scale?: number[];
              rotation?: number;
              texCoord?: number;
            };
          };
        }
      | undefined,
    isColor: boolean,
    forcedTc?: number,
  ) => {
    const idx = texInfo?.index;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= gltfTexCount) {
      return null;
    }
    const cached = textureCache.get(idx);
    let tex = cached;
    if (!tex) {
      tex = createTextureFromGltfImage(
        gltf,
        bin,
        idx,
        THREE,
        options,
        glbData.rawImages,
      );
      if (tex) {
        applySampler(gltf, gltf?.textures?.[idx], tex, THREE, options?.maxAnisotropy);
        if (isColor && THREE.SRGBColorSpace && 'colorSpace' in tex) {
          tex.colorSpace = THREE.SRGBColorSpace;
        }
        textureCache.set(idx, tex);
        ownedTextures.push(tex);
      }
    }
    if (tex) {
      const wantSrgb = Boolean(isColor && THREE.SRGBColorSpace && 'colorSpace' in tex && tex.colorSpace !== THREE.SRGBColorSpace);
      const wantLinear = Boolean(!isColor && THREE.SRGBColorSpace && 'colorSpace' in tex && tex.colorSpace === THREE.SRGBColorSpace);
      const rawXf = texInfo?.extensions?.KHR_texture_transform;
      const xform = rawXf && typeof rawXf === 'object' ? rawXf : null;
      const rawTc = forcedTc ?? xform?.texCoord ?? texInfo?.texCoord;
      const tc = typeof rawTc === 'number' && Number.isInteger(rawTc) && rawTc > 0 ? rawTc : 0;
      const curCh = typeof tex.channel === 'number' ? tex.channel : 0;
      const wantCh = curCh !== tc;
      if ((cached && (wantSrgb || wantLinear)) || xform || wantCh) {
        tex = cloneTex(tex, idx);
      }
      if (wantSrgb) tex.colorSpace = THREE.SRGBColorSpace;
      else if (wantLinear) tex.colorSpace = THREE.NoColorSpace ?? '';
      if (wantCh || ('channel' in tex && tc > 0)) tex.channel = tc;
      if (xform) {
        const v2 = (a: unknown, dst?: {set?: (x: number, y: number) => void}) => {
          if (Array.isArray(a) && a.length >= 2) dst?.set?.(a[0], a[1]);
        };
        v2(xform.offset, tex.offset);
        v2(xform.scale, tex.repeat);
        if (typeof xform.rotation === 'number') tex.rotation = xform.rotation;
      }
    }
    return tex;
  };

  // 2. Materials (1:1 with `gltf.materials`)
  // tslint:disable-next-line:no-any
  const materials: any[] = [];
  const rawMaterials = Array.isArray(gltf?.materials) ? gltf.materials : [];
  for (let i = 0; i < rawMaterials.length; i++) {
    const gm = rawMaterials[i] || {};
    const pbr = gm.pbrMetallicRoughness || {};
    const ext = gm.extensions || {};
    const usePhysical = Boolean(
      THREE.MeshPhysicalMaterial &&
        (ext.KHR_materials_clearcoat ||
          ext.KHR_materials_transmission ||
          ext.KHR_materials_ior ||
          ext.KHR_materials_sheen ||
          ext.KHR_materials_iridescence),
    );
    const MatCtor = usePhysical
      ? THREE.MeshPhysicalMaterial
      : THREE.MeshStandardMaterial;

    const side = gm.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    // tslint:disable-next-line:no-any
    const params: Record<string, any> = {
      name: gm.name || '',
      metalness: typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 1,
      roughness: typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 1,
      side,
      shadowSide: side,
    };

    const mkCol = (a: unknown) =>
      Array.isArray(a) && a.length >= 3
        ? new THREE.Color().setRGB(a[0], a[1], a[2])
        : null;
    const baseCol = mkCol(pbr.baseColorFactor);
    if (baseCol) {
      params.color = baseCol;
      if (pbr.baseColorFactor.length >= 4 && pbr.baseColorFactor[3] < 1) {
        params.opacity = pbr.baseColorFactor[3];
      }
    }
    if (gm.alphaMode === 'BLEND') {
      params.transparent = true;
      params.depthWrite = false;
    } else if (gm.alphaMode === 'MASK') {
      params.alphaTest = typeof gm.alphaCutoff === 'number' ? gm.alphaCutoff : 0.5;
    }
    const emCol = mkCol(gm.emissiveFactor);
    if (emCol) {
      params.emissive = emCol;
      if (typeof ext.KHR_materials_emissive_strength?.emissiveStrength === 'number') {
        params.emissiveIntensity =
          ext.KHR_materials_emissive_strength.emissiveStrength;
      }
    }

    // tslint:disable-next-line:no-any
    const bindTex = (info: any, isColor: boolean, ...keys: string[]) => {
      const t = getTexture(info, isColor);
      if (t) for (const k of keys) params[k] = t;
      return t;
    };
    bindTex(pbr.baseColorTexture, true, 'map');
    bindTex(pbr.metallicRoughnessTexture, false, 'metalnessMap', 'roughnessMap');
    bindTex(gm.normalTexture, false, 'normalMap');
    if (
      bindTex(gm.occlusionTexture, false, 'aoMap') &&
      typeof gm.occlusionTexture?.strength === 'number'
    ) {
      params.aoMapIntensity = gm.occlusionTexture.strength;
    }
    bindTex(gm.emissiveTexture, true, 'emissiveMap');

    const hasUv1 = materialHasTexCoord1(gltf, i);
    const lmTc = resolveLightmapTexCoord(ext.MOZ_lightmap, hasUv1);
    const lmIntensity = resolveLightmapIntensity(ext.MOZ_lightmap);
    const lightMap = getTexture(ext.MOZ_lightmap, true, lmTc);
    if (lightMap) {
      params.lightMap = lightMap;
      params.lightMapIntensity = lmIntensity;
    }
    const resolvedLmMoods: Record<string, LightMapMoodBinding> = Object.create(null);
    for (const [mName, mDef] of lightmapMoodEntries(gm.extras?.xr?.lightMapMoods)) {
      const tc = resolveLightmapTexCoord(mDef, hasUv1);
      const mt = getTexture(mDef, true, tc);
      if (mt) resolvedLmMoods[mName] = {map: mt, intensity: resolveLightmapIntensity(mDef, lmIntensity), texCoord: tc};
    }
    const gmXr = gm.extras?.xr;
    const elDef =
      gmXr && typeof gmXr === 'object' && Object.prototype.hasOwnProperty.call(gmXr, 'lightMapElectric')
        ? gmXr.lightMapElectric
        : undefined;
    let electricLm: LightMapMoodBinding | undefined;
    if (elDef && typeof elDef === 'object' && !Array.isArray(elDef) && Object.prototype.hasOwnProperty.call(elDef, 'index')) {
      const elTc = resolveLightmapTexCoord(elDef, hasUv1);
      const elTex = getTexture(elDef, true, elTc);
      if (elTex) electricLm = {map: elTex, intensity: resolveLightmapIntensity(elDef, 1), texCoord: elTc};
    }

    if (usePhysical) {
      const cc = ext.KHR_materials_clearcoat;
      if (cc) {
        params.clearcoat = cc.clearcoatFactor ?? 0;
        params.clearcoatRoughness = cc.clearcoatRoughnessFactor ?? 0;
      }
      if (ext.KHR_materials_transmission) {
        params.transmission = ext.KHR_materials_transmission.transmissionFactor ?? 0;
      }
      if (typeof ext.KHR_materials_ior?.ior === 'number') {
        params.ior = ext.KHR_materials_ior.ior;
      }
      if (ext.KHR_materials_sheen) {
        params.sheen = 1;
        params.sheenRoughness = ext.KHR_materials_sheen.sheenRoughnessFactor ?? 0;
      }
      if (ext.KHR_materials_iridescence) {
        params.iridescence = ext.KHR_materials_iridescence.iridescenceFactor ?? 0;
      }
    }

    const mat = new MatCtor(params);
    if (gm.extras && typeof gm.extras === 'object') {
      mat.userData = {...gm.extras};
      if (
        typeof gm.extras.envMapIntensity === 'number' &&
        Number.isFinite(gm.extras.envMapIntensity)
      ) {
        const envInt = Math.max(0, gm.extras.envMapIntensity);
        mat.envMapIntensity = envInt;
        mat.userData.__tlExplicitEnvInt = envInt;
      }
    }
    const hasLmMoods = Object.keys(resolvedLmMoods).length > 0;
    const lmRole = parseLightMapRole(
      gm.extras?.xr?.lightMapRole ?? gm.extras?.xr?.light_map_role,
    );
    if (lightMap || hasLmMoods || electricLm) {
      setLightMapMoodRecord(mat, {
        base: {map: lightMap ?? null, intensity: lmIntensity, texCoord: lmTc},
        moods: resolvedLmMoods,
        ...(lmRole !== 'combined' ? {role: lmRole} : {}),
        ...(electricLm ? {electric: electricLm} : {}),
      });
      if (electricLm) {
        setElectricLightMapIntensity(mat, electricLm, electricLm.intensity);
      }
    }
    materials.push(mat);
    ownedMaterials.push(mat);
  }

  let defaultMaterial: unknown = null;
  const getDefaultMaterial = () => {
    if (!defaultMaterial) {
      defaultMaterial = new THREE.MeshStandardMaterial({
        name: 'DefaultMaterial',
        color: 0xcccccc,
        metalness: 0.1,
        roughness: 0.5,
        shadowSide: THREE.FrontSide,
      });
      ownedMaterials.push(defaultMaterial);
    }
    return defaultMaterial;
  };

  // 3. Primitive -> BufferGeometry builder
  let totalVertices = 0;
  let totalTriangles = 0;
  // tslint:disable-next-line:no-any
  const buildPrimitiveGeometry = (prim: any) => {
    const geom = new THREE.BufferGeometry();
    const attrs = prim?.attributes || {};
    const attrMap: ReadonlyArray<[string, string]> = [
      ['POSITION', 'position'],
      ['NORMAL', 'normal'],
      ['TEXCOORD_0', 'uv'],
      ['TEXCOORD_1', 'uv1'],
      ['TEXCOORD_2', 'uv2'],
      ['TEXCOORD_3', 'uv3'],
      ['COLOR_0', 'color'],
      ['TANGENT', 'tangent'],
    ];
    let hasVertexColors = false;
    let hasNormals = false;
    for (const [gltfAttr, threeAttr] of attrMap) {
      if (typeof attrs[gltfAttr] !== 'number') continue;
      const data = readTypedAccessor(gltf, bin, attrs[gltfAttr]);
      if (!data) continue;
      geom.setAttribute(
        threeAttr,
        new THREE.BufferAttribute(data.array, data.itemSize, data.normalized),
      );
      if (gltfAttr === 'POSITION') {
        totalVertices += Math.floor(data.array.length / data.itemSize);
      } else if (gltfAttr === 'NORMAL') {
        hasNormals = true;
      } else if (gltfAttr === 'COLOR_0') {
        hasVertexColors = true;
      }
    }
    if (typeof prim?.indices === 'number') {
      const idxData = readTypedAccessor(gltf, bin, prim.indices);
      if (idxData) {
        geom.setIndex(new THREE.BufferAttribute(idxData.array, 1));
        if ((prim.mode ?? 4) === 4) {
          totalTriangles += Math.floor(idxData.array.length / 3);
        }
      }
    } else if ((prim?.mode ?? 4) === 4) {
      const pos = geom.getAttribute('position');
      if (pos) totalTriangles += Math.floor(pos.count / 3);
    }
    if (!hasNormals && (prim?.mode ?? 4) === 4 && typeof geom.computeVertexNormals === 'function') {
      geom.computeVertexNormals();
    }
    ownedGeometries.push(geom);
    return {geom, hasVertexColors};
  };

  // 4. Nodes (1:1 with `gltf.nodes`)
  // tslint:disable-next-line:no-any
  const nodes: any[] = [];
  // tslint:disable-next-line:no-any
  const nodesByName = new Map<string, any>();
  // tslint:disable-next-line:no-any
  const cameras: any[] = [];
  const rawNodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const rawMeshes = Array.isArray(gltf?.meshes) ? gltf.meshes : [];
  const parentOf = new Int32Array(rawNodes.length).fill(-1);
  for (let i = 0; i < rawNodes.length; i++) {
    const children = rawNodes[i]?.children;
    if (!Array.isArray(children)) continue;
    for (const cIdx of children) {
      if (
        typeof cIdx === 'number' &&
        cIdx >= 0 &&
        cIdx < rawNodes.length &&
        cIdx !== i &&
        parentOf[cIdx] === -1
      ) {
        parentOf[cIdx] = i;
      }
    }
  }
  const hasOwn = Object.prototype.hasOwnProperty;
  const ownVal = (o: unknown, k: string): unknown =>
    o && typeof o === 'object' && hasOwn.call(o, k)
      ? (o as Record<string, unknown>)[k]
      : undefined;
  const ownBool = (o: unknown, k: string): boolean | undefined => {
    const v = ownVal(o, k);
    return typeof v === 'boolean' ? v : undefined;
  };
  const readCast = (o: unknown): boolean | undefined => {
    const xr = ownVal(o, 'xr');
    return (
      ownBool(ownVal(o, 'shadow'), 'cast') ??
      ownBool(o, 'castShadow') ??
      ownBool(ownVal(xr, 'shadow'), 'cast') ??
      ownBool(xr, 'castShadow')
    );
  };
  const readReceive = (o: unknown): boolean | undefined => {
    const xr = ownVal(o, 'xr');
    return (
      ownBool(ownVal(o, 'shadow'), 'receive') ??
      ownBool(o, 'receiveShadow') ??
      ownBool(ownVal(xr, 'shadow'), 'receive') ??
      ownBool(xr, 'receiveShadow')
    );
  };
  let meshObjectCount = 0;

  for (let i = 0; i < rawNodes.length; i++) {
    const gn = rawNodes[i] || {};
    // tslint:disable-next-line:no-any
    let obj: any;

    const instExt = gn.extensions?.EXT_mesh_gpu_instancing;
    if (typeof gn.mesh === 'number' && rawMeshes[gn.mesh]) {
      const gMesh = rawMeshes[gn.mesh];
      const prims = Array.isArray(gMesh.primitives) ? gMesh.primitives : [];

      const createPrimObj = (
        // tslint:disable-next-line:no-any
        prim: any,
      ) => {
        const {geom, hasVertexColors} = buildPrimitiveGeometry(prim);
        let mat =
          typeof prim.material === 'number' && materials[prim.material]
            ? materials[prim.material]
            : getDefaultMaterial();
        if (hasVertexColors && !mat.vertexColors) {
          const origMat = mat;
          mat = origMat.clone();
          mat.vertexColors = true;
          const lmRec = getLightMapMoodRecord(origMat);
          if (lmRec) setLightMapMoodRecord(mat, lmRec, origMat);
          ownedMaterials.push(mat);
        }
        const mode = prim.mode ?? 4;

        // tslint:disable-next-line:no-any
        const applyMeshShadows = (meshObj: any) => {
          const isGlassMat = Boolean(
            mat &&
              (mat.transparent ||
                (mat.opacity ?? 1) < 0.99 ||
                mat.transmission > 0.01),
          );
          const ownCast = readCast(gn.extras) ?? readCast(gMesh?.extras);
          let ancCast: boolean | undefined;
          if (ownCast === undefined) {
            for (let cur = parentOf[i], d = 0; cur >= 0 && d++ < 64; cur = parentOf[cur]) {
              ancCast = readCast(rawNodes[cur]?.extras);
              if (ancCast !== undefined) break;
            }
          }
          if (ownCast !== undefined) {
            meshObj.castShadow = ownCast;
          } else if (ancCast === false || isGlassMat) {
            meshObj.castShadow = false;
          } else if (ancCast === true) {
            meshObj.castShadow = true;
          }
          const authoredReceive =
            readReceive(gn.extras) ?? readReceive(gMesh?.extras);
          if (authoredReceive !== undefined) {
            meshObj.receiveShadow = authoredReceive;
          }
          return meshObj;
        };

        if (instExt?.attributes && typeof THREE.InstancedMesh === 'function' && mode === 4) {
          const tAcc =
            typeof instExt.attributes.TRANSLATION === 'number'
              ? readTypedAccessor(gltf, bin, instExt.attributes.TRANSLATION)
              : null;
          const rAcc =
            typeof instExt.attributes.ROTATION === 'number'
              ? readTypedAccessor(gltf, bin, instExt.attributes.ROTATION)
              : null;
          const sAcc =
            typeof instExt.attributes.SCALE === 'number'
              ? readTypedAccessor(gltf, bin, instExt.attributes.SCALE)
              : null;
          const cAcc =
            typeof instExt.attributes._COLOR_0 === 'number'
              ? readTypedAccessor(gltf, bin, instExt.attributes._COLOR_0)
              : null;
          const count = tAcc
            ? Math.floor(tAcc.array.length / 3)
            : rAcc
              ? Math.floor(rAcc.array.length / 4)
              : sAcc
                ? Math.floor(sAcc.array.length / 3)
                : 0;
          const inst = new THREE.InstancedMesh(geom, mat, count);
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scl = new THREE.Vector3(1, 1, 1);
          const m4 = new THREE.Matrix4();
          const col = new THREE.Color();
          const tF32 = tAcc ? typedAccToF32(tAcc) : null;
          const rF32 = rAcc ? typedAccToF32(rAcc) : null;
          const sF32 = sAcc ? typedAccToF32(sAcc) : null;
          const cF32 = cAcc ? typedAccToF32(cAcc) : null;
          for (let k = 0; k < count; k++) {
            if (tF32) {
              pos.set(tF32[k * 3], tF32[k * 3 + 1], tF32[k * 3 + 2]);
            } else {
              pos.set(0, 0, 0);
            }
            if (rF32) {
              quat.set(rF32[k * 4], rF32[k * 4 + 1], rF32[k * 4 + 2], rF32[k * 4 + 3]);
            } else {
              quat.identity();
            }
            if (sF32) {
              scl.set(sF32[k * 3], sF32[k * 3 + 1], sF32[k * 3 + 2]);
            } else {
              scl.set(1, 1, 1);
            }
            m4.compose(pos, quat, scl);
            inst.setMatrixAt(k, m4);
            if (cF32 && cAcc && typeof inst.setColorAt === 'function') {
              const stride = cAcc.itemSize;
              col.setRGB(cF32[k * stride], cF32[k * stride + 1], cF32[k * stride + 2]);
              inst.setColorAt(k, col);
            }
          }
          if (inst.instanceMatrix) inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          if (typeof inst.computeBoundingBox === 'function') inst.computeBoundingBox();
          if (typeof inst.computeBoundingSphere === 'function') inst.computeBoundingSphere();
          ownedInstancedMeshes.push(inst);
          meshObjectCount++;
          return applyMeshShadows(inst);
        }

        meshObjectCount++;
        if (mode === 0 && THREE.Points) {
          const ptsMat = new THREE.PointsMaterial({
            color: mat.color ? mat.color.clone() : 0xffffff,
            size: 0.05,
          });
          ownedMaterials.push(ptsMat);
          return new THREE.Points(geom, ptsMat);
        }
        if ((mode === 1 || mode === 3) && THREE.Line && THREE.LineSegments) {
          const lineMat = new THREE.LineBasicMaterial({
            color: mat.color ? mat.color.clone() : 0xffffff,
          });
          ownedMaterials.push(lineMat);
          return mode === 1
            ? new THREE.LineSegments(geom, lineMat)
            : new THREE.Line(geom, lineMat);
        }
        return applyMeshShadows(new THREE.Mesh(geom, mat));
      };

      if (prims.length === 1) {
        obj = createPrimObj(prims[0]);
      } else {
        obj = new THREE.Group();
        for (const p of prims) {
          obj.add(createPrimObj(p));
        }
      }
    } else if (typeof gn.camera === 'number' && gltf?.cameras?.[gn.camera]) {
      const camDef = gltf.cameras[gn.camera];
      if (camDef.type === 'perspective' && camDef.perspective && THREE.PerspectiveCamera) {
        const p = camDef.perspective;
        obj = new THREE.PerspectiveCamera(
          ((p.yfov || Math.PI / 3) * 180) / Math.PI,
          p.aspectRatio || 1,
          p.znear || 0.1,
          p.zfar || 1000,
        );
        cameras.push(obj);
      } else {
        obj = new THREE.Group();
      }
    } else {
      obj = new THREE.Group();
    }

    obj.name = gn.name || '';
    if (Array.isArray(gn.matrix) && gn.matrix.length === 16) {
      const m4 = new THREE.Matrix4().fromArray(gn.matrix);
      m4.decompose(obj.position, obj.quaternion, obj.scale);
    } else {
      if (Array.isArray(gn.translation) && gn.translation.length >= 3) {
        obj.position.set(gn.translation[0], gn.translation[1], gn.translation[2]);
      }
      if (Array.isArray(gn.rotation) && gn.rotation.length >= 4) {
        obj.quaternion.set(
          gn.rotation[0],
          gn.rotation[1],
          gn.rotation[2],
          gn.rotation[3],
        );
      }
      if (Array.isArray(gn.scale) && gn.scale.length >= 3) {
        obj.scale.set(gn.scale[0], gn.scale[1], gn.scale[2]);
      }
    }

    const vis =
      gn.extensions?.KHR_node_visibility?.visible ?? gn.visible ?? true;
    obj.visible = Boolean(vis);

    // Preserve semantic identities and safe structured metadata. An authored
    // `extras.semanticId` wins; the node name is only a fallback.
    const extras = gn.extras && typeof gn.extras === 'object' ? gn.extras : {};
    const authoredId =
      typeof extras.semanticId === 'string' && extras.semanticId.trim()
        ? extras.semanticId
        : '';
    const semanticId = authoredId || obj.name;
    obj.userData = {
      ...extras,
      gltfNodeIndex: i,
      ...(semanticId ? {semanticId} : {}),
    };

    nodes.push(obj);
    if (obj.name && !nodesByName.has(obj.name)) {
      nodesByName.set(obj.name, obj);
    }
  }

  // Wire parent-child hierarchy.
  const hasParent = new Uint8Array(nodes.length);
  for (let i = 0; i < rawNodes.length; i++) {
    const children = rawNodes[i]?.children;
    if (!Array.isArray(children)) continue;
    for (const cIdx of children) {
      if (
        typeof cIdx === 'number' &&
        cIdx >= 0 &&
        cIdx < nodes.length &&
        cIdx !== i &&
        !hasParent[cIdx]
      ) {
        hasParent[cIdx] = 1;
        nodes[i].add(nodes[cIdx]);
      }
    }
  }

  const root = new THREE.Group();
  root.name = gltf?.scenes?.[gltf?.scene ?? 0]?.name || 'SandboxedScene';

  const activeSceneNodes = gltf?.scenes?.[gltf?.scene ?? 0]?.nodes;
  const sceneRoots: number[] = Array.isArray(activeSceneNodes)
    ? activeSceneNodes
    : [];
  // An explicit (possibly empty) scene root list is authoritative: nodes
  // detached by a scene edit (`op: 'remove'`) must not resurface. Fall back to
  // parentless nodes only when the document declares no active scene list.
  if (Array.isArray(activeSceneNodes)) {
    for (const rIdx of sceneRoots) {
      if (typeof rIdx === 'number' && nodes[rIdx]) {
        root.add(nodes[rIdx]);
      }
    }
  } else {
    for (let i = 0; i < nodes.length; i++) {
      if (!hasParent[i]) root.add(nodes[i]);
    }
  }

  // 5. Lights. Read only glTF `KHR_lights_punctual`, never the renderer-side
  // `glbData.lights` list, so a scene hydrates identically whether it arrived
  // as `.glb` bytes, structured `GLBData`, or straight from `sceneToCanvas3D`.
  // tslint:disable-next-line:no-any
  const lights: any[] = [];
  const lightDefs = extractKhrLights(gltf);
  for (const ld of lightDefs) {
    const color = new THREE.Color().setRGB(
      ld.color[0] ?? 1,
      ld.color[1] ?? 1,
      ld.color[2] ?? 1,
    );
    // tslint:disable-next-line:no-any
    let light: any = null;
    if (ld.type === 'ambient' && THREE.AmbientLight) {
      light = new THREE.AmbientLight(color, ld.intensity);
    } else if (ld.type === 'directional' && THREE.DirectionalLight) {
      light = new THREE.DirectionalLight(color, ld.intensity);
      if (ld.position) {
        light.position.set(ld.position[0], ld.position[1], ld.position[2]);
      } else if (ld.direction) {
        light.position.set(-ld.direction[0] * 10, -ld.direction[1] * 10, -ld.direction[2] * 10);
      }
    } else if (ld.type === 'point' && THREE.PointLight) {
      light = new THREE.PointLight(color, ld.intensity, ld.range ?? 0);
      if (ld.position) {
        light.position.set(ld.position[0], ld.position[1], ld.position[2]);
      }
    } else if (ld.type === 'spot' && THREE.SpotLight) {
      light = new THREE.SpotLight(
        color,
        ld.intensity,
        ld.range ?? 0,
        ld.outerConeAngle ?? Math.PI / 4,
      );
      if (ld.position) {
        light.position.set(ld.position[0], ld.position[1], ld.position[2]);
      }
    }
    if (light) {
      if (ld.name) light.name = ld.name;
      if (ld.shadow?.cast) light.castShadow = true;
      if (ld.decay !== undefined && (ld.type === 'point' || ld.type === 'spot')) {
        light.decay = ld.decay;
      }
      if (ld.xr) {
        light.userData = {...(light.userData || {}), xr: ld.xr};
      }
      root.add(light);
      lights.push(light);
    }
  }

  // 6. Animations (`gltf.animations` -> `THREE.AnimationClip`)
  // tslint:disable-next-line:no-any
  const animations: any[] = [];
  if (Array.isArray(gltf?.animations) && THREE.AnimationClip) {
    for (let aIdx = 0; aIdx < gltf.animations.length; aIdx++) {
      const ga = gltf.animations[aIdx];
      // tslint:disable-next-line:no-any
      const tracks: any[] = [];
      for (const ch of ga?.channels || []) {
        const sampler = ga?.samplers?.[ch?.sampler];
        const targetNodeIdx = ch?.target?.node;
        const path = ch?.target?.path;
        if (
          !sampler ||
          typeof targetNodeIdx !== 'number' ||
          !nodes[targetNodeIdx]
        ) {
          continue;
        }
        const timesAcc = readTypedAccessor(gltf, bin, sampler.input);
        const valsAcc = readTypedAccessor(gltf, bin, sampler.output);
        if (!timesAcc || !valsAcc) continue;

        // Ensure target node has a deterministic name so PropertyBinding resolves.
        const targetObj = nodes[targetNodeIdx];
        if (!targetObj.name) {
          targetObj.name = `__tl_node_${targetNodeIdx}`;
        }
        const times = typedAccToF32(timesAcc);
        const vals = typedAccToF32(valsAcc);

        if (path === 'translation' && THREE.VectorKeyframeTrack) {
          tracks.push(
            new THREE.VectorKeyframeTrack(
              `${targetObj.name}.position`,
              times,
              vals,
            ),
          );
        } else if (path === 'scale' && THREE.VectorKeyframeTrack) {
          tracks.push(
            new THREE.VectorKeyframeTrack(
              `${targetObj.name}.scale`,
              times,
              vals,
            ),
          );
        } else if (path === 'rotation' && THREE.QuaternionKeyframeTrack) {
          tracks.push(
            new THREE.QuaternionKeyframeTrack(
              `${targetObj.name}.quaternion`,
              times,
              vals,
            ),
          );
        }
      }
      if (tracks.length > 0) {
        animations.push(
          new THREE.AnimationClip(ga.name || `Clip_${aIdx}`, -1, tracks),
        );
      }
    }
  }

  // 6b. Scene-level `extras.xr.fog` hydration
  const rf = gltf?.scenes?.[gltf.scene || 0]?.extras?.xr?.fog ?? gltf?.asset?.extras?.xr?.fog;
  const rawFogCol = typeof rf?.color === 'string' ? rf.color.trim().toLowerCase() : '';
  const fogCol = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(rawFogCol) ? rawFogCol : '#dbe8f2';
  const clampFogN = (v: unknown, lo: number, hi: number, fb: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
  const fogNear = clampFogN(rf?.near, 0, 1e6, 10);
  const fog =
    rf?.type === 'linear' && THREE.Fog
      ? new THREE.Fog(
          fogCol,
          fogNear,
          Math.max(fogNear + 0.01, clampFogN(rf?.far, 0, 1e6, Math.max(fogNear + 1, 100))),
        )
      : rf?.type === 'exp2' && THREE.FogExp2
        ? new THREE.FogExp2(fogCol, clampFogN(rf?.density, 0, 10, 0.01))
        : null;

  // 7. Interactive behavior graph (`KHR_interactivity`)
  const interactivity = createThreeInteractivityRuntime({
    gltf,
    nodes,
    materials,
    root,
    animations,
    THREE,
  });
  if (interactivity && options?.autoStartInteractivity !== false) {
    interactivity.start();
  }

  // 8. Optional deferred procedural PBR preset hydration (lazy via shared registry).
  const procAbort = {aborted: false};
  const reqProcAniso = options?.maxAnisotropy;
  const procMaxAniso =
    typeof reqProcAniso === 'number' && reqProcAniso > 0 && Number.isFinite(reqProcAniso)
      ? Math.round(Math.max(1, Math.min(16, reqProcAniso)))
      : 8;
  const proceduralReady =
    options?.hydrateDeferredProcedural !== false
      ? getSharedRegistry().proceduralMaterialHost?.hydrateMaterials(root, gltf, THREE, {
          materials,
          sync: options?.syncProcedural,
          maxBatchMs: options?.maxProceduralBatchMs,
          maxAnisotropy: procMaxAniso,
          onBatch: options?.onProceduralBatch,
          signal: procAbort,
          registerDisposable: (t) => ownedTextures.push(t),
        }).catch(() => 0)
      : undefined;

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    procAbort.aborted = true;
    interactivity?.dispose();
    for (const inst of ownedInstancedMeshes) {
      inst.dispose?.();
    }
    for (const geom of ownedGeometries) {
      geom.dispose?.();
    }
    for (const mat of ownedMaterials) {
      mat.dispose?.();
    }
    for (const tex of ownedTextures) {
      if (tex.__clones) tex.__clones.length = 0;
      tex.dispose?.();
    }
    ownedInstancedMeshes.length = 0;
    ownedGeometries.length = 0;
    ownedMaterials.length = 0;
    ownedTextures.length = 0;
    root.clear?.();
  };

  return {
    scene: root,
    nodes,
    nodesByName,
    materials,
    lights,
    cameras,
    animations,
    fog,
    interactivity,
    ...(proceduralReady ? {proceduralReady} : {}),
    glbData,
    stats: {
      nodeCount: nodes.length,
      meshCount: meshObjectCount,
      geometryCount: ownedGeometries.length,
      materialCount: ownedMaterials.length,
      textureCount: ownedTextures.length,
      lightCount: lights.length,
      animationCount: animations.length,
      vertexCount: totalVertices,
      triangleCount: totalTriangles,
      hasInteractivity: interactivity !== null,
    },
    applyLightMapMood: (mood: string | null) =>
      applyLightMapMoodToMaterials(ownedMaterials, mood),
    dispose,
  };
}
