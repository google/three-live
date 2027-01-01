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

import Foundation
import XCTest

@testable import ThreeLiveSimulation

final class ThreeLiveSimulationTests: XCTestCase {
  func testLinkedLibraryMatchesTheHeader() {
    XCTAssertEqual(ThreeLiveSimulation.version, UInt32(THREE_LIVE_SIM_VERSION))
    XCTAssertEqual(ThreeLiveSimulation.tableVersion, 1)
    XCTAssertEqual(ThreeLiveSimulation.table?.count, 9)
  }

  func testRunsAScene() throws {
    let json = Array(#"{"prefabs": [{"name": "a"}], "entities": [{"prefab": "a"}]}"#.utf8)
    let handle = three_live_sim_create(json, json.count, nil, 0)
    XCTAssertGreaterThan(handle, 0)
    defer { _ = three_live_sim_dispose(handle) }
    var data = [Double](repeating: 0, count: Int(three_live_sim_buffer_len(handle)))
    XCTAssertEqual(three_live_sim_tick(handle, &data, data.count), 0)
    XCTAssertEqual(data[Int(THREE_LIVE_SIM_TICK)], 1)
    XCTAssertEqual(data[Int(THREE_LIVE_SIM_SLOT_COUNT)], 1)
  }

  func testReportsWhatIsWrongWithAScene() {
    var message = [UInt8](repeating: 0, count: 256)
    XCTAssertEqual(three_live_sim_create([0x7b, 0x7d], 2, &message, message.count), -2)
    XCTAssertTrue(String(decoding: message, as: UTF8.self).contains("prefabs"))
  }
}
