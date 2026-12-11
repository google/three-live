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

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase P4 cross-platform parity tests for `scene.extras.bookmarks`,
/// `getBookmarks`, `setBookmarks`, and `goToBookmark` on iOS / visionOS.
final class CameraBookmarksTests: XCTestCase {

  func testCompiledSceneBookmarksAndWalkthroughNavigation() async throws {
    let script = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      scene.userData.bookmarks = [
        { name: 'Entry', position: [0, 0, 5], yawDeg: 0, pitchDeg: -5 },
        { name: 'Kitchen', position: [4, 0, -2], yaw: 90, pitch: 10 },
        { name: '', position: [1, 2, 3] },
        { name: 'BadPos', position: [1] }
      ];
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    // Malformed entries skipped; valid entries + shorthand yaw/pitch aliases parsed.
    XCTAssertEqual(session.cameraBookmarks.count, 2)
    XCTAssertEqual(session.cameraBookmarks[0].name, "Entry")
    XCTAssertEqual(session.cameraBookmarks[1].name, "Kitchen")
    XCTAssertEqual(session.cameraBookmarks[1].yawDeg, 90)
    XCTAssertEqual(session.cameraBookmarks[1].pitchDeg, 10)

    let wt = WalkthroughController(session: session)
    XCTAssertEqual(wt.getBookmarks().count, 2)

    // Instant jump by case-insensitive name.
    XCTAssertTrue(wt.goToBookmark(named: "entry", instant: true))
    XCTAssertEqual(wt.activeBookmarkIndex, 0)
    XCTAssertEqual(wt.pose.position.z, 5.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.pitchDeg, -5.0, accuracy: 1e-5)

    // Smooth glide by index interpolates position, yaw, and pitch.
    XCTAssertTrue(wt.goToBookmark(at: 1, instant: false, duration: 0.4))
    XCTAssertEqual(wt.activeBookmarkIndex, 1)
    for _ in 0..<6 { wt.step(dt: 0.1) }
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.position.z, -2.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.yawDeg, 90.0, accuracy: 1e-2)
    XCTAssertEqual(wt.pose.pitchDeg, 10.0, accuracy: 1e-2)

    // Unknown name or out-of-range index returns false.
    XCTAssertFalse(wt.goToBookmark(named: "Missing"))
    XCTAssertFalse(wt.goToBookmark(at: 99))

    // Programmatic setBookmarks replaces list.
    wt.setBookmarks([CameraBookmark(name: "Roof", position: SIMD3<Double>(0, 6, 0), yawDeg: 180)])
    XCTAssertEqual(wt.getBookmarks().map(\.name), ["Roof"])
    XCTAssertTrue(wt.goToBookmark(named: "Roof", instant: true))
    XCTAssertEqual(wt.pose.position.y, 6.0, accuracy: 1e-5)
  }
}
