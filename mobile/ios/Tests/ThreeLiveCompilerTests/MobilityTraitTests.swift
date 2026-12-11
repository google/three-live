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
@testable import ThreeLiveRuntime

final class MobilityTraitTests: XCTestCase {
  func testParseAndInferMobility() {
    let staticTraits = XRLiveTraitParser.normalize(["mobility": "static"])
    XCTAssertEqual(staticTraits?.mobility, "static")
    XCTAssertEqual(XRLiveTraitParser.inferMobility(staticTraits), "static")

    let dynamicTraits = XRLiveTraitParser.normalize(["mobility": "dynamic"])
    XCTAssertEqual(dynamicTraits?.mobility, "dynamic")
    XCTAssertEqual(XRLiveTraitParser.inferMobility(dynamicTraits), "dynamic")

    let grabTraits = XRLiveTraitParser.normalize(["grab": "1-hand"])
    XCTAssertEqual(XRLiveTraitParser.inferMobility(grabTraits), "dynamic")

    XCTAssertEqual(XRLiveTraitParser.inferMobility(nil, hasAnimation: true), "dynamic")
    XCTAssertEqual(XRLiveTraitParser.inferMobility(nil, hasSkin: true), "dynamic")
    XCTAssertEqual(XRLiveTraitParser.inferMobility(nil), "static")
  }
}
