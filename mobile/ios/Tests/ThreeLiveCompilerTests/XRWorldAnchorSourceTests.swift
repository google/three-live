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
  final class XRWorldAnchorSourceTests: XCTestCase {
    private let suite = "XRWorldAnchorSourceTests"
    private let id = UUID()
    private var defaults: UserDefaults!

    override func setUp() async throws {
      defaults = UserDefaults(suiteName: suite)
      defaults.removePersistentDomain(forName: suite)
      defaults.set(id.uuidString, forKey: "xr-live:world-anchor:room")
    }

    private func at(_ x: Float) -> XRPose {
      var m = matrix_identity_float4x4
      m.columns.3.x = x
      return XRPose(matrix: m)
    }

    func testReportsOnlyTheSavedPlaceWhileItIsTracked() {
      let place = XRWorldAnchorSource(name: "room", defaults: defaults)
      var reported: [Float] = []
      place.onUpdate = { reported.append($0.position.x) }
      XCTAssertTrue(place.hasSavedPlace)
      place.update(UUID(), pose: at(1), tracked: true, removed: false)
      place.update(id, pose: at(2), tracked: false, removed: false)
      XCTAssertNil(place.pose)
      place.update(id, pose: at(3), tracked: true, removed: false)
      XCTAssertEqual(reported, [3])
      XCTAssertEqual(place.pose?.position, SIMD3<Float>(3, 0, 0))
      place.stop()
      XCTAssertNil(place.pose)
      XCTAssertTrue(place.hasSavedPlace)
    }

    func testForgetsAPlaceThatTheSystemRemoved() {
      let place = XRWorldAnchorSource(name: "room", defaults: defaults)
      place.update(id, pose: at(3), tracked: true, removed: false)
      place.update(id, pose: at(3), tracked: false, removed: true)
      XCTAssertNil(place.pose)
      XCTAssertFalse(XRWorldAnchorSource(name: "room", defaults: defaults).hasSavedPlace)
    }

    func testKeepsNamesApart() {
      XCTAssertFalse(XRWorldAnchorSource(name: "other", defaults: defaults).hasSavedPlace)
    }

    func testRefusesToStartWithoutBothCapabilities() async {
      for policy in [ThreeLiveCapabilities(storage: true), ThreeLiveCapabilities(sensors: true)] {
        let place = XRWorldAnchorSource(name: "room", defaults: defaults)
        place.capabilities = policy
        var denied: [String] = []
        place.onCapabilityDenied = { denied.append($0.feature) }
        do {
          try await place.start()
          XCTFail("start() should throw")
        } catch XRWorldAnchorError.capabilityDenied {
        } catch {
          XCTFail("unexpected error \(error)")
        }
        XCTAssertEqual(denied, ["worldAnchor"])
      }
    }

    #if targetEnvironment(simulator)
      func testAFailedSaveKeepsThePreviousPlace() async throws {
        let place = XRWorldAnchorSource(name: "room", defaults: defaults)
        place.capabilities = ThreeLiveCapabilities(sensors: true, storage: true)
        try await place.start()
        do {
          // The simulator can't save world anchors.
          try await place.save(at(1))
          XCTFail("save() should throw")
        } catch {}
        XCTAssertEqual(place.savedID, id)
        XCTAssertNil(place.pose)
        place.stop()
      }

      func testAnAnchorThatCouldNotBeRemovedIsRemembered() async throws {
        let place = XRWorldAnchorSource(name: "room", defaults: defaults)
        place.capabilities = ThreeLiveCapabilities(sensors: true, storage: true)
        try await place.start()
        do {
          // The simulator has no such anchor to remove.
          try await place.clear()
          XCTFail("clear() should throw")
        } catch {}
        place.stop()
        XCTAssertFalse(place.hasSavedPlace)
        let reopened = XRWorldAnchorSource(name: "room", defaults: defaults)
        XCTAssertEqual(reopened.leftoverIDs, [id])
        reopened.update(id, pose: at(0), tracked: false, removed: true)
        XCTAssertEqual(reopened.leftoverIDs, [])
      }
    #endif

    func testSaveAndClearNeedStart() async {
      let place = XRWorldAnchorSource(name: "room", defaults: defaults)
      do {
        try await place.save(at(1))
        XCTFail("save() should throw")
      } catch XRWorldAnchorError.notStarted {
      } catch {
        XCTFail("unexpected error \(error)")
      }
      do {
        try await place.clear()
        XCTFail("clear() should throw")
      } catch XRWorldAnchorError.notStarted {
      } catch {
        XCTFail("unexpected error \(error)")
      }
      XCTAssertTrue(place.hasSavedPlace)
    }
  }
#endif
