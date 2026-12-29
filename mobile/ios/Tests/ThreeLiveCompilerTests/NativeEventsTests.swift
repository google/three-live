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

import XCTest
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Native-event parity: orbit camera, hand gestures, detections and the Gemini Live client.
final class NativeEventsTests: XCTestCase {

  override func setUp() {
    super.setUp()
    ThreeLiveCapabilities.defaultPolicy = .all
  }

  override func tearDown() {
    ThreeLiveCapabilities.defaultPolicy = .default
    super.tearDown()
  }

  // MARK: Orbit camera

  func testOrbitStringsParseLikeTheWebElement() {
    XCTAssertEqual(XROrbitCameraState.parseAngleDeg("30deg"), 30)
    XCTAssertEqual(XROrbitCameraState.parseAngleDeg("30"), 30)
    XCTAssertEqual(XROrbitCameraState.parseAngleDeg("\(Double.pi)rad")!, 180, accuracy: 1e-9)
    XCTAssertNil(XROrbitCameraState.parseAngleDeg("auto"))
    XCTAssertEqual(XROrbitCameraState.parseMeters("2.5m"), 2.5)
    XCTAssertEqual(XROrbitCameraState.parseMeters("150cm")!, 1.5, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseMeters("1500mm")!, 1.5, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseMeters("150CM")!, 1.5, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseAngleDeg("90DEG")!, 90, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseOrientation("0 0 90DEG").z, .pi / 2, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseCameraTarget("1m 2m 3"), SIMD3<Double>(1, 2, 3))
    XCTAssertNil(XROrbitCameraState.parseCameraTarget("1 2"))
    // `auto` / unset = <model-viewer>'s DEFAULT_ROTATION_SPEED (π/32 rad/s).
    XCTAssertEqual(XROrbitCameraState.parseRotationPerSecond(nil), .pi / 32, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseRotationPerSecond("auto"), .pi / 32, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseRotationPerSecond("30deg"), .pi / 6, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseRotationPerSecond("10%"), .pi / 5, accuracy: 1e-12)
  }

  func testCameraOrbitFramesSceneAndReportsWebDetail() throws {
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(cameraOrbit: "90deg 90deg 4m"))
    cam.setBounds(center: SIMD3<Double>(0, 1, 0), radius: 1)
    XCTAssertEqual(cam.eye.x, 4, accuracy: 1e-9)
    XCTAssertEqual(cam.eye.y, 1, accuracy: 1e-9)
    XCTAssertEqual(cam.eye.z, 0, accuracy: 1e-9)
    let change = try XCTUnwrap(cam.pollChange())
    XCTAssertEqual(change.theta, 90)
    XCTAssertEqual(change.phi, 90)
    // zoom = idealDistance / distance = (1 / sin(15°)) / 4 at the default 30° FOV.
    XCTAssertEqual(change.zoom, 0.97, accuracy: 1e-9)
    XCTAssertEqual(change.orbit, "90deg 90deg 4.0m")

    // φ = 0 (polar) looks straight down: clamped to the 0.48π elevation cap.
    var top = XROrbitCameraState()
    top.apply(XRCameraOptions(cameraOrbit: "0deg 0deg 4m"))
    top.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(top.phi, .pi * 0.48, accuracy: 1e-6)
    XCTAssertEqual(try XCTUnwrap(top.pollChange()).phi, 4)  // 90° − 86.4°

    // Polar orbit limits invert to elevation limits (max polar = lowest camera).
    var lim = XROrbitCameraState()
    lim.apply(XRCameraOptions(minCameraOrbit: "-10deg 85deg 3m", maxCameraOrbit: "10deg 95deg 4m"))
    lim.setBounds(center: .zero, radius: 1)
    lim.drag(dx: 0, dy: -1e6, now: 0)
    for _ in 0..<600 { _ = lim.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(lim.phi, -5 * .pi / 180, accuracy: 1e-6)
    lim.drag(dx: 0, dy: 1e6, now: 0)
    for _ in 0..<600 { _ = lim.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(lim.phi, 5 * .pi / 180, accuracy: 1e-6)
    XCTAssertNil(cam.step(dt: 1.0 / 60, now: 0))
  }

  func testLimitsClampAndEasingIsFrameRateIndependent() {
    var a = XROrbitCameraState()
    var b = XROrbitCameraState()
    a.setBounds(center: .zero, radius: 1)
    b.setBounds(center: .zero, radius: 1)
    a.drag(dx: -100, dy: 0, now: 0)
    b.drag(dx: -100, dy: 0, now: 0)
    for _ in 0..<30 { _ = a.step(dt: 1.0 / 60, now: 0) }
    for _ in 0..<60 { _ = b.step(dt: 1.0 / 120, now: 0) }
    XCTAssertEqual(a.theta, b.theta, accuracy: 1e-9)

    var c = XROrbitCameraState()
    c.setBounds(center: .zero, radius: 2)
    c.drag(dx: 0, dy: 1e6, now: 0)
    c.pinch(scale: 1e6, now: 0)
    for _ in 0..<600 { _ = c.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(c.phi, .pi * 0.48, accuracy: 1e-6)
    XCTAssertEqual(c.distance, 1, accuracy: 1e-6)
  }

  func testAutoRotateTurntableAndViewportRay() {
    var cam = XROrbitCameraState()
    cam.apply(
      XRCameraOptions(
        cameraOrbit: "0deg 90deg 5m", fieldOfView: "90deg", autoRotate: true, autoRotateDelay: 1,
        rotationPerSecond: "90deg", maxFieldOfView: "90deg"))
    cam.setBounds(center: .zero, radius: 1)
    cam.touch(now: 0)
    _ = cam.step(dt: 0.25, now: 0.5)
    XCTAssertEqual(cam.turntable, 0)
    _ = cam.step(dt: 0.25, now: 1)
    XCTAssertEqual(cam.turntable, .pi / 8, accuracy: 1e-9)
    let ray = cam.viewportRay(ndc: SIMD2<Double>(0, 1), aspect: 2)
    XCTAssertEqual(ray.origin.z, 5, accuracy: 1e-9)
    XCTAssertEqual(ray.direction.y, 0.5.squareRoot(), accuracy: 1e-9)
  }

  func testDefaultsMatchModelViewer() throws {
    var cam = XROrbitCameraState()
    cam.setBounds(center: SIMD3<Double>(0, 1, 0), radius: 1)
    // camera-orbit "0deg 75deg 105%", field-of-view 30deg.
    XCTAssertEqual(cam.fieldOfViewDeg, 30, accuracy: 1e-12)
    XCTAssertEqual(cam.theta, 0, accuracy: 1e-12)
    XCTAssertEqual(cam.phi, 15 * .pi / 180, accuracy: 1e-12)
    let ideal = 1 / sin(15 * Double.pi / 180)
    XCTAssertEqual(cam.idealDistance, ideal, accuracy: 1e-12)
    XCTAssertEqual(cam.distance, 1.05 * ideal, accuracy: 1e-9)
    let change = try XCTUnwrap(cam.pollChange())
    XCTAssertEqual(change.theta, 0)
    XCTAssertEqual(change.phi, 75)
    XCTAssertEqual(change.zoom, 0.95, accuracy: 1e-9)  // 1 / 1.05

    // A `%` radius is relative to the ideal distance; an `auto` radius is the default (105%).
    var pct = XROrbitCameraState()
    pct.apply(XRCameraOptions(cameraOrbit: "0deg 75deg 200%"))
    pct.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(pct.distance, 2 * ideal, accuracy: 1e-9)
    var auto = XROrbitCameraState()
    auto.apply(XRCameraOptions(cameraOrbit: "auto auto auto"))
    auto.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(auto.distance, 1.05 * ideal, accuracy: 1e-9)

    // A wider FOV frames closer (ideal = r / sin(fov / 2)).
    var wide = XROrbitCameraState()
    wide.apply(XRCameraOptions(fieldOfView: "60deg", maxFieldOfView: "60deg"))
    wide.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(wide.distance, 1.05 * 2, accuracy: 1e-9)
  }

  func testAutoRotatePivotsAboutTheCameraTargetLikeModelViewer() {
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(cameraTarget: "2m 0m 1m", autoRotate: true, autoRotateDelay: 0))
    cam.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(cam.turntablePivot, SIMD3<Double>(2, 0, 1))
    // Default speed: π/32 rad/s (steps are capped at 0.25 s).
    for _ in 0..<4 { _ = cam.step(dt: 0.25, now: 10) }
    XCTAssertEqual(cam.turntable, .pi / 32, accuracy: 1e-9)
    // The camera target stays fixed under the spin; the bounds center moves.
    let m = cam.turntableMatrix
    let p = simd_mul(m, SIMD4<Float>(2, 0, 1, 1))
    XCTAssertEqual(p.x, 2, accuracy: 1e-5)
    XCTAssertEqual(p.z, 1, accuracy: 1e-5)
    let o = simd_mul(m, SIMD4<Float>(0, 0, 0, 1))
    XCTAssertGreaterThan(abs(o.x) + abs(o.z), 1e-3)
  }

  func testFramingAboutCameraTargetAutoRadiusAndDefaultMaxDistance() {
    let ideal = 1 / sin(15 * Double.pi / 180)
    // An off-center camera-target frames a sphere of `r + |target − center|` about it.
    var tgt = XROrbitCameraState()
    tgt.apply(XRCameraOptions(cameraTarget: "3m 1m 4m"))
    tgt.setBounds(center: SIMD3<Double>(0, 1, 0), radius: 1)
    XCTAssertEqual(tgt.framingRadius, 6, accuracy: 1e-12)
    XCTAssertEqual(tgt.idealDistance, 6 * ideal, accuracy: 1e-9)
    XCTAssertEqual(tgt.distance, 1.05 * 6 * ideal, accuracy: 1e-9)

    // `auto` radius = the default distance: 3m (not 105% of 3m) in absolute mode.
    var fixed = XROrbitCameraState()
    fixed.apply(XRCameraOptions(cameraOrbit: "30deg auto auto", distanceMode: "absolute"))
    fixed.setBounds(center: .zero, radius: 1)
    XCTAssertEqual(fixed.distance, 3, accuracy: 1e-9)
    XCTAssertEqual(fixed.phi, 15 * .pi / 180, accuracy: 1e-12)  // `auto` polar = 75°
    XCTAssertEqual(fixed.theta, 30 * .pi / 180, accuracy: 1e-12)

    // Default max distance leaves room to zoom out past the default framing at narrow FOVs.
    var narrow = XROrbitCameraState()
    narrow.apply(XRCameraOptions(fieldOfView: "12deg"))  // model-viewer min FOV
    narrow.setBounds(center: .zero, radius: 1)
    let narrowDefault = 1.05 / sin(6 * Double.pi / 180)  // ≈ 10.05r, past the old 8r cap
    XCTAssertEqual(narrow.distance, narrowDefault, accuracy: 1e-9)
    narrow.pinch(scale: 1e-6, now: 0)
    for _ in 0..<600 { _ = narrow.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(narrow.distance, 2 * narrowDefault, accuracy: 1e-6)
  }

  func testDistanceModeAutoVsAbsolute() {
    var rel = XROrbitCameraState()
    rel.apply(XRCameraOptions(distanceMode: "auto"))
    rel.setBounds(center: .zero, radius: 1.6)
    XCTAssertEqual(rel.distance, 1.05 * 1.6 / sin(15 * Double.pi / 180), accuracy: 1e-9)

    var absCam = XROrbitCameraState()
    absCam.apply(XRCameraOptions(distanceMode: "absolute"))
    absCam.setBounds(center: .zero, radius: 1.6)
    XCTAssertEqual(absCam.distance, 3.0, accuracy: 1e-9)
  }

  /// `min-field-of-view` / `max-field-of-view` clamp `field-of-view` (also before a load), like
  /// `<model-viewer>`; unset limits are `<model-viewer>`'s 12° / framed 30°.
  func testFieldOfViewLimits() {
    var cam = XROrbitCameraState()
    XCTAssertEqual(cam.minimumFieldOfViewDeg, 12, accuracy: 1e-9)
    XCTAssertEqual(cam.maximumFieldOfViewDeg, 30, accuracy: 1e-9)
    // Without explicit `max-field-of-view`, a wider `field-of-view` is honored (not silently clamped to 30°).
    var wide = XROrbitCameraState()
    wide.apply(XRCameraOptions(fieldOfView: "45deg"))
    XCTAssertEqual(wide.fieldOfViewDeg, 45, accuracy: 1e-9)
    XCTAssertEqual(wide.maximumFieldOfViewDeg, 45, accuracy: 1e-9)
    wide.apply(XRCameraOptions(maxFieldOfView: "30deg"))
    XCTAssertEqual(wide.fieldOfViewDeg, 30, accuracy: 1e-9)
    cam.apply(XRCameraOptions(minFieldOfView: "90deg", maxFieldOfView: "100deg"))
    XCTAssertEqual(cam.fieldOfViewDeg, 90, accuracy: 1e-9)
    XCTAssertEqual(cam.minimumFieldOfViewDeg, 90, accuracy: 1e-9)
    XCTAssertEqual(cam.maximumFieldOfViewDeg, 100, accuracy: 1e-9)
    // A partial update keeps the limits set earlier.
    cam.apply(XRCameraOptions(fieldOfView: "60deg"))
    XCTAssertEqual(cam.fieldOfViewDeg, 90, accuracy: 1e-9)
    cam.apply(XRCameraOptions(fieldOfView: "60deg", minFieldOfView: "10deg", maxFieldOfView: "30deg"))
    XCTAssertEqual(cam.fieldOfViewDeg, 30, accuracy: 1e-9)
    XCTAssertEqual(cam.framedFieldOfViewDeg, 60, accuracy: 1e-9)
    // Raising maxFieldOfView without fieldOfView preserves current clamped FOV (matches <model-viewer>).
    cam.apply(XRCameraOptions(maxFieldOfView: "60deg"))
    XCTAssertEqual(cam.fieldOfViewDeg, 30, accuracy: 1e-9)
    cam.apply(XRCameraOptions(fieldOfView: "45deg"))
    XCTAssertEqual(cam.fieldOfViewDeg, 45, accuracy: 1e-9)
    cam.apply(
      XRCameraOptions(
        fieldOfView: "auto", minFieldOfView: "auto", maxFieldOfView: "auto"))
    XCTAssertEqual(cam.minimumFieldOfViewDeg, 12, accuracy: 1e-9)
    XCTAssertEqual(cam.maximumFieldOfViewDeg, 30, accuracy: 1e-9)
    XCTAssertEqual(cam.framedFieldOfViewDeg, 30, accuracy: 1e-9)
    XCTAssertEqual(cam.fieldOfViewDeg, 30, accuracy: 1e-9)
  }

  func testClearingCameraOrbitAndResetRestoresDefaultFraming() {
    var cam = XROrbitCameraState()
    cam.apply(
      XRCameraOptions(
        cameraOrbit: "45deg 60deg 5m",
        cameraTarget: "1m 2m 0m",
        minCameraOrbit: "-90deg 20deg 2m",
        maxCameraOrbit: "90deg 120deg 8m",
        fieldOfView: "55deg",
        autoRotate: true,
        minFieldOfView: "20deg",
        maxFieldOfView: "70deg"))
    cam.setBounds(center: SIMD3<Double>(0, 0, 0), radius: 1)
    XCTAssertEqual(cam.theta, 45 * .pi / 180, accuracy: 1e-9)
    XCTAssertEqual(cam.phi, 30 * .pi / 180, accuracy: 1e-9)
    XCTAssertEqual(cam.distance, 5, accuracy: 1e-9)
    XCTAssertEqual(cam.fieldOfViewDeg, 55, accuracy: 1e-9)
    XCTAssertTrue(cam.hasCustomTarget)

    cam.apply(XRCameraOptions(cameraOrbit: nil))
    cam.snap()
    let ideal55 = 1.0 / sin(55.0 * .pi / 360.0)
    XCTAssertEqual(cam.theta, 0, accuracy: 1e-9)
    XCTAssertEqual(cam.phi, 15 * .pi / 180, accuracy: 1e-9)
    XCTAssertEqual(cam.distance, 1.05 * ideal55, accuracy: 1e-9)

    cam.drag(dx: -50, dy: 0, now: 1)
    cam.snap()
    let draggedTheta = cam.theta
    XCTAssertGreaterThan(draggedTheta, 0.1)
    cam.apply(XRCameraOptions(autoRotate: true))
    XCTAssertEqual(cam.theta, draggedTheta, accuracy: 1e-9)

    cam.pan(dx: 40, dy: 20, viewHeight: 400, now: 2)
    XCTAssertTrue(cam.hasCustomTarget)
    cam.resetCamera()
    XCTAssertFalse(cam.hasCustomTarget)
    XCTAssertEqual(cam.theta, 0, accuracy: 1e-9)
    XCTAssertEqual(cam.phi, 15 * .pi / 180, accuracy: 1e-9)
    XCTAssertEqual(cam.distance, 1.05 * ideal55, accuracy: 1e-9)

    cam.reset()
    cam.setBounds(center: SIMD3<Double>(0, 1, 0), radius: 1)
    let ideal30 = 1.0 / sin(15.0 * .pi / 180.0)
    XCTAssertEqual(cam.fieldOfViewDeg, 30, accuracy: 1e-9)
    XCTAssertEqual(cam.framedFieldOfViewDeg, 30, accuracy: 1e-9)
    XCTAssertEqual(cam.theta, 0, accuracy: 1e-9)
    XCTAssertEqual(cam.phi, 15 * .pi / 180, accuracy: 1e-9)
    XCTAssertEqual(cam.distance, 1.05 * ideal30, accuracy: 1e-9)
    XCTAssertFalse(cam.hasCustomTarget)
  }

  /// Narrow viewports widen vertical FOV by `idealAspect / aspect` like `<model-viewer>`
  /// (`ModelScene.adjustedFoV`) and the web viewer (`adjustFovDeg`), while landscape
  /// viewports keep the un-widened FOV.
  func testIdealAspectWidensVerticalFovOnNarrowViewports() {
    let halfRad = 15.0 * Double.pi / 180.0
    // Wide horizontal bar: 10 x 1 x 1 (half-extent 5, 0.5, 0.5).
    let wideR = (25.0 + 0.25 + 0.25).squareRoot()
    var wideCorners: [SIMD3<Double>] = []
    for sx in [-5.0, 5.0] {
      for sy in [-0.5, 0.5] {
        for sz in [-0.5, 0.5] {
          wideCorners.append(SIMD3<Double>(sx, sy, sz))
        }
      }
    }
    let expectedWide =
      (hypot(5.0, 0.5) / (wideR / sin(halfRad) - 0.5)) / tan(halfRad)
    let fromPoints = XROrbitCameraState.computeIdealAspect(
      points: wideCorners, center: .zero, radius: wideR)
    let fromBox = XROrbitCameraState.computeIdealAspectFromBox(
      halfExtent: SIMD3<Double>(5, 0.5, 0.5), radius: wideR)
    XCTAssertEqual(fromPoints, expectedWide, accuracy: 1e-9)
    XCTAssertEqual(fromBox, expectedWide, accuracy: 1e-9)

    var cam = XROrbitCameraState()
    cam.setBounds(center: .zero, radius: wideR, idealAspect: fromPoints)
    XCTAssertEqual(cam.idealAspect, expectedWide, accuracy: 1e-9)
    // Portrait viewport (aspect 0.5 < idealAspect) widens vertical FOV per adjustedFoV.
    let expectedPortrait =
      2.0 * atan(tan(halfRad) * (expectedWide / 0.5)) * 180.0 / Double.pi
    XCTAssertEqual(cam.effectiveFieldOfViewDeg(aspect: 0.5), expectedPortrait, accuracy: 1e-9)
    XCTAssertEqual(
      cam.effectiveMaximumFieldOfViewDeg(aspect: 0.5), expectedPortrait, accuracy: 1e-9)
    XCTAssertGreaterThan(cam.effectiveFieldOfViewDeg(aspect: 0.5), 50.0)
    // Landscape viewport (aspect 1.6 >= idealAspect) leaves vertical FOV unchanged.
    XCTAssertEqual(cam.effectiveFieldOfViewDeg(aspect: 1.6), 30.0, accuracy: 1e-9)
    // Extreme narrow viewport widens past 120 deg like <model-viewer> adjustedFoV (capped only at 179 deg).
    let expectedExtreme =
      2.0 * atan(tan(halfRad) * (expectedWide / 0.05)) * 180.0 / Double.pi
    XCTAssertGreaterThan(expectedExtreme, 120.0)
    XCTAssertEqual(cam.effectiveFieldOfViewDeg(aspect: 0.05), expectedExtreme, accuracy: 1e-9)
    // viewportRay uses the widened vertical FOV in portrait.
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 5m"))
    cam.snap()
    let ray = cam.viewportRay(ndc: SIMD2<Double>(0, 1), aspect: 0.5)
    let expectedTanHalf = tan(expectedPortrait * Double.pi / 360.0)
    let expectedDirY = expectedTanHalf / (1.0 + expectedTanHalf * expectedTanHalf).squareRoot()
    XCTAssertEqual(ray.direction.y, expectedDirY, accuracy: 1e-9)

    // Tall thin tower (1 x 10 x 1): small idealAspect (~0.18), so portrait 0.5 does NOT widen.
    let tallAspect = XROrbitCameraState.computeIdealAspectFromBox(
      halfExtent: SIMD3<Double>(0.5, 5, 0.5), radius: wideR)
    XCTAssertLessThan(tallAspect, 0.5)
    cam.setBounds(center: .zero, radius: wideR, idealAspect: tallAspect)
    XCTAssertEqual(cam.effectiveFieldOfViewDeg(aspect: 0.5), 30.0, accuracy: 1e-9)

    // End-to-end glTF scene: sceneIdealAspect matches the formula and ignores boundsIgnore.
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        ["name": "WideBar", "mesh": 0],
        ["name": "IgnoredFloor", "mesh": 1, "extras": ["boundsIgnore": true]],
      ],
      "meshes": [
        ["primitives": [["attributes": ["POSITION": 0]]]],
        ["primitives": [["attributes": ["POSITION": 1]]]],
      ],
      "accessors": [
        ["componentType": 5126, "count": 8, "type": "VEC3", "min": [-5.0, -0.5, -0.5], "max": [5.0, 0.5, 0.5]],
        ["componentType": 5126, "count": 8, "type": "VEC3", "min": [-50.0, -0.1, -50.0], "max": [50.0, 0.1, 50.0]],
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertEqual(session.sceneIdealAspect(), expectedWide, accuracy: 1e-6)
  }

  /// `zoom(keyPresses)` moves 10% closer per step and respects the distance limits.
  func testZoomSteps() {
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 4m"))
    cam.setBounds(center: .zero, radius: 2)
    cam.zoom(steps: 2, now: 0)
    for _ in 0..<600 { _ = cam.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(cam.distance, 4 * 0.81, accuracy: 1e-6)
    cam.zoom(steps: -1, now: 0)
    for _ in 0..<600 { _ = cam.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(cam.distance, 4 * 0.81 * 1.1, accuracy: 1e-6)
    // `zoom-sensitivity` scales zoom steps and pinch.
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 4m", zoomSensitivity: 2))
    cam.setBounds(center: .zero, radius: 2)
    cam.zoom(steps: 1, now: 0)
    for _ in 0..<600 { _ = cam.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(cam.distance, 4 * 0.81, accuracy: 1e-6)
    cam.pinch(scale: 1.25, now: 0)
    for _ in 0..<600 { _ = cam.step(dt: 1.0 / 60, now: 0) }
    XCTAssertEqual(cam.distance, 4 * 0.81 / (1.25 * 1.25), accuracy: 1e-6)
  }

  /// `orientation` / `scale` (scale, then YXZ Euler) transform the model root and its bounds
  /// like `<model-viewer>`, without re-framing.
  func testModelOrientationAndScale() {
    XCTAssertEqual(XROrbitCameraState.parseOrientation("0 0 90deg").z, .pi / 2, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseOrientation("0.5 bogus").x, 0.5, accuracy: 1e-12)
    XCTAssertEqual(XROrbitCameraState.parseScale("1 2"), SIMD3<Double>(1, 2, 1))
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 4m"))
    cam.setBounds(center: SIMD3<Double>(1, 0, 0), radius: 1)
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 4m", orientation: "0deg 0deg 90deg", scale: "1 2 1"))
    let m = cam.modelTransformMatrix
    XCTAssertEqual(m.columns.0.z, -1, accuracy: 1e-6)
    XCTAssertEqual(m.columns.1.y, 2, accuracy: 1e-6)
    XCTAssertEqual(m.columns.2.x, 1, accuracy: 1e-6)
    XCTAssertEqual(cam.boundsRadius, 2, accuracy: 1e-6)
    XCTAssertEqual(cam.boundsCenter.z, -1, accuracy: 1e-6)
    XCTAssertEqual(cam.boundsCenter.x, 0, accuracy: 1e-6)
    XCTAssertEqual(cam.distance, 4, accuracy: 1e-9)
    // No turntable: the root matrix is the model transform.
    XCTAssertEqual(cam.modelRootMatrix.columns.1.y, 2, accuracy: 1e-6)
    // Auto-rotate composes turntable about `turntablePivot` (transformed `boundsCenter` = (0,0,-1))
    // after `orientation` / `scale`, so the model's raw center (1,0,0) stays at (0,0,-1) under spin.
    cam.apply(
      XRCameraOptions(
        cameraOrbit: "0deg 90deg 4m",
        autoRotate: true,
        autoRotateDelay: 0,
        rotationPerSecond: "90deg",
        orientation: "0deg 0deg 90deg",
        scale: "1 2 1"))
    for _ in 0..<4 { _ = cam.step(dt: 0.25, now: 10) }
    let spunCenter = simd_mul(cam.modelRootMatrix, SIMD4<Float>(1, 0, 0, 1))
    XCTAssertEqual(spunCenter.x, 0, accuracy: 1e-5)
    XCTAssertEqual(spunCenter.z, -1, accuracy: 1e-5)
  }

  /// `<model-viewer>` pan: 0.018 × pan-sensitivity × radius × fov / view height per point,
  /// clamped to the bounding sphere; `disable-pan` turns it off.
  func testPanMovesTargetLikeModelViewer() {
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 6m"))
    cam.setBounds(center: .zero, radius: 10)
    cam.pan(dx: 10, dy: 0, viewHeight: 100, now: 0)
    XCTAssertEqual(
      cam.target.x, -6 * XROrbitCameraState.defaultFieldOfViewDeg * 0.018 / 100 * 10, accuracy: 1e-9)
    cam.pan(dx: 0, dy: 10, viewHeight: 100, now: 0)
    XCTAssertEqual(
      cam.target.y, 6 * XROrbitCameraState.defaultFieldOfViewDeg * 0.018 / 100 * 10, accuracy: 1e-9)
    XCTAssertEqual(cam.target.z, 0, accuracy: 1e-9)
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 6m", panSensitivity: 1000))
    cam.pan(dx: 100, dy: 0, viewHeight: 100, now: 0)
    XCTAssertEqual(simd_length(cam.target), 10, accuracy: 1e-6)
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 6m", disablePan: true))
    cam.pan(dx: 100, dy: 0, viewHeight: 100, now: 0)
    XCTAssertEqual(simd_length(cam.target), 0, accuracy: 1e-9)
  }

  /// `skybox-height`: three.js GroundedSkybox geometry with the floor `height` below the center.
  func testGroundedSkyboxGeometry() {
    XCTAssertNil(XRGroundedSkybox.make(height: 0, radius: 10))
    var cam = XROrbitCameraState()
    cam.apply(XRCameraOptions(skyboxHeight: "1.5m"))
    XCTAssertEqual(cam.skyboxHeight, 1.5, accuracy: 1e-12)
    let g = try! XCTUnwrap(XRGroundedSkybox.make(height: 1, radius: 10, resolution: 4))
    XCTAssertEqual(g.positions.count, 9 * 5 * 3)
    XCTAssertEqual(g.uvs.count, 9 * 5 * 2)
    XCTAssertEqual(g.indices.count, 8 * 4 * 6 - 2 * 8 * 3)
    let ys = stride(from: 1, to: g.positions.count, by: 3).map { g.positions[$0] }
    XCTAssertEqual(ys.min()!, -1, accuracy: 1e-5)
    XCTAssertEqual(ys.max()!, 10, accuracy: 1e-5)
  }

  /// `animation-crossfade-duration` (ms, default 300) → RealityKit transition seconds.
  func testAnimationCrossfadeDuration() {
    XCTAssertEqual(XRAnimationCrossfade.transitionDuration(nil), 0.3, accuracy: 1e-12)
    XCTAssertEqual(XRAnimationCrossfade.transitionDuration("1000"), 1, accuracy: 1e-12)
    XCTAssertEqual(XRAnimationCrossfade.transitionDuration("0"), 0, accuracy: 1e-12)
    XCTAssertEqual(XRAnimationCrossfade.transitionDuration("bogus"), 0.3, accuracy: 1e-12)
  }

  // MARK: Hand gestures (web makeTestHand vectors)

  private func hand(_ mode: String) -> XRHandJointMap {
    var m: XRHandJointMap = [
      "wrist": SIMD3<Float>(0, 0, 0), "thumb-metacarpal": SIMD3<Float>(0.02, 0.03, 0),
      "index-finger-metacarpal": SIMD3<Float>(0, 0.06, 0),
      "middle-finger-metacarpal": SIMD3<Float>(0, 0.06, 0),
      "ring-finger-metacarpal": SIMD3<Float>(0, 0.06, 0),
      "pinky-finger-metacarpal": SIMD3<Float>(0, 0.06, 0),
    ]
    let tips: [SIMD3<Float>]
    switch mode {
    case "pinch":
      tips = [
        [0.02, 0.12, 0], [0.025, 0.12, 0], [0, 0.16, 0], [-0.02, 0.15, 0], [-0.04, 0.14, 0],
      ]
    case "point":
      tips = [[0.01, 0.02, 0], [0, 0.18, 0], [0, 0.02, 0], [0, 0.02, 0], [0, 0.02, 0]]
    case "fist":
      tips = [[0.01, 0.01, 0], [0, 0.02, 0], [0, 0.02, 0], [0, 0.02, 0], [0, 0.02, 0]]
    case "thumbs-up":
      m["thumb-metacarpal"] = SIMD3<Float>(0, 0.05, 0)
      tips = [[0, 0.16, 0], [0, 0.02, 0], [0, 0.02, 0], [0, 0.02, 0], [0, 0.02, 0]]
    default:
      tips = [
        [0.04, 0.09, 0], [0.01, 0.18, 0], [0, 0.19, 0], [-0.01, 0.18, 0], [-0.02, 0.16, 0],
      ]
    }
    for (name, tip) in zip(
      [
        "thumb-tip", "index-finger-tip", "middle-finger-tip", "ring-finger-tip", "pinky-finger-tip",
      ], tips)
    {
      m[name] = tip
    }
    return m
  }

  func testGestureClassifierMatchesWebVectors() {
    XCTAssertEqual(XRHandGestureClassifier.classify(hand("pinch")).gesture, .pinch)
    XCTAssertEqual(XRHandGestureClassifier.classify(hand("point")).gesture, .point)
    XCTAssertEqual(XRHandGestureClassifier.classify(hand("fist")).gesture, .fist)
    XCTAssertEqual(XRHandGestureClassifier.classify(hand("thumbs-up")).gesture, .thumbsUp)
    let palm = XRHandGestureClassifier.classify(hand("open-palm")).gesture
    XCTAssertTrue(palm == .openPalm || palm == .spread)
    XCTAssertEqual(XRHandGestureClassifier.classify([:]).gesture, XRHandGesture.none)
    var tracker = XRHandGestureTracker()
    XCTAssertNotNil(tracker.update(hand: .left, joints: hand("fist")))
    XCTAssertNil(tracker.update(hand: .left, joints: hand("fist")))
    XCTAssertNil(tracker.update(hand: .left, joints: [:]))
    XCTAssertNotNil(tracker.update(hand: .left, joints: hand("fist")))

    // MediaPipe 21-landmark conversion (+Y downward flipped to +Y upward) and XRHandJointSources.
    var mp = Array(repeating: SIMD3<Float>(0, -0.02, 0), count: 21)
    mp[0] = SIMD3<Float>(0, 0, 0)
    mp[1] = SIMD3<Float>(0, -0.03, 0)
    mp[2] = SIMD3<Float>(0, -0.05, 0)
    mp[3] = SIMD3<Float>(0, -0.10, 0)
    mp[4] = SIMD3<Float>(0, -0.16, 0)
    for base in [5, 9, 13, 17] {
      mp[base] = SIMD3<Float>(0, -0.05, 0)
      mp[base + 1] = SIMD3<Float>(0, -0.06, 0)
      mp[base + 2] = SIMD3<Float>(0, -0.04, 0)
      mp[base + 3] = SIMD3<Float>(0, -0.02, 0)
    }
    let mpJoints = XRHandGestureClassifier.fromMediaPipeLandmarks(mp)
    XCTAssertEqual(mpJoints.count, 21)
    XCTAssertEqual(XRHandGestureClassifier.classify(mpJoints).gesture, .thumbsUp)
    XCTAssertTrue(XRHandGestureClassifier.fromMediaPipeLandmarks(Array(mp.prefix(5))).isEmpty)

    let source = XRMediaPipeHandJointSource.install()
    XCTAssertTrue(XRHandJointSources.current() === source)
    source.update(hand: .right, mediaPipeLandmarks: mp)
    XCTAssertEqual(XRHandJointSources.handPoses().count, 1)
    var polled: [XRHandGestureEvent] = []
    var pollTracker = XRHandGestureTracker()
    pollTracker.poll(from: source) { polled.append($0) }
    pollTracker.poll(from: source) { polled.append($0) }
    XCTAssertEqual(polled.count, 1)
    XCTAssertEqual(polled.first?.hand, .right)
    XCTAssertEqual(polled.first?.gesture, .thumbsUp)
    source.clear()
    pollTracker.poll(from: source) { polled.append($0) }
    source.update(hand: .right, mediaPipeLandmarks: mp)
    pollTracker.poll(from: source) { polled.append($0) }
    XCTAssertEqual(polled.count, 2)
    XRHandJointSources.register(nil)
    XCTAssertNil(XRHandJointSources.current())
  }

  // MARK: Detections

  func testDetectionsUseFallbackDepthAndCap() {
    var proj = matrix_identity_float4x4
    proj.columns.2 = SIMD4<Float>(0, 0, -1, -1)
    proj.columns.3 = SIMD4<Float>(0, 0, -0.2, 0)
    let boxes = Array(
      repeating: XRDetections.Box(box: [0.4, 0.4, 0.6, 0.6], label: "cup"), count: 40)
    let out = XRDetections.detect(boxes, cameraWorld: matrix_identity_float4x4, projection: proj)
    XCTAssertEqual(out.count, WorldUnderstanding.maxDetections)
    XCTAssertEqual(out[0].position.z, -WorldUnderstanding.fallbackDepthMeters, accuracy: 1e-5)
    let withDepth = XRDetections.detect(
      Array(boxes.prefix(1)), cameraWorld: matrix_identity_float4x4, projection: proj,
      depthSampler: { _, _ in 1 })
    XCTAssertEqual(withDepth[0].position.z, -1, accuracy: 1e-5)
  }

  func testDetectionsParseMirrorsWeb() {
    let json =
      #"[{"label":"cup","box":[400,400,600,600]},{"label":"mug","box_2d":[0.1,0.2,0.3,0.4]},"#
      + #"{"label":"bad","box":[1,2]},{"box":[1,"x",3,4]},7,{"box":[0,0,1,1]}]"#
    let parsed = XRDetections.parse(json: json)
    XCTAssertEqual(parsed.count, 3)
    XCTAssertEqual(parsed[0].label, "cup")
    XCTAssertEqual(parsed[0].box[3], 600)
    XCTAssertEqual(parsed[1].label, "mug")
    XCTAssertEqual(parsed[1].box[1], 0.2, accuracy: 1e-6)
    XCTAssertEqual(parsed[2].label, "")
    XCTAssertEqual(parsed[2].box, [0, 0, 1, 1])
    XCTAssertTrue(XRDetections.parse(json: nil).isEmpty)
    XCTAssertTrue(XRDetections.parse(json: #"{"box":[0,0,1,1]}"#).isEmpty)
    XCTAssertTrue(XRDetections.parse(json: "[{").isEmpty)
    let many = "[" + Array(repeating: #"{"box":[0,0,1,1]}"#, count: 40).joined(separator: ",") + "]"
    XCTAssertEqual(XRDetections.parse(json: many).count, WorldUnderstanding.maxDetections)
    let huge = "[" + String(repeating: " ", count: XRDetections.maxDetectionsJSONChars) + "]"
    XCTAssertTrue(XRDetections.parse(json: huge).isEmpty)
    let long = XRDetections.parse(
      json: #"[{"label":""# + String(repeating: "a", count: 300) + #"","box":[0,0,1,1]}]"#)
    XCTAssertEqual(long.first?.label.count, 256)
  }

  private final class FakeDetector: XRObjectDetector, @unchecked Sendable {
    var boxes: [XRDetections.Box] = [XRDetections.Box(box: [0.4, 0.4, 0.6, 0.6], label: "cat")]
    func detect(
      frame: XRCapturedFrame, completion: @escaping @Sendable ([XRDetections.Box]) -> Void
    ) {
      completion(boxes)
    }
  }

  func testVisionBoundingBoxConversionAndDetectionLoop() throws {
    let topLeft = try XCTUnwrap(
      XRObjectDetectors.visionBoundingBoxToTopLeft(
        x: 0.25, y: 0.2, width: 0.5, height: 0.3, label: "dog"))
    XCTAssertEqual(topLeft.label, "dog")
    XCTAssertEqual(topLeft.box[0], 0.5, accuracy: 1e-6)
    XCTAssertEqual(topLeft.box[1], 0.25, accuracy: 1e-6)
    XCTAssertEqual(topLeft.box[2], 0.8, accuracy: 1e-6)
    XCTAssertEqual(topLeft.box[3], 0.75, accuracy: 1e-6)
    XCTAssertNil(
      XRObjectDetectors.visionBoundingBoxToTopLeft(
        x: 0.5, y: 0.5, width: 0, height: 0.2, label: "x"))

    let detector = FakeDetector()
    XRObjectDetectors.register(detector)
    XCTAssertTrue(XRObjectDetectors.current() === detector)
    XRObjectDetectors.register(nil)
    XCTAssertNil(XRObjectDetectors.current())

    var world = matrix_identity_float4x4
    world.columns.3 = SIMD4<Float>(0, 0, 4, 1)
    let proj = XRFrameCapture.perspective(fovYDegrees: 90, aspect: 1)
    var results: [[WorldUnderstanding.Detection3D]] = []
    let loop = XRObjectDetectionLoop(
      captureFrame: { done in
        done(
          XRCapturedFrame(
            jpeg: Data([1]), width: 64, height: 64, cameraWorld: world, projection: proj,
            timestamp: 1))
      },
      detector: detector
    ) { results.append($0) }
    XCTAssertTrue(loop.tick())
    drainMain()
    XCTAssertEqual(results.count, 1)
    XCTAssertEqual(results.first?.first?.label, "cat")
    XCTAssertEqual(
      results.first?.first?.position.z ?? 0, 4 - WorldUnderstanding.fallbackDepthMeters,
      accuracy: 1e-4)

    loop.paused = true
    XCTAssertFalse(loop.tick())
    loop.stop()
  }

  // MARK: Scene root (turntable) parity with Android

  func testRootTransformRotatesWorldAndLazyFollowStaysPut() throws {
    let json = #"""
      {"nodes":[{"name":"Box","translation":[0,0,-2]},
                {"name":"Hud","extras":{"xr":{"follow":{"mode":"head","lazy":true,"distance":1.0}}}}],
       "scenes":[{"nodes":[0,1]}]}
      """#
    let s = try XCTUnwrap(XRLiveRuntimeSession(gltfJSONData: Data(json.utf8)))
    for _ in 0..<120 { s.step(dt: 1.0 / 60, headPose: XRPose()) }
    let before = s.worldMatrix(of: 1).columns.3
    // 90° about +Y: (0, 0, -2) -> (-2, 0, 0).
    s.rootTransform = simd_float4x4(simd_quatf(angle: .pi / 2, axis: SIMD3<Float>(0, 1, 0)))
    let box = s.worldMatrix(of: 0).columns.3
    XCTAssertEqual(box.x, -2, accuracy: 1e-5)
    XCTAssertEqual(box.z, 0, accuracy: 1e-5)
    for _ in 0..<120 { s.step(dt: 1.0 / 60, headPose: XRPose()) }
    let after = s.worldMatrix(of: 1).columns.3
    XCTAssertEqual(before.x, after.x, accuracy: 0.02)
    XCTAssertEqual(before.y, after.y, accuracy: 0.02)
    XCTAssertEqual(before.z, after.z, accuracy: 0.02)
  }

  // MARK: Frame capture

  func testFrameFitPerspectiveAndHistory() {
    XCTAssertEqual(XRFrameCapture.fit(width: 1920, height: 1080, maxEdge: 768).width, 768)
    XCTAssertEqual(XRFrameCapture.fit(width: 1920, height: 1080, maxEdge: 768).height, 432)
    XCTAssertEqual(XRFrameCapture.fit(width: 640, height: 480, maxEdge: 768).width, 640)
    XCTAssertEqual(XRFrameCapture.fit(width: 0, height: 5, maxEdge: 768).width, 0)
    // 90° vertical FOV, aspect 2: p0 = 0.5, p5 = 1 (the layout WorldUnderstanding reads).
    let p = XRFrameCapture.perspective(fovYDegrees: 90, aspect: 2)
    XCTAssertEqual(p.columns.0.x, 0.5, accuracy: 1e-6)
    XCTAssertEqual(p.columns.1.y, 1, accuracy: 1e-6)
    XCTAssertEqual(p.columns.2.w, -1)
    let h = XRFrameHistory()
    for i in 0..<6 {
      h.remember(
        XRCapturedFrame(
          jpeg: Data([UInt8(i)]), width: 1, height: 1, cameraWorld: matrix_identity_float4x4,
          projection: p, timestamp: TimeInterval(i)))
    }
    XCTAssertEqual(h.latest?.timestamp, 5)

    // P6a: supersampled photo dimension resolution & data URL parity
    let d2 = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 2, deviceMax: 8192)
    XCTAssertEqual(d2.width, 1920)
    XCTAssertEqual(d2.height, 1080)
    let d16 = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 16, deviceMax: 8192)
    XCTAssertEqual(d16.width, 4096)
    XCTAssertEqual(d16.height, 2304)
    let dCap = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 4, maxDimension: 2048, deviceMax: 8192)
    XCTAssertEqual(dCap.width, 2048)
    XCTAssertEqual(dCap.height, 1152)
    let dDev = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 4, maxDimension: 4096, deviceMax: 1024)
    XCTAssertEqual(dDev.width, 1024)
    XCTAssertEqual(dDev.height, 576)
    let dW = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 3, width: 1280)
    XCTAssertEqual(dW.width, 1280)
    XCTAssertEqual(dW.height, 720)
    let dH = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 3, height: 1080)
    XCTAssertEqual(dH.width, 1920)
    XCTAssertEqual(dH.height, 1080)
    let dHuge = XRFrameCapture.resolvePhotoDimensions(baseWidth: 8000, baseHeight: 4000, scale: 1e308)
    XCTAssertEqual(dHuge.width, 4096)
    XCTAssertEqual(dHuge.height, 2048)
    let dTiny = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: 1e-323)
    XCTAssertEqual(dTiny.width, 2)
    XCTAssertEqual(dTiny.height, 2)
    for bad in [0.0, -2.0, Double.nan, Double.infinity, -Double.infinity] {
      let db = XRFrameCapture.resolvePhotoDimensions(baseWidth: 960, baseHeight: 540, scale: bad)
      XCTAssertEqual(db.width, 960)
      XCTAssertEqual(db.height, 540)
    }
    let photo = XRCapturedPhoto(data: Data([0x68, 0x69]), mimeType: XRCapturePhotoFormat.png.mimeType, width: 1920, height: 1080)
    XCTAssertEqual(photo.dataURL, "data:image/png;base64,aGk=")
    XCTAssertEqual(XRFrameCapture.clampQuality(1.5), 1.0)
    XCTAssertEqual(XRFrameCapture.clampQuality(.nan), 0.92, accuracy: 1e-6)
  }

  // MARK: Gemini Live

  private final class FakeTransport: GeminiLiveTransport {
    var onMessage: (([String: Any]) -> Void)?
    var onClose: (() -> Void)?
    var sent: [[String: Any]] = []
    var closed = false
    func send(_ message: [String: Any]) { if !closed { sent.append(message) } }
    func close() { closed = true }
  }

  private final class FakeSink: PcmAudioSink {
    var rates: [Int] = []
    var flushes = 0
    func enqueue(_ pcm16le: Data, sampleRate: Int) { rates.append(sampleRate) }
    func flush() { flushes += 1 }
    func close() {}
  }

  private func drainMain() {
    let e = expectation(description: "main")
    DispatchQueue.main.async { e.fulfill() }
    wait(for: [e], timeout: 1)
  }

  func testReportObjectsToolMergesIntoSetupAndAnswersCalls() throws {
    let merged = try XCTUnwrap(
      XRGeminiLiveController.withDetectionTool([
        "model": "m", "tools": [["googleSearch": [String: Any]()]],
      ]))
    XCTAssertEqual((merged["tools"] as? [Any])?.count, 2)
    XCTAssertEqual((XRGeminiLiveController.withDetectionTool(merged)?["tools"] as? [Any])?.count, 2)
    XCTAssertNil(XRGeminiLiveController.withDetectionTool(nil))

    let t = FakeTransport()
    let c = XRGeminiLiveController()
    var reported: [[XRDetections.Box]] = []
    c.onObjectsReported = { reported.append($0) }
    c.connect(t, setup: ["model": "m"], streamFrames: false, detectObjects: true)
    let setup = try XCTUnwrap(t.sent.first?["setup"] as? [String: Any])
    XCTAssertEqual((setup["tools"] as? [Any])?.count, 1)
    t.sent.removeAll()
    let json = #"""
      {"toolCall":{"functionCalls":[
        {"id":"c1","name":"report_objects","args":{"objects":[{"label":"cup","box_2d":[400,400,600,600]}]}},
        {"id":"c2","name":"host_tool","args":{}},
        {"id":"c3","name":"report_objects","args":{"objects":[{"label":"x","box_2d":[1,"y",3,4]},7,{"box_2d":[1]}]}},
        {"id":"c4","name":"report_objects","args":null}]}}
      """#
    let message = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    c.handleServerMessage(message)
    drainMain()
    XCTAssertEqual(reported.count, 1)
    XCTAssertEqual(reported.first?.first?.label, "cup")
    XCTAssertEqual(t.sent.count, 1)
    let responses = try XCTUnwrap(
      (t.sent.first?["toolResponse"] as? [String: Any])?["functionResponses"] as? [[String: Any]])
    XCTAssertEqual(responses.compactMap { $0["id"] as? String }, ["c1", "c3", "c4"])
    XCTAssertEqual(
      responses.compactMap { ($0["response"] as? [String: Any])?["located"] as? Int }, [1, 0, 0])

    t.sent.removeAll()
    let many: [Any] = (0..<20).map {
      ["id": "\($0)", "name": "report_objects", "args": ["objects": [Any]()]] as [String: Any]
    }
    c.handleServerMessage(["toolCall": ["functionCalls": many] as [String: Any]])
    let capped = (t.sent.first?["toolResponse"] as? [String: Any])?["functionResponses"] as? [Any]
    XCTAssertEqual(capped?.count, XRGeminiLiveController.maxToolCalls)

    // Without detectObjects, tool calls are left to the host.
    let plain = FakeTransport()
    c.connect(plain, setup: ["model": "m"], streamFrames: false)
    c.handleServerMessage(message)
    XCTAssertEqual(plain.sent.count, 1)
    XCTAssertNil(plain.sent.last?["toolResponse"])
  }

  func testLiveURLPolicyAndEphemeralTokenURL() throws {
    XCTAssertTrue(GeminiLiveEndpoints.isAllowedLiveURL("wss://example.com/live"))
    XCTAssertTrue(GeminiLiveEndpoints.isAllowedLiveURL("ws://localhost:8080/x"))
    XCTAssertTrue(GeminiLiveEndpoints.isAllowedLiveURL("ws://127.0.0.1/x"))
    XCTAssertFalse(GeminiLiveEndpoints.isAllowedLiveURL("ws://example.com/live"))
    XCTAssertFalse(GeminiLiveEndpoints.isAllowedLiveURL("https://example.com"))
    XCTAssertFalse(GeminiLiveEndpoints.isAllowedLiveURL("javascript:alert(1)"))
    XCTAssertFalse(GeminiLiveEndpoints.isAllowedLiveURL(nil))
    let url = try XCTUnwrap(GeminiLiveEndpoints.ephemeralTokenURL(token: "auth_tokens/a+b c"))
    XCTAssertTrue(url.absoluteString.contains("BidiGenerateContentConstrained?access_token="))
    XCTAssertTrue(url.absoluteString.hasSuffix("auth_tokens/a%2Bb%20c"))
    XCTAssertNil(GeminiLiveEndpoints.ephemeralTokenURL(token: " "))
    XCTAssertNil(URLSessionLiveTransport(url: URL(string: "ws://example.com/x")!))
  }

  func testControllerTranscriptsAudioAndBargeIn() {
    let sink = FakeSink()
    let c = XRGeminiLiveController(audioSink: sink)
    var events: [TranscriptEvent] = []
    var interrupted = 0
    c.onTranscript = { events.append($0) }
    c.onInterrupted = { interrupted += 1 }
    let t = FakeTransport()
    c.connect(t, streamFrames: false)
    let pcm = Data([1, 0, 2, 0]).base64EncodedString()
    c.handleServerMessage(["serverContent": ["inputTranscription": ["text": "what is "]]])
    c.handleServerMessage(["serverContent": ["inputTranscription": ["text": "this"]]])
    c.handleServerMessage(["serverContent": ["outputTranscription": ["text": "A lamp"]]])
    c.handleServerMessage([
      "serverContent": [
        "modelTurn": [
          "parts": [
            ["text": "IGNORED"], ["inlineData": ["mimeType": "audio/pcm;rate=16000", "data": pcm]],
          ]
        ]
      ]
    ])
    c.handleServerMessage(["serverContent": ["turnComplete": true]])
    let flushesBefore = sink.flushes
    c.handleServerMessage(["serverContent": ["interrupted": true]])
    drainMain()
    XCTAssertEqual(events[1], TranscriptEvent(speaker: .user, text: "what is this", isFinal: false))
    XCTAssertTrue(
      events.contains(TranscriptEvent(speaker: .user, text: "what is this", isFinal: true)))
    XCTAssertTrue(events.contains(TranscriptEvent(speaker: .model, text: "A lamp", isFinal: true)))
    XCTAssertFalse(events.contains { $0.text.contains("IGNORED") })
    XCTAssertEqual(sink.rates, [16000])
    XCTAssertEqual(sink.flushes, flushesBefore + 1)
    XCTAssertEqual(interrupted, 1)
    XCTAssertEqual(XRGeminiLiveController.pcmRate(fromMime: "audio/pcm"), 24000)
    XCTAssertEqual(XRGeminiLiveController.pcmRate(fromMime: "audio/pcm;rate=96000"), 48000)
  }

  func testOutgoingMessagesMatchLiveAPIShapes() throws {
    let t = FakeTransport()
    let c = XRGeminiLiveController(frameProvider: { $0(Data([0xFF, 0xD8])) })
    c.connect(t, setup: ["model": "models/x"], streamFrames: false)
    c.sendText(String(repeating: "x", count: 5000))
    c.sendAudioChunk(Data([0, 0]), sampleRate: 1)
    XCTAssertTrue(c.sendFrame())
    XCTAssertEqual((t.sent[0]["setup"] as? [String: Any])?["model"] as? String, "models/x")
    let turns = try XCTUnwrap(
      (t.sent[1]["clientContent"] as? [String: Any])?["turns"] as? [[String: Any]])
    let text = try XCTUnwrap((turns[0]["parts"] as? [[String: Any]])?[0]["text"] as? String)
    XCTAssertEqual(text.count, 4000)
    func mime(_ m: [String: Any]) -> String? {
      ((m["realtimeInput"] as? [String: Any])?["mediaChunks"] as? [[String: Any]])?[0]["mimeType"]
        as? String
    }
    XCTAssertEqual(mime(t.sent[2]), "audio/pcm;rate=8000")
    XCTAssertEqual(mime(t.sent[3]), "image/jpeg")
    c.disconnect()
    XCTAssertTrue(t.closed)
    c.sendText("dropped")
    XCTAssertEqual(t.sent.count, 4)
  }

  func testHoldToAskPromptMatchesWeb() {
    let opts = XRLiveHoldToAsk(prompt: "What is this?")
    XCTAssertEqual(
      XRGeminiLiveController.buildHoldToAskPrompt(meshName: "Lamp", options: opts),
      "The user is pointing at the 3D object \"Lamp\". What is this?")
    XCTAssertEqual(
      XRGeminiLiveController.buildHoldToAskPrompt(
        meshName: "", options: opts, transcript: "  how old is it "),
      "The user is pointing at the 3D object \"object\". how old is it")
    XCTAssertEqual(
      XRGeminiLiveController.buildHoldToAskPrompt(
        meshName: String(repeating: "m", count: 300), options: opts,
        transcript: String(repeating: "y", count: 5000)
      ).count, 4000)
  }

  // MARK: PR 3 — Annotations, surface pinning, material picking & animation blending

  func testAnimationBlendAppendDetachFadeAndModelReset() {
    var blend = XRAnimationBlendController()
    blend.setAvailableClips([
      .init(name: "Idle", duration: 2.0),
      .init(name: "Punch", duration: 1.0),
      .init(name: "Wave", duration: 1.5),
    ])
    blend.setPrimaryAnimation("Idle")
    XCTAssertTrue(blend.isPaused)
    XCTAssertTrue(blend.appendedAnimations.isEmpty)

    // Unknown or primary clip cannot be appended.
    XCTAssertFalse(blend.appendAnimation("DoesNotExist"))
    XCTAssertFalse(blend.appendAnimation("Idle"))

    // Appending unpauses and registers once (no duplicate entries).
    XCTAssertTrue(
      blend.appendAnimation(
        "Punch",
        options: XRAppendAnimationOptions(repetitions: 1, weight: 0.75, fadeDuration: 0.5)
      ))
    XCTAssertFalse(blend.isPaused)
    XCTAssertEqual(blend.appendedAnimations, ["Punch"])
    XCTAssertTrue(blend.appendAnimation("Wave", options: XRAppendAnimationOptions(pingpong: true)))
    XCTAssertEqual(blend.appendedAnimations, ["Punch", "Wave"])

    // Fade-in progresses over fadeDuration.
    _ = blend.step(dt: 0.25)
    let punchLayer = blend.layers.first { $0.name == "Punch" }!
    XCTAssertEqual(punchLayer.effectiveWeight, 0.375, accuracy: 1e-6)

    // Finite repetition completes, drops out of appendedAnimations, and stays clamped at final frame.
    let finished = blend.step(dt: 0.8)
    XCTAssertEqual(finished, ["Punch"])
    XCTAssertEqual(blend.appendedAnimations, ["Wave"])
    let clampedPunch = blend.layers.first { $0.name == "Punch" }!
    XCTAssertTrue(clampedPunch.clamped)
    XCTAssertEqual(XRAnimationBlendController.sampleTime(for: clampedPunch), 1.0, accuracy: 1e-6)
    XCTAssertTrue(blend.detachAnimation("Punch", options: XRDetachAnimationOptions(fadeDuration: 0)))

    // Unclamped finite repetition removes itself from layers upon finishing.
    XCTAssertTrue(
      blend.appendAnimation(
        "Punch",
        options: XRAppendAnimationOptions(repetitions: 1, clampWhenFinished: false)
      ))
    XCTAssertEqual(blend.step(dt: 1.1), ["Punch"])
    XCTAssertNil(blend.layers.first { $0.name == "Punch" })

    // Re-appending a running layer with finite repetitions plays from current completedLoops.
    let waveBefore = blend.layers.first { $0.name == "Wave" }!
    XCTAssertEqual(waveBefore.completedLoops, 1)
    XCTAssertTrue(
      blend.appendAnimation(
        "Wave",
        options: XRAppendAnimationOptions(repetitions: 1, pingpong: true, timeScale: 2.0, warpDuration: 0.5, relativeWarp: true)
      ))
    _ = blend.step(dt: 0.25)
    let waveWarping = blend.layers.first { $0.name == "Wave" }!
    XCTAssertEqual(waveWarping.timeScale, 1.5, accuracy: 1e-6)
    XCTAssertEqual(blend.appendedAnimations, ["Wave"])

    // Detach with fade removes from appendedAnimations immediately and fades out.
    XCTAssertTrue(blend.detachAnimation("Wave", options: XRDetachAnimationOptions(fadeDuration: 0.4)))
    XCTAssertTrue(blend.appendedAnimations.isEmpty)
    XCTAssertEqual(blend.layers.count, 1)
    _ = blend.step(dt: 0.5)
    XCTAssertTrue(blend.layers.isEmpty)

    // Loading a new model clears appendedAnimations.
    XCTAssertTrue(blend.appendAnimation("Punch"))
    blend.setAvailableClips([])
    XCTAssertTrue(blend.appendedAnimations.isEmpty)
  }

  func testHotspotSurfaceQueryAndMaterialPicker() throws {
    // Parse 8-number and 9-number upstream surface strings; reject invalid ones.
    let s8 = try XCTUnwrap(XRHotspotSurface.parse("0 0 1 2 3 0.25 0.5 0.25"))
    XCTAssertEqual(s8.modelIndex, 0)
    XCTAssertEqual(s8.tri, SIMD3<Int>(1, 2, 3))
    XCTAssertEqual(s8.serialize(), "0 0 1 2 3 0.250 0.500 0.250")
    let s9 = try XCTUnwrap(XRHotspotSurface.parse("1 2 0 4 5 6 0.1 0.2 0.7"))
    XCTAssertEqual(s9.modelIndex, 1)
    XCTAssertEqual(s9.meshIndex, 2)
    XCTAssertNil(XRHotspotSurface.parse("0 0 1 2"))
    XCTAssertNil(XRHotspotSurface.parse("-1 0 1 2 3 0.3 0.3 0.4"))

    // Round-trip barycentric surfaceFromPoint -> evaluate on animated/deformed vertices.
    let p0 = SIMD3<Double>(0, 0, 0)
    let p1 = SIMD3<Double>(2, 0, 0)
    let p2 = SIMD3<Double>(0, 2, 0)
    let hitSurf = try XCTUnwrap(
      XRHotspotSurface.fromHit(
        meshIndex: 0, primitiveIndex: 0, v0: 0, v1: 1, v2: 2,
        p0: p0, p1: p1, p2: p2, localHitPoint: SIMD3<Double>(0.5, 0.5, 0)
      ))
    let restEval = hitSurf.evaluate(p0: p0, p1: p1, p2: p2)
    XCTAssertEqual(restEval.position.x, 0.5, accuracy: 1e-6)
    XCTAssertEqual(restEval.position.y, 0.5, accuracy: 1e-6)
    XCTAssertEqual(restEval.normal.z, 1.0, accuracy: 1e-6)
    // Shift vertices by +1 on Z (simulating skinning/morph animation).
    let animEval = hitSurf.evaluate(
      p0: p0 + SIMD3<Double>(0, 0, 1),
      p1: p1 + SIMD3<Double>(0, 0, 1),
      p2: p2 + SIMD3<Double>(0, 0, 1)
    )
    XCTAssertEqual(animEval.position.z, 1.0, accuracy: 1e-6)

    // Hotspot registry: queryHotspot, updateHotspot, facingCamera.
    var reg = XRHotspotRegistry()
    XCTAssertNil(reg.queryHotspot("missing", cameraPosition: SIMD3<Double>(0, 0, 3), project: { _ in nil }))
    reg.register(XRHotspotRecord(name: "hotspot-1", position: SIMD3<Double>(0, 0, 0.5), normal: SIMD3<Double>(0, 0, 1)))
    let front = try XCTUnwrap(
      reg.queryHotspot(
        "hotspot-1",
        cameraPosition: SIMD3<Double>(0, 0, 3),
        project: { _ in SIMD3<Double>(150, 75, 0.5) }
      ))
    XCTAssertTrue(front.facingCamera)
    XCTAssertEqual(front.positionString, "0.0m 0.0m 0.5m")
    reg.updateHotspot(name: "hotspot-1", surface: hitSurf)
    let pinned = try XCTUnwrap(
      reg.queryHotspot(
        "hotspot-1",
        cameraPosition: SIMD3<Double>(0, 0, -3),
        project: { _ in SIMD3<Double>(150, 75, 0.5) },
        evaluateSurface: { $0.evaluate(p0: p0, p1: p1, p2: p2) }
      ))
    XCTAssertFalse(pinned.facingCamera)

    // Material picking & animation blending via XRLiveRuntimeSession.
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [["name": "Box", "mesh": 0]],
      "meshes": [["primitives": [["material": 1]]]],
      "materials": [
        ["pbrMetallicRoughness": ["baseColorFactor": [1.0, 0.0, 0.0, 1.0]]],
        ["pbrMetallicRoughness": ["baseColorFactor": [0.0, 1.0, 0.0, 1.0]]],
      ],
      "animations": [["name": "Idle"], ["name": "Wave"]],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    let picked = try XCTUnwrap(session.material(forNode: 0, primitiveIndex: 0))
    XCTAssertEqual(picked.materialIndex, 1)
    XCTAssertEqual(picked.material.baseColorFactor.y, 1.0, accuracy: 1e-6)
    XCTAssertNil(session.material(forNode: 99))
    XCTAssertFalse(session.appendAnimation("Idle"))
    XCTAssertTrue(session.appendAnimation("Wave", options: XRAppendAnimationOptions(weight: 0.5)))
    XCTAssertEqual(session.appendedAnimations, ["Wave"])
    session.step(dt: 0.1)
    XCTAssertTrue(session.detachAnimation("Wave", options: XRDetachAnimationOptions(fadeDuration: 0)))
    XCTAssertTrue(session.appendedAnimations.isEmpty)
  }

  // MARK: PR 4a — Scene-graph textures, samplers & variant authoring

  func testSceneGraphSamplersTexturesAndVariantAuthoring() throws {
    // Sampler validation and KHR_texture_transform state.
    var sampler = XRSamplerState()
    XCTAssertEqual(sampler.minFilter, 9987)
    XCTAssertEqual(sampler.magFilter, 9729)
    XCTAssertEqual(sampler.wrapS, 10497)
    XCTAssertEqual(sampler.wrapT, 10497)
    XCTAssertFalse(sampler.hasTextureTransform)

    XCTAssertTrue(sampler.setMinFilter(9728))
    XCTAssertFalse(sampler.setMinFilter(12345))
    XCTAssertEqual(sampler.minFilter, 9728)
    XCTAssertTrue(sampler.setMagFilter(9728))
    XCTAssertFalse(sampler.setMagFilter(9987))
    XCTAssertTrue(sampler.setWrapS(33071))
    XCTAssertTrue(sampler.setWrapT(33648))
    XCTAssertFalse(sampler.setWrapS(999))
    sampler.setRotation(0.25)
    sampler.setScale(u: 2.0, v: 3.0)
    sampler.setOffset(u: 0.1, v: 0.2)
    XCTAssertTrue(sampler.hasTextureTransform)
    sampler.setRotation(nil)
    sampler.resetScale()
    sampler.resetOffset()
    XCTAssertFalse(sampler.hasTextureTransform)

    // glTF parsing + runtime texture/sampler mutation + variant authoring lifecycle.
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "extensions": [
        "KHR_materials_variants": [
          "variants": [["name": "Purple"], ["name": "Gold"]]
        ]
      ],
      "images": [
        ["name": "albedo", "uri": "albedo.png", "mimeType": "image/png"],
        ["name": "embedded", "bufferView": 0, "mimeType": "image/png"],
      ],
      "samplers": [
        ["name": "s0", "minFilter": 9729, "magFilter": 9728, "wrapS": 33071, "wrapT": 33648]
      ],
      "textures": [
        ["name": "tex0", "source": 0, "sampler": 0],
        ["name": "tex1", "source": 1],
      ],
      "materials": [
        [
          "name": "MatA",
          "pbrMetallicRoughness": [
            "baseColorFactor": [1.0, 0.0, 0.0, 1.0],
            "baseColorTexture": [
              "index": 0,
              "extensions": [
                "KHR_texture_transform": [
                  "rotation": 0.1,
                  "offset": [0.2, 0.3],
                  "scale": [0.4, 0.5],
                ]
              ],
            ],
          ],
          "normalTexture": ["index": 1],
        ],
        [
          "name": "MatB",
          "pbrMetallicRoughness": ["baseColorFactor": [0.0, 0.0, 1.0, 1.0]],
        ],
      ],
      "meshes": [
        [
          "primitives": [
            [
              "material": 0,
              "extensions": [
                "KHR_materials_variants": [
                  "mappings": [
                    ["material": 0, "variants": [0]],
                    ["material": 1, "variants": [1]],
                  ]
                ]
              ],
            ]
          ]
        ]
      ],
      "nodes": [["name": "Box", "mesh": 0]],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    let slots0 = try XCTUnwrap(session.materialTextureSlots(for: 0))
    let baseTex = try XCTUnwrap(slots0.texture(for: .baseColor))
    XCTAssertEqual(baseTex.source.type, "external")
    XCTAssertEqual(baseTex.source.uri, "albedo.png")
    XCTAssertEqual(baseTex.sampler.minFilter, 9729)
    XCTAssertEqual(baseTex.sampler.magFilter, 9728)
    XCTAssertEqual(baseTex.sampler.wrapS, 33071)
    XCTAssertEqual(baseTex.sampler.wrapT, 33648)
    XCTAssertEqual(baseTex.sampler.rotation, 0.1, accuracy: 1e-6)
    XCTAssertEqual(baseTex.sampler.offsetU, 0.2, accuracy: 1e-6)
    XCTAssertEqual(baseTex.sampler.scaleV, 0.5, accuracy: 1e-6)
    let normTex = try XCTUnwrap(slots0.texture(for: .normal))
    XCTAssertEqual(normTex.source.type, "embedded")
    XCTAssertEqual(normTex.source.bufferView, 0)

    session.updateMaterialSampler(materialIndex: 0, slot: .baseColor) { s in
      s.setRotation(0.5)
    }
    XCTAssertEqual(
      session.materialTextureSlots(for: 0)?.texture(for: .baseColor)?.sampler.rotation ?? 0,
      0.5,
      accuracy: 1e-6
    )
    session.setMaterialTexture(nil, materialIndex: 0, slot: .normal)
    XCTAssertNil(session.materialTextureSlots(for: 0)?.texture(for: .normal))

    // Variant authoring lifecycle.
    XCTAssertEqual(session.availableVariants, ["Purple", "Gold"])
    XCTAssertTrue(session.hasVariant("Purple"))
    XCTAssertTrue(session.materialHasVariant(materialIndex: 0, variantName: "Purple"))
    XCTAssertTrue(session.materialIsActive(0))
    XCTAssertFalse(session.materialIsActive(1))

    // Collision returns nil.
    XCTAssertNil(
      session.createMaterialInstanceForVariant(
        originalMaterialIndex: 0,
        newMaterialName: "Dup",
        variantName: "Purple"
      ))

    // Create variant + clone material + activate.
    let clonedIdx = try XCTUnwrap(
      session.createMaterialInstanceForVariant(
        originalMaterialIndex: 0,
        newMaterialName: "Emerald",
        variantName: "Green",
        activateVariant: true
      ))
    XCTAssertEqual(clonedIdx, 2)
    XCTAssertEqual(session.materialName(clonedIdx), "Emerald")
    XCTAssertEqual(session.activeVariantName, "Green")
    XCTAssertTrue(session.materialIsActive(clonedIdx))
    XCTAssertFalse(session.materialIsActive(0))
    XCTAssertTrue(session.materialHasVariant(materialIndex: clonedIdx, variantName: "Green"))

    // createVariant + duplicate no-op + setMaterialToVariant.
    session.createVariant("Custom")
    session.createVariant("Custom")
    XCTAssertEqual(session.availableVariants, ["Purple", "Gold", "Green", "Custom"])
    session.setMaterialToVariant(materialIndex: 1, targetVariantName: "Custom")
    XCTAssertTrue(session.materialHasVariant(materialIndex: 1, variantName: "Custom"))

    final class VariantRecorder: XRLiveRuntimeSessionDelegate {
      var events: [String?] = []
      func variantChanged(_ variantName: String?) { events.append(variantName) }
    }
    let variantRecorder = VariantRecorder()
    session.delegate = variantRecorder

    // Rename active variant & delete variant.
    session.updateVariantName(from: "Green", to: "EmeraldVar")
    XCTAssertEqual(session.activeVariantName, "EmeraldVar")
    XCTAssertTrue(session.hasVariant("EmeraldVar"))
    XCTAssertFalse(session.hasVariant("Green"))
    XCTAssertEqual(variantRecorder.events, ["EmeraldVar"])

    session.deleteVariant("Gold")
    XCTAssertFalse(session.hasVariant("Gold"))
    XCTAssertFalse(session.materialHasVariant(materialIndex: 1, variantName: "Gold"))
    XCTAssertEqual(session.availableVariants, ["Purple", "EmeraldVar", "Custom"])

    // Deleting the active variant notifies delegate with nil.
    session.deleteVariant("EmeraldVar")
    XCTAssertNil(session.activeVariantName)
    XCTAssertEqual(variantRecorder.events, ["EmeraldVar", nil])

    XCTAssertTrue(session.selectVariant("Custom"))
    XCTAssertEqual(session.meshPrimitiveMaterial(meshIndex: 0, primitiveIndex: 0), 1)
  }

  func testSceneGraphMaterialExtensionsParsingAndMutation() throws {
    let textures: [[String: Any]] = (0..<12).map { i in ["name": "extTex\(i)", "source": 0] }
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["name": "img0", "uri": "ext.png"]],
      "textures": textures,
      "materials": [
        [
          "name": "PBRNext",
          "emissiveFactor": [0.2, 0.4, 0.6],
          "extensions": [
            "KHR_materials_emissive_strength": ["emissiveStrength": 3.5],
            "KHR_materials_clearcoat": [
              "clearcoatFactor": 0.8,
              "clearcoatRoughnessFactor": 0.15,
              "clearcoatTexture": ["index": 0],
              "clearcoatRoughnessTexture": ["index": 1],
              "clearcoatNormalTexture": ["index": 2, "scale": 0.6],
            ],
            "KHR_materials_ior": ["ior": 1.7],
            "KHR_materials_sheen": [
              "sheenColorFactor": [0.9, 0.3, 0.2],
              "sheenRoughnessFactor": 0.45,
              "sheenColorTexture": ["index": 3],
              "sheenRoughnessTexture": ["index": 4],
            ],
            "KHR_materials_transmission": [
              "transmissionFactor": 0.85,
              "transmissionTexture": ["index": 5],
            ],
            "KHR_materials_volume": [
              "thicknessFactor": 1.2,
              "attenuationDistance": 4.5,
              "attenuationColor": [0.1, 0.8, 0.4],
              "thicknessTexture": ["index": 6],
            ],
            "KHR_materials_specular": [
              "specularFactor": 0.75,
              "specularColorFactor": [0.6, 0.7, 0.8],
              "specularTexture": ["index": 7],
              "specularColorTexture": ["index": 8],
            ],
            "KHR_materials_iridescence": [
              "iridescenceFactor": 0.9,
              "iridescenceIor": 1.4,
              "iridescenceThicknessMinimum": 120.0,
              "iridescenceThicknessMaximum": 520.0,
              "iridescenceTexture": ["index": 9],
              "iridescenceThicknessTexture": ["index": 10],
            ],
            "KHR_materials_anisotropy": [
              "anisotropyStrength": 0.65,
              "anisotropyRotation": 0.785,
              "anisotropyTexture": ["index": 11],
            ],
          ],
        ]
      ],
      "meshes": [["primitives": [["material": 0]]]],
      "nodes": [["name": "Sphere", "mesh": 0]],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    let em = try XCTUnwrap(session.materialEmissiveFactor(0))
    // Effective emission: emissiveFactor x KHR_materials_emissive_strength (3.5).
    XCTAssertEqual(em.x, 0.7, accuracy: 1e-5)
    XCTAssertEqual(em.y, 1.4, accuracy: 1e-5)
    XCTAssertEqual(em.z, 2.1, accuracy: 1e-5)

    let ext = try XCTUnwrap(session.materialExtensions(for: 0))
    XCTAssertEqual(ext.emissiveStrength, 3.5, accuracy: 1e-5)
    XCTAssertEqual(ext.clearcoatFactor, 0.8, accuracy: 1e-5)
    XCTAssertEqual(ext.clearcoatRoughnessFactor, 0.15, accuracy: 1e-5)
    XCTAssertEqual(ext.clearcoatNormalScale, 0.6, accuracy: 1e-5)
    XCTAssertEqual(ext.ior, 1.7, accuracy: 1e-5)
    XCTAssertEqual(ext.sheenColorFactor.x, 0.9, accuracy: 1e-5)
    XCTAssertEqual(ext.sheenRoughnessFactor, 0.45, accuracy: 1e-5)
    XCTAssertEqual(ext.transmissionFactor, 0.85, accuracy: 1e-5)
    XCTAssertEqual(ext.thicknessFactor, 1.2, accuracy: 1e-5)
    XCTAssertEqual(ext.attenuationDistance, 4.5, accuracy: 1e-5)
    XCTAssertEqual(ext.attenuationColor.y, 0.8, accuracy: 1e-5)
    XCTAssertEqual(ext.specularFactor, 0.75, accuracy: 1e-5)
    XCTAssertEqual(ext.specularColorFactor.z, 0.8, accuracy: 1e-5)
    XCTAssertEqual(ext.iridescenceFactor, 0.9, accuracy: 1e-5)
    XCTAssertEqual(ext.iridescenceIor, 1.4, accuracy: 1e-5)
    XCTAssertEqual(ext.iridescenceThicknessMinimum, 120.0, accuracy: 1e-5)
    XCTAssertEqual(ext.iridescenceThicknessMaximum, 520.0, accuracy: 1e-5)
    XCTAssertEqual(ext.anisotropyStrength, 0.65, accuracy: 1e-5)
    XCTAssertEqual(ext.anisotropyRotation, 0.785, accuracy: 1e-5)

    // All 12 extension texture slots parsed.
    let slots = try XCTUnwrap(session.materialTextureSlots(for: 0))
    let expectedSlots: [XRTextureSlot] = [
      .clearcoat, .clearcoatRoughness, .clearcoatNormal,
      .sheenColor, .sheenRoughness, .transmission, .thickness,
      .specular, .specularColor, .iridescence, .iridescenceThickness, .anisotropy,
    ]
    for (idx, slot) in expectedSlots.enumerated() {
      XCTAssertEqual(slots.texture(for: slot)?.name, "extTex\(idx)")
    }

    // Live mutations + delegate delivery + NaN/invalid guards.
    final class MaterialRecorder: XRLiveRuntimeSessionDelegate {
      var last: XRMaterialState?
      var count = 0
      func materialChanged(_ materialIndex: Int, material: XRMaterialState) {
        last = material
        count += 1
      }
    }
    let rec = MaterialRecorder()
    session.delegate = rec

    session.setMaterialEmissiveFactor(SIMD3<Float>(1.0, 0.5, 0.0), materialIndex: 0)
    session.setMaterialEmissiveStrength(5.0, materialIndex: 0)
    session.setMaterialClearcoatFactor(0.4, materialIndex: 0)
    session.setMaterialClearcoatRoughnessFactor(0.25, materialIndex: 0)
    session.setMaterialClearcoatNormalScale(1.5, materialIndex: 0)
    session.setMaterialIor(2.1, materialIndex: 0)
    session.setMaterialSheenColorFactor(SIMD3<Float>(0.2, 0.8, 0.9), materialIndex: 0)
    session.setMaterialSheenRoughnessFactor(0.3, materialIndex: 0)
    session.setMaterialTransmissionFactor(0.5, materialIndex: 0)
    session.setMaterialThicknessFactor(2.0, materialIndex: 0)
    session.setMaterialAttenuationDistance(.infinity, materialIndex: 0)
    session.setMaterialAttenuationColor(SIMD3<Float>(0.5, 0.6, 0.7), materialIndex: 0)
    session.setMaterialSpecularFactor(0.9, materialIndex: 0)
    session.setMaterialSpecularColorFactor(SIMD3<Float>(0.3, 0.4, 0.5), materialIndex: 0)
    session.setMaterialIridescenceFactor(0.7, materialIndex: 0)
    session.setMaterialIridescenceIor(1.6, materialIndex: 0)
    session.setMaterialIridescenceThicknessMinimum(200.0, materialIndex: 0)
    session.setMaterialIridescenceThicknessMaximum(600.0, materialIndex: 0)
    session.setMaterialAnisotropyStrength(0.8, materialIndex: 0)
    session.setMaterialAnisotropyRotation(-0.5, materialIndex: 0)

    // Invalid NaN / negative inputs ignored without firing delegate.
    let countBeforeInvalid = rec.count
    session.setMaterialEmissiveStrength(.nan, materialIndex: 0)
    session.setMaterialIor(-1.0, materialIndex: 0)
    session.setMaterialAttenuationDistance(-2.0, materialIndex: 0)
    XCTAssertEqual(rec.count, countBeforeInvalid)

    let updated = try XCTUnwrap(rec.last)
    // Raw factor 1.0 x host-set strength 5.0.
    XCTAssertEqual(updated.emissiveFactor.x, 5.0, accuracy: 1e-5)
    XCTAssertEqual(updated.emissiveFactor.y, 2.5, accuracy: 1e-5)
    XCTAssertEqual(updated.clearcoatFactor, 0.4, accuracy: 1e-5)
    XCTAssertEqual(updated.extensions.emissiveStrength, 5.0, accuracy: 1e-5)
    XCTAssertEqual(updated.extensions.clearcoatNormalScale, 1.5, accuracy: 1e-5)
    XCTAssertEqual(updated.extensions.ior, 2.1, accuracy: 1e-5)
    XCTAssertTrue(updated.extensions.attenuationDistance.isInfinite)
    XCTAssertEqual(updated.extensions.iridescenceThicknessMaximum, 600.0, accuracy: 1e-5)
    XCTAssertEqual(updated.extensions.anisotropyRotation, -0.5, accuracy: 1e-5)

    // Cloned variant inherits extensions.
    let clonedIdx = try XCTUnwrap(
      session.createMaterialInstanceForVariant(
        originalMaterialIndex: 0,
        newMaterialName: "PBRNextClone",
        variantName: "Alt"
      ))
    XCTAssertEqual(session.materialExtensions(for: clonedIdx), updated.extensions)
    session.setMaterialEmissiveFactor(SIMD3<Float>(0.2, 0.3, 0.4), materialIndex: clonedIdx)
    // Raw factor 0.2 x the clone's inherited strength 5.0.
    XCTAssertEqual(session.materialEmissiveFactor(clonedIdx)?.x ?? -1, 1.0, accuracy: 1e-5)
  }

  // MARK: PR 5 — Extra models, AR extras & hotspot data-model-index

  func testExtraModelsARExtrasAndHotspotModelIndex() throws {
    let gltf: [String: Any] = ["asset": ["version": "2.0"], "nodes": [["name": "Root"]]]
    let session = XRLiveRuntimeSession(gltf: gltf)

    var changedIndices: [Int] = []
    session.onExtraModelChanged = { idx, _ in changedIndices.append(idx) }

    let idx1 = session.addExtraModel(
      XRExtraModelSpec(
        id: "horse",
        src: "Horse.glb",
        offset: SIMD3<Double>(5, 0, 0),
        orientation: SIMD3<Double>(0, 0, Double.pi / 2),
        scale: SIMD3<Double>(1, 1, 1),
        animationName: "horse_A_",
        animationDuration: 1.2
      ))
    XCTAssertEqual(idx1, 1)
    XCTAssertEqual(session.extraModels.count, 1)
    XCTAssertTrue(session.boundsAndShadowDirty)
    XCTAssertEqual(session.combinedAnimationDuration, 1.2, accuracy: 1e-6)

    // Background extra model is excluded from combined bounds.
    let idx2 = session.addExtraModel(
      XRExtraModelSpec(
        id: "bg",
        src: "Backdrop.glb",
        offset: SIMD3<Double>(100, 0, 0),
        background: true
      ))
    XCTAssertEqual(idx2, 2)
    let bounds1 = session.combinedBounds(
      primaryMin: SIMD3<Double>(-0.5, -0.5, -0.5),
      primaryMax: SIMD3<Double>(0.5, 0.5, 0.5)
    )
    XCTAssertFalse(session.boundsAndShadowDirty)
    XCTAssertEqual(bounds1.max.x, 5.5, accuracy: 1e-5)

    // Dynamic transform update marks bounds dirty until flushed.
    XCTAssertTrue(session.updateExtraModel(id: "horse", offset: SIMD3<Double>(10, 0, 0)))
    XCTAssertTrue(session.boundsAndShadowDirty)
    let bounds2 = session.combinedBounds(
      primaryMin: SIMD3<Double>(-0.5, -0.5, -0.5),
      primaryMax: SIMD3<Double>(0.5, 0.5, 0.5)
    )
    XCTAssertFalse(session.boundsAndShadowDirty)
    XCTAssertEqual(bounds2.max.x, 10.5, accuracy: 1e-5)

    // data-model-index overrides legacy 8-number data-surface modelIndex 0 and transforms static hotspots.
    let legacySurface = try XCTUnwrap(XRHotspotSurface.parse("0 0 0 1 2 0.3 0.3 0.4"))
    XCTAssertEqual(legacySurface.modelIndex, 0)
    session.hotspots.register(
      XRHotspotRecord(name: "hotspot-extra", surface: legacySurface, modelIndex: 1)
    )
    XCTAssertEqual(session.hotspots.resolvedModelIndex(for: "hotspot-extra"), 1)
    var evaluatedModelIndex = -1
    _ = session.hotspots.queryHotspot(
      "hotspot-extra",
      cameraPosition: SIMD3<Double>(10, 0, 5),
      project: { _ in SIMD3<Double>(100, 100, 0.5) },
      evaluateSurface: { surf in
        evaluatedModelIndex = surf.modelIndex
        return (SIMD3<Double>(10, 0, 0), SIMD3<Double>(0, 0, 1))
      }
    )
    XCTAssertEqual(evaluatedModelIndex, 1)

    session.hotspots.register(
      XRHotspotRecord(
        name: "hotspot-static",
        position: SIMD3<Double>(0, 0, 1),
        normal: SIMD3<Double>(0, 0, 1),
        modelIndex: 1
      )
    )
    let staticData = try XCTUnwrap(
      session.hotspots.queryHotspot(
        "hotspot-static",
        cameraPosition: SIMD3<Double>(15, 0, 0),
        project: { _ in SIMD3<Double>(200, 100, 0.5) },
        transformForModel: { mi, p, n in session.transformHotspot(p, normal: n, modelIndex: mi) }
      ))
    // 90 deg yaw rotates (0,0,1) -> (1,0,0), plus offset (10,0,0) => (11,0,0)
    XCTAssertEqual(staticData.position.x, 11.0, accuracy: 1e-5)
    XCTAssertTrue(staticData.facingCamera)

    // Remove extra model.
    XCTAssertTrue(session.removeExtraModel(id: "horse"))
    XCTAssertEqual(session.extraModels.count, 1)
    XCTAssertFalse(changedIndices.isEmpty)

    // AR extras: arUsdzMaxTextureSize, xrEnvironment, arTrackingStatus transitions.
    session.setARUsdzMaxTextureSize(1024)
    XCTAssertEqual(session.arUsdzMaxTextureSize, 1024)
    XCTAssertEqual(session.arUsdzMaxTextureSizeString, "1024")
    session.setARUsdzMaxTextureSize(4)
    XCTAssertEqual(session.arUsdzMaxTextureSize, 16)
    session.setARUsdzMaxTextureSize(0)
    XCTAssertEqual(session.arUsdzMaxTextureSize, 16)
    session.setARUsdzMaxTextureSize(-10)
    XCTAssertEqual(session.arUsdzMaxTextureSize, 16)
    session.setARUsdzMaxTextureSize(string: "512.9")
    XCTAssertEqual(session.arUsdzMaxTextureSize, 512)
    session.setARUsdzMaxTextureSize(string: "1024px")
    XCTAssertNil(session.arUsdzMaxTextureSize)
    XCTAssertEqual(session.arUsdzMaxTextureSizeString, "auto")
    session.setARUsdzMaxTextureSize(string: "auto")
    XCTAssertNil(session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize(nil)
    XCTAssertNil(session.arUsdzMaxTextureSize)

    session.setStudioEnvironmentMode(" LEGACY ")
    XCTAssertEqual(session.studioEnvironmentMode, "legacy")
    session.setStudioEnvironmentMode("neutral")
    XCTAssertEqual(session.studioEnvironmentMode, "neutral")
    XCTAssertNil(session.defaultStudioDielectricEnv)

    let uhdr = try XCTUnwrap(
      DaylightController.parseUltraHDRGainMapXmp(
        "<rdf:Description hdrgm:Version=\"1.0\" hdrgm:GainMapMax=\"2.0\" hdrgm:Gamma=\"1\" hdrgm:OffsetSDR=\"0\" hdrgm:OffsetHDR=\"0\" hdrgm:BaseRenditionIsHDR=\"False\">true</rdf:Description>"
      ))
    XCTAssertEqual(uhdr.gainMapMax.x, 2.0, accuracy: 1e-6)
    XCTAssertFalse(uhdr.baseRenditionIsHDR)
    let uhdrRgb = try XCTUnwrap(
      DaylightController.parseUltraHDRGainMapXmp(
        "<rdf:Description><hdrgm:GainMapMax><rdf:Seq><rdf:li>1</rdf:li><rdf:li>2</rdf:li><rdf:li>3</rdf:li></rdf:Seq></hdrgm:GainMapMax></rdf:Description>"
      ))
    XCTAssertEqual(uhdrRgb.gainMapMax, SIMD3<Double>(1.0, 2.0, 3.0))
    XCTAssertEqual(
      DaylightController.reconstructUltraHDRChannel(
        sdrSrgb: 1.0, gainSample: 1.0, gainMapMin: 0.0, gainMapMax: 2.0, gamma: 1.0,
        offsetSDR: 0.0, offsetHDR: 0.0),
      4.0, accuracy: 1e-5)

    session.xrEnvironment = true
    XCTAssertTrue(session.xrEnvironment)

    var trackingEvents: [XRARTrackingStatus] = []
    session.onARTrackingChanged = { trackingEvents.append($0) }
    session.setARTrackingStatus(.notTracking)
    session.setARTrackingStatus(.notTracking) // duplicate ignored
    session.setARTrackingStatus(.tracking)
    XCTAssertEqual(trackingEvents, [.notTracking, .tracking])
  }
}
