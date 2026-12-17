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

import Foundation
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
    XCTAssertEqual(frame1.count, 2, "1 state per registered mirror with nested depth-2 sibling passes")
    XCTAssertEqual(ctrl.lastActiveCount, 2)
    XCTAssertEqual(ctrl.lastRenderedCount, 4, "2 mirrors x (1 depth-2 sibling + 1 primary)")
    XCTAssertEqual(frame1[0].passIndex, 2)
    XCTAssertEqual(frame1[0].siblingMode, .depth2Reflected)
    XCTAssertTrue(frame1[0].shouldRedraw)
    XCTAssertEqual(frame1[0].depth2SiblingPasses.count, 1)
    XCTAssertEqual(frame1[0].depth2SiblingPasses[0].siblingId, "MirrorB")
    XCTAssertEqual(frame1[0].depth2SiblingPasses[0].kooimaCamera?.eye.z ?? 0, 8.0, accuracy: 1e-5)
    XCTAssertEqual(frame1[1].passIndex, 2)
    XCTAssertEqual(frame1[1].siblingMode, .depth2Reflected)
    XCTAssertEqual(frame1[1].depth2SiblingPasses[0].kooimaCamera?.eye.z ?? 0, -8.0, accuracy: 1e-5)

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

  func testAspectSizingLruEvictionPerpendicularDepth2AndFallbackColor() {
    // Aspect-matched sizing (~45% savings on 0.6x1.1 cabinet)
    let vanitySz = PlanarMirrorController.computeRenderTargetSize(
      resolution: 512, worldWidth: 1.8, worldHeight: 0.9)
    XCTAssertEqual(vanitySz.width, 512)
    XCTAssertEqual(vanitySz.height, 256)
    let cabSz = PlanarMirrorController.computeRenderTargetSize(
      resolution: 512, worldWidth: 0.6, worldHeight: 1.1)
    XCTAssertEqual(cabSz.width, 280)
    XCTAssertEqual(cabSz.height, 512)
    let stripSz = PlanarMirrorController.computeRenderTargetSize(
      resolution: 512, worldWidth: 4.0, worldHeight: 0.1)
    XCTAssertEqual(stripSz.height, 64)
    let halfCab = PlanarMirrorController.halveRenderTargetSize(width: 280, height: 512)
    XCTAssertEqual(halfCab.width, 140)
    XCTAssertEqual(halfCab.height, 256)
    let sqBytes = PlanarMirrorController.estimateRenderTargetBytes(width: 512, height: 512, samples: 4)
    let cabBytes = PlanarMirrorController.estimateRenderTargetBytes(width: 280, height: 512, samples: 4)
    XCTAssertLessThan(Double(cabBytes), Double(sqBytes) * 0.56)

    // 4-bathroom multi-room LRU tour under 64 MiB -> ADU Bath never starves or degrades
    let f = 1.0 / tan(Double.pi / 6.0)
    let proj01 = simd_double4x4(columns: (
      SIMD4<Double>(f, 0, 0, 0),
      SIMD4<Double>(0, f, 0, 0),
      SIMD4<Double>(0, 0, -100.0 / 99.9, -1),
      SIMD4<Double>(0, 0, -10.0 / 99.9, 0)
    ))
    let roomOpts = XRLivePlanarMirror(
      resolution: 512, roughness: 0.03, maxDistance: 5.0, samples: 4, maxBounces: 2)
    var houseSurfaces: [PlanarMirrorSurface] = []
    for r in 0..<4 {
      let rx = Double(r * 20)
      houseSurfaces.append(
        PlanarMirrorSurface(
          id: "Bath\(r)_A",
          options: roomOpts,
          worldCenter: SIMD3<Double>(rx, 1.2, -1.5),
          worldNormal: SIMD3<Double>(0, 0, 1),
          quad: PlanarMirrorQuad(
            pa: SIMD3<Double>(rx - 0.5, 0.7, -1.5),
            pb: SIMD3<Double>(rx + 0.5, 0.7, -1.5),
            pc: SIMD3<Double>(rx - 0.5, 1.7, -1.5)
          )
        ))
      houseSurfaces.append(
        PlanarMirrorSurface(
          id: "Bath\(r)_B",
          options: roomOpts,
          worldCenter: SIMD3<Double>(rx, 1.2, 1.5),
          worldNormal: SIMD3<Double>(0, 0, -1),
          quad: PlanarMirrorQuad(
            pa: SIMD3<Double>(rx + 0.5, 0.7, 1.5),
            pb: SIMD3<Double>(rx - 0.5, 0.7, 1.5),
            pc: SIMD3<Double>(rx + 0.5, 1.7, 1.5)
          )
        ))
    }
    let tourCtrl = PlanarMirrorController()
    tourCtrl.register(surfaces: houseSurfaces)
    for r in [0, 1, 2, 3, 0] {
      let rx = Double(r * 20)
      let states = tourCtrl.evaluateFrame(
        cameraPosition: SIMD3<Double>(rx, 1.2, 0),
        cameraForward: SIMD3<Double>(0, 0, -1),
        cameraUp: SIMD3<Double>(0, 1, 0),
        projection: proj01
      )
      XCTAssertEqual(tourCtrl.lastActiveCount, 2)
      XCTAssertEqual(tourCtrl.lastRenderedCount, 4)
      XCTAssertLessThanOrEqual(tourCtrl.vramUsageBytes, tourCtrl.maxVramBytes)
      let activeStates = states.filter { $0.gate.active }
      XCTAssertEqual(activeStates.count, 2)
      for st in activeStates {
        XCTAssertEqual(st.targetSize?.width, 512)
        XCTAssertEqual(st.targetSize?.height, 512)
        XCTAssertEqual(st.targetSize?.samples, 4)
        XCTAssertEqual(st.targetSize?.degraded, false)
      }
    }
    XCTAssertGreaterThanOrEqual(tourCtrl.evictionCount, 6)
    _ = tourCtrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1.2, 100),
      cameraForward: SIMD3<Double>(0, 0, -1),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    let released = tourCtrl.releaseInactiveTargets()
    // 4 RTs fit in 64 MiB (3 primaries + 1 shared scratch), so 3 primary mirror IDs are released.
    XCTAssertEqual(released.count, 3)
    XCTAssertEqual(tourCtrl.vramUsageBytes, 0)

    // 90-degree perpendicular vanity + medicine cabinet: reflect(reflect(E, M1), M2) = (-1, 1.25, -1.2)
    let qVanity = PlanarMirrorQuad(
      pa: SIMD3<Double>(0, 0.8, 0), pb: SIMD3<Double>(1.8, 0.8, 0), pc: SIMD3<Double>(0, 1.7, 0))
    let qCabinet = PlanarMirrorQuad(
      pa: SIMD3<Double>(0, 0.7, 0.7), pb: SIMD3<Double>(0, 0.7, 0.1), pc: SIMD3<Double>(0, 1.8, 0.7))
    let qCoplanar = PlanarMirrorQuad(
      pa: SIMD3<Double>(2.5, 0.8, 0), pb: SIMD3<Double>(3.5, 0.8, 0), pc: SIMD3<Double>(2.5, 1.7, 0))
    let perpCtrl = PlanarMirrorController()
    perpCtrl.register(surfaces: [
      PlanarMirrorSurface(
        id: "Vanity",
        options: XRLivePlanarMirror(
          resolution: 512, maxDistance: 10, maxBounces: 2, fallbackColor: "#D8D3CA"),
        worldCenter: SIMD3<Double>(0.9, 1.25, 0),
        worldNormal: SIMD3<Double>(0, 0, 1),
        quad: qVanity
      ),
      PlanarMirrorSurface(
        id: "Cabinet",
        options: XRLivePlanarMirror(resolution: 512, maxDistance: 10, maxBounces: 2),
        worldCenter: SIMD3<Double>(0, 1.25, 0.4),
        worldNormal: SIMD3<Double>(1, 0, 0),
        quad: qCabinet
      ),
      PlanarMirrorSurface(
        id: "Coplanar",
        options: XRLivePlanarMirror(resolution: 256, maxDistance: 10, maxBounces: 2),
        worldCenter: SIMD3<Double>(3.0, 1.25, 0),
        worldNormal: SIMD3<Double>(0, 0, 1),
        quad: qCoplanar
      ),
    ])
    let pStates = perpCtrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(1.0, 1.25, 1.2),
      cameraForward: SIMD3<Double>(-0.5, 0, -0.86),
      cameraUp: SIMD3<Double>(0, 1, 0),
      projection: proj01
    )
    XCTAssertEqual(pStates[0].targetSize?.width, 512)
    XCTAssertEqual(pStates[0].targetSize?.height, 256)
    XCTAssertEqual(pStates[1].targetSize?.width, 280)
    XCTAssertEqual(pStates[1].targetSize?.height, 512)
    XCTAssertEqual(pStates[0].depth2SiblingPasses.count, 1, "Coplanar must be culled")
    let d2 = pStates[0].depth2SiblingPasses[0]
    XCTAssertEqual(d2.siblingId, "Cabinet")
    XCTAssertEqual(d2.fallbackMode, .neutralColor)
    XCTAssertEqual(d2.fallbackColor, "#d8d3ca")
    XCTAssertEqual(d2.kooimaCamera?.eye.x ?? 0, -1.0, accuracy: 1e-6)
    XCTAssertEqual(d2.kooimaCamera?.eye.y ?? 0, 1.25, accuracy: 1e-6)
    XCTAssertEqual(d2.kooimaCamera?.eye.z ?? 0, -1.2, accuracy: 1e-6)

    // fallbackColor parsing, Codable round-trip, and USD customData
    let parsedFb = XRLiveTraitParser.parsePlanarMirror(["fallbackColor": "#D8D3CA"] as [String: Any])
    XCTAssertEqual(parsedFb?.fallbackColor, "#d8d3ca")
    if let enc = parsedFb.flatMap({ try? JSONEncoder().encode($0) }),
      let dec = try? JSONDecoder().decode(XRLivePlanarMirror.self, from: enc)
    {
      XCTAssertEqual(dec.fallbackColor, "#d8d3ca")
    } else {
      XCTFail("Expected XRLivePlanarMirror Codable round-trip with fallbackColor")
    }
    let usdFb = XRLiveTraitParser.normalize(usdCustomData: [
      "planarMirrorResolution": 512,
      "planarMirrorFallbackColor": "#C4BEB5",
    ] as [String: Any])
    XCTAssertEqual(usdFb?.planarMirror?.fallbackColor, "#c4beb5")
  }

  func testAcceleratedOcclusionBvhDirtyCacheLastBlockerAndFallback() {
    // Parse + Codable round-trip for occlusionCheck
    let parsedOcc = XRLiveTraitParser.parsePlanarMirror(["occlusionCheck": true] as [String: Any])
    XCTAssertEqual(parsedOcc?.occlusionCheck, true)
    let parsedDefault = XRLiveTraitParser.parsePlanarMirror(["resolution": 256] as [String: Any])
    XCTAssertEqual(parsedDefault?.occlusionCheck, false)
    if let enc = parsedOcc.flatMap({ try? JSONEncoder().encode($0) }),
      let dec = try? JSONDecoder().decode(XRLivePlanarMirror.self, from: enc)
    {
      XCTAssertEqual(dec.occlusionCheck, true)
    } else {
      XCTFail("Expected XRLivePlanarMirror Codable round-trip with occlusionCheck")
    }

    func makeTrans(_ x: Double, _ y: Double, _ z: Double) -> simd_double4x4 {
      var m = matrix_identity_double4x4
      m[3] = SIMD4<Double>(x, y, z, 1.0)
      return m
    }
    func makeQuad(_ w: Float, _ h: Float, slots: [UInt16]? = nil) -> PlanarMirrorOcclusionBvh {
      let hw = 0.5 * w, hh = 0.5 * h
      return PlanarMirrorOcclusionBvh(
        positions: [-hw, -hh, 0, hw, -hh, 0, hw, hh, 0, -hw, hh, 0],
        indices: [0, 1, 2, 0, 2, 3],
        materialSlots: slots
      )
    }
    func makeGrid(_ nx: Int, _ ny: Int, _ w: Float, _ h: Float) -> PlanarMirrorOcclusionBvh {
      var pos: [Float] = []
      var idx: [UInt32] = []
      for j in 0...ny {
        let y = (Float(j) / Float(ny) - 0.5) * h
        for i in 0...nx {
          let x = (Float(i) / Float(nx) - 0.5) * w
          pos.append(contentsOf: [x, y, 0])
        }
      }
      for j in 0..<ny {
        for i in 0..<nx {
          let a = UInt32(j * (nx + 1) + i)
          let b = a + 1
          let c = a + UInt32(nx + 1)
          let d = c + 1
          idx.append(contentsOf: [a, b, d, a, d, c])
        }
      }
      return PlanarMirrorOcclusionBvh(positions: pos, indices: idx)
    }

    var meshes: [PlanarMirrorOccluderMesh] = []
    let small = makeQuad(0.5, 0.5)
    for i in 0..<200 {
      meshes.append(PlanarMirrorOccluderMesh(
        id: "prop_\(i)", bvh: small,
        worldMatrix: makeTrans(20.0 + Double(i % 20) * 2.0, 1.5, -10.0 + Double(i / 20) * 2.0)
      ))
    }
    meshes.append(PlanarMirrorOccluderMesh(id: "bath", bvh: makeQuad(2, 2), worldMatrix: makeTrans(0, 1.5, 0)))
    let denseWall = makeGrid(50, 50, 20, 8)
    XCTAssertEqual(denseWall.triCount, 5000)
    XCTAssertGreaterThan(denseWall.nodeCount, 100)
    meshes.append(PlanarMirrorOccluderMesh(id: "Batch_Wall", bvh: denseWall, worldMatrix: makeTrans(0, 1.5, 2)))

    let occ = PlanarMirrorOcclusionIndex()
    occ.setOccluders(meshes)
    let quad = PlanarMirrorQuad(
      pa: SIMD3<Double>(-1, 0.5, 0),
      pb: SIMD3<Double>(1, 0.5, 0),
      pc: SIMD3<Double>(-1, 2.5, 0)
    )
    let ctrl = PlanarMirrorController()
    ctrl.register(surfaces: [
      PlanarMirrorSurface(
        id: "bath",
        options: XRLivePlanarMirror(resolution: 256, maxDistance: 12, dirtyThreshold: 0.005, occlusionCheck: true),
        worldCenter: SIMD3<Double>(0, 1.5, 0),
        worldNormal: SIMD3<Double>(0, 0, 1),
        visible: true,
        quad: quad
      )
    ])
    let proj = matrix_identity_double4x4
    let fwd = SIMD3<Double>(0, 0, -1)
    let up = SIMD3<Double>(0, 1, 0)

    // Cold frame: occluded with SAH BLAS + TLAS.
    let p1 = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0, 1.5, 4), cameraForward: fwd, cameraUp: up,
      projection: proj, occlusionIndex: occ
    )
    XCTAssertFalse(p1[0].gate.active)
    XCTAssertEqual(p1[0].gate.fallbackReason, .occluded)
    let s1 = occ.stats
    XCTAssertEqual(s1.tlasBuilds, 1)
    XCTAssertEqual(s1.raysCast, 5)
    XCTAssertGreaterThanOrEqual(s1.blockerHits, 4)
    XCTAssertLessThan(s1.triTests, 250)

    // Sub-threshold eye move -> dirty cache hit, 0 rays cast.
    _ = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0.002, 1.5, 4), cameraForward: fwd, cameraUp: up,
      projection: proj, occlusionIndex: occ
    )
    let s2 = occ.stats
    XCTAssertEqual(s2.cacheHits, 1)
    XCTAssertEqual(s2.raysCast, s1.raysCast)

    // Drag past dirtyThreshold -> all 5 rays hit cached per-ray blocker in 1 mesh test each.
    let p3 = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0.3, 1.5, 4), cameraForward: fwd, cameraUp: up,
      projection: proj, occlusionIndex: occ
    )
    XCTAssertEqual(p3[0].gate.fallbackReason, .occluded)
    let s3 = occ.stats
    XCTAssertEqual(s3.blockerHits - s2.blockerHits, 5)
    XCTAssertEqual(s3.meshTests - s2.meshTests, 5)

    // Hiding wall restores live mirror pass at identical eye position.
    occ.setOccluderVisible("Batch_Wall", visible: false)
    let p4 = ctrl.evaluateFrame(
      cameraPosition: SIMD3<Double>(0.3, 1.5, 4), cameraForward: fwd, cameraUp: up,
      projection: proj, occlusionIndex: occ
    )
    XCTAssertTrue(p4[0].gate.active)
    XCTAssertNil(p4[0].gate.fallbackReason)

    // Multi-material slot flip + last-open-ray early exit + cull modes.
    let win = PlanarMirrorOccluderMesh(
      id: "win",
      bvh: makeQuad(6, 4, slots: [0, 1]),
      worldMatrix: makeTrans(0, 1.5, 2),
      materialSlots: [
        PlanarMirrorOccluderSlot(opaque: false, cullMode: .front),
        PlanarMirrorOccluderSlot(opaque: true, cullMode: .front),
      ]
    )
    occ.setOccluders([win])
    XCTAssertFalse(occ.isMirrorOccluded(mirrorId: "bath", eye: SIMD3<Double>(0, 1.5, 4), center: SIMD3<Double>(0, 1.5, 0), quad: quad))
    let rBefore = occ.stats.raysCast
    XCTAssertFalse(occ.isMirrorOccluded(mirrorId: "bath", eye: SIMD3<Double>(0.05, 1.5, 4), center: SIMD3<Double>(0, 1.5, 0), quad: quad))
    XCTAssertEqual(occ.stats.raysCast - rBefore, 1)
    occ.setOccluderMaterialSlot("win", slotIndex: 0, slot: PlanarMirrorOccluderSlot(opaque: true, cullMode: .back))
    XCTAssertFalse(occ.isMirrorOccluded(mirrorId: "bath", eye: SIMD3<Double>(0.05, 1.5, 4), center: SIMD3<Double>(0, 1.5, 0), quad: quad))
    occ.setOccluderMaterialSlot("win", slotIndex: 0, slot: PlanarMirrorOccluderSlot(opaque: true, cullMode: .double))
    XCTAssertTrue(occ.isMirrorOccluded(mirrorId: "bath", eye: SIMD3<Double>(0.05, 1.5, 4), center: SIMD3<Double>(0, 1.5, 0), quad: quad))
  }

  func testAncestorNoOcclusionAndInstancedFoliageGuard() throws {
    // Build a minimal binary GLB containing a 6x4 +Z quad mesh at z=2 blocking mirror at z=0.
    let floats: [Float] = [
      -3.0, -2.0, 0.0,
      3.0, -2.0, 0.0,
      3.0, 2.0, 0.0,
      -3.0, -2.0, 0.0,
      3.0, 2.0, 0.0,
      -3.0, 2.0, 0.0,
    ]
    var bin = Data(capacity: floats.count * 4)
    for f in floats {
      var bits = f.bitPattern.littleEndian
      withUnsafeBytes(of: &bits) { bin.append(contentsOf: $0) }
    }
    let byteLen = bin.count
    let gltfJson = """
      {
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 4, 5, 6] }],
        "buffers": [{ "byteLength": \(byteLen) }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": \(byteLen) }],
        "accessors": [
          { "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3", "min": [-3, -2, 0], "max": [3, 2, 0] },
          { "componentType": 5126, "count": 4, "type": "VEC3" },
          { "componentType": 5126, "count": 120, "type": "VEC3" }
        ],
        "materials": [
          { "name": "OpaqueWall", "alphaMode": "OPAQUE" },
          { "name": "LeafMask", "alphaMode": "MASK", "alphaCutoff": 0.5 },
          { "name": "LeafBlend", "alphaMode": "BLEND" }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] },
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 1 }] },
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 2 }] }
        ],
        "nodes": [
          { "name": "TreeGroup", "extras": { "xr": { "noOcclusion": true } }, "children": [1, 3] },
          { "name": "SubGroup", "children": [2] },
          { "name": "InheritedCanopy", "mesh": 0, "translation": [0, 1.5, 2] },
          { "name": "SolidOverrideWall", "mesh": 0, "translation": [0, 1.5, 2], "extras": { "noOcclusion": false } },
          { "name": "InstancedMaskLeaves", "mesh": 1, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } } },
          { "name": "InstancedBlendLeaves", "mesh": 2, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } } },
          { "name": "DenseInstancedSprigs", "mesh": 0, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 2 } } } }
        ]
      }
      """
    var payload = Array(gltfJson.utf8)
    while payload.count % 4 != 0 { payload.append(0x20) }
    var binBytes = [UInt8](bin)
    while binBytes.count % 4 != 0 { binBytes.append(0) }
    var glb = Data()
    func appendU32(_ v: UInt32) {
      glb.append(contentsOf: [
        UInt8(truncatingIfNeeded: v), UInt8(truncatingIfNeeded: v >> 8),
        UInt8(truncatingIfNeeded: v >> 16), UInt8(truncatingIfNeeded: v >> 24),
      ])
    }
    appendU32(0x4654_6C67)
    appendU32(2)
    appendU32(UInt32(12 + 8 + payload.count + 8 + binBytes.count))
    appendU32(UInt32(payload.count))
    appendU32(0x4E4F_534A)
    glb.append(contentsOf: payload)
    appendU32(UInt32(binBytes.count))
    appendU32(0x004E_4942)
    glb.append(contentsOf: binBytes)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    // Ancestor noOcclusion inheritance & child explicit false override.
    XCTAssertTrue(session.isNodeNoOcclusion(0))
    XCTAssertTrue(session.isNodeNoOcclusion(2))
    XCTAssertFalse(session.isNodeNoOcclusion(3))
    // Instanced foliage guards (MASK, BLEND, and dense > 64).
    XCTAssertFalse(session.isInstancedFoliageNode(2))
    XCTAssertTrue(session.isInstancedFoliageNode(4))
    XCTAssertTrue(session.isInstancedFoliageNode(5))
    XCTAssertTrue(session.isInstancedFoliageNode(6))

    let quad = PlanarMirrorQuad(
      pa: SIMD3<Double>(-1, 0.5, 0), pb: SIMD3<Double>(1, 0.5, 0), pc: SIMD3<Double>(-1, 2.5, 0))
    let eye = SIMD3<Double>(0, 1.5, 4)
    let center = SIMD3<Double>(0, 1.5, 0)

    let occ = PlanarMirrorOcclusionIndex()
    let loadedCount = occ.loadOccluders(from: session)
    // Only InheritedCanopy (noOcclusion=true) and SolidOverrideWall (noOcclusion=false) registered;
    // the 3 instanced foliage/scatter nodes are skipped.
    XCTAssertEqual(loadedCount, 2)
    // SolidOverrideWall overrides ancestor noOcclusion=true -> mirror IS occluded.
    XCTAssertTrue(occ.isMirrorOccluded(mirrorId: "bath", eye: eye, center: center, quad: quad))
    // Hide SolidOverrideWall -> InheritedCanopy has noOcclusion=true, so mirror is NOT occluded!
    XCTAssertTrue(occ.setOccluderVisible("SolidOverrideWall", visible: false))
    XCTAssertFalse(occ.isMirrorOccluded(mirrorId: "bath", eye: eye, center: center, quad: quad))
  }

  func testOpaqueGpuInstancedOccluderTransformsAndNoOriginPhantom() throws {
    // Minimal 6x4 +Z quad at local origin (0,0,0) + 2-instance TRANSLATION = [[0,0,2], [5,0,2]].
    let posFloats: [Float] = [
      -3.0, -2.0, 0.0,
      3.0, -2.0, 0.0,
      3.0, 2.0, 0.0,
      -3.0, -2.0, 0.0,
      3.0, 2.0, 0.0,
      -3.0, 2.0, 0.0,
    ]
    let instTransFloats: [Float] = [
      0.0, 0.0, 2.0,
      5.0, 0.0, 2.0,
    ]
    var bin = Data()
    for f in posFloats {
      var bits = f.bitPattern.littleEndian
      withUnsafeBytes(of: &bits) { bin.append(contentsOf: $0) }
    }
    let posBytes = bin.count
    for f in instTransFloats {
      var bits = f.bitPattern.littleEndian
      withUnsafeBytes(of: &bits) { bin.append(contentsOf: $0) }
    }
    let transBytes = bin.count - posBytes
    let totalBytes = bin.count

    let gltfJson = """
      {
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "buffers": [{ "byteLength": \(totalBytes) }],
        "bufferViews": [
          { "buffer": 0, "byteOffset": 0, "byteLength": \(posBytes) },
          { "buffer": 0, "byteOffset": \(posBytes), "byteLength": \(transBytes) }
        ],
        "accessors": [
          { "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3", "min": [-3, -2, 0], "max": [3, 2, 0] },
          { "bufferView": 1, "componentType": 5126, "count": 2, "type": "VEC3" }
        ],
        "materials": [
          {
            "name": "OpaqueWithLowAlphaFactor",
            "alphaMode": "OPAQUE",
            "pbrMetallicRoughness": { "baseColorFactor": [0.5, 0.5, 0.5, 0.4] }
          }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] }
        ],
        "nodes": [
          {
            "name": "InstancedWall",
            "mesh": 0,
            "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } }
          }
        ]
      }
      """
    var payload = Array(gltfJson.utf8)
    while payload.count % 4 != 0 { payload.append(0x20) }
    var binBytes = [UInt8](bin)
    while binBytes.count % 4 != 0 { binBytes.append(0) }
    var glb = Data()
    func appendU32(_ v: UInt32) {
      glb.append(contentsOf: [
        UInt8(truncatingIfNeeded: v), UInt8(truncatingIfNeeded: v >> 8),
        UInt8(truncatingIfNeeded: v >> 16), UInt8(truncatingIfNeeded: v >> 24),
      ])
    }
    appendU32(0x4654_6C67)
    appendU32(2)
    appendU32(UInt32(12 + 8 + payload.count + 8 + binBytes.count))
    appendU32(UInt32(payload.count))
    appendU32(0x4E4F_534A)
    glb.append(contentsOf: payload)
    appendU32(UInt32(binBytes.count))
    appendU32(0x004E_4942)
    glb.append(contentsOf: binBytes)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    // OPAQUE ignores baseColorFactor[3] per glTF 2.0 -> not flagged as foliage.
    XCTAssertFalse(session.isInstancedFoliageNode(0))
    XCTAssertEqual(session.gpuInstanceMatrices(forNode: 0)?.count, 2)

    let occ = PlanarMirrorOcclusionIndex()
    XCTAssertEqual(occ.loadOccluders(from: session), 2)

    // Mirror at z=0 viewed from z=4 is occluded by instance 0 at (0, 0, 2).
    let qOrigin = PlanarMirrorQuad(
      pa: SIMD3<Double>(-1, -1, 0), pb: SIMD3<Double>(1, -1, 0), pc: SIMD3<Double>(-1, 1, 0))
    XCTAssertTrue(
      occ.isMirrorOccluded(
        mirrorId: "m_z0", eye: SIMD3<Double>(0, 0, 4), center: SIMD3<Double>(0, 0, 0), quad: qOrigin
      ))

    // Mirror at z=-2 viewed from z=1 (ray stays in z in [-2, 1], crossing z=0!) must NOT be
    // occluded — confirming no phantom occluder was emitted at the node's local origin (0, 0, 0).
    let qBack = PlanarMirrorQuad(
      pa: SIMD3<Double>(-1, -1, -2), pb: SIMD3<Double>(1, -1, -2), pc: SIMD3<Double>(-1, 1, -2))
    XCTAssertFalse(
      occ.isMirrorOccluded(
        mirrorId: "m_back", eye: SIMD3<Double>(0, 0, 1), center: SIMD3<Double>(0, 0, -2), quad: qBack
      ))

    // Mirror at x=5, z=0 viewed from (5, 0, 4) is occluded by instance 1 at (5, 0, 2).
    let qRight = PlanarMirrorQuad(
      pa: SIMD3<Double>(4, -1, 0), pb: SIMD3<Double>(6, -1, 0), pc: SIMD3<Double>(4, 1, 0))
    XCTAssertTrue(
      occ.isMirrorOccluded(
        mirrorId: "m_right", eye: SIMD3<Double>(5, 0, 4), center: SIMD3<Double>(5, 0, 0), quad: qRight
      ))
  }
}
