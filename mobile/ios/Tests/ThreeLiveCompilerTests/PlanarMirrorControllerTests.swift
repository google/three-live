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
}
