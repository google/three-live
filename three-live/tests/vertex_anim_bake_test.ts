/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as THREE from '../src/three-author';
import {
  sceneToGLB,
  sceneToUSDZ,
  getLastConversionDiagnostics,
} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {
  configureSecurityLimits,
  getDefaultSecurityLimits,
} from '../src/security-limits';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 1e-2): boolean {
  return Math.abs(a - b) <= eps;
}

function readAccessorF32(
  gltf: any,
  bin: ArrayBuffer | Uint8Array,
  accIdx: number,
): Float32Array {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps =
    acc.type === 'VEC4'
      ? 4
      : acc.type === 'VEC3'
        ? 3
        : acc.type === 'VEC2'
          ? 2
          : 1;
  const byteOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const count = acc.count * comps;
  const out = new Float32Array(count);
  const view =
    bin instanceof Uint8Array
      ? new DataView(bin.buffer, bin.byteOffset + byteOffset, count * 4)
      : new DataView(bin, byteOffset, count * 4);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

function evalMorphAt(
  gltf: any,
  bin: ArrayBuffer | Uint8Array,
  prim: any,
  times: Float32Array,
  weights: Float32Array,
  t: number,
): Float32Array {
  const basePos = readAccessorF32(gltf, bin, prim.attributes.POSITION);
  const targets: any[] = prim.targets ?? [];
  const K = targets.length;
  const nKeys = times.length;
  // Find segment [i0, i1]
  let i0 = 0;
  let i1 = 0;
  let alpha = 0;
  if (t <= times[0]!) {
    i0 = i1 = 0;
  } else if (t >= times[nKeys - 1]!) {
    i0 = i1 = nKeys - 1;
  } else {
    for (let k = 0; k < nKeys - 1; k++) {
      if (t >= times[k]! && t <= times[k + 1]!) {
        i0 = k;
        i1 = k + 1;
        const span = times[i1]! - times[i0]!;
        alpha = span > 1e-8 ? (t - times[i0]!) / span : 0;
        break;
      }
    }
  }
  const out = new Float32Array(basePos);
  for (let k = 0; k < K; k++) {
    const w =
      weights[i0 * K + k]! * (1 - alpha) + weights[i1 * K + k]! * alpha;
    if (Math.abs(w) < 1e-8) continue;
    const delta = readAccessorF32(gltf, bin, targets[k].POSITION);
    for (let j = 0; j < out.length; j++) out[j] += delta[j]! * w;
  }
  return out;
}

// 1. Cyclic sine wave plane (starts and ends at rest, mutates position + recomputes normals)
{
  const scene = new THREE.Scene();
  const geo = new THREE.PlaneGeometry(2, 2, 4, 4);
  const posAttr = geo.attributes.position as any;
  const baseZ = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) baseZ[i] = posAttr.getZ(i);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({color: 0x3b82f6}),
  );
  mesh.name = 'WaveFlag';
  scene.add(mesh);

  const duration = 2.0;
  const animate = (t: number) => {
    const env = Math.sin((t / duration) * Math.PI * 2);
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      posAttr.setZ(i, baseZ[i]! + Math.sin(x * Math.PI) * 0.4 * env);
    }
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
  };

  const glb = sceneToGLB(scene as any, {animateFn: animate, duration, fps: 12});
  const {gltf, bin} = parseGLB(glb);
  const prim = gltf.meshes[0].primitives[0];
  const targets = prim.targets as any[];
  assert(
    Array.isArray(targets) && targets.length >= 4 && targets.length <= 16,
    `Cyclic wave emits 4..16 core glTF morph targets (got ${targets?.length})`,
  );
  assert(
    targets.every((tg) => typeof tg.POSITION === 'number' && typeof tg.NORMAL === 'number'),
    'Cyclic wave morph targets carry both POSITION and NORMAL deltas',
  );
  // glTF 2.0 requires min/max on every POSITION morph target accessor
  assert(
    targets.every((tg) => {
      const acc = gltf.accessors[tg.POSITION];
      return Array.isArray(acc.min) && acc.min.length === 3 && Array.isArray(acc.max) && acc.max.length === 3;
    }),
    'Every POSITION morph target accessor includes glTF-required min/max',
  );

  // Verify rest-pose restoration on live BufferGeometry
  let maxRestErr = 0;
  for (let i = 0; i < posAttr.count; i++) {
    maxRestErr = Math.max(maxRestErr, Math.abs(posAttr.getZ(i) - baseZ[i]!));
  }
  assert(maxRestErr < 1e-6, `Rest pose restored in finally (err=${maxRestErr})`);

  // Verify weights animation channel & interpolated displacement at t = 0, 0.5, 1.0, 1.5, 2.0
  const anim = gltf.animations[0];
  const wCh = anim.channels.find((c: any) => c.target.path === 'weights');
  assert(Boolean(wCh), 'Baked animation includes standard glTF weights channel');
  const samp = anim.samplers[wCh.sampler];
  const times = readAccessorF32(gltf, bin, samp.input);
  const weights = readAccessorF32(gltf, bin, samp.output);
  assert(
    approx(times[0]!, 0, 1e-4) && approx(times[times.length - 1]!, duration, 1e-4),
    'Weights track spans [0, duration]',
  );

  // Check vertex with x = 0.5 (sin(0.5*pi) = 1.0) at t = 0.5s (env = +1 -> z = +0.4) and t = 1.5s (z = -0.4)
  let testVert = -1;
  for (let i = 0; i < posAttr.count; i++) {
    if (Math.abs(posAttr.getX(i) - 0.5) < 1e-3) {
      testVert = i;
      break;
    }
  }
  assert(testVert >= 0, 'Found x=0.5 probe vertex');
  const p0 = evalMorphAt(gltf, bin, prim, times, weights, 0.0);
  const pPeak = evalMorphAt(gltf, bin, prim, times, weights, 0.5);
  const pTrough = evalMorphAt(gltf, bin, prim, times, weights, 1.5);
  const pEnd = evalMorphAt(gltf, bin, prim, times, weights, duration);
  assert(approx(p0[testVert * 3 + 2]!, 0, 1e-3), `t=0 z ~= 0 (got ${p0[testVert * 3 + 2]})`);
  assert(approx(pPeak[testVert * 3 + 2]!, 0.4, 0.05), `t=0.5 z ~= +0.4 (got ${pPeak[testVert * 3 + 2]})`);
  assert(approx(pTrough[testVert * 3 + 2]!, -0.4, 0.05), `t=1.5 z ~= -0.4 (got ${pTrough[testVert * 3 + 2]})`);
  assert(approx(pEnd[testVert * 3 + 2]!, 0, 1e-3), `t=2.0 cyclic wrap z ~= 0 (got ${pEnd[testVert * 3 + 2]})`);

  // Verify USDZ automatic BlendShape + SkelAnimation parity via C2
  const usdz = sceneToUSDZ(scene as any, {animateFn: animate, duration, fps: 12});
  const usdzText = new TextDecoder().decode(usdz);
  assert(
    usdzText.includes('def BlendShape') && usdzText.includes('blendShapeWeights.timeSamples'),
    'USDZ export converts C8a vertex morph targets into BlendShape + blendShapeWeights.timeSamples',
  );
}

// 2. Non-cyclic inflation (starts at rest, ends inflated)
{
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const posAttr = geo.attributes.position as any;
  const rest = Float32Array.from(posAttr.array);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'InflateBox';
  scene.add(mesh);

  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      const s = 1 + 0.5 * (t / 2.0);
      for (let i = 0; i < rest.length; i++) posAttr.array[i] = rest[i]! * s;
      // Deliberately omit posAttr.needsUpdate = true to test strided checksum detection!
    },
    duration: 2.0,
    fps: 10,
  });
  const {gltf, bin} = parseGLB(glb);
  const prim = gltf.meshes[0].primitives[0];
  assert(Array.isArray(prim.targets) && prim.targets.length >= 2, 'Non-cyclic direct array mutation detected without needsUpdate');
  const wCh = gltf.animations[0].channels.find((c: any) => c.target.path === 'weights');
  const samp = gltf.animations[0].samplers[wCh.sampler];
  const times = readAccessorF32(gltf, bin, samp.input);
  const weights = readAccessorF32(gltf, bin, samp.output);
  const pEnd = evalMorphAt(gltf, bin, prim, times, weights, 2.0);
  assert(
    approx(Math.abs(pEnd[0]!), 0.75, 0.02),
    `Non-cyclic inflation reaches 1.5x at t=2.0 (got ${Math.abs(pEnd[0]!)})`,
  );
}

// 3. Traveling wave already deformed at t = 0 (cyclic wrap back to pose 0)
{
  const scene = new THREE.Scene();
  const geo = new THREE.PlaneGeometry(2, 2, 3, 3);
  const posAttr = geo.attributes.position as any;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'TravelWave';
  scene.add(mesh);
  const duration = 2.0;

  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      const phase = (t / duration) * Math.PI * 2;
      for (let i = 0; i < posAttr.count; i++) {
        posAttr.setZ(i, Math.cos(posAttr.getX(i) + phase) * 0.3);
      }
      posAttr.needsUpdate = true;
    },
    duration,
    fps: 12,
  });
  const {gltf, bin} = parseGLB(glb);
  const prim = gltf.meshes[0].primitives[0];
  const wCh = gltf.animations[0].channels.find((c: any) => c.target.path === 'weights');
  const samp = gltf.animations[0].samplers[wCh.sampler];
  const times = readAccessorF32(gltf, bin, samp.input);
  const weights = readAccessorF32(gltf, bin, samp.output);
  const K = prim.targets.length;
  // First frame and last frame should both activate pose 0 (`w[0] == 1`) for seamless cyclic wrap
  assert(
    approx(weights[0]!, 1, 1e-4) && approx(weights[(times.length - 1) * K]!, 1, 1e-4),
    'Traveling wave deformed at t=0 wraps seamlessly back to pose 0 at t=duration',
  );
}

// 4. Shared BufferGeometry across two Mesh nodes
{
  const scene = new THREE.Scene();
  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const posAttr = sharedGeo.attributes.position as any;
  const rest = Float32Array.from(posAttr.array);
  const m1 = new THREE.Mesh(sharedGeo, new THREE.MeshStandardMaterial());
  m1.name = 'SharedA';
  const m2 = new THREE.Mesh(sharedGeo, new THREE.MeshStandardMaterial());
  m2.name = 'SharedB';
  m2.position.x = 2;
  scene.add(m1);
  scene.add(m2);

  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      for (let i = 0; i < rest.length; i += 3) {
        posAttr.array[i + 1] = rest[i + 1]! + Math.sin(t * Math.PI) * 0.25;
      }
      posAttr.needsUpdate = true;
    },
    duration: 2.0,
    fps: 8,
  });
  const {gltf} = parseGLB(glb);
  const wChannels = gltf.animations[0].channels.filter((c: any) => c.target.path === 'weights');
  assert(wChannels.length === 2, `Shared BufferGeometry animates both mesh nodes (got ${wChannels.length})`);
}

// 5. Budget cap enforcement (per-mesh 65_536 & scene-wide maxBakedMorphDeltasPerScene -> TL114)
{
  const defaults = getDefaultSecurityLimits();
  try {
    configureSecurityLimits({...defaults, maxBakedMorphDeltasPerScene: 200});
    const scene = new THREE.Scene();
    const geo = new THREE.PlaneGeometry(2, 2, 7, 7); // 64 vertices -> max 3 poses under 200-delta scene cap!
    const posAttr = geo.attributes.position as any;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.name = 'CappedWave';
    scene.add(mesh);

    const glb = sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        for (let i = 0; i < posAttr.count; i++) {
          posAttr.setZ(i, Math.sin(posAttr.getX(i) + t) * 0.2);
        }
        posAttr.needsUpdate = true;
      },
      duration: 2.0,
      fps: 12,
    });
    const {gltf} = parseGLB(glb);
    const kCount = gltf.meshes[0].primitives[0].targets?.length ?? 0;
    const diags = getLastConversionDiagnostics();
    assert(
      kCount === 3 && diags.some((d) => d.code === 'TL114' && d.nodeName === 'CappedWave'),
      `Scene delta cap reduces K to floor(200/64)=3 and emits TL114 (got K=${kCount})`,
    );
  } finally {
    configureSecurityLimits(undefined);
  }
}

// 6. Topology change mid-animation -> skipped cleanly with TL114; zero-delta needsUpdate -> no dummy targets
{
  const scene = new THREE.Scene();
  const geo1 = new THREE.BoxGeometry(1, 1, 1);
  const m1 = new THREE.Mesh(geo1, new THREE.MeshStandardMaterial());
  m1.name = 'ChangingTopo';
  scene.add(m1);

  const geo2 = new THREE.BoxGeometry(1, 1, 1);
  const m2 = new THREE.Mesh(geo2, new THREE.MeshStandardMaterial());
  m2.name = 'NoOpBump';
  scene.add(m2);

  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      if (t > 0.5) {
        geo1.setAttribute(
          'position',
          new THREE.BufferAttribute(new Float32Array(9), 3),
        );
      }
      (geo2.attributes.position as any).needsUpdate = true;
    },
    duration: 1.0,
    fps: 6,
  });
  const {gltf} = parseGLB(glb);
  const diags = getLastConversionDiagnostics();
  assert(
    !gltf.meshes[0].primitives[0].targets &&
      diags.some((d) => d.code === 'TL114' && d.nodeName === 'ChangingTopo'),
    'Topology-changing mesh skipped cleanly with TL114',
  );
  assert(
    geo1.attributes.position.count === 24,
    `Topology-changing mesh position attribute restored in finally (got count=${geo1.attributes.position.count})`,
  );
  assert(
    !gltf.meshes[1].primitives[0].targets,
    'Zero-delta needsUpdate bump emits zero dummy morph targets',
  );
}

// 7. Regression: securityLimits.maxVertices respected & strictly monotonic timestamps for numSteps=2
{
  const defaults = getDefaultSecurityLimits();
  try {
    configureSecurityLimits({...defaults, maxVertices: 200});
    const scene = new THREE.Scene();
    const geo = new THREE.PlaneGeometry(2, 2, 7, 7); // 64 base verts -> remaining 136 verts -> max 2 morph poses!
    const posAttr = geo.attributes.position as any;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.name = 'MaxVertsWave';
    scene.add(mesh);

    const glb = sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        for (let i = 0; i < posAttr.count; i++) {
          posAttr.setZ(i, Math.sin(posAttr.getX(i) + t) * 0.2);
        }
        posAttr.needsUpdate = true;
      },
      duration: 2.0,
      fps: 10,
    });
    const {gltf} = parseGLB(glb);
    const kCount = gltf.meshes[0].primitives[0].targets?.length ?? 0;
    assert(
      kCount === 2,
      `securityLimits.maxVertices=200 caps morph poses at floor((200-64)/64)=2 (got ${kCount})`,
    );
  } finally {
    configureSecurityLimits(undefined);
  }
}

console.log(`Vertex anim morph bake tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
