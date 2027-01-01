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

  @testable import ThreeLiveRuntime

  @MainActor
  final class XRHeadTrackingSourceTests: XCTestCase {
    func testHasNoPoseUntilStartedAndAfterStop() {
      let head = XRHeadTrackingSource()
      XCTAssertNil(head.headPose)
      head.stop()
      XCTAssertNil(head.headPose)
    }

    func testRefusesToStartWithoutTheSensorsCapability() async {
      let head = XRHeadTrackingSource()
      head.capabilities = ThreeLiveCapabilities(sensors: false)
      var denied: [String] = []
      head.onCapabilityDenied = { denied.append($0.feature) }
      do {
        try await head.start()
        XCTFail("start() should throw")
      } catch XRHeadTrackingError.capabilityDenied {
      } catch {
        XCTFail("unexpected error \(error)")
      }
      XCTAssertEqual(denied, ["headTracking"])
      XCTAssertNil(head.headPose)
    }
  }
#endif
