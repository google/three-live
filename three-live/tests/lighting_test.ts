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

import {
  AOBaker,
  bakeSceneAO,
  bakeUsdzMeshesAO,
  computeVertexAO,
  installAOBakerExtension,
  subdivideGeometryAdaptive,
} from '../src/ao-baker';
import {buildFlatBVH, MAX_BVH_DEPTH, MAX_BVH_TRIANGLES} from '../src/bvh';
import {mat4Create, mat4Perspective} from '../src/math';
import {getSharedRegistry} from '../src/plugin';
import {
  extractProjectionParams,
  getLightingAOStats,
  lightingPlugin,
  normalizeAmbientOcclusionMode,
  normalizeAmbientOcclusionQuality,
  resolveAmbientOcclusionIntensity,
  resolveAmbientOcclusionRadius,
  resolveGTAOQualityConfig,
  screenSpaceAOShaderChunk,
  SSAO_TEXTURE_UNIT,
  webgpuSsaoProvider,
  WGSL_BLUR_SHADER,
  WGSL_GTAO_SHADER,
} from '../src/plugins/lighting';
import {
  SHADOW_DEPTH_TEXTURE_UNIT,
  SHADOW_MAP_TEXTURE_UNIT,
} from '../src/plugins/shadow-maps';
import THREE from '../src/three-author';
import {glbToUSDZ, sceneToGLB, sceneToUSDZ} from '../src/three-convert';
import {ThreeLiveElement} from '../src/three-live-element';
import {parseGLB, registerPlugin} from '../src/three-view';
import {
  SCENE_PBR_WGSL,
  SCENE_SHADOW_DEPTH_WGSL,
  SCENE_UNIFORM_BYTES,
  writeSceneUniforms,
  writeShadowSliceUniforms,
} from '../src/webgpu/shaders';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}`);
    failed++;
  }
}

function bruteForceRay(
  pos: Float32Array,
  idx: Uint32Array,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tMin: number,
  tMax: number,
): number {
  let best = Infinity;
  const eps = 1e-8;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3,
      b = idx[t + 1] * 3,
      c = idx[t + 2] * 3;
    const x0 = pos[a],
      y0 = pos[a + 1],
      z0 = pos[a + 2];
    const e1x = pos[b] - x0,
      e1y = pos[b + 1] - y0,
      e1z = pos[b + 2] - z0;
    const e2x = pos[c] - x0,
      e2y = pos[c + 1] - y0,
      e2z = pos[c + 2] - z0;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < eps) continue;
    const inv = 1 / det;
    const tx = ox - x0,
      ty = oy - y0,
      tz = oz - z0;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist >= tMin && dist < tMax && dist < best) best = dist;
  }
  return best;
}

function makeMockGl() {
  const rec = {
    programs: 0,
    deletedPrograms: 0,
    textures: 0,
    deletedTextures: 0,
    fbos: 0,
    deletedFbos: 0,
    vaos: 0,
    deletedVaos: 0,
    buffers: 0,
    deletedBuffers: 0,
    drawArrays: 0,
    drawElements: 0,
    drawElementsInstanced: 0,
    cullEnabled: false,
    depthEnabled: true,
    activeTexUnit: 0,
    boundTextures: new Map<number, unknown>(),
    uniforms: new Map<string, unknown>(),
    fboBinds: [] as unknown[],
  };
  const prevFbo = {id: 'main-fbo'};
  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    TEXTURE_2D: 3553,
    TEXTURE0: 33984,
    TEXTURE1: 33985,
    DEPTH_COMPONENT24: 33190,
    DEPTH_COMPONENT: 6402,
    UNSIGNED_INT: 5125,
    UNSIGNED_BYTE: 5121,
    FLOAT: 5126,
    R8: 33321,
    RED: 6403,
    NEAREST: 9728,
    LINEAR: 9729,
    CLAMP_TO_EDGE: 33071,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    FRAMEBUFFER: 36160,
    FRAMEBUFFER_BINDING: 36006,
    FRAMEBUFFER_COMPLETE: 36053,
    DEPTH_ATTACHMENT: 36096,
    COLOR_ATTACHMENT0: 36064,
    DEPTH_BUFFER_BIT: 256,
    DEPTH_TEST: 2929,
    BLEND: 3042,
    CULL_FACE: 2884,
    BACK: 1029,
    NONE: 0,
    VIEWPORT: 2978,
    TRIANGLES: 4,
    ARRAY_BUFFER: 34962,
    STATIC_DRAW: 35044,
    canvas: {width: 400, height: 300},
    createShader: () => ({s: 1}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({p: ++rec.programs}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {
      rec.deletedPrograms++;
    },
    useProgram: () => {},
    getUniformLocation: (_p: unknown, name: string) => ({name}),
    createTexture: () => ({t: ++rec.textures}),
    deleteTexture: () => {
      rec.deletedTextures++;
    },
    createFramebuffer: () => ({f: ++rec.fbos}),
    deleteFramebuffer: () => {
      rec.deletedFbos++;
    },
    createVertexArray: () => ({v: ++rec.vaos}),
    deleteVertexArray: () => {
      rec.deletedVaos++;
    },
    createBuffer: () => ({b: ++rec.buffers}),
    deleteBuffer: () => {
      rec.deletedBuffers++;
    },
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    bindVertexArray: () => {},
    activeTexture: (unit: number) => {
      rec.activeTexUnit = unit;
    },
    bindTexture: (_target: number, tex: unknown) => {
      rec.boundTextures.set(rec.activeTexUnit, tex);
    },
    texImage2D: () => {},
    texParameteri: () => {},
    bindFramebuffer: (_target: number, fbo: unknown) => {
      rec.fboBinds.push(fbo);
    },
    framebufferTexture2D: () => {},
    drawBuffers: () => {},
    checkFramebufferStatus: () => 36053,
    getParameter: (p: number) => {
      if (p === 36006) return prevFbo;
      if (p === 2978) return new Int32Array([0, 0, 400, 300]);
      return null;
    },
    viewport: () => {},
    colorMask: () => {},
    depthMask: () => {},
    enable: (cap: number) => {
      if (cap === 2884) rec.cullEnabled = true;
      if (cap === 2929) rec.depthEnabled = true;
    },
    disable: (cap: number) => {
      if (cap === 2884) rec.cullEnabled = false;
      if (cap === 2929) rec.depthEnabled = false;
    },
    cullFace: () => {},
    clear: () => {},
    uniform1i: (loc: {name: string}, v: number) => {
      if (loc) rec.uniforms.set(loc.name, v);
    },
    uniform1f: (loc: {name: string}, v: number) => {
      if (loc) rec.uniforms.set(loc.name, v);
    },
    uniform2f: (loc: {name: string}, a: number, b: number) => {
      if (loc) rec.uniforms.set(loc.name, [a, b]);
    },
    uniform4f: (
      loc: {name: string},
      a: number,
      b: number,
      c: number,
      d: number,
    ) => {
      if (loc) rec.uniforms.set(loc.name, [a, b, c, d]);
    },
    uniformMatrix4fv: () => {},
    drawArrays: () => {
      rec.drawArrays++;
    },
    drawElements: () => {
      rec.drawElements++;
    },
    drawElementsInstanced: () => {
      rec.drawElementsInstanced++;
    },
    drawArraysInstanced: () => {},
  };
  return {gl: gl as unknown as WebGL2RenderingContext, rec, prevFbo};
}

function makeMockGpuDevice() {
  const rec = {
    shaderModules: [] as string[],
    pipelines: 0,
    buffers: 0,
    destroyedBuffers: 0,
    textures: 0,
    destroyedTextures: 0,
    bindGroups: 0,
    renderPasses: 0,
    draws: 0,
    writes: 0,
  };
  const device = {
    createShaderModule: (d: {code: string}) => {
      rec.shaderModules.push(d.code);
      return {code: d.code};
    },
    createBindGroupLayout: (d: unknown) => ({bgl: d}),
    createPipelineLayout: (d: unknown) => ({pl: d}),
    createRenderPipeline: (d: unknown) => ({pipe: ++rec.pipelines, d}),
    createBuffer: (d: unknown) => ({
      buf: ++rec.buffers,
      d,
      destroy: () => {
        rec.destroyedBuffers++;
      },
    }),
    createTexture: (d: unknown) => ({
      tex: ++rec.textures,
      d,
      createView: () => ({viewOf: rec.textures}),
      destroy: () => {
        rec.destroyedTextures++;
      },
    }),
    createBindGroup: (d: unknown) => ({bg: ++rec.bindGroups, d}),
    queue: {
      writeBuffer: () => {
        rec.writes++;
      },
    },
  };
  const encoder = {
    beginRenderPass: () => {
      rec.renderPasses++;
      return {
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {
          rec.draws++;
        },
        end: () => {},
      };
    },
  };
  return {device, encoder, rec};
}

console.log('=== Testing three-live-lighting (SAH BVH, AOBaker, WebGL2 & WebGPU GTAO) ===');

// ---------------------------------------------------------------------------
// 1. FlatBVH brute-force parity & malformed-geometry resilience
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(6, 0.2, 6),
    new THREE.MeshStandardMaterial({color: 0xdddddd}),
  );
  floor.position.set(0, -0.1, 0);
  const block1 = new THREE.Mesh(
    new THREE.BoxGeometry(1, 2, 1),
    new THREE.MeshStandardMaterial({color: 0xcccccc}),
  );
  block1.position.set(-1, 1, 0);
  const block2 = new THREE.Mesh(
    new THREE.SphereGeometry(0.6, 12, 8),
    new THREE.MeshStandardMaterial({color: 0xbbbbbb}),
  );
  block2.position.set(1.2, 0.6, 0.5);
  scene.add(floor, block1, block2);
  scene.updateMatrixWorld(true);

  const verts: number[] = [];
  const inds: number[] = [];
  let vOff = 0;
  for (const m of [floor, block1, block2]) {
    const p = m.geometry.getAttribute('position')!.array as Float32Array;
    const idx = m.geometry.index!.array;
    const e = m.matrixWorld.elements;
    const vc = p.length / 3;
    for (let i = 0; i < vc; i++) {
      const x = p[i * 3],
        y = p[i * 3 + 1],
        z = p[i * 3 + 2];
      verts.push(
        e[0] * x + e[4] * y + e[8] * z + e[12],
        e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14],
      );
    }
    for (let i = 0; i < idx.length; i++) inds.push(idx[i] + vOff);
    vOff += vc;
  }
  const posArr = new Float32Array(verts);
  const idxArr = new Uint32Array(inds);
  const bvh = buildFlatBVH(posArr, idxArr);

  assert(
    bvh.triangleCount > 50 && bvh.nodeCount > 1 && MAX_BVH_DEPTH === 32,
    `FlatBVH builds SAH tree (${bvh.triangleCount} tris, ${bvh.nodeCount} nodes)`,
  );
  assert(MAX_BVH_TRIANGLES === 300_000, 'MAX_BVH_TRIANGLES matches 300k cap');

  let mismatches = 0;
  let hits = 0;
  for (let r = 0; r < 120; r++) {
    const a = r * 1.6180339887;
    const ox = Math.cos(a) * 3.5;
    const oy = 0.2 + ((r * 0.37) % 2.4);
    const oz = Math.sin(a) * 3.5;
    const tx = Math.sin(a * 2.1) * 1.4;
    const ty = 0.5;
    const tz = Math.cos(a * 1.7) * 1.4;
    let dx = tx - ox,
      dy = ty - oy,
      dz = tz - oz;
    const len = Math.hypot(dx, dy, dz);
    dx /= len;
    dy /= len;
    dz /= len;

    const ref = bruteForceRay(posArr, idxArr, ox, oy, oz, dx, dy, dz, 1e-4, 20);
    const bvhDist = bvh.intersectDistance(ox, oy, oz, dx, dy, dz, 1e-4, 20);
    const bvhAny = bvh.intersectAny(ox, oy, oz, dx, dy, dz, 1e-4, 20);
    const bvhHit = bvh.intersectClosest(ox, oy, oz, dx, dy, dz, 1e-4, 20);

    if (ref < Infinity) {
      hits++;
      if (!bvhAny || !bvhHit || Math.abs(bvhDist - ref) > 1e-4 || Math.abs(bvhHit.t - ref) > 1e-4) {
        mismatches++;
      }
    } else if (bvhAny || bvhHit !== null || bvhDist !== -1) {
      mismatches++;
    }
  }
  assert(
    hits > 20 && mismatches === 0,
    `FlatBVH matches brute-force Möller-Trumbore across 120 rays (${hits} hits, ${mismatches} mismatches)`,
  );

  // Degenerate / NaN / empty inputs
  const emptyBvh = buildFlatBVH(new Float32Array(0), new Uint32Array(0));
  assert(
    emptyBvh.triangleCount === 0 &&
      !emptyBvh.intersectAny(0, 0, 0, 0, 1, 0, 0, 10),
    'Empty FlatBVH returns safe miss',
  );
  const badPos = new Float32Array([0, 0, 0, NaN, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const badIdx = new Uint32Array([0, 1, 2, 3, 4, 5, 0, 1, 99]);
  const badBvh = buildFlatBVH(badPos, badIdx);
  assert(
    badBvh.triangleCount === 0,
    'FlatBVH filters NaN, degenerate, and out-of-range triangles safely',
  );
}

// ---------------------------------------------------------------------------
// 2. Adaptive subdivision watertightness, groups, and vertex budget cap
// ---------------------------------------------------------------------------
{
  const geo = new THREE.BoxGeometry(4, 4, 4);
  const ident = mat4Create();
  const initialVerts = geo.getAttribute('position')!.count;
  const didSub = subdivideGeometryAdaptive(geo, ident, 1.0, 2, 5000);
  const finalVerts = geo.getAttribute('position')!.count;
  assert(
    didSub && finalVerts > initialVerts && finalVerts <= 5000,
    `Adaptive subdivision increases vertex density (${initialVerts} -> ${finalVerts}) within cap`,
  );
  assert(
    geo.getAttribute('uv')!.count === finalVerts &&
      geo.getAttribute('normal')!.count === finalVerts,
    'Adaptive subdivision interpolates UV and unit normals per vertex',
  );
  // Multi-material groups preserved
  assert(
    Array.isArray(geo.groups) && geo.groups.length === 6,
    'Adaptive subdivision preserves BoxGeometry multi-material groups (6 faces)',
  );
  const sumGroupCounts = geo.groups.reduce((s: number, g: {count: number}) => s + g.count, 0);
  assert(
    sumGroupCounts === geo.index!.count,
    'Subdivided multi-material group index counts cover full index buffer',
  );

  // Hard cap check: tiny budget stops early without exceeding ceiling
  const bigPlane = new THREE.PlaneGeometry(20, 20, 1, 1);
  subdivideGeometryAdaptive(bigPlane, ident, 0.1, 4, 25);
  assert(
    bigPlane.getAttribute('position')!.count <= 25,
    `Adaptive subdivision enforces strict vertex cap (${bigPlane.getAttribute('position')!.count} <= 25)`,
  );
}

// ---------------------------------------------------------------------------
// 3. AOBaker corner darkening, shared-geo cloning, idempotency, GLB + USDZ export
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const floorMat = new THREE.MeshStandardMaterial({color: 0xffffff});
  const wallMat = new THREE.MeshStandardMaterial({color: 0xe2e8f0});

  const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 4), floorMat);
  floor.name = 'Floor';
  floor.position.set(0, -0.1, 0);

  const backWall = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2), wallMat);
  backWall.name = 'BackWall';
  backWall.position.set(0, 1.5, -1.9);

  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3, 4), wallMat);
  leftWall.name = 'LeftWall';
  leftWall.position.set(-1.9, 1.5, 0);

  // Two small cubes sharing ONE geometry instance: one tucked in the corner,
  // one out in the open.
  const sharedCubeGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
  const cornerCube = new THREE.Mesh(
    sharedCubeGeo,
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  cornerCube.name = 'CornerCube';
  cornerCube.position.set(-1.55, 0.2, -1.55);

  const openCube = new THREE.Mesh(
    sharedCubeGeo,
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  openCube.name = 'OpenCube';
  openCube.position.set(1.5, 0.2, 1.5);

  // Opt-out mesh
  const skyProp = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.3, 0.3),
    new THREE.MeshStandardMaterial({color: 0xffcc00}),
  );
  skyProp.name = 'NoBake';
  skyProp.position.set(0, 2.5, 0);
  skyProp.userData = {aoBake: false};

  scene.add(floor, backWall, leftWall, cornerCube, openCube, skyProp);

  const res = AOBaker.bake(scene, {
    samples: 24,
    radius: 1.0,
    maxEdgeLength: 0.6,
    maxSubdivisionLevels: 2,
  });
  assert(
    res.meshCount === 5 && res.vertexCount > 0 && res.subdividedMeshes >= 3,
    `AOBaker baked 5 meshes (excluded aoBake:false) with ${res.subdividedMeshes} subdivided meshes`,
  );
  assert(!res.usedNativeKernel, 'Browser/Node path uses pure-TS BVH fallback when native hook absent');
  assert(
    cornerCube.geometry !== openCube.geometry,
    'AOBaker clones shared geometries per instance so corner & open cubes shade independently',
  );
  assert(
    !skyProp.geometry.getAttribute('color'),
    'Mesh with userData.aoBake === false is untouched',
  );

  // Compare corner vs open cube average vertex AO brightness
  const avgColor = (m: typeof cornerCube) => {
    const c = m.geometry.getAttribute('color')!.array as Float32Array;
    let s = 0;
    for (let i = 0; i < c.length; i += 3) s += c[i];
    return s / (c.length / 3);
  };
  const cornerAvg = avgColor(cornerCube);
  const openAvg = avgColor(openCube);
  assert(
    cornerAvg < openAvg - 0.1,
    `Corner cube is strictly darker than open cube (${cornerAvg.toFixed(3)} < ${openAvg.toFixed(3)})`,
  );
  assert(
    floorMat.vertexColors === true && wallMat.vertexColors === true,
    'AOBaker sets material.vertexColors = true for GLB/USDZ export',
  );

  // Repeated bake must NOT double-darken (_aoBaseColor preserved)
  const firstCornerAvg = cornerAvg;
  AOBaker.bake(scene, {
    samples: 24,
    radius: 1.0,
    maxEdgeLength: 0,
  });
  const secondCornerAvg = avgColor(cornerCube);
  assert(
    Math.abs(secondCornerAvg - firstCornerAvg) < 0.02,
    `Repeated AOBaker.bake does not double-darken (${firstCornerAvg.toFixed(3)} vs ${secondCornerAvg.toFixed(3)})`,
  );

  // GLB + USDZ export verification
  const glbBuf = sceneToGLB(scene);
  const parsed = parseGLB(glbBuf);
  const gltfMeshes = (parsed.gltf.meshes ?? []) as Array<{
    name?: string;
    primitives: Array<{attributes: Record<string, number>}>;
  }>;
  const floorGltf = gltfMeshes.find((m) => m.name === 'Floor');
  assert(
    Boolean(floorGltf && floorGltf.primitives[0]?.attributes?.COLOR_0 !== undefined),
    'Exported GLB includes COLOR_0 vertex attribute for baked AO',
  );
  const usdzBuf = glbToUSDZ(glbBuf);
  const usdzText = new TextDecoder().decode(new Uint8Array(usdzBuf));
  assert(
    usdzText.includes('primvars:displayColor'),
    'Exported USDZ includes primvars:displayColor for RealityKit/Quick Look parity',
  );

  // Native hook delegation + error fallback
  const g = globalThis as Record<string, unknown>;
  let hookCalled = 0;
  g['__three_live_native_ao_bake__'] = (
    _op: Float32Array,
    _oi: Uint32Array,
    qp: Float32Array,
  ) => {
    hookCalled++;
    const out = new Float32Array(qp.length / 3);
    out.fill(0.42);
    return out;
  };
  const nativeOut = computeVertexAO(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    new Uint32Array([0, 1, 2]),
    new Float32Array([0, 0, 0, 1, 0, 0]),
    new Float32Array([0, 0, 1, 0, 0, 1]),
    8,
    0.5,
  );
  assert(
    hookCalled === 1 && nativeOut.usedNative && Math.abs(nativeOut.ao[0] - 0.42) < 1e-5,
    'computeVertexAO delegates to globalThis.__three_live_native_ao_bake__ when present',
  );
  g['__three_live_native_ao_bake__'] = () => {
    throw new Error('simulated native error');
  };
  const fallbackOut = computeVertexAO(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    new Uint32Array([0, 1, 2]),
    new Float32Array([0, 0, 0]),
    new Float32Array([0, 0, 1]),
    8,
    0.5,
  );
  delete g['__three_live_native_ao_bake__'];
  assert(
    !fallbackOut.usedNative && fallbackOut.ao[0] >= 0 && fallbackOut.ao[0] <= 1,
    'computeVertexAO falls back cleanly to pure TS when native hook throws',
  );
}

// ---------------------------------------------------------------------------
// 4. WebGL2 lightingPlugin: registration, GTAO pass, cache, cutaway, bake, cleanup
// ---------------------------------------------------------------------------
{
  registerPlugin(lightingPlugin);
  const reg = getSharedRegistry();
  assert(
    reg.screenSpaceAOShader === screenSpaceAOShaderChunk &&
      reg.webgpuSsaoProvider === webgpuSsaoProvider,
    'lightingPlugin registers screenSpaceAOShader and webgpuSsaoProvider on shared registry',
  );
  assert(
    SSAO_TEXTURE_UNIT === 11 &&
      SSAO_TEXTURE_UNIT !== SHADOW_MAP_TEXTURE_UNIT &&
      SSAO_TEXTURE_UNIT !== SHADOW_DEPTH_TEXTURE_UNIT,
    'SSAO_TEXTURE_UNIT (11) does not collide with shadow texture units (9, 10)',
  );

  // Worker installer attaches THREE.AOBaker onto arbitrary namespace
  const fakeThree: Record<string, unknown> = {};
  installAOBakerExtension(fakeThree);
  assert(
    typeof (fakeThree.AOBaker as {bake?: unknown})?.bake === 'function',
    'installAOBakerExtension installs THREE.AOBaker without external module dependencies',
  );

  // Normalization & quality helpers
  assert(
    normalizeAmbientOcclusionMode('GTAO') === 'gtao' &&
      normalizeAmbientOcclusionMode('bake') === 'bake' &&
      normalizeAmbientOcclusionMode('auto') === 'auto' &&
      normalizeAmbientOcclusionMode('invalid') === 'off',
    'normalizeAmbientOcclusionMode validates all modes and defaults to off',
  );
  assert(
    normalizeAmbientOcclusionQuality('HIGH') === 'high' &&
      normalizeAmbientOcclusionQuality('low') === 'low' &&
      normalizeAmbientOcclusionQuality('bad') === 'medium',
    'normalizeAmbientOcclusionQuality defaults to medium',
  );
  assert(
    resolveAmbientOcclusionIntensity(undefined) === 1.0 &&
      resolveAmbientOcclusionIntensity(5) === 2.0 &&
      resolveAmbientOcclusionIntensity(-1) === 0,
    'resolveAmbientOcclusionIntensity clamps to [0, 2]',
  );
  assert(
    Math.abs(resolveAmbientOcclusionRadius('auto', 5) - 0.4) < 1e-6 &&
      resolveAmbientOcclusionRadius(2.5, 5) === 2.5,
    'resolveAmbientOcclusionRadius derives auto from sceneRadius and respects explicit meters',
  );
  const stereoQ = resolveGTAOQualityConfig('high', true);
  assert(
    stereoQ.dirs === 2 && stereoQ.steps === 3 && stereoQ.halfRes === true,
    'WebXR stereo automatically downgrades GTAO quality to low half-res',
  );

  const proj = mat4Perspective(mat4Create(), Math.PI / 4, 4 / 3, 0.1, 100);
  const ep = extractProjectionParams(proj);
  assert(
    !ep.isOrtho && Math.abs(ep.p0 - proj[0]) < 1e-6 && Math.abs(ep.p14 - proj[14]) < 1e-6,
    'extractProjectionParams extracts perspective P0, P5, P10, P14 accurately',
  );

  // Mock WebGL2 full pass, cache hit, cutaway culling, Unit 11 binding, and cleanup
  const {gl, rec, prevFbo} = makeMockGl();
  let recompileCount = 0;
  const opaquePrim = {
    vao: {id: 'vao-1'},
    indices: new Uint16Array([0, 1, 2]),
    indexCount: 3,
    indexType: 5123,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    doubleSided: false,
    alphaMode: 'OPAQUE',
  };
  const cutawayPrim = {
    vao: {id: 'vao-cut'},
    indices: new Uint16Array([0, 1, 2]),
    indexCount: 3,
    indexType: 5123,
    positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]),
    doubleSided: true,
    alphaMode: 'OPAQUE',
  };
  const viewer: Record<string, unknown> = {
    gl,
    ambientOcclusion: 'gtao',
    ambientOcclusionIntensity: 1.0,
    ambientOcclusionQuality: 'medium',
    projMatrix: proj,
    activeProjMatrix: proj,
    activeViewport: [0, 0, 400, 300] as [number, number, number, number],
    modelRootMatrix: mat4Create(),
    bounds: {center: [0, 0, 0], radius: 2},
    currDistance: 4,
    currPhi: 0,
    currTheta: 0,
    cutawayEnabled: true,
    meshes: [
      {
        name: 'Opaque',
        visible: true,
        transform: mat4Create(),
        primitives: [opaquePrim],
      },
      {
        name: 'FrontWall',
        visible: true,
        transform: mat4Create(),
        extras: {xr: {cutaway: [0, 0, 1]}},
        primitives: [cutawayPrim],
      },
    ],
    recompileRenderProgram: () => {
      recompileCount++;
    },
  };
  const vp = new Float32Array(proj);

  lightingPlugin.onBeforeDrawScene!(viewer, gl, vp);
  const stats1 = getLightingAOStats(viewer);
  assert(
    stats1.activeBackend === 'webgl2-gtao' &&
      stats1.gtaoPasses === 1 &&
      stats1.width === 200 &&
      stats1.height === 150,
    'WebGL2 GTAO executes half-res depth prepass + GTAO + 2-pass blur',
  );
  assert(
    rec.drawElements === 1 && rec.drawArrays === 3,
    `Depth prepass culled cutaway front wall (1 drawElement) and ran 3 fullscreen passes (${rec.drawArrays} draws)`,
  );
  assert(
    rec.fboBinds[rec.fboBinds.length - 1] === prevFbo && !rec.cullEnabled && rec.depthEnabled,
    'WebGL2 GTAO cleanly restores previous FBO, CULL_FACE=false, and DEPTH_TEST=true',
  );
  assert(recompileCount === 1, 'lightingPlugin triggers render program recompile once');

  // Bind shader chunk -> Unit 11
  const fakeUniforms = {
    uSsaoTex: {name: 'uSsaoTex'},
    uSsaoIntensity: {name: 'uSsaoIntensity'},
    uSsaoViewport: {name: 'uSsaoViewport'},
  };
  screenSpaceAOShaderChunk.bind(gl, fakeUniforms as never, viewer, [0, 0, 400, 300]);
  assert(
    rec.activeTexUnit === 33984 + SSAO_TEXTURE_UNIT &&
      rec.uniforms.get('uSsaoTex') === SSAO_TEXTURE_UNIT &&
      rec.uniforms.get('uSsaoIntensity') === 1.0,
    'screenSpaceAOShaderChunk binds blurred AO texture to unit 11',
  );

  // Second identical frame hits FNV-1a digest cache
  lightingPlugin.onBeforeDrawScene!(viewer, gl, vp);
  const stats2 = getLightingAOStats(viewer);
  assert(
    stats2.gtaoPasses === 1 && stats2.cacheHits === 1,
    'Static camera orbit hits FNV-1a GTAO digest cache with 0 GPU passes',
  );

  // Toggling cutaway invalidates cache and draws both meshes
  viewer.cutawayEnabled = false;
  lightingPlugin.onBeforeDrawScene!(viewer, gl, vp);
  assert(
    getLightingAOStats(viewer).gtaoPasses === 2 && rec.drawElements === 3,
    'Disabling cutaway invalidates GTAO digest and renders previously cut-away wall',
  );

  // Host bake mode + restore on off
  viewer.ambientOcclusion = 'bake';
  lightingPlugin.onBeforeDrawScene!(viewer, gl, vp);
  assert(
    getLightingAOStats(viewer).activeBackend === 'bake' &&
      getLightingAOStats(viewer).bakedVertices === 6 &&
      Boolean((opaquePrim as {colors?: Float32Array}).colors) &&
      rec.buffers === 2,
    'ambient-occlusion="bake" computes and uploads host vertex AO buffers',
  );
  viewer.ambientOcclusion = 'off';
  lightingPlugin.onBeforeDrawScene!(viewer, gl, vp);
  assert(
    getLightingAOStats(viewer).activeBackend === 'off' &&
      (opaquePrim as {colors?: Float32Array | null}).colors === null,
    'Switching ambient-occlusion to "off" restores original vertex colors',
  );

  // Cleanup on destroy releases every GPU object
  lightingPlugin.onDestroy!(gl, viewer);
  assert(
    rec.deletedPrograms === rec.programs &&
      rec.deletedTextures === rec.textures &&
      rec.deletedFbos === rec.fbos &&
      rec.deletedVaos === rec.vaos &&
      rec.deletedBuffers === rec.buffers,
    'onDestroy deletes all WebGL2 programs, textures, FBOs, VAOs, and host bake buffers with zero leaks',
  );
}

// ---------------------------------------------------------------------------
// 5. WebGPU GTAO provider, WGSL validation, bind-group caching, and uniforms
// ---------------------------------------------------------------------------
{
  assert(
    WGSL_GTAO_SHADER.includes('texture_depth_2d') &&
      WGSL_GTAO_SHADER.includes('textureLoad(depthTex') &&
      WGSL_BLUR_SHADER.includes('textureLoad(depthTex'),
    'WebGPU GTAO and blur WGSL shaders use non-filterable textureLoad on texture_depth_2d',
  );
  assert(
    SCENE_PBR_WGSL.includes('@group(0) @binding(6) var ssaoTex: texture_2d<f32>;') &&
      SCENE_PBR_WGSL.includes('textureSampleLevel(ssaoTex, linSampler, ssaoUV, 0.0).r') &&
      SCENE_SHADOW_DEPTH_WGSL.includes('shd.flags.y == 0u'),
    'WebGPU PBR and depth WGSL shaders expose binding 6 ssaoTex (uniform control flow) and allOpaque depth mode',
  );
  assert(
    SCENE_UNIFORM_BYTES === 800,
    'WebGPU SceneUniforms stays exactly 800 bytes with zero buffer growth',
  );

  // Verify SceneUniforms ssao packing into hemiSky.w / hemiGround.w / hemiAxis.w
  const uBuf = new ArrayBuffer(SCENE_UNIFORM_BYTES);
  writeSceneUniforms(uBuf, {
    vp: mat4Create(),
    modelRoot: mat4Create(),
    eyePos: [0, 1, 3],
    exposure: 1,
    envIntensity: 1,
    toneMappingIndex: 0,
    lights: [],
    hasEnvMap: false,
    isRightEye: false,
    ssao: {intensity: 1.25, invWidth: 1 / 800, invHeight: 1 / 600},
  });
  const f32 = new Float32Array(uBuf);
  assert(
    Math.abs(f32[43] - 1 / 800) < 1e-6 &&
      Math.abs(f32[47] - 1 / 600) < 1e-6 &&
      Math.abs(f32[51] - 1.25) < 1e-6,
    'writeSceneUniforms packs ssao invWidth/invHeight/intensity into f32[43/47/51]',
  );

  const shdBuf = new ArrayBuffer(176);
  writeShadowSliceUniforms(shdBuf, mat4Create(), mat4Create(), [0, 1, 0], 0, null, true);
  assert(
    new Uint32Array(shdBuf)[41] === 1,
    'writeShadowSliceUniforms sets u32[41] = 1 for allOpaque AO depth prepass',
  );

  const {device, encoder, rec} = makeMockGpuDevice();
  const gpuViewer = {
    ambientOcclusion: 'gtao',
    ambientOcclusionIntensity: 1.1,
    ambientOcclusionQuality: 'medium',
  };
  const en = webgpuSsaoProvider.isEnabled(gpuViewer);
  assert(
    en.enabled && en.halfRes && Math.abs(en.intensity - 1.1) < 1e-6,
    'webgpuSsaoProvider.isEnabled resolves mode, halfRes, and intensity',
  );

  const depthView1 = {id: 'depth-view-1'};
  const proj = mat4Perspective(mat4Create(), Math.PI / 4, 16 / 9, 0.1, 100);
  const outView1 = webgpuSsaoProvider.render({
    device,
    encoder,
    viewer: gpuViewer,
    depthView: depthView1,
    depthWidth: 320,
    depthHeight: 180,
    projMatrix: proj,
    viewport: [0, 0, 640, 360],
    sceneRadius: 2,
  });
  assert(
    Boolean(outView1) &&
      rec.pipelines === 2 &&
      rec.textures === 2 &&
      rec.bindGroups === 3 &&
      rec.renderPasses === 3 &&
      rec.draws === 3,
    'webgpuSsaoProvider creates 2 pipelines, 2 r8unorm textures, 3 bind groups, and runs 3 passes',
  );

  // Frame 2 with same depthView reuses cached bind groups (0 new bind groups!)
  webgpuSsaoProvider.render({
    device,
    encoder,
    viewer: gpuViewer,
    depthView: depthView1,
    depthWidth: 320,
    depthHeight: 180,
    projMatrix: proj,
    viewport: [0, 0, 640, 360],
    sceneRadius: 2,
  });
  assert(
    rec.bindGroups === 3 && rec.textures === 2 && rec.renderPasses === 6,
    'webgpuSsaoProvider caches bind groups across frames with zero per-frame allocations',
  );

  // Resize destroys old r8unorm targets and allocates fresh ones
  webgpuSsaoProvider.render({
    device,
    encoder,
    viewer: gpuViewer,
    depthView: {id: 'depth-view-2'},
    depthWidth: 400,
    depthHeight: 225,
    projMatrix: proj,
    viewport: [0, 0, 800, 450],
    sceneRadius: 2,
  });
  assert(
    rec.destroyedTextures === 2 && rec.textures === 4 && rec.bindGroups === 6,
    'webgpuSsaoProvider destroys old textures on resize and refreshes bind groups',
  );

  webgpuSsaoProvider.dispose(gpuViewer);
  assert(
    rec.destroyedTextures === 4 && rec.destroyedBuffers === 3,
    'webgpuSsaoProvider.dispose releases all r8unorm textures and uniform buffers',
  );
}

// ---------------------------------------------------------------------------
// 6. <three-live> HTML attribute observation & lightingPlugin attribute sync
// ---------------------------------------------------------------------------
{
  const obs = ThreeLiveElement.observedAttributes;
  assert(
    obs.includes('ambient-occlusion') &&
      obs.includes('ambient-occlusion-intensity') &&
      obs.includes('ambient-occlusion-radius') &&
      obs.includes('ambient-occlusion-quality'),
    'ThreeLiveElement.observedAttributes includes all 4 ambient-occlusion* attributes',
  );

  const attrs = new Map<string, string>();
  let renderCalls = 0;
  const mockEl: Record<string, unknown> = {
    viewer: {
      render: () => {
        renderCalls++;
      },
      recompileRenderProgram: () => {},
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
      lightingPlugin.onAttributeChanged!(mockEl, k, null, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
      lightingPlugin.onAttributeChanged!(mockEl, k, null, null);
    },
  };
  Object.setPrototypeOf(mockEl, Object.create(Object.prototype));
  attrs.set('ambient-occlusion', 'gtao');
  attrs.set('ambient-occlusion-intensity', '1.4');
  attrs.set('ambient-occlusion-radius', '0.8');
  attrs.set('ambient-occlusion-quality', 'high');
  lightingPlugin.onElementConnected!(mockEl);

  const v = mockEl.viewer as Record<string, unknown>;
  assert(
    v.ambientOcclusion === 'gtao' &&
      v.ambientOcclusionIntensity === 1.4 &&
      v.ambientOcclusionRadius === 0.8 &&
      v.ambientOcclusionQuality === 'high',
    'lightingPlugin.onElementConnected syncs all 4 ambient-occlusion* attributes onto viewer',
  );
  assert(
    mockEl.ambientOcclusion === 'gtao' &&
      mockEl.ambientOcclusionIntensity === 1.4 &&
      mockEl.ambientOcclusionRadius === 0.8 &&
      mockEl.ambientOcclusionQuality === 'high',
    'lightingPlugin installs typed ambientOcclusion* reflected getters/setters on element prototype',
  );

  mockEl.ambientOcclusion = 'bake';
  assert(
    v.ambientOcclusion === 'bake' && renderCalls >= 1,
    'Updating el.ambientOcclusion updates viewer and schedules re-render',
  );
}

// ---------------------------------------------------------------------------
// 7. Automatic USDZ AO baking (iOS/visionOS glbToUSDZ & sceneToUSDZ)
// ---------------------------------------------------------------------------
{
  const reg = getSharedRegistry();
  const prevBaker = reg.bakeUsdzMeshesAO;
  reg.bakeUsdzMeshesAO = bakeUsdzMeshesAO;
  try {
    const cornerScene = new THREE.Scene();
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(4, 0.2, 4),
      new THREE.MeshStandardMaterial({color: 0xcc8844}),
    );
    floor.name = 'Floor';
    floor.position.set(0, -0.1, 0);
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(4, 2, 0.2),
      new THREE.MeshStandardMaterial({color: 0xffffff}),
    );
    wall.name = 'BackWall';
    wall.position.set(0, 1.0, -1.9);
    const dynBall = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.4, 0.4),
      new THREE.MeshStandardMaterial({color: 0x3366ff}),
    );
    dynBall.name = 'DynamicBall';
    dynBall.position.set(0, 0.5, 0.5);
    dynBall.userData = {xr: {grabbable: true}};
    cornerScene.add(floor, wall, dynBall);

    const glbBytes = sceneToGLB(cornerScene);
    const usdzOffText = new TextDecoder().decode(glbToUSDZ(glbBytes));
    assert(
      !usdzOffText.includes('primvars:displayColor'),
      'glbToUSDZ with default ambientOcclusion="off" omits primvars:displayColor',
    );

    const usdzAutoText = new TextDecoder().decode(
      glbToUSDZ(glbBytes, {ambientOcclusion: 'auto'}),
    );
    assert(
      usdzAutoText.includes('primvars:displayColor') &&
        usdzAutoText.includes('DisplayColorReader'),
      'glbToUSDZ with ambientOcclusion="auto" automatically bakes vertex AO into primvars:displayColor',
    );

    // Dynamic grabbable mesh must not be baked (keeps plain material without _vc)
    const dynIdx = usdzAutoText.indexOf('def Mesh "DynamicBall"');
    const dynEnd = dynIdx >= 0 ? usdzAutoText.indexOf('\n}', dynIdx) : -1;
    const dynBlock = dynIdx >= 0 && dynEnd > dynIdx ? usdzAutoText.slice(dynIdx, dynEnd) : '';
    assert(
      dynBlock.length > 0 && !dynBlock.includes('primvars:displayColor'),
      'glbToUSDZ auto-bake skips dynamic grabbable XR meshes',
    );

    // Direct sceneToUSDZ with ambientOcclusion="auto" also bakes without script AOBaker call
    const sceneUsdzAutoText = new TextDecoder().decode(
      sceneToUSDZ(cornerScene, {ambientOcclusion: 'auto'}),
    );
    assert(
      sceneUsdzAutoText.includes('primvars:displayColor') &&
        sceneUsdzAutoText.includes('DisplayColorReader'),
      'sceneToUSDZ with ambientOcclusion="auto" automatically bakes static vertex AO',
    );

    // Explicit THREE.AOBaker.bake(scene) stamps threeLiveAOBaked so glbToUSDZ(auto) never double-bakes
    bakeSceneAO(cornerScene, {samples: 16, radius: 0.8, maxEdgeLength: 1.0});
    const preBakedGlb = sceneToGLB(cornerScene);
    const preBakedUsdzOff = glbToUSDZ(preBakedGlb);
    const preBakedUsdzAuto = glbToUSDZ(preBakedGlb, {ambientOcclusion: 'auto'});
    assert(
      preBakedUsdzOff.byteLength === preBakedUsdzAuto.byteLength,
      'glbToUSDZ(auto) skips double-baking GLBs already marked threeLiveAOBaked',
    );
  } finally {
    reg.bakeUsdzMeshesAO = prevBaker;
  }
}

console.log(`\nLighting tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
