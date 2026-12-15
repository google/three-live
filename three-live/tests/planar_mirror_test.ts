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
 * @fileoverview Tests for Phase 5b (`P2.2`) opt-in real-time off-axis planar
 * mirrors (`userData.xr.planarMirror`, Householder reflection math, Eric
 * Lengyel oblique near-plane clipping, PMREM fallback gating, and zero-cost
 * dormant path).
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';

import {installPlanarMirrors} from '../src/mirrors';
import {getSharedRegistry} from '../src/plugin';
import {ThreeJsView} from '../src/three-js-view';

import {
  MAX_PLANAR_MIRROR_VRAM_BYTES,
  PlanarMirrorController,
  applyObliqueClipPlane,
  buildPlanarReflectionMatrix,
  computeDepth2ReflectedCameraTransform,
  computeDepth2SiblingKooimaCamera,
  computeKooimaMirrorCamera,
  computeMirrorRenderTargetSize,
  computeReflectedCameraTransform,
  estimateMirrorRenderTargetBytes,
  evaluatePlanarMirrorGate,
  halveMirrorRenderTargetSize,
  isQuadVisibleInMirrorFrustum,
  resolvePlanarMirrorRendererCaps,
} from '../src/planar-mirror';
import {
  normalizeXRTraits,
  parsePlanarMirror,
  validateXRTraits,
} from '../src/xr-trait-schema';

function mul4(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) {
        s += a[k * 4 + r]! * b[c * 4 + k]!;
      }
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function transformPoint4(
  m: ArrayLike<number>,
  p: readonly [number, number, number],
): [number, number, number, number] {
  const [x, y, z] = p;
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
    m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
  ];
}

function runTests() {
  // 1. Schema parsing, defaults, clamping, and diagnostics
  {
    assert.equal(parsePlanarMirror(false), null);
    assert.equal(parsePlanarMirror({enabled: false}), null);
    const def = parsePlanarMirror(true);
    assert.ok(def);
    assert.equal(def.resolution, 512);
    assert.equal(def.roughness, 0.04);
    assert.equal(def.maxDistance, 8.0);
    assert.deepEqual(def.normal, [0, 0, 1]);
    assert.equal(def.tint, '#ffffff');
    assert.equal(def.samples, 4);
    assert.equal(def.clipBias, 0.003);

    const clamped = parsePlanarMirror({
      resolution: 99999,
      roughness: -0.5,
      maxDistance: 500,
      normal: [0, 3, 4],
      tint: '#E8F0FF',
      samples: 16,
      clipBias: 0.9,
    });
    assert.ok(clamped);
    assert.equal(clamped.resolution, 2048);
    assert.equal(clamped.roughness, 0);
    assert.equal(clamped.maxDistance, 100);
    assert.ok(Math.abs(clamped.normal[1] - 0.6) < 1e-6);
    assert.ok(Math.abs(clamped.normal[2] - 0.8) < 1e-6);
    assert.equal(clamped.tint, '#e8f0ff');
    assert.equal(clamped.samples, 8);
    assert.equal(clamped.clipBias, 0.1);

    const norm = normalizeXRTraits({
      planarMirror: {resolution: 512, roughness: 0.05, maxDistance: 6},
    });
    assert.ok(norm.planarMirror);
    assert.equal(norm.planarMirror.maxDistance, 6);

    const okIssues = validateXRTraits({
      planarMirror: {resolution: 512, roughness: 0.05, maxDistance: 8},
    });
    assert.equal(okIssues.length, 0);

    const badIssues = validateXRTraits({
      planarMirror: {resolution: 16, roughness: 2.0, maxDistance: 0.1},
    });
    assert.ok(
      badIssues.some((i) => i.code === 'TL202'),
      'Out-of-range planarMirror fields must emit TL202',
    );
  }

  // 2. Householder reflection matrix invariants: R * R = I, det(R) = -1, reflects plane point identically
  {
    const pt: [number, number, number] = [1.5, 0.5, -2.0];
    const n: [number, number, number] = [0.6, 0.0, 0.8];
    const R = buildPlanarReflectionMatrix(pt, n);
    const RR = mul4(R, R);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        const expected = c === r ? 1 : 0;
        assert.ok(
          Math.abs(RR[c * 4 + r]! - expected) < 1e-5,
          `R*R[${r},${c}] expected ${expected}, got ${RR[c * 4 + r]}`,
        );
      }
    }
    const m4 = new THREE.Matrix4().fromArray(R);
    assert.ok(
      Math.abs(m4.determinant() + 1) < 1e-5,
      `det(R) must be -1, got ${m4.determinant()}`,
    );
    const ptRef = transformPoint4(R, pt);
    assert.ok(Math.hypot(ptRef[0] - pt[0], ptRef[1] - pt[1], ptRef[2] - pt[2]) < 1e-5);

    const frontPt: [number, number, number] = [
      pt[0] + 2 * n[0],
      pt[1] + 2 * n[1],
      pt[2] + 2 * n[2],
    ];
    const backPt = transformPoint4(R, frontPt);
    assert.ok(
      Math.hypot(
        backPt[0] - (pt[0] - 2 * n[0]),
        backPt[1] - (pt[1] - 2 * n[1]),
        backPt[2] - (pt[2] - 2 * n[2]),
      ) < 1e-5,
    );
  }

  // 3. Reflected camera pose & Eric Lengyel oblique near-plane clipping ([-1,1] and [0,1])
  {
    const mirrorPt: [number, number, number] = [0, 1, 0];
    const mirrorN: [number, number, number] = [0, 0, 1];
    const pose = computeReflectedCameraTransform(
      [0.5, 1.5, 2.0],
      [0, 0, -1],
      [0, 1, 0],
      mirrorPt,
      mirrorN,
    );
    assert.ok(Math.abs(pose.position[0] - 0.5) < 1e-6);
    assert.ok(Math.abs(pose.position[1] - 1.5) < 1e-6);
    assert.ok(Math.abs(pose.position[2] + 2.0) < 1e-6);
    assert.ok(Math.abs(pose.target[2] + 1.0) < 1e-6);
    assert.ok(Math.abs(pose.up[1] - 1.0) < 1e-6);

    const vCam = new THREE.PerspectiveCamera(60, 1.0, 0.1, 100);
    vCam.position.set(...pose.position);
    vCam.up.set(...pose.up);
    vCam.lookAt(...pose.target);
    vCam.updateMatrixWorld(true);
    vCam.matrixWorldInverse.copy(vCam.matrixWorld).invert();

    // OpenGL / WebGL [-1, 1] NDC Z
    const obGl = applyObliqueClipPlane(
      vCam.projectionMatrix.elements,
      vCam.matrixWorldInverse.elements,
      mirrorPt,
      mirrorN,
      0.0,
      false,
    );
    const vpGl = mul4(obGl, vCam.matrixWorldInverse.elements);
    const onPlane = transformPoint4(vpGl, [0.2, 1.2, 0.0]);
    assert.ok(
      Math.abs(onPlane[2] / onPlane[3] + 1.0) < 1e-4,
      `Point on mirror plane must map to z_ndc=-1, got ${onPlane[2] / onPlane[3]}`,
    );
    const behindPlane = transformPoint4(vpGl, [0.2, 1.2, -0.5]);
    assert.ok(
      behindPlane[2] / behindPlane[3] < -1.0,
      'Point behind mirror must be clipped (z_ndc < -1)',
    );
    const inFront = transformPoint4(vpGl, [0.2, 1.2, 1.5]);
    assert.ok(
      inFront[2] / inFront[3] > -1.0 && inFront[2] / inFront[3] < 1.0,
      'Point in front of mirror must stay inside clip volume',
    );

    // WebGPU / Metal / Vulkan [0, 1] NDC Z
    const nNear = 0.1;
    const nFar = 100;
    const f = 1 / Math.tan((60 * Math.PI) / 360);
    const proj01 = new Float32Array(16);
    proj01[0] = f;
    proj01[5] = f;
    proj01[10] = -nFar / (nFar - nNear);
    proj01[11] = -1;
    proj01[14] = (-nFar * nNear) / (nFar - nNear);
    const ob01 = applyObliqueClipPlane(
      proj01,
      vCam.matrixWorldInverse.elements,
      mirrorPt,
      mirrorN,
      0.0,
      true,
    );
    const vp01 = mul4(ob01, vCam.matrixWorldInverse.elements);
    const onPlane01 = transformPoint4(vp01, [0.2, 1.2, 0.0]);
    assert.ok(
      Math.abs(onPlane01[2] / onPlane01[3]) < 1e-4,
      `Point on mirror plane must map to z_ndc=0 in [0,1] mode, got ${onPlane01[2] / onPlane01[3]}`,
    );
    const behind01 = transformPoint4(vp01, [0.2, 1.2, -0.5]);
    assert.ok(
      behind01[2] / behind01[3] < 0.0,
      'Point behind mirror must be clipped (z_ndc < 0) in [0,1] mode',
    );
    const inFront01 = transformPoint4(vp01, [0.2, 1.2, 1.5]);
    assert.ok(
      inFront01[2] / inFront01[3] > 0.0 && inFront01[2] / inFront01[3] < 1.0,
      'Point in front of mirror must stay in (0, 1)',
    );
  }

  // 4. PMREM fallback gating (hidden, stereo XR, back-facing, out-of-range, distance fade)
  {
    const opts = parsePlanarMirror({maxDistance: 8.0, roughness: 0.1})!;
    const active = evaluatePlanarMirrorGate([0, 1, 3], [0, 1, 0], [0, 0, 1], opts, true, false);
    assert.equal(active.active, true);
    assert.ok(active.reflectionWeight > 0.85);

    const fading = evaluatePlanarMirrorGate([0, 1, 7.4], [0, 1, 0], [0, 0, 1], opts, true, false);
    assert.equal(fading.active, true);
    assert.ok(fading.reflectionWeight > 0 && fading.reflectionWeight < active.reflectionWeight);

    const far = evaluatePlanarMirrorGate([0, 1, 9.0], [0, 1, 0], [0, 0, 1], opts, true, false);
    assert.equal(far.active, false);
    assert.equal(far.fallbackReason, 'out-of-range');

    const back = evaluatePlanarMirrorGate([0, 1, -1.0], [0, 1, 0], [0, 0, 1], opts, true, false);
    assert.equal(back.active, false);
    assert.equal(back.fallbackReason, 'back-facing');

    const stereo = evaluatePlanarMirrorGate([0, 1, 2.0], [0, 1, 0], [0, 0, 1], opts, true, true);
    assert.equal(stereo.active, false);
    assert.equal(stereo.fallbackReason, 'xr-stereo');

    const hidden = evaluatePlanarMirrorGate([0, 1, 2.0], [0, 1, 0], [0, 0, 1], opts, false, false);
    assert.equal(hidden.active, false);
    assert.equal(hidden.fallbackReason, 'hidden');
  }

  // 5. PlanarMirrorController zero-cost dormant path, live pass + PMREM fallback + dispose restore
  {
    const ctrl = new PlanarMirrorController();
    const emptyScene = new THREE.Scene();
    emptyScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    assert.equal(ctrl.collectFromScene(emptyScene), 0);
    assert.equal(ctrl.isDormant, true);

    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    cam.position.set(0, 1, 3);
    cam.lookAt(0, 1, 0);
    cam.updateMatrixWorld(true);

    let renderCalls = 0;
    const mockRenderer = {
      isWebGLRenderer: true,
      xr: {enabled: false, isPresenting: false},
      shadowMap: {autoUpdate: true},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: () => {
        renderCalls++;
      },
      clear: () => {},
    } as any;

    assert.equal(ctrl.render(mockRenderer, emptyScene, cam), 0);
    assert.equal(renderCalls, 0, 'Dormant controller must perform zero render passes');

    // Scene with a planarMirror mesh
    const mirrorScene = new THREE.Scene();
    const origMat = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.04});
    const mirrorMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.8), origMat);
    mirrorMesh.name = 'VanityMirror';
    mirrorMesh.position.set(0, 1, 0);
    mirrorMesh.userData.xr = {
      planarMirror: {resolution: 256, roughness: 0.04, maxDistance: 6.0},
    };
    mirrorScene.add(mirrorMesh);
    mirrorScene.updateMatrixWorld(true);

    assert.equal(ctrl.collectFromScene(mirrorScene), 1);
    assert.equal(ctrl.isDormant, false);

    // Within range -> renders live reflection pass and swaps to mirror ShaderMaterial
    assert.equal(ctrl.render(mockRenderer, mirrorScene, cam), 1);
    assert.equal(renderCalls, 1);
    assert.notEqual(mirrorMesh.material, origMat);
    assert.equal(ctrl.lastActiveCount, 1);

    // Move camera out of range -> falls back to original PMREM material, 0 render passes
    cam.position.set(0, 1, 10);
    cam.updateMatrixWorld(true);
    assert.equal(ctrl.render(mockRenderer, mirrorScene, cam), 0);
    assert.equal(renderCalls, 1);
    assert.equal(mirrorMesh.material, origMat);

    // Move back into range, then dispose -> restores original material cleanly
    cam.position.set(0, 1, 2);
    cam.updateMatrixWorld(true);
    assert.equal(ctrl.render(mockRenderer, mirrorScene, cam), 1);
    assert.notEqual(mirrorMesh.material, origMat);

    // Orthographic camera must cleanly fall back to original PMREM material (zero NaNs)
    const ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 50);
    ortho.position.set(0, 1, 2);
    ortho.lookAt(0, 1, 0);
    ortho.updateMatrixWorld(true);
    assert.equal(ctrl.render(mockRenderer, mirrorScene, ortho), 0);
    assert.equal(mirrorMesh.material, origMat);

    // WebGPURenderer must fall back cleanly to PMREM material without throwing
    const webgpuMock = {
      isWebGPURenderer: true,
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: () => {},
    } as any;
    const ctrlWebGpu = new PlanarMirrorController();
    ctrlWebGpu.collectFromScene(mirrorScene);
    assert.equal(ctrlWebGpu.render(webgpuMock, mirrorScene, cam), 0);
    assert.equal(mirrorMesh.material, origMat);
    ctrlWebGpu.dispose();

    ctrl.dispose();
    assert.equal(mirrorMesh.material, origMat);
    assert.equal(ctrl.isDormant, true);
  }

  // 6. Audit regressions: NaN gate inputs, negative dotCQ oblique abort, zero-scale normal,
  //    multi-primitive parent userData, ANDROID_xr_scenecore, explicit false, & 8-mirror cap.
  {
    const opts = parsePlanarMirror({maxDistance: 8.0})!;
    const nanGate = evaluatePlanarMirrorGate([NaN, 1, 2], [0, 1, 0], [0, 0, 1], opts, true, false);
    assert.equal(nanGate.active, false);
    assert.equal(nanGate.fallbackReason, 'degenerate');

    // Negative dotCQ (camera facing away from mirror plane): must NOT invert clip plane
    const awayCam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
    awayCam.position.set(0, 1, 2);
    awayCam.lookAt(0, 1, 10); // looking away from z=0 plane
    awayCam.updateMatrixWorld(true);
    awayCam.matrixWorldInverse.copy(awayCam.matrixWorld).invert();
    const origProj = new Float32Array(awayCam.projectionMatrix.elements);
    const abProj = applyObliqueClipPlane(
      awayCam.projectionMatrix.elements,
      awayCam.matrixWorldInverse.elements,
      [0, 1, 0],
      [0, 0, 1],
      0.003,
      false,
    );
    assert.deepEqual(abProj, origProj, 'Negative dotCQ must leave projection unchanged');

    // Non-zero clipBias pushes near clip slightly into visible half-space
    const frontCam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
    frontCam.position.set(0, 1, -2);
    frontCam.lookAt(0, 1, 0);
    frontCam.updateMatrixWorld(true);
    frontCam.matrixWorldInverse.copy(frontCam.matrixWorld).invert();
    const biased = applyObliqueClipPlane(
      frontCam.projectionMatrix.elements,
      frontCam.matrixWorldInverse.elements,
      [0, 1, 0],
      [0, 0, 1],
      0.05,
      false,
    );
    const vpBiased = mul4(biased, frontCam.matrixWorldInverse.elements);
    const atPlane = transformPoint4(vpBiased, [0, 1, 0]);
    assert.ok(atPlane[2] / atPlane[3] < -1.0, 'Positive clipBias must clip exact plane to avoid z-fighting');
    const pastBias = transformPoint4(vpBiased, [0, 1, 0.06]);
    assert.ok(pastBias[2] / pastBias[3] > -1.0, 'Points beyond clipBias remain visible');

    // Zero-scale axis (scale.z = 0) + multi-primitive Group + ANDROID_xr_scenecore + explicit false + 8-mirror cap
    const s = new THREE.Scene();
    const group = new THREE.Group();
    group.userData.xr = {planarMirror: {resolution: 256, maxDistance: 8}};
    const prim = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    prim.name = 'MultiPrim_1';
    prim.scale.set(1, 1, 0); // zero thickness!
    group.add(prim);
    s.add(group);

    const optOut = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    optOut.name = 'SceneCoreMirror';
    optOut.userData.xr = {planarMirror: false}; // must NOT fall through to glTF name match
    s.add(optOut);

    const scMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    scMesh.name = 'AndroidMirror';
    s.add(scMesh);

    const gltf = {
      nodes: [
        {name: 'SceneCoreMirror', extras: {xr: {planarMirror: true}}},
        {name: 'AndroidMirror', extensions: {ANDROID_xr_scenecore: {planarMirror: {resolution: 128}}}},
      ],
    };
    const ctrl2 = new PlanarMirrorController();
    assert.equal(ctrl2.collectFromScene(s, gltf), 2, 'Should find multi-prim + ANDROID_xr_scenecore, skip explicit false');

    // Zero-thickness mirror must still render actively (cofactor normal != 0)
    const cam2 = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    cam2.position.set(0, 0, 2);
    cam2.lookAt(0, 0, 0);
    cam2.updateMatrixWorld(true);
    let rtCalls = 0;
    const mr2 = {
      capabilities: {isWebGL2: true},
      extensions: {has: () => false}, // no half-float ext -> must use UnsignedByteType
      getRenderTarget: () => null,
      setRenderTarget: () => {
        rtCalls++;
      },
      render: () => {},
      clear: () => {},
    } as any;
    assert.equal(ctrl2.render(mr2, s, cam2, false), 2);
    assert.ok(rtCalls > 0);
    // Stereo XR skips rendering and must NOT call setRenderTarget
    const prevRtCalls = rtCalls;
    assert.equal(ctrl2.render(mr2, s, cam2, true), 0);
    assert.equal(rtCalls, prevRtCalls, 'Stereo XR fallback must not touch renderer renderTarget');
    ctrl2.dispose();

    // 8-mirror cap
    const many = new THREE.Scene();
    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
      m.userData.xr = {planarMirror: true};
      many.add(m);
    }
    const ctrlCap = new PlanarMirrorController();
    assert.equal(ctrlCap.collectFromScene(many), 8, 'Must enforce 8-mirror cap per scene');
    ctrlCap.dispose();

    // validateXRTraits checks invalid normal & tint
    const badMirror = validateXRTraits({
      planarMirror: {normal: [0, 0, 0], tint: 'not-a-color', maxBounces: 5, dirtyThreshold: 2, anisotropy: 32},
    });
    assert.ok(badMirror.filter((i) => i.code === 'TL202').length >= 5);
  }

  // 7. Kooima mirror-quad off-axis projection, mipmaps + anisotropy, eye-translation dirty cache,
  //    sibling PMREM fallback (never hidden!), and optional depth-separated maxBounces: 2.
  {
    const def = parsePlanarMirror(true)!;
    assert.equal(def.maxBounces, 1);
    assert.equal(def.dirtyThreshold, 0.002);
    assert.equal(def.anisotropy, 4);

    const clamped = parsePlanarMirror({maxBounces: 9, dirtyThreshold: 1.5, anisotropy: 64})!;
    assert.equal(clamped.maxBounces, 2);
    assert.equal(clamped.dirtyThreshold, 0.5);
    assert.equal(clamped.anisotropy, 16);

    // Kooima projection math: mirror in z=0 plane, x in [-1, 1], y in [0, 2], outward normal +Z
    const pa: [number, number, number] = [-1, 0, 0];
    const pb: [number, number, number] = [1, 0, 0];
    const pc: [number, number, number] = [-1, 2, 0];
    const pd: [number, number, number] = [1, 2, 0];
    const eye: [number, number, number] = [0.2, 1.0, 3.0];

    const kGl = computeKooimaMirrorCamera(eye, pa, pb, pc, 0.003, 100, false)!;
    assert.ok(kGl, 'Kooima camera must succeed for front-facing eye');
    assert.ok(Math.abs(kGl.eye[0] - 0.2) < 1e-6);
    assert.ok(Math.abs(kGl.eye[1] - 1.0) < 1e-6);
    assert.ok(Math.abs(kGl.eye[2] - -3.0) < 1e-6);
    assert.ok(Math.abs(kGl.near - 3.003) < 1e-5);

    // Quad corners map cleanly to [0, 1] x [0, 1] UV bounds (100% RT utilization)
    const uvOf = (mat: Float32Array, p: [number, number, number]): [number, number] => {
      const c = transformPoint4(mat, p);
      return [c[0] / c[3], c[1] / c[3]];
    };
    const [uA, vA] = uvOf(kGl.textureMatrix, pa);
    const [uB, vB] = uvOf(kGl.textureMatrix, pb);
    const [uC, vC] = uvOf(kGl.textureMatrix, pc);
    const [uD, vD] = uvOf(kGl.textureMatrix, pd);
    assert.ok(Math.abs(uA - 1) < 1e-5 && Math.abs(vA - 0) < 1e-5, `pa UV=${uA},${vA}`);
    assert.ok(Math.abs(uB - 0) < 1e-5 && Math.abs(vB - 0) < 1e-5, `pb UV=${uB},${vB}`);
    assert.ok(Math.abs(uC - 1) < 1e-5 && Math.abs(vC - 1) < 1e-5, `pc UV=${uC},${vC}`);
    assert.ok(Math.abs(uD - 0) < 1e-5 && Math.abs(vD - 1) < 1e-5, `pd UV=${uD},${vD}`);

    // Reflected ray alignment: a room point Q along the reflected ray from eye through mirror M
    // must project to the EXACT same UV as M!
    const M: [number, number, number] = [0.5, 1.3, 0.0];
    const Q: [number, number, number] = [
      kGl.eye[0] + 2 * (M[0] - kGl.eye[0]),
      kGl.eye[1] + 2 * (M[1] - kGl.eye[1]),
      kGl.eye[2] + 2 * (M[2] - kGl.eye[2]),
    ];
    const [uM, vM] = uvOf(kGl.textureMatrix, M);
    const [uQ, vQ] = uvOf(kGl.textureMatrix, Q);
    assert.ok(Math.abs(uM - uQ) < 1e-5 && Math.abs(vM - vQ) < 1e-5, 'Reflected point must match mirror UV');

    // Hardware near clip plane sits at z = +clipBias (both OpenGL [-1,1] and WebGPU/Metal [0,1])
    const pvGl = mul4(kGl.projectionMatrix, kGl.viewMatrix);
    const atPlaneGl = transformPoint4(pvGl, [0, 1, 0]);
    assert.ok(atPlaneGl[2] / atPlaneGl[3] < -1.0, 'OpenGL clipBias clips exact mirror plane');
    const inFrontGl = transformPoint4(pvGl, [0, 1, 0.05]);
    assert.ok(inFrontGl[2] / inFrontGl[3] > -1.0 && inFrontGl[2] / inFrontGl[3] < 1.0);

    const k01 = computeKooimaMirrorCamera(eye, pa, pb, pc, 0.003, 100, true)!;
    const pv01 = mul4(k01.projectionMatrix, k01.viewMatrix);
    const atPlane01 = transformPoint4(pv01, [0, 1, 0]);
    assert.ok(atPlane01[2] / atPlane01[3] < 0.0, 'Zero-to-one clipBias clips exact mirror plane');
    const inFront01 = transformPoint4(pv01, [0, 1, 0.05]);
    assert.ok(inFront01[2] / inFront01[3] > 0.0 && inFront01[2] / inFront01[3] < 1.0);

    // Back-facing eye returns null
    assert.equal(computeKooimaMirrorCamera([0, 1, -1], pa, pb, pc), null);

    // Two facing mirrors with maxBounces: 2 -> verify mipmaps/anisotropy, sibling PMREM fallback
    // (never hidden!), Pass 2 ping-pong reflections, and eye-translation dirty cache!
    const room = new THREE.Scene();
    const matA = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    const matB = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    const mirrorA = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.0), matA);
    mirrorA.name = 'MirrorA';
    mirrorA.position.set(0, 1, -2);
    mirrorA.userData.xr = {
      planarMirror: {resolution: 256, maxDistance: 10, maxBounces: 2, dirtyThreshold: 0.01, anisotropy: 8},
    };
    const mirrorB = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.0), matB);
    mirrorB.name = 'MirrorB';
    mirrorB.position.set(0, 1, 2);
    mirrorB.rotation.y = Math.PI; // faces -Z toward MirrorA
    mirrorB.userData.xr = {
      planarMirror: {resolution: 256, maxDistance: 10, maxBounces: 2, dirtyThreshold: 0.01, anisotropy: 8},
    };
    room.add(mirrorA, mirrorB);
    room.updateMatrixWorld(true);

    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    cam.position.set(0, 1, 0); // between both mirrors, facing MirrorA
    cam.lookAt(0, 1, -2);
    cam.updateMatrixWorld(true);

    interface PassLog {
      rt: any;
      visA: boolean;
      visB: boolean;
      isOrigA: boolean;
      isOrigB: boolean;
      camPos: [number, number, number];
      boundTexA: any;
      boundTexB: any;
    }
    const passLogs: PassLog[] = [];
    let currentRt: any = null;
    const gl2Mock = {
      capabilities: {isWebGL2: true, maxRenderbufferSize: 4096, getMaxAnisotropy: () => 4},
      extensions: {has: () => true},
      xr: {enabled: false},
      shadowMap: {autoUpdate: true},
      getRenderTarget: () => currentRt,
      setRenderTarget: (rt: any) => {
        currentRt = rt;
      },
      clear: () => {},
      render: (_s: any, c: any) => {
        passLogs.push({
          rt: currentRt,
          visA: mirrorA.visible,
          visB: mirrorB.visible,
          isOrigA: mirrorA.material === matA,
          isOrigB: mirrorB.material === matB,
          camPos: [c.position.x, c.position.y, c.position.z],
          boundTexA: (mirrorA.material as any)?.uniforms?.tDiffuse?.value ?? null,
          boundTexB: (mirrorB.material as any)?.uniforms?.tDiffuse?.value ?? null,
        });
      },
    } as any;

    const ctrl2 = new PlanarMirrorController();
    assert.equal(ctrl2.collectFromScene(room), 2);
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastActiveCount, 2);
    assert.equal(ctrl2.lastRenderedCount, 4, '2 mirrors x (1 depth-2 sibling + 1 primary) = 4 offscreen renders');
    assert.equal(passLogs.length, 4);

    // Aspect-matched RT (1.5 x 2.0 @ 256 -> 192 x 256) + mipmaps + anisotropy on WebGL2
    const rtScratch = passLogs[0]!.rt;
    const rtA = passLogs[1]!.rt;
    const rtScratchReuse = passLogs[2]!.rt;
    const rtB = passLogs[3]!.rt;
    assert.equal(rtA.width, 192, '1.5x2.0 mirror @ 256 must size width to 192');
    assert.equal(rtA.height, 256);
    assert.equal(rtA.texture.generateMipmaps, true);
    assert.equal(rtA.texture.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(rtA.texture.anisotropy, 4, 'Anisotropy clamped to maxAnisotropy=4');
    assert.equal(rtScratchReuse, rtScratch, 'Pooled depth-2 scratch RT must be reused across mirrors');
    assert.notEqual(rtScratch, rtA);
    assert.notEqual(rtScratch, rtB);
    assert.notEqual(rtA, rtB);

    // Pass 0: Sibling B rendered from reflect(E, A)=(0,1,-4) -> virtual eye reflect((0,1,-4), z=2)=(0,1,+8)
    // with A visible as PMREM fallback (never hidden!).
    assert.equal(passLogs[0]!.visB, false);
    assert.equal(passLogs[0]!.visA, true, 'Depth-3 mirror A must stay visible with PMREM fallback');
    assert.equal(passLogs[0]!.isOrigA, true);
    assert.ok(Math.abs(passLogs[0]!.camPos[2] - 8.0) < 1e-5, `Depth-2 B virtual eye z=${passLogs[0]!.camPos[2]}`);

    // Pass 1: Primary A rendered from reflect(E, A)=(0,1,-4) directly into rtA, with B showing scratch (zero feedback).
    assert.equal(passLogs[1]!.visA, false);
    assert.equal(passLogs[1]!.visB, true);
    assert.equal(passLogs[1]!.isOrigB, false, 'Sibling B displays depth-2 reflected-eye texture during A pass');
    assert.equal(passLogs[1]!.boundTexB, rtScratch.texture);
    assert.notEqual(passLogs[1]!.boundTexB, rtA.texture);
    assert.ok(Math.abs(passLogs[1]!.camPos[2] - -4.0) < 1e-5);

    // Pass 2: Sibling A rendered from reflect(E, B)=(0,1,+4) -> virtual eye (0,1,-8), B visible as PMREM fallback.
    assert.equal(passLogs[2]!.visA, false);
    assert.equal(passLogs[2]!.visB, true);
    assert.equal(passLogs[2]!.isOrigB, true);
    assert.ok(Math.abs(passLogs[2]!.camPos[2] - -8.0) < 1e-5, `Depth-2 A virtual eye z=${passLogs[2]!.camPos[2]}`);

    // Pass 3: Primary B rendered from reflect(E, B)=(0,1,+4) directly into rtB, with A showing scratch.
    assert.equal(passLogs[3]!.visB, false);
    assert.equal(passLogs[3]!.visA, true);
    assert.equal(passLogs[3]!.isOrigA, false);
    assert.equal(passLogs[3]!.boundTexA, rtScratch.texture);
    assert.ok(Math.abs(passLogs[3]!.camPos[2] - 4.0) < 1e-5);

    // Frame 2: rotate camera in place (zero eye translation) -> dirty cache HIT (0 renders!)
    cam.lookAt(0.5, 1.2, -2);
    cam.updateMatrixWorld(true);
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastActiveCount, 2);
    assert.equal(ctrl2.lastRenderedCount, 0, 'Rotation-only must hit eye-translation dirty cache');

    // Sub-threshold translation (< 0.01 m) -> still cache HIT
    cam.position.set(0.004, 1, 0);
    cam.updateMatrixWorld(true);
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastRenderedCount, 0);

    // Explicit invalidate() -> forces redraw even without camera translation
    ctrl2.invalidate();
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastRenderedCount, 4);

    // Eye translation >= dirtyThreshold -> redraws
    cam.position.set(0.1, 1, 0);
    cam.updateMatrixWorld(true);
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastRenderedCount, 4);

    // Audit regression: sibling visibility toggle invalidates remaining mirror
    mirrorB.visible = false;
    assert.equal(ctrl2.render(gl2Mock, room, cam), 1);
    assert.equal(ctrl2.lastRenderedCount, 1, 'Hiding sibling must invalidate remaining mirror');
    mirrorB.visible = true;
    assert.equal(ctrl2.render(gl2Mock, room, cam), 2);
    assert.equal(ctrl2.lastRenderedCount, 4, 'Re-showing sibling must refresh depth-2 + primary passes');

    // Audit regression: differing dirtyThresholds (A hits cache, B redraws -> A does NOT need redraw
    // because A's depth-2 reflection depends on E_A and B's quad, not B's real-eye Pass-1!)
    const matA2 = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    const matB2 = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    const mA2 = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.0, 0.04), matA2); // thin slab -> front face at z=+0.02
    mA2.position.set(0, 1, -2);
    mA2.scale.set(-1, 1, 1); // mirrored scale!
    mA2.userData.xr = {
      planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 2, dirtyThreshold: 0.25},
    };
    const mB2 = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.0), matB2);
    mB2.position.set(0, 1, 2);
    mB2.rotation.y = Math.PI;
    mB2.userData.xr = {
      planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 1, dirtyThreshold: 0.002},
    };
    const room2 = new THREE.Scene();
    room2.add(mA2, mB2);
    room2.updateMatrixWorld(true);
    const camMix = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    camMix.position.set(0, 1, 0);
    camMix.lookAt(0, 1, -2);
    camMix.updateMatrixWorld(true);
    const ctrlMix = new PlanarMirrorController();
    assert.equal(ctrlMix.collectFromScene(room2), 2);
    assert.equal(ctrlMix.render(gl2Mock, room2, camMix), 2);
    // mA2 has maxBounces: 2 (depth-2 B + primary A = 2), mB2 has maxBounces: 1 (primary B = 1) -> 3 renders
    assert.equal(ctrlMix.lastRenderedCount, 3);
    const savedTexMatA = new Float32Array((mA2.material as THREE.ShaderMaterial).uniforms.uTextureMatrix.value.elements);
    // Translate 0.1 m (< mA2 dirtyThreshold 0.25, >= mB2 dirtyThreshold 0.002)
    camMix.position.set(0.1, 1, 0);
    camMix.updateMatrixWorld(true);
    assert.equal(ctrlMix.render(gl2Mock, room2, camMix), 2);
    assert.equal(ctrlMix.lastRenderedCount, 1, 'Only dirty mB2 redraws; cached mA2 depth-2 stays valid');
    const afterTexMatA = (mA2.material as THREE.ShaderMaterial).uniforms.uTextureMatrix.value.elements;
    for (let i = 0; i < 16; i++) {
      assert.ok(Math.abs(afterTexMatA[i]! - savedTexMatA[i]!) < 1e-6, 'Cached mA2 must preserve textureMatrix');
    }

    // Audit regression: dirtyThreshold: 0 always redraws, and throw mid-render restores visibility/target cleanly
    const mZero = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    mZero.position.set(0, 1, -1);
    mZero.userData.xr = {planarMirror: {resolution: 128, maxDistance: 10, dirtyThreshold: 0}};
    const sZero = new THREE.Scene();
    sZero.add(mZero);
    sZero.updateMatrixWorld(true);
    const ctrlZero = new PlanarMirrorController();
    ctrlZero.collectFromScene(sZero);
    assert.equal(ctrlZero.render(gl2Mock, sZero, camMix), 1);
    assert.equal(ctrlZero.lastRenderedCount, 1);
    assert.equal(ctrlZero.render(gl2Mock, sZero, camMix), 1);
    assert.equal(ctrlZero.lastRenderedCount, 1, 'dirtyThreshold=0 must redraw every frame');
    let threw = false;
    const throwingMock = {
      ...gl2Mock,
      render: () => {
        throw new Error('simulated WebGL context lost');
      },
    } as any;
    try {
      ctrlZero.render(throwingMock, sZero, camMix);
    } catch {
      threw = true;
    }
    assert.equal(threw, true);
    assert.equal(mZero.visible, true, 'finally block must restore mirror visibility after render throw');
    ctrlZero.dispose();
    ctrlMix.dispose();

    ctrl2.dispose();
    assert.equal(mirrorA.material, matA);
    assert.equal(mirrorB.material, matB);
  }

  // 8. Opt-in three-live/mirrors registry factory works with injected THREE deps
  //    and late-loaded installPlanarMirrors() activates on next ThreeJsView.render()
  {
    const reg = getSharedRegistry();
    delete reg.createPlanarMirrorController;
    installPlanarMirrors();
    assert.equal(typeof reg.createPlanarMirrorController, 'function');
    const regCtrl = reg.createPlanarMirrorController!({
      Color: THREE.Color,
      FrontSide: THREE.FrontSide,
      HalfFloatType: THREE.HalfFloatType,
      LinearFilter: THREE.LinearFilter,
      LinearMipmapLinearFilter: THREE.LinearMipmapLinearFilter,
      Matrix4: THREE.Matrix4,
      PerspectiveCamera: THREE.PerspectiveCamera,
      ShaderMaterial: THREE.ShaderMaterial,
      UnsignedByteType: THREE.UnsignedByteType,
      Vector3: THREE.Vector3,
      WebGLRenderTarget: THREE.WebGLRenderTarget,
    });
    assert.equal(regCtrl.count, 0);
    regCtrl.dispose();

    {
      const prevFactory = reg.createPlanarMirrorController;
      delete reg.createPlanarMirrorController;
      const mockCanvas = {
        width: 300,
        height: 150,
        clientWidth: 300,
        clientHeight: 150,
        style: {},
        getContext: () => null,
        addEventListener: () => {},
        removeEventListener: () => {},
        getBoundingClientRect: () => ({left: 0, top: 0, width: 300, height: 150}),
      } as any;
      const view = new ThreeJsView(mockCanvas, mockCanvas, {autoStart: false});
      let mirrorRtCalls = 0;
      (view as any).renderer = {
        capabilities: {isWebGL2: true},
        extensions: {has: () => false},
        getRenderTarget: () => null,
        setRenderTarget: (rt: unknown) => {
          if (rt !== null) mirrorRtCalls++;
        },
        resetState: () => {},
        render: () => {},
        clear: () => {},
        dispose: () => {},
        domElement: mockCanvas,
      };
      const lateRoot = new THREE.Group();
      const lateMirror = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.05}),
      );
      lateMirror.userData.xr = {planarMirror: {resolution: 128}};
      lateRoot.add(lateMirror);
      (view as any).scene.add(lateRoot);
      (view as any).gltfRoot = lateRoot;
      (view as any).camera.position.set(0, 0, 3);
      (view as any).camera.lookAt(0, 0, 0);
      try {
        view.render();
        assert.equal(
          (view as any).planarMirrors,
          null,
          'Without mirrors plugin registered, planarMirrors remains null',
        );
        assert.equal(mirrorRtCalls, 0);

        installPlanarMirrors();
        view.render();
        assert.ok(
          (view as any).planarMirrors !== null &&
            (view as any).planarMirrors.count === 1,
          'Late-registered installPlanarMirrors() collects scene mirrors on next render()',
        );
        assert.ok(
          mirrorRtCalls > 0,
          'Late-registered mirrors render immediately on the same frame',
        );
      } finally {
        view.dispose();
        reg.createPlanarMirrorController = prevFactory;
      }
    }
  }

  // 9. Aspect-matched RTs, multi-bathroom LRU eviction & pooling, proactive idle eviction,
  //    true depth-2 reflected-eye Pass 2 for 90-deg perpendicular mirrors, frustum culling,
  //    in-range back-facing sibling, sibling motion invalidation, and room-neutral fallbackColor.
  {
    // 9a. Aspect-matched sizing & VRAM savings
    assert.deepEqual(computeMirrorRenderTargetSize(512, 1.8, 0.9), [512, 256]);
    assert.deepEqual(computeMirrorRenderTargetSize(512, 0.6, 1.1), [280, 512]);
    assert.deepEqual(computeMirrorRenderTargetSize(512, 1.0, 1.0), [512, 512]);
    assert.deepEqual(computeMirrorRenderTargetSize(512, 0, 0), [512, 512]);
    assert.deepEqual(computeMirrorRenderTargetSize(512, 4.0, 0.1), [512, 64]);
    assert.deepEqual(halveMirrorRenderTargetSize(280, 512), [140, 256]);
    assert.deepEqual(halveMirrorRenderTargetSize(64, 64), [64, 64]);
    const sqBytes = estimateMirrorRenderTargetBytes(512, 512, 4, true, true);
    const cabBytes = estimateMirrorRenderTargetBytes(280, 512, 4, true, true);
    assert.ok(cabBytes < sqBytes * 0.56, `Cabinet aspect RT should save >=44% VRAM (${cabBytes} vs ${sqBytes})`);

    // 9b. Multi-bathroom tour (8 square 512x512 4x MSAA maxBounces:2 mirrors across 4 rooms = 117 MiB raw)
    //     under the default 64 MiB ceiling -> LRU evicts earlier rooms; ADU Bath renders full res/MSAA!
    const house = new THREE.Scene();
    const roomMirrors: THREE.Mesh[][] = [];
    for (let r = 0; r < 4; r++) {
      const rx = r * 20;
      const m1 = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), new THREE.MeshStandardMaterial());
      m1.name = `Bath${r}_M1`;
      m1.position.set(rx, 1.2, -1.5);
      m1.userData.xr = {planarMirror: {resolution: 512, samples: 4, maxDistance: 5.0, maxBounces: 2}};
      const m2 = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), new THREE.MeshStandardMaterial());
      m2.name = `Bath${r}_M2`;
      m2.position.set(rx, 1.2, 1.5);
      m2.rotation.y = Math.PI;
      m2.userData.xr = {planarMirror: {resolution: 512, samples: 4, maxDistance: 5.0, maxBounces: 2}};
      house.add(m1, m2);
      roomMirrors.push([m1, m2]);
    }
    house.updateMatrixWorld(true);

    let tourCurRt: any = null;
    const tourRts: any[] = [];
    const seenRts = new Set<any>();
    let disposedCount = 0;
    const tourGl = {
      capabilities: {isWebGL2: true, maxRenderbufferSize: 4096, getMaxAnisotropy: () => 8},
      extensions: {has: () => true},
      xr: {enabled: false},
      shadowMap: {autoUpdate: true},
      getRenderTarget: () => tourCurRt,
      setRenderTarget: (rt: any) => {
        tourCurRt = rt;
        if (rt && !seenRts.has(rt)) {
          seenRts.add(rt);
          const origDispose = rt.dispose.bind(rt);
          rt.dispose = () => {
            disposedCount++;
            origDispose();
          };
        }
      },
      clear: () => {},
      render: () => {
        tourRts.push(tourCurRt);
      },
    } as any;

    const tourCam = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    const tourCtrl = new PlanarMirrorController();
    assert.equal(tourCtrl.maxVramBytes, MAX_PLANAR_MIRROR_VRAM_BYTES);
    assert.equal(tourCtrl.collectFromScene(house), 8);

    // Walk Bath 0 -> Bath 1 -> Bath 2 -> Bath 3 (ADU Bath) -> back to Bath 0
    for (const r of [0, 1, 2, 3, 0]) {
      tourRts.length = 0;
      tourCam.position.set(r * 20, 1.2, 0);
      tourCam.lookAt(r * 20, 1.2, -1.5);
      tourCam.updateMatrixWorld(true);
      assert.equal(tourCtrl.render(tourGl, house, tourCam), 2, `Bath ${r} must keep both mirrors active`);
      assert.equal(tourCtrl.lastRenderedCount, 4, `Bath ${r} must render depth-2 for both mirrors`);
      assert.ok(tourCtrl.vramUsageBytes <= tourCtrl.maxVramBytes, `VRAM exceeded: ${tourCtrl.vramUsageBytes}`);
      for (const rt of tourRts) {
        assert.equal(rt.width, 512, `Bath ${r} RT must not be downgraded`);
        assert.equal(rt.height, 512);
        assert.equal(rt.samples, 4, `Bath ${r} MSAA must not be downgraded`);
      }
    }
    assert.ok(tourCtrl.evictionCount >= 6, `Expected LRU evictions across 4-bath tour, got ${tourCtrl.evictionCount}`);
    assert.ok(disposedCount >= 6, `Expected evicted RTs to call .dispose(), got ${disposedCount}`);

    // Explicit releaseInactiveTargets() drops all inactive + idle scratch RTs
    tourCam.position.set(0, 1.2, 100); // all rooms out of range
    tourCam.updateMatrixWorld(true);
    assert.equal(tourCtrl.render(tourGl, house, tourCam), 0);
    const released = tourCtrl.releaseInactiveTargets();
    assert.ok(released >= 3, `Expected >=3 RTs released (2 primary + 1 scratch), got ${released}`);
    assert.equal(tourCtrl.vramUsageBytes, 0);
    tourCtrl.dispose();

    // 9c. Proactive maxInactiveFrames eviction + degraded mirror auto-upgrade once peer leaves range
    const upScene = new THREE.Scene();
    const uA = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    uA.position.set(0, 1, 0);
    uA.userData.xr = {planarMirror: {resolution: 256, samples: 4, maxDistance: 10}};
    const uB = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    uB.position.set(3, 1, 0);
    uB.userData.xr = {planarMirror: {resolution: 256, samples: 4, maxDistance: 4.5}};
    upScene.add(uA, uB);
    upScene.updateMatrixWorld(true);
    const one256Msaa = estimateMirrorRenderTargetBytes(256, 256, 4, true, true);
    const one256NoMsaa = estimateMirrorRenderTargetBytes(256, 256, 0, true, true);
    // Enough for 1 full 4x MSAA + 1 degraded 0x MSAA, NOT 2 full 4x MSAA
    const upCtrl = new PlanarMirrorController({
      maxVramBytes: one256Msaa + one256NoMsaa + 4096,
      maxInactiveFrames: 3,
    });
    upCtrl.collectFromScene(upScene);
    const upCam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    // Closer to uB (dist=1) than uA (dist=3.16) -> uB gets 4x MSAA, uA degrades to 0x MSAA
    tourRts.length = 0;
    upCam.position.set(3, 1, 1);
    upCam.updateMatrixWorld(true);
    assert.equal(upCtrl.render(tourGl, upScene, upCam), 2);
    assert.equal(tourRts[0].samples, 0, 'Further mirror uA must degrade to 0x MSAA while both active');
    assert.equal(tourRts[1].samples, 4, 'Nearer mirror uB gets full 4x MSAA');
    // Move so uB is out of range (>4.5 m) while uA stays active -> uA evicts uB and auto-upgrades to 4x MSAA!
    tourRts.length = 0;
    upCam.position.set(-2, 1, 1);
    upCam.updateMatrixWorld(true);
    assert.equal(upCtrl.render(tourGl, upScene, upCam), 1);
    assert.equal(tourRts[0].samples, 4, 'uA must auto-upgrade back to 4x MSAA after evicting inactive uB');
    // Move away from both for 3 frames -> proactive maxInactiveFrames eviction drops VRAM to 0
    upCam.position.set(0, 1, 30);
    upCam.updateMatrixWorld(true);
    upCtrl.render(tourGl, upScene, upCam);
    upCtrl.render(tourGl, upScene, upCam);
    assert.ok(upCtrl.vramUsageBytes > 0);
    upCtrl.render(tourGl, upScene, upCam);
    assert.equal(upCtrl.vramUsageBytes, 0, 'Proactive eviction must reclaim idle RT at maxInactiveFrames');
    upCtrl.dispose();

    // 9d. 90-degree perpendicular vanity (z=0, N=+Z) + medicine cabinet (x=0, N=+X):
    //     verify virtual camera = reflect(reflect(E, M1), M2) = (-1.0, 1.25, -1.2),
    //     sibling uTextureMatrix matches depth-2 Kooima (NOT real-eye!), restored after pass,
    //     AND room-neutral fallbackColor is parsed, validated, and bound on depth-3 mirrors!
    const fbParsed = parsePlanarMirror({fallbackColor: '#D8D3CA', maxBounces: 2})!;
    assert.equal(fbParsed.fallbackColor, '#d8d3ca');
    assert.equal(parsePlanarMirror({resolution: 256})!.fallbackColor, undefined);
    const badFb = validateXRTraits({planarMirror: {fallbackColor: 'taupe'}});
    assert.ok(badFb.some((i) => i.code === 'TL202' && i.message.includes('fallbackColor')));

    const perpScene = new THREE.Scene();
    const vanityOrig = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    const cabOrig = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.03});
    // Vanity: 1.8 x 0.9 on z=0, x in [0, 1.8], y in [0.8, 1.7], N=+Z -> 512 x 256
    const vanity = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.9), vanityOrig);
    vanity.name = 'Vanity';
    vanity.position.set(0.9, 1.25, 0);
    vanity.userData.xr = {
      planarMirror: {resolution: 512, maxDistance: 10, maxBounces: 2, fallbackColor: '#d8d3ca'},
    };
    // Cabinet: 0.6 x 1.1 on x=0, z in [0.1, 0.7], y in [0.7, 1.8], N=+X -> 280 x 512
    const cabinet = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 1.1), cabOrig);
    cabinet.name = 'Cabinet';
    cabinet.position.set(0, 1.25, 0.4);
    cabinet.rotation.y = Math.PI / 2;
    cabinet.userData.xr = {
      planarMirror: {resolution: 512, maxDistance: 10, maxBounces: 2},
    };
    perpScene.add(vanity, cabinet);
    perpScene.updateMatrixWorld(true);

    const perpCam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    perpCam.position.set(1.0, 1.25, 1.2);
    perpCam.lookAt(0.4, 1.25, 0.0);
    perpCam.updateMatrixWorld(true);

    const perpLogs: Array<{
      rt: any;
      camPos: [number, number, number];
      visV: boolean;
      visC: boolean;
      matV: any;
      matC: any;
      texMatC: Float32Array | null;
      fbColV: string | null;
    }> = [];
    let pCurRt: any = null;
    const perpGl = {
      capabilities: {isWebGL2: true, maxRenderbufferSize: 4096, getMaxAnisotropy: () => 4},
      extensions: {has: () => true},
      xr: {enabled: false},
      shadowMap: {autoUpdate: true},
      getRenderTarget: () => pCurRt,
      setRenderTarget: (rt: any) => {
        pCurRt = rt;
      },
      clear: () => {},
      render: (_s: any, c: any) => {
        const vm = vanity.material as any;
        const cm = cabinet.material as any;
        perpLogs.push({
          rt: pCurRt,
          camPos: [c.position.x, c.position.y, c.position.z],
          visV: vanity.visible,
          visC: cabinet.visible,
          matV: vm,
          matC: cm,
          texMatC: cm?.uniforms?.uTextureMatrix ? new Float32Array(cm.uniforms.uTextureMatrix.value.elements) : null,
          fbColV: vm?.uniforms?.uColor ? '#' + vm.uniforms.uColor.value.getHexString() : null,
        });
      },
    } as any;

    const perpCtrl = new PlanarMirrorController();
    assert.equal(perpCtrl.collectFromScene(perpScene), 2);
    assert.equal(perpCtrl.render(perpGl, perpScene, perpCam), 2);
    assert.equal(perpCtrl.lastRenderedCount, 4);
    // Pass 0: Cabinet rendered from E1 = reflect((1, 1.25, 1.2), z=0) = (1, 1.25, -1.2)
    //      -> virtual eye = reflect(E1, x=0) = (-1.0, 1.25, -1.2)!
    const p0 = perpLogs[0]!;
    assert.equal(p0.visC, false);
    assert.equal(p0.visV, true, 'Depth-3 vanity must remain visible with neutral fallbackColor');
    assert.equal(p0.fbColV, '#d8d3ca', 'Depth-3 vanity must bind room-neutral fallbackColor');
    assert.equal(p0.rt.width, 280);
    assert.equal(p0.rt.height, 512);
    assert.ok(
      Math.hypot(p0.camPos[0] - -1.0, p0.camPos[1] - 1.25, p0.camPos[2] - -1.2) < 1e-5,
      `Expected reflect(reflect(E,M1),M2)=(-1,1.25,-1.2), got ${p0.camPos}`,
    );

    // Pass 1: Vanity rendered into 512x256 RT; Cabinet displays exact depth-2 Kooima textureMatrix
    const p1 = perpLogs[1]!;
    assert.equal(p1.visV, false);
    assert.equal(p1.visC, true);
    assert.equal(p1.rt.width, 512);
    assert.equal(p1.rt.height, 256);
    const qV = {pa: [0, 0.8, 0] as [number, number, number], pb: [1.8, 0.8, 0] as [number, number, number], pc: [0, 1.7, 0] as [number, number, number]};
    const qC = {pa: [0, 0.7, 0.7] as [number, number, number], pb: [0, 0.7, 0.1] as [number, number, number], pc: [0, 1.8, 0.7] as [number, number, number]};
    const kV = computeKooimaMirrorCamera([1.0, 1.25, 1.2], qV.pa, qV.pb, qV.pc, 0.003, 50, false)!;
    const kVC = computeDepth2SiblingKooimaCamera(kV, qV, qC, 0.003, 50, false)!;
    const kCReal = computeKooimaMirrorCamera([1.0, 1.25, 1.2], qC.pa, qC.pb, qC.pc, 0.003, 50, false)!;
    assert.ok(p1.texMatC !== null);
    for (let i = 0; i < 16; i++) {
      assert.ok(Math.abs(p1.texMatC![i]! - kVC.textureMatrix[i]!) < 1e-5, `Cabinet depth-2 textureMatrix[${i}] mismatch`);
    }
    // Verify depth-2 matrix actually differs from real-eye matrix!
    let maxDiff = 0;
    for (let i = 0; i < 16; i++) maxDiff = Math.max(maxDiff, Math.abs(kVC.textureMatrix[i]! - kCReal.textureMatrix[i]!));
    assert.ok(maxDiff > 0.1, 'Depth-2 textureMatrix must differ from real-eye Pass-1 textureMatrix');

    // After render(), Cabinet's final uTextureMatrix & tDiffuse must be restored to its real-eye reflection
    const finalCabMat = cabinet.material as THREE.ShaderMaterial;
    for (let i = 0; i < 16; i++) {
      assert.ok(
        Math.abs(finalCabMat.uniforms.uTextureMatrix.value.elements[i]! - kCReal.textureMatrix[i]!) < 1e-5,
        'Cabinet real-eye uTextureMatrix must be restored after render()',
      );
    }
    assert.equal(finalCabMat.uniforms.tDiffuse.value, perpLogs[3]!.rt.texture);

    // Non-quad depth-2 reflected pose helper check
    const pose1 = computeReflectedCameraTransform([1, 1.25, 1.2], [0, 0, -1], [0, 1, 0], [0, 0, 0], [0, 0, 1]);
    const pose12 = computeDepth2ReflectedCameraTransform(pose1, [0, 0, 0], [1, 0, 0]);
    assert.ok(Math.hypot(pose12.position[0] - -1, pose12.position[1] - 1.25, pose12.position[2] - -1.2) < 1e-6);

    // Hinged medicine cabinet rotates while eye is stationary -> peerSig invalidates Vanity!
    cabinet.rotation.y = Math.PI / 2 - 0.2;
    perpScene.updateMatrixWorld(true);
    assert.equal(perpCtrl.render(perpGl, perpScene, perpCam), 2);
    assert.ok(perpCtrl.lastRenderedCount >= 3, 'Rotating sibling cabinet must invalidate stationary vanity');

    // Throw mid-depth-2 render on the SAME renderer -> cleanly restores materials, visibility, uTextureMatrix, and scratch pool!
    let depth2Calls = 0;
    let depth2Threw = false;
    const origPerpRender = perpGl.render;
    perpGl.render = () => {
      depth2Calls++;
      if (depth2Calls === 2) throw new Error('boom during primary pass with bound depth-2 sib');
    };
    perpCtrl.invalidate();
    try {
      perpCtrl.render(perpGl, perpScene, perpCam);
    } catch {
      depth2Threw = true;
    } finally {
      perpGl.render = origPerpRender;
    }
    assert.equal(depth2Threw, true);
    assert.equal(vanity.visible, true);
    assert.equal(cabinet.visible, true);
    assert.equal(vanity.material, vanityOrig, 'Cleared primary RT must fall back to originalMaterial after throw');
    assert.equal((cabinet.material as THREE.ShaderMaterial).uniforms.tDiffuse.value, perpLogs[3]!.rt.texture);
    perpCtrl.dispose();

    // 9e. Coplanar side-by-side mirrors are frustum-culled -> 0 depth-2 scratch passes!
    const copScene = new THREE.Scene();
    const c1 = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    c1.position.set(-1.5, 1, 0);
    c1.userData.xr = {planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 2}};
    const c2 = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
    c2.position.set(1.5, 1, 0);
    c2.userData.xr = {planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 2}};
    copScene.add(c1, c2);
    copScene.updateMatrixWorld(true);
    const copCtrl = new PlanarMirrorController();
    copCtrl.collectFromScene(copScene);
    const copCam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    copCam.position.set(0, 1, 2);
    copCam.updateMatrixWorld(true);
    assert.equal(copCtrl.render(tourGl, copScene, copCam), 2);
    assert.equal(copCtrl.lastRenderedCount, 2, 'Coplanar mirrors must cull depth-2 sibling passes');
    assert.equal(
      isQuadVisibleInMirrorFrustum(
        {pa: [-2, 0.5, 0], pb: [-1, 0.5, 0], pc: [-2, 1.5, 0]},
        computeKooimaMirrorCamera([0, 1, 2], [-2, 0.5, 0], [-1, 0.5, 0], [-2, 1.5, 0], 0.003, 50, false)!,
        {pa: [1, 0.5, 0], pb: [2, 0.5, 0], pc: [1, 1.5, 0]},
        false,
      ),
      false,
    );
    copCtrl.dispose();

    // 9f. In-range mirror that is back-facing to the real eye E=(0,1,2) but front-facing to
    //     E1=(0,1,-2) still renders its depth-2 reflection inside M1, then restores originalMaterial!
    const bfScene = new THREE.Scene();
    const bfFront = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardMaterial());
    bfFront.position.set(0, 1, 0); // N=+Z
    bfFront.userData.xr = {planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 2}};
    const bfBackOrig = new THREE.MeshStandardMaterial({color: 0x334455});
    const bfBack = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), bfBackOrig);
    bfBack.position.set(0, 1, 1);
    bfBack.rotation.y = Math.PI; // N=-Z -> back-facing to E=(0,1,2), front-facing to E1=(0,1,-2)!
    bfBack.userData.xr = {planarMirror: {resolution: 128, maxDistance: 10, maxBounces: 1}};
    bfScene.add(bfFront, bfBack);
    bfScene.updateMatrixWorld(true);
    const bfEyes: number[] = [];
    const bfGl = {
      ...tourGl,
      render: (_s: any, c: any) => {
        bfEyes.push(c.position.z);
      },
    } as any;
    const bfCtrl = new PlanarMirrorController();
    bfCtrl.collectFromScene(bfScene);
    assert.equal(bfCtrl.render(bfGl, bfScene, copCam), 1, 'Only front-facing mirror active for real eye');
    assert.equal(bfCtrl.lastRenderedCount, 2, 'Back-facing sibling visible from E1 renders depth-2 pass');
    assert.ok(Math.abs(bfEyes[0]! - 4.0) < 1e-5, `Expected depth-2 eye z=4, got ${bfEyes[0]}`);
    assert.ok(Math.abs(bfEyes[1]! - -2.0) < 1e-5);
    assert.equal(bfBack.material, bfBackOrig, 'Back-facing sibling must restore originalMaterial after render');
    bfCtrl.dispose();
  }

  // 10. Native WebGPURenderer support: capability detection (WebGPUBackend vs WebGLBackend),
  //     TSL NodeMaterial provider (zero raw GLSL ShaderMaterial), coordinateSystem & MRT preservation,
  //     depthZeroToOne auto-selection, WebGPU 1x/4x MSAA normalization, and isolated depth-2 handles.
  {
    // 10a. resolvePlanarMirrorRendererCaps across WebGPUBackend, WebGLBackend, WebGL2, WebGL1
    const nativeWgCaps = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      backend: {isWebGPUBackend: true, device: {limits: {maxTextureDimension2D: 8192}}},
      getMaxAnisotropy: () => 16,
    });
    assert.deepEqual(nativeWgCaps, {
      isWebGPU: true,
      isWebGPUBackend: true,
      supportsMipmapsAndMsaa: true,
      hasHalfFloat: true,
      maxRenderbufferSize: 2048,
      maxAnisotropy: 16,
      maxSamples: 4,
      needsPostResolveMipmaps: false,
    });

    const cappedWgCaps = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      backend: {isWebGPUBackend: true, device: {limits: {maxTextureDimension2D: 1024}}},
    });
    assert.equal(cappedWgCaps.maxRenderbufferSize, 1024);
    assert.equal(cappedWgCaps.hasHalfFloat, true);
    assert.equal(cappedWgCaps.maxAnisotropy, 16);
    assert.equal(cappedWgCaps.maxSamples, 4);

    const wglFallbackNoHf = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      backend: {
        isWebGPUBackend: false,
        isWebGLBackend: true,
        extensions: {has: () => false},
        gl: {getParameter: (p: number) => (p === 0x8d57 ? 4 : 1024), getExtension: () => null},
        capabilities: {getMaxAnisotropy: () => 8},
        generateMipmaps: () => {},
      },
    });
    assert.equal(wglFallbackNoHf.isWebGPU, true);
    assert.equal(wglFallbackNoHf.isWebGPUBackend, false);
    assert.equal(wglFallbackNoHf.supportsMipmapsAndMsaa, true);
    assert.equal(wglFallbackNoHf.hasHalfFloat, false);
    assert.equal(wglFallbackNoHf.maxRenderbufferSize, 1024);
    assert.equal(wglFallbackNoHf.maxAnisotropy, 8);
    assert.equal(wglFallbackNoHf.maxSamples, 4);
    assert.equal(wglFallbackNoHf.needsPostResolveMipmaps, true);

    // WebGLBackend without generateMipmaps disables MSAA to avoid r187 unresolved-mip bug
    const wglNoGenMip = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      backend: {
        isWebGPUBackend: false,
        isWebGLBackend: true,
        extensions: {has: (ext: string) => ext === 'EXT_color_buffer_float'},
      },
      getMaxAnisotropy: () => 4,
    });
    assert.equal(wglNoGenMip.hasHalfFloat, true);
    assert.equal(wglNoGenMip.maxAnisotropy, 4);
    assert.equal(wglNoGenMip.maxSamples, 0);
    assert.equal(wglNoGenMip.needsPostResolveMipmaps, false);

    // EXT_color_buffer_half_float alone (no EXT_color_buffer_float, no internalformat MSAA) caps maxSamples=0
    const wglHalfFloatOnly = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      backend: {
        isWebGLBackend: true,
        extensions: {has: (ext: string) => ext === 'EXT_color_buffer_half_float'},
        gl: {getParameter: (p: number) => (p === 0x8d57 ? 4 : 2048)},
        generateMipmaps: () => {},
      },
    });
    assert.equal(wglHalfFloatOnly.hasHalfFloat, true);
    assert.equal(wglHalfFloatOnly.maxSamples, 0);

    // Throwing extensions probe & missing backend with coordSys=2000 must degrade conservatively without throwing
    const wglThrowing = resolvePlanarMirrorRendererCaps({
      isWebGPURenderer: true,
      coordinateSystem: 2000,
      backend: {
        extensions: {has: () => { throw new Error('context lost'); }},
        gl: {getParameter: () => { throw new Error('context lost'); }},
      },
    });
    assert.equal(wglThrowing.isWebGPUBackend, false);
    assert.equal(wglThrowing.hasHalfFloat, false);
    assert.equal(wglThrowing.maxSamples, 0);
    assert.equal(resolvePlanarMirrorRendererCaps({isWebGPURenderer: true}).isWebGPUBackend, false);

    // 10b. End-to-end WebGPURenderer render (2 perpendicular maxBounces:2 mirrors + fallbackColor)
    //      via injected TSL provider: verify ZERO ShaderMaterial instantiated, HalfFloatType RT,
    //      samples 8->4 & 2->0 normalization, mipmaps + anisotropy, coordinateSystem=2001 preserved,
    //      depthZeroToOne=[0,1] Kooima projection, MRT + autoClear restored, isolated scratch handle!
    const createdMirrorHandles: Array<{mat: any; lastParams: any[]; disposed: boolean}> = [];
    const createdFbHandles: Array<{mat: any; lastColor: any; disposed: boolean}> = [];
    const fakeProvider = {
      createContactShadowMaterials: () => {
        throw new Error('unused');
      },
      createOutlineMaterial: () => {
        throw new Error('unused');
      },
      createBloomMaterials: () => {
        throw new Error('unused');
      },
      createPlanarMirrorMaterial: (_tex: unknown, side: number) => {
        const rec = {mat: {isNodeMaterial: true, side, dispose() {}}, lastParams: [] as any[], disposed: false};
        createdMirrorHandles.push(rec);
        return {
          material: rec.mat,
          setParams: (...args: any[]) => {
            rec.lastParams = args;
            rec.mat.side = args[9];
          },
          dispose: () => {
            rec.disposed = true;
          },
        };
      },
      createPlanarMirrorFallbackMaterial: (c: any, side: number) => {
        const rec = {mat: {isNodeMaterial: true, isFallback: true, side, dispose() {}}, lastColor: {...c}, disposed: false};
        createdFbHandles.push(rec);
        return {
          material: rec.mat,
          setColor: (nc: any, ns: number) => {
            rec.lastColor = {...nc};
            rec.mat.side = ns;
          },
          dispose: () => {
            rec.disposed = true;
          },
        };
      },
    };

    const reg = getSharedRegistry();
    installPlanarMirrors();
    let glslShaderCalls = 0;
    const wgCtrl = reg.createPlanarMirrorController!(
      {
        Color: THREE.Color,
        FrontSide: THREE.FrontSide,
        HalfFloatType: THREE.HalfFloatType,
        LinearFilter: THREE.LinearFilter,
        LinearMipmapLinearFilter: THREE.LinearMipmapLinearFilter,
        Matrix4: THREE.Matrix4,
        PerspectiveCamera: THREE.PerspectiveCamera,
        ShaderMaterial: function FailingShaderMaterial() {
          glslShaderCalls++;
          throw new Error('WebGPU path must never instantiate raw GLSL ShaderMaterial');
        },
        UnsignedByteType: THREE.UnsignedByteType,
        Vector3: THREE.Vector3,
        WebGLRenderTarget: THREE.WebGLRenderTarget,
      },
      {webgpuShaderProvider: fakeProvider} as any,
    );

    const wgScene = new THREE.Scene();
    const vOrig = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.04});
    const cOrig = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.04});
    const wgVanity = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.9), vOrig);
    wgVanity.position.set(0.9, 1.25, 0);
    wgVanity.userData.xr = {
      planarMirror: {resolution: 512, samples: 8, anisotropy: 16, maxDistance: 10, maxBounces: 2, fallbackColor: '#d8d3ca'},
    };
    const wgCab = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 1.1), cOrig);
    wgCab.position.set(0, 1.25, 0.4);
    wgCab.rotation.y = Math.PI / 2;
    wgCab.userData.xr = {
      planarMirror: {resolution: 512, samples: 2, anisotropy: 8, maxDistance: 10, maxBounces: 2},
    };
    wgScene.add(wgVanity, wgCab);
    wgScene.updateMatrixWorld(true);

    const wgCam = new THREE.PerspectiveCamera(50, 1, 0.1, 50);
    wgCam.position.set(1.0, 1.25, 1.2);
    wgCam.lookAt(0.4, 1.25, 0);
    wgCam.updateMatrixWorld(true);

    const initialMrt = {tag: 'gtao-mrt'};
    let curMrt: any = initialMrt;
    let wgCurRt: any = {tag: 'prev-cube-rt'};
    let wgRestoredFace: number | undefined;
    let wgRestoredMip: number | undefined;
    let wgClearCalls = 0;
    const wgShadowMap: Record<string, unknown> = {};
    const wgPasses: Array<{rt: any; coordSys: any; m10: number; m14: number; mrtDuring: any; autoClearDuring: boolean; matV: any; matC: any}> = [];
    const wgRenderer = {
      isWebGPURenderer: true,
      initialized: true,
      _initialized: true,
      coordinateSystem: 2001,
      autoClear: false,
      autoClearColor: false,
      autoClearDepth: false,
      autoClearStencil: false,
      shadowMap: wgShadowMap,
      backend: {isWebGPUBackend: true, device: {limits: {maxTextureDimension2D: 4096}}},
      getMaxAnisotropy: () => 12,
      getMRT: () => curMrt,
      setMRT: (m: any) => {
        curMrt = m;
      },
      getRenderTarget: () => wgCurRt,
      getActiveCubeFace: () => 2,
      getActiveMipmapLevel: () => 1,
      setRenderTarget: (rt: any, face?: number, mip?: number) => {
        wgCurRt = rt;
        wgRestoredFace = face;
        wgRestoredMip = mip;
      },
      clear: () => {
        wgClearCalls++;
      },
      render: (_s: any, c: any) => {
        wgPasses.push({
          rt: wgCurRt,
          coordSys: c.coordinateSystem,
          m10: c.projectionMatrix.elements[10]!,
          m14: c.projectionMatrix.elements[14]!,
          mrtDuring: curMrt,
          autoClearDuring: wgRenderer.autoClear && wgRenderer.autoClearColor && wgRenderer.autoClearDepth && wgRenderer.autoClearStencil,
          matV: wgVanity.material,
          matC: wgCab.material,
        });
      },
    } as any;

    assert.equal(wgCtrl.collectFromScene(wgScene), 2);
    // Deliberately omit depthZeroToOne (default false) -> must auto-enable [0,1] on WebGPUBackend!
    assert.equal(wgCtrl.render(wgRenderer, wgScene, wgCam, false, false), 2);
    assert.equal(glslShaderCalls, 0, 'WebGPU mirror render must instantiate zero raw GLSL ShaderMaterials');
    assert.equal(wgCtrl.lastRenderedCount, 4);
    assert.equal(wgClearCalls, 0, 'WebGPU path relies on autoClear=true instead of extra empty clear pass');
    assert.equal(curMrt, initialMrt, 'MRT must be restored after WebGPU mirror passes');
    assert.equal(wgRenderer.autoClear, false, 'autoClear must be restored after WebGPU mirror passes');
    assert.equal(wgRenderer.autoClearColor, false);
    assert.equal(wgRenderer.autoClearDepth, false);
    assert.equal(wgRenderer.autoClearStencil, false);
    assert.equal('autoUpdate' in wgShadowMap, false, 'Must not pollute WebGPURenderer.shadowMap with autoUpdate');
    assert.equal(wgCurRt?.tag, 'prev-cube-rt');
    assert.equal(wgRestoredFace, 2);
    assert.equal(wgRestoredMip, 1);

    // Verify primary Vanity RT (pass 1): HalfFloatType, 512x256, samples clamped 8->4, mipmaps + anisotropy 12
    const vanityRt = wgPasses[1]!.rt;
    assert.equal(vanityRt.width, 512);
    assert.equal(vanityRt.height, 256);
    assert.equal(vanityRt.texture.type, THREE.HalfFloatType);
    assert.equal(vanityRt.samples, 4, 'WebGPU normalizes samples=8 -> 4');
    assert.equal(vanityRt.texture.generateMipmaps, true);
    assert.equal(vanityRt.texture.anisotropy, 12);
    // Verify primary Cabinet RT (pass 3): 280x512, samples clamped 2->0 (1x)
    const cabRt = wgPasses[3]!.rt;
    assert.equal(cabRt.width, 280);
    assert.equal(cabRt.height, 512);
    assert.equal(cabRt.samples, 0, 'WebGPU normalizes samples=2 -> 0 (1x)');
    // Verify coordinateSystem=2001, MRT=null, autoClear=true, and [0,1] NDC Z projection on every pass
    const kVanity01 = computeKooimaMirrorCamera([1.0, 1.25, 1.2], [0, 0.8, 0], [1.8, 0.8, 0], [0, 1.7, 0], 0.003, 50, true)!;
    assert.ok(Math.abs(wgPasses[1]!.m10 - kVanity01.projectionMatrix[10]!) < 1e-5, 'Must use [0,1] depth on WebGPUBackend');
    assert.ok(Math.abs(wgPasses[1]!.m14 - kVanity01.projectionMatrix[14]!) < 1e-5);
    for (const p of wgPasses) {
      assert.equal(p.coordSys, 2001, 'virtualCamera.coordinateSystem must match WebGPURenderer');
      assert.equal(p.mrtDuring, null, 'MRT must be disabled during mirror render passes');
      assert.equal(p.autoClearDuring, true);
    }
    // Depth-3 vanity used TSL fallback NodeMaterial; depth-2 cabinet used a DISTINCT scratch NodeMaterial!
    assert.equal(wgPasses[0]!.matV.isFallback, true);
    assert.equal(wgPasses[1]!.matC.isNodeMaterial, true);
    assert.notEqual(wgPasses[1]!.matC, wgCab.material, 'Depth-2 scratch pass must use dedicated NodeMaterial handle');
    assert.equal((wgVanity.material as any).isNodeMaterial, true);
    assert.equal((wgCab.material as any).isNodeMaterial, true);

    // Uninitialized, device-lost, or reversedDepthBuffer WebGPURenderer falls back cleanly to PMREM
    wgRenderer._initialized = false;
    assert.equal(wgCtrl.render(wgRenderer, wgScene, wgCam), 0);
    assert.equal(wgVanity.material, vOrig);
    wgRenderer._initialized = true;
    wgRenderer.initialized = false;
    assert.equal(wgCtrl.render(wgRenderer, wgScene, wgCam), 0);
    wgRenderer.initialized = true;
    wgRenderer._isDeviceLost = true;
    assert.equal(wgCtrl.render(wgRenderer, wgScene, wgCam), 0);
    wgRenderer._isDeviceLost = false;
    wgRenderer.reversedDepthBuffer = true;
    assert.equal(wgCtrl.render(wgRenderer, wgScene, wgCam), 0);
    assert.equal(wgVanity.material, vOrig);

    // 10c. Switching to WebGPURenderer + WebGLBackend fallback disposes prior RTs/handles (0 VRAM leak),
    //      clamps samples 8->4 (GL_MAX_SAMPLES), disables pre-resolve mipmapsAutoUpdate and invokes
    //      backend.generateMipmaps(tex) AFTER render(), and uses [-1,1] NDC Z even if caller passes true!
    const priorHandles = createdMirrorHandles.slice();
    const priorVram = wgCtrl.vramUsageBytes;
    const events: string[] = [];
    let fbCurRt: any = null;
    const fbPasses: Array<{rt: any; m10: number; m14: number; coordSys: any}> = [];
    const wglBeRenderer = {
      isWebGPURenderer: true,
      initialized: true,
      coordinateSystem: 2000,
      autoClear: true,
      backend: {
        isWebGLBackend: true,
        isWebGPUBackend: false,
        extensions: {has: (e: string) => e === 'EXT_color_buffer_float'},
        gl: {getParameter: (p: number) => (p === 0x8d57 ? 4 : 4096)},
        generateMipmaps: (tex: any) => {
          events.push(`genMip:${tex === fbCurRt?.texture}`);
        },
      },
      getMaxAnisotropy: () => 8,
      getMRT: () => null,
      setMRT: () => {},
      getRenderTarget: () => fbCurRt,
      setRenderTarget: (rt: any) => {
        fbCurRt = rt;
      },
      render: (_s: any, c: any) => {
        events.push(`render:${fbCurRt.samples}`);
        fbPasses.push({
          rt: fbCurRt,
          m10: c.projectionMatrix.elements[10]!,
          m14: c.projectionMatrix.elements[14]!,
          coordSys: c.coordinateSystem,
        });
      },
    } as any;
    assert.equal(wgCtrl.render(wglBeRenderer, wgScene, wgCam, false, true), 2);
    assert.ok(priorHandles.every((h) => h.disposed), 'Renderer switch must dispose all previous TSL handles');
    assert.ok(wgCtrl.vramUsageBytes <= priorVram * 2 && wgCtrl.vramUsageBytes > 0);
    const fbVanityRt = fbPasses[1]!.rt;
    assert.equal(fbVanityRt.samples, 4, 'WebGLBackend must clamp samples=8 to GL_MAX_SAMPLES=4');
    assert.equal(fbVanityRt.texture.generateMipmaps, true);
    assert.equal(fbVanityRt.texture.mipmapsAutoUpdate, false, 'WebGLBackend MSAA RT must defer mipmaps post-resolve');
    assert.ok(events.includes('render:4') && events.includes('genMip:true'));
    assert.equal(events[events.indexOf('render:4') + 1], 'genMip:true', 'generateMipmaps must run immediately after render()');
    const kVanityGl = computeKooimaMirrorCamera([1.0, 1.25, 1.2], [0, 0.8, 0], [1.8, 0.8, 0], [0, 1.7, 0], 0.003, 50, false)!;
    assert.equal(fbPasses[1]!.coordSys, 2000);
    assert.ok(
      Math.abs(fbPasses[1]!.m10 - kVanityGl.projectionMatrix[10]!) < 1e-5,
      'WebGLBackend (coordSys=2000) must use [-1,1] NDC Z even when caller passes depthZeroToOne=true',
    );
    // Switching backend format in-place (HalfFloat true -> false) reallocates RT cleanly without leak
    wglBeRenderer.backend.extensions.has = () => false;
    wgCtrl.invalidate();
    assert.equal(wgCtrl.render(wglBeRenderer, wgScene, wgCam, false, false), 2);
    assert.equal(fbPasses[fbPasses.length - 1]!.rt.texture.type, THREE.UnsignedByteType);

    wgCtrl.dispose();
    assert.equal(wgCtrl.vramUsageBytes, 0);
    assert.ok(createdMirrorHandles.length >= 8 && createdMirrorHandles.every((h) => h.disposed), 'All TSL mirror handles disposed');
    assert.ok(createdFbHandles.length >= 2 && createdFbHandles.every((h) => h.disposed), 'All TSL fallback handles disposed');
    assert.equal(wgVanity.material, vOrig);
    assert.equal(wgCab.material, cOrig);
  }

  console.log('planar_mirror_test: ALL PASSED');
}

runTests();
