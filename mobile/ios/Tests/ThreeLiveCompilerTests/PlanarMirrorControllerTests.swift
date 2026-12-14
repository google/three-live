/*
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

import XCTest
import simd
@testable import ThreeLiveRuntime

final class PlanarMirrorControllerTests: XCTestCase {
  func testParsePlanarMirrorDefaultsAndClamping() {
    XCTAssertNil(XRLiveTraitParser.parsePlanarMirror(false))
    XCTAssertNil(XRLiveTraitParser.parsePlanarMirror(["enabled": false] as [String: Any]))

    guard let def = XRLiveTraitParser.parsePlanarMirror(true) else {
      return XCTFail("Expected default XRLivePlanarMirror for true")
    }
    XCTAssertEqual(def.resolution, 512)
    XCTAssertEqual(def.roughness, 0.04, accuracy: 1e-6)
    XCTAssertEqual(def.maxDistance, 8.0, accuracy: 1e-6)
    XCTAssertEqual(def.normal, SIMD3<Double>(0, 0, 1))
    XCTAssertEqual(def.tint, "#ffffff")
    XCTAssertEqual(def.samples, 4)
    XCTAssertEqual(def.clipBias, 0.003, accuracy: 1e-6)

    let custom: [String: Any] = [
      "resolution": 9999,
      "roughness": -0.2,
      "maxDistance": 500.0,
      "normal": [0.0, 3.0, 4.0],
      "tint": "#E8F0FF",
      "samples": 16,
      "clipBias": 0.5,
    ]
    guard let parsed = XRLiveTraitParser.parsePlanarMirror(custom) else {
      return XCTFail("Expected parsed custom XRLivePlanarMirror")
    }
    XCTAssertEqual(parsed.resolution, 2048)
    XCTAssertEqual(parsed.roughness, 0.0, accuracy: 1e-6)
    XCTAssertEqual(parsed.maxDistance, 100.0, accuracy: 1e-6)
    XCTAssertEqual(parsed.normal.y, 0.6, accuracy: 1e-6)
    XCTAssertEqual(parsed.normal.z, 0.8, accuracy: 1e-6)
    XCTAssertEqual(parsed.tint, "#e8f0ff")
    XCTAssertEqual(parsed.samples, 8)
    XCTAssertEqual(parsed.clipBias, 0.1, accuracy: 1e-6)

    guard
      let node = XRLiveTraitParser.normalize([
        "planarMirror": ["resolution": 256, "roughness": 0.08, "maxDistance": 6.0] as [String: Any]
      ] as [String: Any])
    else {
      return XCTFail("Expected normalized XRLiveNodeTraits with planarMirror")
    }
    XCTAssertFalse(node.isEmpty)
    XCTAssertEqual(node.planarMirror?.resolution, 256)
    XCTAssertEqual(node.planarMirror?.maxDistance ?? 0, 6.0, accuracy: 1e-6)
  }

  func testHouseholderReflectionMatrixAndObliqueClip() {
    let pt = SIMD3<Double>(1.5, 0.5, -2.0)
    let n = SIMD3<Double>(0.6, 0.0, 0.8)
    let r = PlanarMirrorController.buildReflectionMatrix(planePoint: pt, planeNormal: n)
    let rr = r * r
    for col in 0..<4 {
      for row in 0..<4 {
        let expected: Double = (col == row) ? 1.0 : 0.0
        XCTAssertEqual(rr[col][row], expected, accuracy: 1e-5)
      }
    }
    XCTAssertEqual(simd_determinant(r), -1.0, accuracy: 1e-5)

    let mirrorPt = SIMD3<Double>(0, 1, 0)
    let mirrorN = SIMD3<Double>(0, 0, 1)
    let pose = PlanarMirrorController.computeReflectedCameraTransform(
      cameraPosition: SIMD3<Double>(0.5, 1.5, 2.0),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      planePoint: mirrorPt,
      planeNormal: mirrorN
    )
    XCTAssertEqual(pose.position.z, -2.0, accuracy: 1e-6)
    XCTAssertEqual(pose.target.z, -1.0, accuracy: 1e-6)

    let view = PlanarMirrorController.makeLookAtViewMatrix(
      eye: pose.position, target: pose.target, up: pose.up)
    let nNear = 0.1
    let nFar = 100.0
    let f = 1.0 / tan(Double.pi / 6.0)
    // Metal [0, 1] perspective projection
    let proj01 = simd_double4x4(columns: (
      SIMD4<Double>(f, 0, 0, 0),
      SIMD4<Double>(0, f, 0, 0),
      SIMD4<Double>(0, 0, -nFar / (nFar - nNear), -1),
      SIMD4<Double>(0, 0, (-nFar * nNear) / (nFar - nNear), 0)
    ))
    let ob01 = PlanarMirrorController.applyObliqueClipPlane(
      projection: proj01,
      view: view,
      planePoint: mirrorPt,
      planeNormal: mirrorN,
      clipBias: 0.0,
      depthZeroToOne: true
    )
    let vp01 = ob01 * view
    let onPlane = vp01 * SIMD4<Double>(0.2, 1.2, 0.0, 1.0)
    XCTAssertEqual(onPlane.z / onPlane.w, 0.0, accuracy: 1e-4)
    let behind = vp01 * SIMD4<Double>(0.2, 1.2, -0.5, 1.0)
    XCTAssertLessThan(behind.z / behind.w, 0.0)
    let front = vp01 * SIMD4<Double>(0.2, 1.2, 1.5, 1.0)
    XCTAssertGreaterThan(front.z / front.w, 0.0)
    XCTAssertLessThan(front.z / front.w, 1.0)
  }

  func testDormantAndPMREMFallbackGating() {
    let ctrl = PlanarMirrorController()
    XCTAssertTrue(ctrl.isDormant)
    let identity = matrix_identity_double4x4
    XCTAssertTrue(
      ctrl.evaluateFrame(
        cameraPosition: SIMD3<Double>(0, 1, 2),
        cameraForward: SIMD3<Double>(0, 0, -1),
        cameraUp: SIMD3<Double>(0, 1, 0),
        projection: identity
      ).isEmpty)

    let opts = XRLivePlanarMirror(resolution: 512, roughness: 0.04, maxDistance: 6.0)
    ctrl.register(surfaces: [
      PlanarMirrorSurface(
        id: "VanityMirror",
        options: opts,
        worldCenter: SIMD3<Double>(0, 1, 0),
        worldNormal: SIMD3<Double>(0, 0, 1)
      )
    ])
    XCTAssertFalse(ctrl.isDormant)

    let f = 1.0 / tan(Double.pi / 6.0)
    let proj01 = simd_double4x4(columns: (
      SIMD4<Double>(f, 0, 0, 0),
      SIMD4<Double>(0, f, 0, 0),
      SIMD4<Double>(0, 0, -100.0 / 99.9, -1),
      SIMD4<Double>(0, 0, -10.0 / 99.9, 0)
    ))

    let nearPasses = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 2),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertEqual(nearPasses.count, 1)
    XCTAssertTrue(nearPasses[0].gate.active)
    XCTAssertNotNil(nearPasses[0].obliqueProjection)

    let farPasses = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 10),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertFalse(farPasses[0].gate.active)
    XCTAssertEqual(farPasses[0].gate.fallbackReason, .outOfRange)

    let stereoPasses = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 2),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01,
      isStereoXR: true
    )
    XCTAssertFalse(stereoPasses[0].gate.active)
    XCTAssertEqual(stereoPasses[0].gate.fallbackReason, .xrStereo)

    // Audit regressions: NaN gate -> degenerate, negative dotCQ -> no inversion, 8-mirror cap,
    // USD customData & glTF node round-trip, and degenerate lookAt axis fallback.
    let nanGate = PlanarMirrorController.evaluateGate(
      cameraPosition: SIMD3<Double>(.nan, 1, 2),
      mirrorCenter: SIMD3<Double>(0, 1, 0),
      mirrorNormal: SIMD3<Double>(0, 0, 1),
      options: opts
    )
    XCTAssertFalse(nanGate.active)
    XCTAssertEqual(nanGate.fallbackReason, .degenerate)

    let backGate = PlanarMirrorController.evaluateGate(
      cameraPosition: SIMD3<Double>(0, 1, -1),
      mirrorCenter: SIMD3<Double>(0, 1, 0),
      mirrorNormal: SIMD3<Double>(0, 0, 1),
      options: opts
    )
    XCTAssertEqual(backGate.fallbackReason, .backFacing)

    let awayView = PlanarMirrorController.makeLookAtViewMatrix(
      eye: SIMD3<Double>(0, 1, 2),
      target: SIMD3<Double>(0, 1, 10),
      up: SIMD3<Double>(0, 1, 0)
    )
    let obAway = PlanarMirrorController.applyObliqueClipPlane(
      projection: proj01,
      view: awayView,
      planePoint: SIMD3<Double>(0, 1, 0),
      planeNormal: SIMD3<Double>(0, 0, 1),
      clipBias: 0.003,
      depthZeroToOne: true
    )
    XCTAssertEqual(obAway, proj01)

    let xAxisView = PlanarMirrorController.makeLookAtViewMatrix(
      eye: SIMD3<Double>(0, 0, 0),
      target: SIMD3<Double>(1, 0, 0),
      up: SIMD3<Double>(1, 0, 0)
    )
    XCTAssertGreaterThan(abs(simd_determinant(xAxisView)), 0.5)

    let usdParsed = XRLiveTraitParser.normalize(usdCustomData: [
      "planarMirrorResolution": 256,
      "planarMirrorMaxDistance": 6.5,
      "planarMirrorTint": "#eef2ff",
    ] as [String: Any])
    XCTAssertEqual(usdParsed?.planarMirror?.resolution, 256)
    XCTAssertEqual(usdParsed?.planarMirror?.tint, "#eef2ff")

    let gltfTraits = XRLiveTraitParser.traits(fromGLTF: [
      "nodes": [
        [
          "name": "BathMirror",
          "extras": ["xr": ["planarMirror": ["resolution": 512] as [String: Any]] as [String: Any]]
            as [String: Any],
        ] as [String: Any]
      ]
    ] as [String: Any])
    XCTAssertEqual(gltfTraits[0]?.planarMirror?.resolution, 512)

    let many = (0..<12).map { idx in
      PlanarMirrorSurface(
        id: "M\(idx)",
        options: opts,
        worldCenter: SIMD3<Double>(0, 1, 0),
        worldNormal: SIMD3<Double>(0, 0, 1)
      )
    }
    ctrl.register(surfaces: many)
    XCTAssertEqual(ctrl.mirrorCount, PlanarMirrorController.maxMirrorsPerScene)
  }

  func testKooimaProjectionDirtyCacheAndMaxBounces() {
    let parsed = XRLiveTraitParser.parsePlanarMirror([
      "resolution": 256,
      "maxDistance": 10.0,
      "maxBounces": 2,
      "dirtyThreshold": 0.01,
      "anisotropy": 8,
    ] as [String: Any])
    XCTAssertEqual(parsed?.maxBounces, 2)
    XCTAssertEqual(parsed?.dirtyThreshold ?? 0, 0.01, accuracy: 1e-6)
    XCTAssertEqual(parsed?.anisotropy, 8)

    let pa = SIMD3<Double>(-1, 0, 0)
    let pb = SIMD3<Double>(1, 0, 0)
    let pc = SIMD3<Double>(-1, 2, 0)
    let eye = SIMD3<Double>(0.2, 1.0, 3.0)
    guard
      let kooima = PlanarMirrorController.computeKooimaMirrorCamera(
        eyePosition: eye, pa: pa, pb: pb, pc: pc, clipBias: 0.003, far: 100.0,
        depthZeroToOne: true)
    else {
      return XCTFail("Expected Kooima camera for front-facing eye")
    }
    XCTAssertEqual(kooima.eye.z, -3.0, accuracy: 1e-6)
    XCTAssertEqual(kooima.near, 3.003, accuracy: 1e-5)

    // Corners project onto [0, 1] x [0, 1] UV space
    let uvA = kooima.textureMatrix * SIMD4<Double>(pa.x, pa.y, pa.z, 1)
    XCTAssertEqual(uvA.x / uvA.w, 1.0, accuracy: 1e-5)
    XCTAssertEqual(uvA.y / uvA.w, 0.0, accuracy: 1e-5)
    let uvC = kooima.textureMatrix * SIMD4<Double>(pc.x, pc.y, pc.z, 1)
    XCTAssertEqual(uvC.x / uvC.w, 1.0, accuracy: 1e-5)
    XCTAssertEqual(uvC.y / uvC.w, 1.0, accuracy: 1e-5)

    // Back-facing eye returns nil
    XCTAssertNil(
      PlanarMirrorController.computeKooimaMirrorCamera(
        eyePosition: SIMD3<Double>(0, 1, -1), pa: pa, pb: pb, pc: pc))

    // Two facing mirrors with maxBounces: 2 + dirty cache + invalidate()
    let opts = XRLivePlanarMirror(
      resolution: 256, roughness: 0.04, maxDistance: 10.0,
      maxBounces: 2, dirtyThreshold: 0.01, anisotropy: 4)
    let ctrl = PlanarMirrorController()
    ctrl.register(surfaces: [
      PlanarMirrorSurface(
        id: "MirrorA",
        options: opts,
        worldCenter: SIMD3<Double>(0, 1, -2),
        worldNormal: SIMD3<Double>(0, 0, 1),
        quad: PlanarMirrorQuad(
          pa: SIMD3<Double>(-1, 0, -2),
          pb: SIMD3<Double>(1, 0, -2),
          pc: SIMD3<Double>(-1, 2, -2)
        )
      ),
      PlanarMirrorSurface(
        id: "MirrorB",
        options: opts,
        worldCenter: SIMD3<Double>(0, 1, 2),
        worldNormal: SIMD3<Double>(0, 0, -1),
        quad: PlanarMirrorQuad(
          pa: SIMD3<Double>(1, 0, 2),
          pb: SIMD3<Double>(-1, 0, 2),
          pc: SIMD3<Double>(1, 2, 2)
        )
      ),
    ])

    let f = 1.0 / tan(Double.pi / 6.0)
    let proj01 = simd_double4x4(columns: (
      SIMD4<Double>(f, 0, 0, 0),
      SIMD4<Double>(0, f, 0, 0),
      SIMD4<Double>(0, 0, -100.0 / 99.9, -1),
      SIMD4<Double>(0, 0, -10.0 / 99.9, 0)
    ))

    let frame1 = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 0),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertEqual(frame1.count, 4, "2 Pass-1 + 2 Pass-2 states")
    XCTAssertEqual(ctrl.lastActiveCount, 2)
    XCTAssertEqual(ctrl.lastRenderedCount, 4)
    XCTAssertEqual(frame1[0].passIndex, 1)
    XCTAssertEqual(frame1[0].siblingMode, .pmremFallback)
    XCTAssertTrue(frame1[0].shouldRedraw)
    XCTAssertEqual(frame1[2].passIndex, 2)
    XCTAssertEqual(frame1[2].siblingMode, .pass1Reflection)
    XCTAssertTrue(frame1[2].shouldRedraw)

    // Rotation only -> eye-translation dirty cache hit (0 redraws!)
    let frame2 = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 0),
      cameraForward: SIMD3<Double>(0.3, 0, -0.95),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertEqual(ctrl.lastActiveCount, 2)
    XCTAssertEqual(ctrl.lastRenderedCount, 0)
    XCTAssertTrue(frame2.allSatisfy { !$0.shouldRedraw })

    // Explicit invalidate() forces redraw
    ctrl.invalidate()
    _ = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1, 0),
      cameraForward: SIMD3<Double>(0.3, 0, -0.95),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertEqual(ctrl.lastRenderedCount, 4)

    // Backwards-compatible Codable decoding with omitted v2 fields + USD customData round-trip
    let legacyJson = Data(
      ##"{"resolution":256,"roughness":0.05,"maxDistance":7.0,"normal":[0,0,1],"tint":"#ffffff","samples":4,"clipBias":0.003}"##
        .utf8)
    let decoded = try? JSONDecoder().decode(XRLivePlanarMirror.self, from: legacyJson)
    XCTAssertEqual(decoded?.maxBounces, 1)
    XCTAssertEqual(decoded?.dirtyThreshold ?? 0, 0.002, accuracy: 1e-6)
    XCTAssertEqual(decoded?.anisotropy, 4)

    let usdV2 = XRLiveTraitParser.normalize(usdCustomData: [
      "planarMirrorResolution": 512,
      "planarMirrorMaxBounces": 2,
      "planarMirrorDirtyThreshold": 0.05,
      "planarMirrorAnisotropy": 8,
    ] as [String: Any])
    XCTAssertEqual(usdV2?.planarMirror?.maxBounces, 2)
    XCTAssertEqual(usdV2?.planarMirror?.dirtyThreshold ?? 0, 0.05, accuracy: 1e-6)
    XCTAssertEqual(usdV2?.planarMirror?.anisotropy, 8)
  }
}
