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

import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import {
  clearAuthorDiagnostics,
  getAuthorDiagnostics,
  ThreeLiveUnsupportedAPIError,
} from '../src/three-diagnostics';
import {
  createHeadlessThreeNamespace,
  MAX_SANDBOX_INDICES,
  MAX_SANDBOX_INSTANCES_PER_MESH,
  MAX_SANDBOX_TEXTURE_DIM,
  MAX_SANDBOX_VERTICES,
} from '../src/three-sandbox-wrappers';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

function assertThrows(
  fn: () => void,
  pattern: RegExp,
  name: string,
): Error | null {
  try {
    fn();
    failed++;
    console.error(`FAIL (did not throw): ${name}`);
    return null;
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    if (pattern.test(e.message)) {
      passed++;
      return e;
    }
    failed++;
    console.error(`FAIL (wrong error '${e.message}'): ${name}`);
    return e;
  }
}

const THREE = createHeadlessThreeNamespace({strict: true});

// 1. Genuine Three.js r161 headless API surface & instanceof hierarchy
{
  const keys = Object.keys(THREE);
  assert(keys.length >= 350, `headless THREE exposes >=350 real exports (got ${keys.length})`);
  assert(
    Number(THREE.REVISION) >= 161,
    `THREE.REVISION is >= 161 (got ${THREE.REVISION})`,
  );

  const box = new THREE.BoxGeometry(2, 1, 3);
  assert(box instanceof THREE.BufferGeometry, 'BoxGeometry instanceof BufferGeometry');
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xff6600,
    roughness: 0.3,
    metalness: 0.5,
    clearcoat: 0.9,
  });
  const mesh = new THREE.Mesh(box, mat);
  assert(mesh instanceof THREE.Object3D, 'Mesh instanceof Object3D');

  // Curves, Shape, ExtrudeGeometry, LatheGeometry, TubeGeometry
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.bezierCurveTo(1, 0, 1, 2, 0, 2);
  shape.closePath();
  const ext = new THREE.ExtrudeGeometry(shape, {depth: 0.4, bevelEnabled: true});
  assert(ext instanceof THREE.BufferGeometry && ext.attributes.position.count > 0, 'ExtrudeGeometry works');

  // World-space UV scaling option preserved on BoxGeometry
  const worldBox = new THREE.BoxGeometry(4, 2, 3, {uvGenerator: 'world'});
  const uvArr = worldBox.getAttribute('uv').array as Float32Array;
  let maxU = 0;
  for (let i = 0; i < uvArr.length; i += 2) {
    if (uvArr[i] > maxU) maxU = uvArr[i];
  }
  assert(Math.abs(maxU - 4) < 1e-4, `BoxGeometry({uvGenerator:'world'}) scales UVs to meters (maxU=${maxU})`);

  // Object3D.attach + Raycaster + Box3
  const root = new THREE.Group();
  const pA = new THREE.Group();
  pA.position.set(1, 2, 3);
  pA.rotation.y = Math.PI / 4;
  const pB = new THREE.Group();
  pB.position.set(-2, 0, 1);
  pA.add(mesh);
  root.add(pA, pB);
  root.updateMatrixWorld(true);
  const before = new THREE.Vector3();
  mesh.getWorldPosition(before);
  pB.attach(mesh);
  root.updateMatrixWorld(true);
  const after = new THREE.Vector3();
  mesh.getWorldPosition(after);
  assert(before.distanceTo(after) < 1e-5, 'real Object3D.attach preserves world transform');
}

// 2. Pre-allocation security caps fire BEFORE OOM
{
  assertThrows(
    () => new THREE.BoxGeometry(1, 1, 1, 500, 500, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'BoxGeometry rejects huge segment counts before allocation',
  );
  assertThrows(
    () => new THREE.PlaneGeometry(1, 1, 500, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'PlaneGeometry rejects >100K vertices',
  );
  assertThrows(
    () => new THREE.SphereGeometry(1, 500, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'SphereGeometry rejects >100K vertices',
  );
  assertThrows(
    () => new THREE.CylinderGeometry(1, 1, 1, 500, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'CylinderGeometry rejects >100K vertices',
  );
  assertThrows(
    () => new THREE.TorusGeometry(1, 0.2, 500, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'TorusGeometry rejects >100K vertices',
  );
  assertThrows(
    () => new THREE.TorusKnotGeometry(1, 0.2, 1000, 500),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'TorusKnotGeometry rejects >100K vertices',
  );
  assertThrows(
    () => new THREE.IcosahedronGeometry(1, 200),
    /SecurityError.*SECURITY_3D_MAX_VERTICES/,
    'IcosahedronGeometry rejects huge detail',
  );
  assertThrows(
    () => new THREE.ExtrudeGeometry(new THREE.Shape(), {steps: 500}),
    /SecurityError.*ExtrudeGeometry/,
    'ExtrudeGeometry rejects excessive steps',
  );
  assertThrows(
    () =>
      new THREE.InstancedMesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial(),
        MAX_SANDBOX_INSTANCES_PER_MESH + 1,
      ),
    /SecurityError.*MAX_INSTANCES_PER_MESH/,
    'InstancedMesh rejects count > 10,000',
  );
  assertThrows(
    () => new THREE.DataTexture(new Uint8Array(16), MAX_SANDBOX_TEXTURE_DIM + 1, 1),
    /SecurityError.*SECURITY_3D_MAX_TEXTURE_DIMENSION/,
    'DataTexture rejects width > 2048',
  );
  assertThrows(
    () => new THREE.BufferAttribute(new Float32Array(9), Number.NaN),
    /SecurityError.*itemSize/,
    'BufferAttribute rejects NaN itemSize',
  );
  assertThrows(
    () => new THREE.BufferAttribute(new Float32Array((MAX_SANDBOX_VERTICES + 1) * 3), 3),
    /SecurityError.*BufferAttribute count/,
    'BufferAttribute rejects >100K vertex count',
  );
  assertThrows(
    () => {
      const g = new THREE.BufferGeometry();
      g.setIndex(new Uint32Array(MAX_SANDBOX_INDICES + 3));
    },
    /SecurityError.*SECURITY_3D_MAX_INDICES/,
    'BufferGeometry.setIndex rejects >300K indices',
  );
}

// 3. Rust native kernel fast paths delegate & return genuine BufferGeometry instances
{
  const g = globalThis as Record<string, any>;
  const calls: string[] = [];
  const fakeBuffers = () => ({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array(48).fill(1),
    indices: new Uint16Array([0, 1, 2]),
  });
  g.__three_live_native_hooks__ = true;
  g.__three_live_native_box__ = () => {
    calls.push('box');
    return fakeBuffers();
  };
  g.__three_live_native_box_segmented__ = () => {
    calls.push('box_segmented');
    return fakeBuffers();
  };
  g.__three_live_native_plane__ = () => {
    calls.push('plane');
    return fakeBuffers();
  };
  g.__three_live_native_sphere__ = () => {
    calls.push('sphere');
    return fakeBuffers();
  };
  g.__three_live_native_cylinder__ = () => {
    calls.push('cylinder');
    return fakeBuffers();
  };
  g.__three_live_native_torus__ = () => {
    calls.push('torus');
    return fakeBuffers();
  };
  g.__three_live_native_torus_knot__ = () => {
    calls.push('torus_knot');
    return fakeBuffers();
  };
  g.__three_live_native_f32_array__ = (arr: number[]) => {
    calls.push('f32');
    return new Float32Array(arr);
  };
  g.__three_live_native_index_array__ = (arr: number[]) => {
    calls.push('idx');
    return new Uint16Array(arr);
  };
  g.__three_live_native_compute_vertex_normals__ = () => {
    calls.push('normals');
    return new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
  };

  try {
    const b = new THREE.BoxGeometry(2, 3, 4, {uvGenerator: 'world'});
    const bs = new THREE.BoxGeometry(2, 3, 4, 2, 3, 4);
    const p = new THREE.PlaneGeometry(1, 1);
    const s = new THREE.SphereGeometry(1, 16, 12);
    const c = new THREE.CylinderGeometry(1, 1, 2, 12);
    const cone = new THREE.ConeGeometry(0.5, 2, 12);
    const t = new THREE.TorusGeometry(1, 0.2, 8, 16);
    const tk = new THREE.TorusKnotGeometry(1, 0.2, 16, 6);
    const ba = new THREE.BufferAttribute([1, 2, 3], 3);
    const custom = new THREE.BufferGeometry();
    custom.setAttribute('position', ba);
    custom.setIndex([0, 1, 2]);
    custom.computeVertexNormals();

    assert(b instanceof THREE.BufferGeometry && b instanceof THREE.BoxGeometry && b.type === 'BoxGeometry', 'native BoxGeometry preserves identity');
    assert(bs instanceof THREE.BufferGeometry && bs instanceof THREE.BoxGeometry && bs.groups.length === 6 && bs.parameters.widthSegments === 2, 'native segmented BoxGeometry preserves identity & groups');
    assert(p instanceof THREE.BufferGeometry && p instanceof THREE.PlaneGeometry && p.type === 'PlaneGeometry', 'native PlaneGeometry preserves identity');
    assert(s instanceof THREE.BufferGeometry && s instanceof THREE.SphereGeometry && s.type === 'SphereGeometry', 'native SphereGeometry preserves identity');
    assert(c instanceof THREE.BufferGeometry && c instanceof THREE.CylinderGeometry && c.type === 'CylinderGeometry', 'native CylinderGeometry preserves identity');
    assert(cone instanceof THREE.BufferGeometry && cone instanceof THREE.ConeGeometry && cone.type === 'ConeGeometry', 'native ConeGeometry preserves identity');
    assert(t instanceof THREE.BufferGeometry && t instanceof THREE.TorusGeometry && t.type === 'TorusGeometry', 'native TorusGeometry preserves identity');
    assert(tk instanceof THREE.BufferGeometry && tk instanceof THREE.TorusKnotGeometry && tk.type === 'TorusKnotGeometry', 'native TorusKnotGeometry preserves identity');
    assert(
      ['box', 'box_segmented', 'plane', 'sphere', 'cylinder', 'torus', 'torus_knot', 'f32', 'idx', 'normals'].every(
        (k) => calls.includes(k),
      ),
      `all 10 Rust native kernel hooks invoked (got ${calls.join(',')})`,
    );
  } finally {
    delete g.__three_live_native_hooks__;
    delete g.__three_live_native_box__;
    delete g.__three_live_native_box_segmented__;
    delete g.__three_live_native_plane__;
    delete g.__three_live_native_sphere__;
    delete g.__three_live_native_cylinder__;
    delete g.__three_live_native_torus__;
    delete g.__three_live_native_torus_knot__;
    delete g.__three_live_native_f32_array__;
    delete g.__three_live_native_index_array__;
    delete g.__three_live_native_compute_vertex_normals__;
  }
}

// 4. Structured TL110 / TL111 / TL112 diagnostics (NO silent noopProxy!)
{
  clearAuthorDiagnostics();
  const typoErr = assertThrows(
    () => (THREE as any).BoxGeometery,
    /\[TL110\].*BoxGeometery.*Did you mean THREE\.BoxGeometry\?/,
    'TL110 throws with Levenshtein typo suggestion instead of silent noopProxy',
  );
  assert(
    typoErr instanceof ThreeLiveUnsupportedAPIError && typoErr.code === 'TL110',
    'TL110 error is ThreeLiveUnsupportedAPIError',
  );

  const ctrl = new (THREE as any).OrbitControls(new THREE.PerspectiveCamera(50, 1, 0.1, 100));
  assertThrows(
    () => ctrl.addEventListener('change', () => {}),
    /\[TL111\].*OrbitControls\.addEventListener/,
    'TL111 rejects OrbitControls.addEventListener with actionable hint',
  );
  const comp = new (THREE as any).EffectComposer(new (THREE as any).WebGLRenderer());
  assertThrows(
    () => comp.addPass({customPass: true}),
    /\[TL111\].*EffectComposer\.addPass/,
    'TL111 rejects unsupported EffectComposer passes with actionable hint',
  );
  assertThrows(
    () => new (THREE as any).TrackballControls(),
    /\[TL111\].*TrackballControls/,
    'TL111 rejects TrackballControls with actionable hint',
  );
  assertThrows(
    () => new (THREE as any).AudioListener(),
    /\[TL111\].*AudioListener/,
    'TL111 rejects AudioListener with actionable hint',
  );
  assertThrows(
    () => new (THREE as any).GLTFLoader(),
    /\[TL111\].*GLTFLoader/,
    'TL111 rejects GLTFLoader with actionable hint',
  );

  // TextureLoader allows inline data:image/* URIs, rejects remote URLs with TL111
  const loader = new THREE.TextureLoader();
  const inlineTex = loader.load('data:image/png;base64,iVBORw0KGgo=');
  assert(inlineTex instanceof THREE.Texture, 'TextureLoader accepts inline data:image/png URI');
  assertThrows(
    () => loader.load('https://example.com/brick.png'),
    /\[TL111\].*TextureLoader\.load/,
    'TextureLoader rejects remote URL with TL111',
  );

  // ShaderMaterial records TL112 warning suggesting THREE.TSL and preserves PBR fallback
  const sm = new THREE.ShaderMaterial({
    uniforms: {uColor: {value: 0x22cc88}},
    fragmentShader: 'void main() {}',
  });
  assert(sm instanceof THREE.MeshStandardMaterial, 'ShaderMaterial degrades to MeshStandardMaterial');
  assert(
    getAuthorDiagnostics().some((d) => d.code === 'TL112' && d.hint?.includes('THREE.TSL')),
    'ShaderMaterial records TL112 diagnostic suggesting THREE.TSL',
  );
}

// 5. Standard WebGLRenderer boilerplate succeeds, unsupported renderer calls throw TL111
{
  clearAuthorDiagnostics();
  let captured: unknown = null;
  const THREEWithCapture = createHeadlessThreeNamespace({
    strict: true,
    onRendererRender: (scene) => {
      captured = scene;
    },
  });
  const scene = new THREEWithCapture.Scene();
  const camera = new THREEWithCapture.PerspectiveCamera(50, 1, 0.1, 100);
  const renderer = new THREEWithCapture.WebGLRenderer({antialias: true});
  renderer.setSize(800, 600);
  renderer.setPixelRatio(2);
  renderer.setClearColor(0x111827, 1);
  renderer.shadowMap.enabled = true;
  renderer.render(scene, camera);
  renderer.dispose();
  assert(captured === scene && renderer.capturedScene === scene, 'WebGLRenderer boilerplate captures scene cleanly');
  assert(getAuthorDiagnostics().length === 0, 'WebGLRenderer boilerplate produces zero diagnostics');

  assertThrows(
    () => renderer.setRenderTarget(),
    /\[TL111\].*WebGLRenderer\.setRenderTarget/,
    'WebGLRenderer.setRenderTarget throws TL111',
  );
  assertThrows(
    () => renderer.compile(),
    /\[TL111\].*WebGLRenderer\.compile/,
    'WebGLRenderer.compile throws TL111',
  );
}

// 6. Real three/examples/jsm ecosystem compatibility
{
  const g1 = new RoundedBoxGeometry(1, 1, 1, 3, 0.1);
  const g2 = new RoundedBoxGeometry(0.5, 2, 0.5, 3, 0.08);
  g2.translate(1.5, 0.5, 0);
  const merged = mergeGeometries([g1, g2], false);
  assert(
    merged instanceof THREE.BufferGeometry &&
      merged.attributes.position.count ===
        g1.attributes.position.count + g2.attributes.position.count,
    'real three/examples/jsm RoundedBoxGeometry + BufferGeometryUtils.mergeGeometries work with headless THREE',
  );
}

console.log(`three_headless_compat_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
