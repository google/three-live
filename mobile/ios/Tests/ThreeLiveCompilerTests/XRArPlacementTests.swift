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

@testable import ThreeLiveRuntime

/// Mirrors Android's `ArPlacementTest`.
final class XRArPlacementTests: XCTestCase {
  private func at(_ p: XRArPlacement, _ v: SIMD3<Float>) throws -> SIMD3<Float> {
    let w = try XCTUnwrap(p.matrix) * SIMD4(v, 1)
    return SIMD3(w.x, w.y, w.z)
  }

  private func assertNear(
    _ a: SIMD3<Float>, _ b: SIMD3<Float>, file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertLessThan(simd_distance(a, b), 1e-4, "\(a) vs \(b)", file: file, line: line)
  }

  func testHiddenUntilThereIsASurface() {
    var p = XRArPlacement(center: .zero, halfExtents: SIMD3(1, 1, 1))
    XCTAssertNil(p.matrix)
    XCTAssertFalse(p.place(), "a tap with no surface places nothing")
    p.preview(at: SIMD3(0, -1, -2), camera: .zero)
    XCTAssertNotNil(p.matrix)
    XCTAssertTrue(p.place())
    XCTAssertFalse(p.place(), "only the first tap places")
  }

  func testBottomCenterRestsOnTheSurface() throws {
    var p = XRArPlacement(center: SIMD3(2, 3, 4), halfExtents: SIMD3(1, 0.5, 1))
    let spot = SIMD3<Float>(0.5, -1.2, -2)
    p.preview(at: spot, camera: SIMD3(1, 0, 1))
    assertNear(try at(p, SIMD3(2, 2.5, 4)), spot)
    p.pinch(factor: 2, twist: 0.7)
    assertNear(try at(p, SIMD3(2, 2.5, 4)), spot)
  }

  func testWallPlacementCentersVerticallyOnTheSurface() throws {
    var p = XRArPlacement(
      center: SIMD3(2, 3, 4), halfExtents: SIMD3(1, 0.5, 1), wallPlacement: true)
    let spot = SIMD3<Float>(0.5, 1.4, -2)
    p.preview(at: spot, camera: SIMD3(0.5, 1.4, 0))
    assertNear(try at(p, SIMD3(2, 3, 4)), spot)
  }

  func testLargeModelsFitATabletopUnlessScaleIsFixed() {
    let room = SIMD3<Float>(3, 0, 4)  // radius 5
    XCTAssertEqual(XRArPlacement(center: .zero, halfExtents: room).scale, 0.06, accuracy: 1e-5)
    XCTAssertEqual(XRArPlacement(center: .zero, halfExtents: room, fixedScale: true).scale, 1)
    XCTAssertEqual(XRArPlacement(center: .zero, halfExtents: SIMD3(0.2, 0, 0)).scale, 1)
  }

  func testFrontFacesTheCamera() throws {
    var p = XRArPlacement(center: .zero, halfExtents: SIMD3(0.2, 0, 0))
    p.preview(at: .zero, camera: SIMD3(1, 0, 0))
    assertNear(try at(p, SIMD3(0, 0, 1)), SIMD3(1, 0, 0))
  }

  func testPreviewStopsOncePlacedAndDragMovesIt() {
    var p = XRArPlacement(center: .zero, halfExtents: SIMD3(0.2, 0, 0))
    p.move(to: SIMD3(9, 9, 9))
    XCTAssertNil(p.position, "cannot move before placing")
    p.preview(at: SIMD3(0, 0, -1), camera: .zero)
    XCTAssertTrue(p.place())
    p.preview(at: SIMD3(5, 0, 5), camera: .zero)
    XCTAssertEqual(p.position, SIMD3(0, 0, -1))
    p.move(to: SIMD3(1, 0, -2))
    XCTAssertEqual(p.position, SIMD3(1, 0, -2))
  }

  func testPinchIsLimitedAndTwistTakesTheShortWay() {
    var p = XRArPlacement(center: .zero, halfExtents: SIMD3(0.2, 0, 0))
    for _ in 0..<20 { p.pinch(factor: 2, twist: 0) }
    XCTAssertEqual(p.scale, 6, accuracy: 1e-4)
    p.pinch(factor: .nan, twist: .nan)
    XCTAssertEqual(p.scale, 6, accuracy: 1e-4)
    p.pinch(factor: 1, twist: 2 * .pi - 0.1)
    XCTAssertEqual(p.yaw, 0.1, accuracy: 1e-4)
  }
}
