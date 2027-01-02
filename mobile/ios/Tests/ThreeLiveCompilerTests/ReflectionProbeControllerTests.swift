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

import ThreeLiveRuntime
import XCTest
import simd

final class ReflectionProbeControllerTests: XCTestCase {

  func testParsesAndResolvesWithBoundedPrecedence() {
    let gltf: [String: Any] = [
      "scene": 0,
      "scenes": [[
        "extras": [
          "xr": [
            "reflectionProbes": [
              ["id": "hall", "position": [0.0, 1.5, 0.0], "radius": 8.0, "resolution": 1000.0, "priority": 10.0],
              ["id": "bath", "position": [1.0, 1.5, 1.0], "bounds": ["min": [2.0, 0.0, 2.0], "max": [0.0, 3.0, 0.0]], "resolution": 50.0, "update": "once"],
              ["id": "bath_hi", "position": [1.0, 1.5, 1.0], "bounds": ["min": [0.0, 0.0, 0.0], "max": [2.0, 3.0, 2.0]], "priority": 2.0],
              ["id": "bad"],
            ]
          ]
        ]
      ]],
    ]
    let probes = ReflectionProbeController.parseFromGLTF(gltf)
    XCTAssertEqual(probes.count, 3)
    XCTAssertEqual(probes[0].resolution, 256)
    XCTAssertEqual(probes[1].resolution, 64)
    XCTAssertEqual(probes[1].update, .once)
    XCTAssertEqual(ReflectionProbeController.resolveActiveIndex(probes: probes, cameraPosition: SIMD3<Float>(1.5, 1.5, 1.5)), 2)
    XCTAssertEqual(ReflectionProbeController.resolveActiveIndex(probes: probes, cameraPosition: SIMD3<Float>(-2, 1.5, 0)), 0)
    XCTAssertNil(ReflectionProbeController.resolveActiveIndex(probes: probes, cameraPosition: SIMD3<Float>(50, 1.5, 0)))
    XCTAssertNil(ReflectionProbeController.resolveActiveIndex(probes: probes, cameraPosition: SIMD3<Float>(.nan, 0, 0)))
  }

  func testAutoModeDerivesFromBookmarks() {
    let gltf: [String: Any] = [
      "asset": [
        "extras": [
          "bookmarks": [["name": "LegacyAsset", "eye": [9.0, 9.0, 9.0]]]
        ]
      ],
      "scenes": [[
        "extras": [
          "xr": [
            "reflectionProbes": "AUTO",
            "bookmarks": [["name": "LegacyXr", "eye": [8.0, 8.0, 8.0]]],
          ],
          "bookmarks": [["name": "LegacyScene", "eye": [7.0, 7.0, 7.0]]],
          "threeLive": [
            "bookmarks": [
              ["name": "Kitchen", "eye": [2.0, 1.3, -1.0]],
              ["name": "Living", "eye": [0.0, 1.65, 4.0]],
              ["name": "LegacyPos", "position": [1.0, 0.0, 1.0]],
              ["name": "LegacyEyePos", "eyePosition": [1.0, 1.65, 1.0]],
            ]
          ],
        ]
      ]],
    ]
    let probes = ReflectionProbeController.parseFromGLTF(gltf)
    XCTAssertEqual(probes.count, 2)
    XCTAssertEqual(probes[0].id, "Kitchen")
    XCTAssertEqual(probes[0].position.y, 1.3, accuracy: 1e-6)
    XCTAssertEqual(probes[0].resolution, 64)
    XCTAssertEqual(probes[1].id, "Living")
    XCTAssertEqual(probes[1].position.y, 1.65, accuracy: 1e-6)
  }
}
