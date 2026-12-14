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

import {
  PlanarMirrorController,
  applyObliqueClipPlane,
  buildPlanarReflectionMatrix,
  computeReflectedCameraTransform,
  evaluatePlanarMirrorGate,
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
      planarMirror: {normal: [0, 0, 0], tint: 'not-a-color'},
    });
    assert.ok(badMirror.filter((i) => i.code === 'TL202').length >= 2);
  }

  console.log('planar_mirror_test: ALL PASSED');
}

runTests();
