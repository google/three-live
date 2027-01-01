/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Assembles a valid binary GLB 2.0 with `extras.threeLive.robotics` v1 metadata
 * from a parsed URDF and loaded mesh primitives.
 */

import {createHash} from 'node:crypto';
import * as path from 'node:path';
import {
  mat4Scale,
  Q_ROS_TO_GLTF_FRONT_X,
  Q_ROS_TO_GLTF_FRONT_Z,
  quatFromUrdfRpy,
  quatMul,
  quatNormalize,
  quatRotate,
  srgbToLinear,
  type Vec3,
  type Vec4,
} from './math.js';
import {
  buildBoxPrimitive,
  buildCylinderPrimitive,
  buildSpherePrimitive,
  type LoadedMaterial,
  type LoadedMesh,
  type LoadedPrimitive,
  type LoadedTexture,
  loadMeshFile,
  readTextureFile,
  transformPrimitive,
} from './mesh-loaders.js';
import {type PackageResolver} from './package-resolver.js';
import {
  type ParsedUrdf,
  type UrdfGeometry,
  type UrdfJoint,
  type UrdfMaterial,
  type UrdfVisualOrCollision,
} from './urdf.js';

export interface GlbBuildOptions {
  /** Which glTF axis ROS `+X` (forward) maps onto: `'z'` (front toward camera, default) or `'x'` (side profile). */
  frontAxis?: 'z' | 'x';
  /** Also emit `<collision>` meshes on a hidden `collision` layer (`KHR_node_visibility: false`). */
  includeCollision?: boolean;
  /** Also lower `threeLive.robotics.joint` into `extras.xr.joint` + `ANDROID_xr_scenecore`. */
  physics?: boolean;
}

export interface ConversionStats {
  robotName: string;
  linkCount: number;
  movableJointCount: number;
  mimicJointCount: number;
  frameCount: number;
  meshCount: number;
  triangleCount: number;
  glbBytes: number;
  warnings: string[];
}

export interface ConversionResult {
  glb: Uint8Array;
  stats: ConversionStats;
}

const DEFAULT_VISUAL_MATERIAL: LoadedMaterial = {
  name: 'default_robot_material',
  baseColorFactor: [0.7, 0.72, 0.75, 1.0],
  metallicFactor: 0.1,
  roughnessFactor: 0.55,
};

const DEFAULT_COLLISION_MATERIAL: LoadedMaterial = {
  name: 'collision_material',
  baseColorFactor: [0.15, 0.55, 0.9, 0.35],
  metallicFactor: 0.0,
  roughnessFactor: 0.8,
};

function isIdentityVec3(v: Vec3, target = 0): boolean {
  return Math.abs(v[0] - target) < 1e-12 && Math.abs(v[1] - target) < 1e-12 && Math.abs(v[2] - target) < 1e-12;
}

function isIdentityQuat(q: Vec4): boolean {
  return Math.abs(q[0]) < 1e-12 && Math.abs(q[1]) < 1e-12 && Math.abs(q[2]) < 1e-12 && Math.abs(Math.abs(q[3]) - 1) < 1e-12;
}

function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

/** Builds a valid binary GLB 2.0 from a parsed URDF and `PackageResolver`. */
export function buildRobotGlb(
  urdf: ParsedUrdf,
  resolver: PackageResolver,
  opts: GlbBuildOptions = {},
): ConversionResult {
  const warnings = [...urdf.warnings];
  const frontAxis = opts.frontAxis ?? 'z';
  const includeCollision = Boolean(opts.includeCollision);
  const emitPhysics = Boolean(opts.physics);

  const resolveSubAsset = (relPath: string, baseDir: string): string =>
    resolver.resolve(relPath, baseDir).absPath;

  // 1. Pre-resolve & load every referenced mesh file, collecting ALL missing-file errors at once.
  const meshErrors: string[] = [];
  const loadedFileCache = new Map<string, LoadedMesh>();
  const loadGeometry = (
    geom: UrdfGeometry,
    label: string,
  ): LoadedPrimitive[] | null => {
    if (geom.kind === 'box') return [buildBoxPrimitive(geom.size)];
    if (geom.kind === 'cylinder') return [buildCylinderPrimitive(geom.radius, geom.length)];
    if (geom.kind === 'sphere') return [buildSpherePrimitive(geom.radius)];

    let resolvedPath: string;
    try {
      resolvedPath = resolver.resolve(geom.filename).absPath;
    } catch (e) {
      meshErrors.push(`${label}: ${(e as Error).message}`);
      return null;
    }
    let loaded = loadedFileCache.get(resolvedPath);
    if (!loaded) {
      try {
        loaded = loadMeshFile(resolvedPath, resolveSubAsset);
        for (const w of loaded.warnings) warnings.push(`${path.basename(resolvedPath)}: ${w}`);
        loadedFileCache.set(resolvedPath, loaded);
      } catch (e) {
        meshErrors.push(`${label} ("${geom.filename}"): ${(e as Error).message}`);
        return null;
      }
    }
    const [sx, sy, sz] = geom.scale;
    if (Math.abs(sx - 1) < 1e-12 && Math.abs(sy - 1) < 1e-12 && Math.abs(sz - 1) < 1e-12) {
      return loaded.primitives;
    }
    const sm = mat4Scale(sx, sy, sz);
    return loaded.primitives.map((p) => transformPrimitive(p, sm));
  };

  // Pre-pass to collect every mesh (visual + optional collision) so missing files are all reported together.
  const preparedGeoms = new Map<UrdfVisualOrCollision, LoadedPrimitive[]>();
  for (const link of urdf.links.values()) {
    for (let i = 0; i < link.visuals.length; i++) {
      const v = link.visuals[i];
      const prims = loadGeometry(v.geometry, `link "${link.name}" visual[${i}]`);
      if (prims) preparedGeoms.set(v, prims);
    }
    if (includeCollision) {
      for (let i = 0; i < link.collisions.length; i++) {
        const c = link.collisions[i];
        const prims = loadGeometry(c.geometry, `link "${link.name}" collision[${i}]`);
        if (prims) preparedGeoms.set(c, prims);
      }
    }
  }

  if (meshErrors.length > 0) {
    throw new Error(
      `Failed to load ${meshErrors.length} mesh asset${meshErrors.length === 1 ? '' : 's'}:\n- ${meshErrors.join('\n- ')}`,
    );
  }

  // 2. glTF 2.0 binary accumulation buffers.
  const binChunks: Uint8Array[] = [];
  let binByteLen = 0;
  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const images: Array<Record<string, unknown>> = [];
  const textures: Array<Record<string, unknown>> = [];
  const materials: Array<Record<string, unknown>> = [];
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];
  const extensionsUsed = new Set<string>();

  const pushBytes = (data: Uint8Array, target?: number): number => {
    const pad = (4 - (binByteLen % 4)) % 4;
    if (pad > 0) {
      binChunks.push(new Uint8Array(pad));
      binByteLen += pad;
    }
    const byteOffset = binByteLen;
    binChunks.push(data);
    binByteLen += data.byteLength;
    const bv: Record<string, unknown> = {buffer: 0, byteOffset, byteLength: data.byteLength};
    if (target !== undefined) bv.target = target;
    const idx = bufferViews.length;
    bufferViews.push(bv);
    return idx;
  };

  const pushFloatAccessor = (arr: Float32Array, type: 'VEC2' | 'VEC3', withBounds: boolean): number => {
    const comps = type === 'VEC3' ? 3 : 2;
    const count = arr.length / comps;
    if (count <= 0 || arr.length % comps !== 0) {
      throw new Error(`cannot emit empty or misaligned ${type} accessor`);
    }
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        throw new Error(`cannot emit non-finite float in ${type} accessor`);
      }
    }
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const bvIdx = pushBytes(bytes, 34962 /* ARRAY_BUFFER */);
    const acc: Record<string, unknown> = {
      bufferView: bvIdx,
      componentType: 5126 /* FLOAT */,
      count,
      type,
    };
    if (withBounds) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < arr.length; i += 3) {
        if (arr[i] < min[0]) min[0] = arr[i];
        if (arr[i + 1] < min[1]) min[1] = arr[i + 1];
        if (arr[i + 2] < min[2]) min[2] = arr[i + 2];
        if (arr[i] > max[0]) max[0] = arr[i];
        if (arr[i + 1] > max[1]) max[1] = arr[i + 1];
        if (arr[i + 2] > max[2]) max[2] = arr[i + 2];
      }
      acc.min = min;
      acc.max = max;
    }
    const idx = accessors.length;
    accessors.push(acc);
    return idx;
  };

  const pushIndexAccessor = (indices: Uint32Array, vertCount: number): number => {
    if (indices.length === 0) {
      throw new Error('cannot emit empty index accessor');
    }
    let maxIdx = 0;
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      if (v >= vertCount) {
        throw new Error(`mesh index ${v} exceeds vertex count ${vertCount}`);
      }
      if (v > maxIdx) maxIdx = v;
    }
    // Avoid 0xFFFF primitive-restart index on WebGPU/Metal.
    const useU16 = maxIdx < 65_535;
    let bytes: Uint8Array;
    let componentType: number;
    if (useU16) {
      const u16 = new Uint16Array(indices.length);
      for (let i = 0; i < indices.length; i++) u16[i] = indices[i];
      bytes = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
      componentType = 5123 /* UNSIGNED_SHORT */;
    } else {
      bytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
      componentType = 5125 /* UNSIGNED_INT */;
    }
    const bvIdx = pushBytes(bytes, 34963 /* ELEMENT_ARRAY_BUFFER */);
    const idx = accessors.length;
    accessors.push({bufferView: bvIdx, componentType, count: indices.length, type: 'SCALAR'});
    return idx;
  };

  const materialCache = new Map<string, number>();
  const textureIndexByHash = new Map<string, number>();
  const clampMatNum = (v: number, fb: number): number =>
    Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fb;
  const getOrCreateMaterial = (mat: LoadedMaterial): number => {
    const bcf: Vec4 = [
      clampMatNum(mat.baseColorFactor[0], 0.8),
      clampMatNum(mat.baseColorFactor[1], 0.8),
      clampMatNum(mat.baseColorFactor[2], 0.8),
      clampMatNum(mat.baseColorFactor[3], 1.0),
    ];
    const metallic = clampMatNum(mat.metallicFactor, 0.1);
    const roughness = clampMatNum(mat.roughnessFactor, 0.55);
    const emissive: Vec3 | undefined = mat.emissiveFactor
      ? [
          clampMatNum(mat.emissiveFactor[0], 0),
          clampMatNum(mat.emissiveFactor[1], 0),
          clampMatNum(mat.emissiveFactor[2], 0),
        ]
      : undefined;
    const validTex = mat.baseColorTexture && mat.baseColorTexture.bytes.byteLength > 0
      ? mat.baseColorTexture
      : undefined;

    let texHash = 'notex';
    if (validTex) {
      texHash =
        validTex.mimeType +
        ':' +
        createHash('sha256').update(validTex.bytes).digest('hex');
    }
    const key = JSON.stringify([
      bcf.map((v) => Math.round(v * 1e4)),
      Math.round(metallic * 1e3),
      Math.round(roughness * 1e3),
      emissive?.map((v) => Math.round(v * 1e4)) ?? null,
      Boolean(mat.doubleSided),
      texHash,
    ]);
    const existing = materialCache.get(key);
    if (existing !== undefined) return existing;

    let baseColorTexture: Record<string, unknown> | undefined;
    if (validTex) {
      let texIdx = textureIndexByHash.get(texHash);
      if (texIdx === undefined) {
        const bvIdx = pushBytes(validTex.bytes);
        const imgIdx = images.length;
        images.push({bufferView: bvIdx, mimeType: validTex.mimeType});
        texIdx = textures.length;
        textures.push({source: imgIdx});
        textureIndexByHash.set(texHash, texIdx);
      }
      baseColorTexture = {index: texIdx};
    }

    const gltfMat: Record<string, unknown> = {
      ...(mat.name ? {name: mat.name} : {}),
      pbrMetallicRoughness: {
        baseColorFactor: bcf,
        metallicFactor: metallic,
        roughnessFactor: roughness,
        ...(baseColorTexture ? {baseColorTexture} : {}),
      },
      ...(emissive ? {emissiveFactor: emissive} : {}),
      ...(bcf[3] < 0.999 ? {alphaMode: 'BLEND'} : {}),
      ...(mat.doubleSided ? {doubleSided: true} : {}),
    };
    const idx = materials.length;
    materials.push(gltfMat);
    materialCache.set(key, idx);
    return idx;
  };

  const urdfTextureCache = new Map<string, LoadedTexture | null>();
  const resolveUrdfOverrideMat = (
    um: UrdfMaterial | undefined,
    fallback: LoadedMaterial,
  ): LoadedMaterial | undefined => {
    if (!um || (!um.rgba && !um.textureFilename)) return undefined;
    let baseColorTexture: LoadedTexture | undefined;
    if (um.textureFilename) {
      const cached = urdfTextureCache.get(um.textureFilename);
      if (cached !== undefined) {
        baseColorTexture = cached ?? undefined;
      } else {
        try {
          const abs = resolver.resolve(um.textureFilename).absPath;
          baseColorTexture = readTextureFile(abs, warnings);
        } catch (e) {
          warnings.push(`material texture "${um.textureFilename}": ${(e as Error).message}`);
        }
        urdfTextureCache.set(um.textureFilename, baseColorTexture ?? null);
      }
    }
    if (!um.rgba && !baseColorTexture) return undefined;
    const baseColorFactor: Vec4 = um.rgba
      ? [
          srgbToLinear(um.rgba[0]),
          srgbToLinear(um.rgba[1]),
          srgbToLinear(um.rgba[2]),
          Math.max(0, Math.min(1, um.rgba[3])),
        ]
      : [1, 1, 1, 1];
    return {
      name: um.name,
      baseColorFactor,
      metallicFactor: fallback.metallicFactor,
      roughnessFactor: fallback.roughnessFactor,
      ...(baseColorTexture ? {baseColorTexture} : {}),
    };
  };

  // Deduplicate identical glTF meshes (e.g., Go2's 4 legs sharing hip.dae / foot.dae).
  const gltfMeshCache = new Map<string, {meshIndex: number; triangles: number}>();
  let totalTriangles = 0;

  const emitGltfMesh = (
    item: UrdfVisualOrCollision,
    prims: LoadedPrimitive[],
    isCollision: boolean,
    label: string,
  ): number => {
    const overrideMat = isCollision
      ? DEFAULT_COLLISION_MATERIAL
      : resolveUrdfOverrideMat(item.material, DEFAULT_VISUAL_MATERIAL);

    let cacheKey: string | null = null;
    if (item.geometry.kind === 'mesh') {
      const matSig = overrideMat
        ? JSON.stringify([overrideMat.baseColorFactor, item.material?.textureFilename ?? null])
        : 'mesh-own';
      cacheKey = `${item.geometry.filename}|${item.geometry.scale.join(',')}|${isCollision ? 'col' : 'vis'}|${matSig}`;
      const hit = gltfMeshCache.get(cacheKey);
      if (hit) {
        totalTriangles += hit.triangles;
        return hit.meshIndex;
      }
    }

    const gltfPrims: Array<Record<string, unknown>> = [];
    let meshTris = 0;
    for (const p of prims) {
      const posAcc = pushFloatAccessor(p.positions, 'VEC3', true);
      const normAcc = pushFloatAccessor(p.normals, 'VEC3', false);
      const attrs: Record<string, number> = {POSITION: posAcc, NORMAL: normAcc};
      if (p.uvs) {
        attrs.TEXCOORD_0 = pushFloatAccessor(p.uvs, 'VEC2', false);
      }
      const idxAcc = pushIndexAccessor(p.indices, p.positions.length / 3);
      meshTris += Math.floor(p.indices.length / 3);
      // For COLLADA/OBJ meshes with embedded per-primitive materials, keep embedded materials unless
      // the primitive has no material (or this is a collision mesh). For STL/primitives, URDF material applies.
      const matToUse = isCollision
        ? DEFAULT_COLLISION_MATERIAL
        : p.material ?? overrideMat ?? DEFAULT_VISUAL_MATERIAL;
      const matIdx = getOrCreateMaterial(matToUse);
      gltfPrims.push({attributes: attrs, indices: idxAcc, material: matIdx});
    }

    const meshIndex = meshes.length;
    meshes.push({name: label, primitives: gltfPrims});
    totalTriangles += meshTris;
    if (cacheKey) gltfMeshCache.set(cacheKey, {meshIndex, triangles: meshTris});
    return meshIndex;
  };

  // 3. Emit glTF node hierarchy: RobotRoot -> rootLink -> ...
  const rootQuat = frontAxis === 'x' ? Q_ROS_TO_GLTF_FRONT_X : Q_ROS_TO_GLTF_FRONT_Z;
  const robotRootIndex = nodes.length;
  const robotRootNode: Record<string, unknown> = {
    name: urdf.robotName,
    rotation: rootQuat,
    children: [] as number[],
    extras: {
      semanticId: urdf.robotName,
      semanticType: 'robotics.robot',
      threeLive: {
        robotics: {
          version: 1,
          sourceFormat: 'urdf',
          sourceFrame: 'ros-rep103',
        },
      },
    },
  };
  nodes.push(robotRootNode);

  let linkCount = 0;
  let movableJointCount = 0;
  let mimicJointCount = 0;
  let frameCount = 0;

  const buildJointPayload = (j: UrdfJoint): Record<string, unknown> => {
    const out: Record<string, unknown> = {id: j.name, kind: j.kind};
    if (j.kind !== 'fixed') {
      out.axis = j.axis;
    }
    if (j.kind === 'revolute' || j.kind === 'prismatic') {
      out.lower = j.lower;
      out.upper = j.upper;
    }
    if (j.mimic) {
      out.mimic = {
        joint: j.mimic.joint,
        multiplier: j.mimic.multiplier,
        offset: j.mimic.offset,
      };
    }
    return out;
  };

  const buildXrJointPayload = (j: UrdfJoint, worldBindQuat: Vec4): Record<string, unknown> | null => {
    if (j.kind === 'fixed') return null;
    const type = j.kind === 'prismatic' ? 'slider' : 'hinge';
    const worldAxisRaw = quatRotate(worldBindQuat, j.axis);
    const alen = Math.hypot(worldAxisRaw[0], worldAxisRaw[1], worldAxisRaw[2]);
    const axis: Vec3 =
      alen > 1e-12 ? [worldAxisRaw[0] / alen, worldAxisRaw[1] / alen, worldAxisRaw[2] / alen] : [0, 1, 0];

    let limits: [number, number] | null = null;
    if (j.kind === 'revolute' && j.lower !== undefined && j.upper !== undefined) {
      const loDeg = radToDeg(j.lower);
      const hiDeg = radToDeg(j.upper);
      const cLo = Math.max(-360, Math.min(360, loDeg));
      const cHi = Math.max(-360, Math.min(360, hiDeg));
      if (Math.abs(cLo - loDeg) > 1e-6 || Math.abs(cHi - hiDeg) > 1e-6) {
        warnings.push(`joint "${j.name}": clamped xr.joint hinge limits [${loDeg.toFixed(1)}, ${hiDeg.toFixed(1)}] deg to [-360, 360]`);
      }
      limits = [cLo, cHi];
    } else if (j.kind === 'prismatic' && j.lower !== undefined && j.upper !== undefined) {
      const cLo = Math.max(-100, Math.min(100, j.lower));
      const cHi = Math.max(-100, Math.min(100, j.upper));
      if (Math.abs(cLo - j.lower) > 1e-6 || Math.abs(cHi - j.upper) > 1e-6) {
        warnings.push(`joint "${j.name}": clamped xr.joint slider limits [${j.lower}, ${j.upper}] m to [-100, 100]`);
      }
      limits = [cLo, cHi];
    }
    return {
      type,
      target: j.parent,
      anchor: [0, 0, 0],
      axis,
      limits,
      stiffness: 0,
      damping: 0.5,
      restLength: 0,
      motorSpeed: 0,
      motorMaxForce: 0,
    };
  };

  const isPureFrameLink = (linkName: string, incomingJoint: UrdfJoint | null): boolean => {
    if (incomingJoint === null || incomingJoint.kind !== 'fixed') return false;
    const link = urdf.links.get(linkName);
    if (!link) return false;
    const childJoints = urdf.childrenByLink.get(linkName) ?? [];
    return childJoints.length === 0 && link.visuals.length === 0 && link.collisions.length === 0;
  };

  const emitLink = (linkName: string, incomingJoint: UrdfJoint | null, parentWorldQuat: Vec4): number => {
    const link = urdf.links.get(linkName)!;
    const childJoints = urdf.childrenByLink.get(linkName) ?? [];

    // A fixed leaf link with no children, visuals, or collisions is a named coordinate frame (e.g. tool0).
    const isPureFrame = isPureFrameLink(linkName, incomingJoint);

    const node: Record<string, unknown> = {name: linkName};
    let localBindQuat: Vec4 = [0, 0, 0, 1];
    if (incomingJoint) {
      if (!isIdentityVec3(incomingJoint.origin.xyz)) {
        node.translation = [...incomingJoint.origin.xyz];
      }
      localBindQuat = quatFromUrdfRpy(...incomingJoint.origin.rpy);
      if (!isIdentityQuat(localBindQuat)) {
        node.rotation = localBindQuat;
      }
    }
    const worldBindQuat = quatNormalize(quatMul(parentWorldQuat, localBindQuat));

    const roboticsExt: Record<string, unknown> = {version: 1};
    if (isPureFrame) {
      roboticsExt.frame = true;
      frameCount++;
    } else {
      linkCount++;
    }
    if (incomingJoint) {
      roboticsExt.joint = buildJointPayload(incomingJoint);
      if (incomingJoint.kind !== 'fixed') {
        movableJointCount++;
        if (incomingJoint.mimic) mimicJointCount++;
      }
    }

    // Mirror pure fixed leaf frame children into parent link's `extras.frames` (for THREE.Frames compatibility).
    const mirroredFrames: Record<string, {position: Vec3; normal: Vec3; up: Vec3}> = Object.create(null);
    if (!isPureFrame) {
      for (const cj of childJoints) {
        if (isPureFrameLink(cj.child, cj)) {
          const fq = quatFromUrdfRpy(...cj.origin.rpy);
          mirroredFrames[cj.child] = {
            position: [...cj.origin.xyz],
            normal: quatRotate(fq, [0, 0, 1]),
            up: quatRotate(fq, [0, 1, 0]),
          };
        }
      }
    }

    const extras: Record<string, unknown> = {
      semanticId: linkName,
      semanticType: isPureFrame ? 'robotics.frame' : 'robotics.link',
      ...(Object.keys(mirroredFrames).length > 0 ? {frames: mirroredFrames} : {}),
      threeLive: {robotics: roboticsExt},
    };

    if (emitPhysics && incomingJoint) {
      const xrJoint = buildXrJointPayload(incomingJoint, worldBindQuat);
      if (xrJoint) {
        extras.xr = {joint: xrJoint};
        node.extensions = {ANDROID_xr_scenecore: {schemaVersion: 1, joint: xrJoint}};
        extensionsUsed.add('ANDROID_xr_scenecore');
      }
    }
    node.extras = extras;

    const nodeIndex = nodes.length;
    nodes.push(node);

    const children: number[] = [];

    // Emit visual mesh children (layer: "visual").
    for (let i = 0; i < link.visuals.length; i++) {
      const vis = link.visuals[i];
      const prims = preparedGeoms.get(vis);
      if (!prims || prims.length === 0) continue;
      const meshIndex = emitGltfMesh(vis, prims, false, `${linkName}__visual_${i}`);
      const vNode: Record<string, unknown> = {
        name: vis.name || `${linkName}__visual_${i}`,
        mesh: meshIndex,
        extras: {layer: 'visual'},
      };
      if (!isIdentityVec3(vis.origin.xyz)) vNode.translation = [...vis.origin.xyz];
      const q = quatFromUrdfRpy(...vis.origin.rpy);
      if (!isIdentityQuat(q)) vNode.rotation = q;
      children.push(nodes.length);
      nodes.push(vNode);
    }

    // Optional hidden collision mesh children (layer: "collision").
    if (includeCollision) {
      for (let i = 0; i < link.collisions.length; i++) {
        const col = link.collisions[i];
        const prims = preparedGeoms.get(col);
        if (!prims || prims.length === 0) continue;
        const meshIndex = emitGltfMesh(col, prims, true, `${linkName}__collision_${i}`);
        const cNode: Record<string, unknown> = {
          name: col.name || `${linkName}__collision_${i}`,
          mesh: meshIndex,
          extras: {layer: 'collision'},
          extensions: {KHR_node_visibility: {visible: false}},
        };
        extensionsUsed.add('KHR_node_visibility');
        if (!isIdentityVec3(col.origin.xyz)) cNode.translation = [...col.origin.xyz];
        const q = quatFromUrdfRpy(...col.origin.rpy);
        if (!isIdentityQuat(q)) cNode.rotation = q;
        children.push(nodes.length);
        nodes.push(cNode);
      }
    }

    // Emit child links/frames recursively.
    for (const cj of childJoints) {
      children.push(emitLink(cj.child, cj, worldBindQuat));
    }
    if (children.length > 0) {
      node.children = children;
    }
    return nodeIndex;
  };

  (robotRootNode.children as number[]).push(emitLink(urdf.rootLink, null, rootQuat));

  // 4. Pack final GLB 2.0 container (4-byte aligned JSON + BIN chunks).
  const binPad = (4 - (binByteLen % 4)) % 4;
  if (binPad > 0) {
    binChunks.push(new Uint8Array(binPad));
    binByteLen += binPad;
  }

  const gltf: Record<string, unknown> = {
    asset: {version: '2.0', generator: 'three-live-urdf 0.1.0'},
    scene: 0,
    scenes: [{name: urdf.robotName, nodes: [robotRootIndex]}],
    nodes,
    ...(meshes.length > 0 ? {meshes} : {}),
    ...(materials.length > 0 ? {materials} : {}),
    ...(textures.length > 0 ? {textures} : {}),
    ...(images.length > 0 ? {images} : {}),
    ...(accessors.length > 0 ? {accessors} : {}),
    ...(bufferViews.length > 0 ? {bufferViews} : {}),
    ...(binByteLen > 0 ? {buffers: [{byteLength: binByteLen}]} : {}),
    ...(extensionsUsed.size > 0 ? {extensionsUsed: [...extensionsUsed].sort()} : {}),
  };

  const rawJson = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const jsonChunkLen = rawJson.byteLength + jsonPad;
  const hasBin = binByteLen > 0;
  const totalLen = 12 + 8 + jsonChunkLen + (hasBin ? 8 + binByteLen : 0);
  if (totalLen > 0xffff_fffc) {
    throw new Error(`output GLB size (${totalLen} bytes) exceeds 4 GiB binary GLB 2.0 container limit`);
  }

  const glb = new Uint8Array(totalLen);
  const dv = new DataView(glb.buffer);
  // Header
  glb[0] = 0x67; glb[1] = 0x6c; glb[2] = 0x54; glb[3] = 0x46; // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  // JSON chunk
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(rawJson, 20);
  for (let i = 0; i < jsonPad; i++) glb[20 + rawJson.byteLength + i] = 0x20; // space pad
  // BIN chunk
  if (hasBin) {
    const binHeaderOff = 20 + jsonChunkLen;
    dv.setUint32(binHeaderOff, binByteLen, true);
    dv.setUint32(binHeaderOff + 4, 0x004e4942, true); // "BIN\0"
    let cursor = binHeaderOff + 8;
    for (const chunk of binChunks) {
      glb.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
  }

  return {
    glb,
    stats: {
      robotName: urdf.robotName,
      linkCount,
      movableJointCount,
      mimicJointCount,
      frameCount,
      meshCount: meshes.length,
      triangleCount: totalTriangles,
      glbBytes: glb.byteLength,
      warnings,
    },
  };
}
