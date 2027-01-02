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

#if os(visionOS)
  import XCTest
  import simd

  @testable import ThreeLiveRuntime

  @MainActor
  final class XRPlaneDetectionSourceTests: XCTestCase {
    private func plane(radius: Float) -> WorldUnderstanding.TrackedPlane {
      WorldUnderstanding.TrackedPlane(
        orientation: .horizontal, center: .zero, normal: SIMD3<Float>(0, 1, 0), radius: radius)
    }

    func testCentersAWallOnItsExtent() {
      // A wall that faces +Z: the anchor's +Y axis points along world +Z.
      var anchor = simd_float4x4(simd_quatf(angle: .pi / 2, axis: SIMD3<Float>(1, 0, 0)))
      anchor.columns.3 = SIMD4<Float>(1, 1.5, -2, 1)
      // The extent lies in its own XY plane, 0.5 m along the anchor's X axis and 0.25 m along Z.
      var extent = simd_float4x4(simd_quatf(angle: -.pi / 2, axis: SIMD3<Float>(1, 0, 0)))
      extent.columns.3 = SIMD4<Float>(0.5, 0, 0.25, 1)
      let wall = XRPlaneDetectionSource.trackedPlane(
        orientation: .vertical, originFromAnchor: anchor, anchorFromExtent: extent, width: 3,
        height: 4)
      XCTAssertEqual(wall.orientation, .vertical)
      XCTAssertLessThan(simd_distance(wall.center, SIMD3<Float>(1.5, 1.25, -2)), 1e-5)
      XCTAssertLessThan(simd_distance(wall.normal, SIMD3<Float>(0, 0, 1)), 1e-5)
      XCTAssertEqual(wall.radius, 2.5, accuracy: 1e-5)

      let hit = WorldUnderstanding.hitTestPlanes(
        [wall], origin: SIMD3<Float>(1.5, 1.25, 0), direction: SIMD3<Float>(0, 0, -1))
      XCTAssertEqual(hit?.distance ?? 0, 2, accuracy: 1e-5)
    }

    func testUpdatesAndRemovesPlanes() {
      let source = XRPlaneDetectionSource()
      let table = UUID()
      let floor = UUID()
      source.update(table, plane: plane(radius: 0.5))
      source.update(floor, plane: plane(radius: 3))
      XCTAssertEqual(source.planes.map(\.radius), [3, 0.5])
      source.update(table, plane: plane(radius: 0.75))
      XCTAssertEqual(source.planes.map(\.radius), [3, 0.75])
      source.update(floor, plane: nil)
      XCTAssertEqual(source.planes.map(\.radius), [0.75])
      source.stop()
      XCTAssertTrue(source.planes.isEmpty)
    }

    func testForgetsSurfaces() {
      let source = XRPlaneDetectionSource()
      let surface = XRRoomSurface(
        orientation: .horizontal, label: XRPlaneDetectionSource.label(.table), normal: [0, 1, 0],
        worldFromExtent: matrix_identity_float4x4, size: [1, 1])
      XCTAssertEqual(surface.label, "table")
      let table = UUID()
      source.update(table, surface: surface)
      source.update(UUID(), surface: surface)
      XCTAssertEqual(source.surfaces.count, 2)
      source.update(table, surface: nil)
      XCTAssertEqual(source.surfaces.count, 1)
      source.stop()
      XCTAssertTrue(source.surfaces.isEmpty)
    }

    func testKeepsTheLargestPlanes() {
      let source = XRPlaneDetectionSource()
      let limit = WorldUnderstanding.maxTrackedPlanes
      for i in 1...(limit + 6) { source.update(UUID(), plane: plane(radius: Float(i))) }
      XCTAssertEqual(source.planes.count, limit)
      XCTAssertEqual(source.planes.first?.radius, Float(limit + 6))
      XCTAssertEqual(source.planes.last?.radius, 7)
    }

    func testRefusesToStartWithoutTheSensorsCapability() async {
      let source = XRPlaneDetectionSource()
      source.capabilities = ThreeLiveCapabilities(sensors: false)
      var denied: [String] = []
      source.onCapabilityDenied = { denied.append($0.feature) }
      do {
        try await source.start()
        XCTFail("start() should throw")
      } catch XRPlaneDetectionError.capabilityDenied {
      } catch {
        XCTFail("unexpected error \(error)")
      }
      XCTAssertEqual(denied, ["planeDetection"])
    }

    func testThrowsWhereUnsupported() async throws {
      try XCTSkipIf(XRPlaneDetectionSource.isSupported, "needs a device without plane detection")
      let source = XRPlaneDetectionSource()
      source.capabilities = ThreeLiveCapabilities(sensors: true)
      do {
        try await source.start()
        XCTFail("start() should throw")
      } catch XRPlaneDetectionError.unsupported {
      } catch {
        XCTFail("unexpected error \(error)")
      }
    }
  }
#endif
