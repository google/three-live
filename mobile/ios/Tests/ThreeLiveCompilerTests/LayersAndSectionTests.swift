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

/// Phase P2 cross-platform parity tests for `LayersController` (`three-live/layers`)
/// and `SectionController` (`three-live/section`) on iOS / visionOS.
final class LayersAndSectionTests: XCTestCase {

  private static var multiLayerGltf: [String: Any] {
    [
      "nodes": [
        ["name": "Floor 1", "children": [1, 2]],
        ["name": "Wall_A", "mesh": 0],
        ["name": "Door_A", "mesh": 0, "extras": ["layer": "Doors"]],
        ["name": "Floor 2", "children": [4]],
        ["name": "Wall_B", "mesh": 0],
        ["name": "__internal_helper", "mesh": 0],
        ["name": "Roof", "mesh": 0, "extras": ["xr": ["layer": "Roofing"]]],
      ],
      "meshes": [
        ["primitives": []]
      ],
    ]
  }

  func testLayersDiscoveryVisibilitySoloAndDispose() {
    let session = XRLiveRuntimeSession(gltf: Self.multiLayerGltf)
    let layers = LayersController(session: session)

    // Discovery: explicit extras.layer > ancestor group > node name; __internal skipped.
    let initial = layers.getLayers()
    XCTAssertEqual(initial.map(\.name), ["Floor 1", "Doors", "Floor 2", "Roofing"])
    XCTAssertEqual(initial.map(\.meshCount), [1, 1, 1, 1])
    XCTAssertTrue(initial.allSatisfy(\.visible))

    // Hide a single layer.
    var callbackCount = 0
    layers.onChange = { _ in callbackCount += 1 }
    XCTAssertTrue(layers.setLayerVisible("Floor 1", false))
    XCTAssertFalse(layers.setLayerVisible("DoesNotExist", false))
    XCTAssertFalse(session.isNodeVisible(at: 1))
    XCTAssertTrue(session.isNodeVisible(at: 2))
    XCTAssertEqual(callbackCount, 1)

    // Solo a layer hides all others.
    layers.soloLayer("Doors")
    XCTAssertEqual(
      layers.getLayers().map { ($0.name, $0.visible) }.map { "\($0.0):\($0.1)" },
      ["Floor 1:false", "Doors:true", "Floor 2:false", "Roofing:false"]
    )
    XCTAssertTrue(session.isNodeVisible(at: 2))
    XCTAssertFalse(session.isNodeVisible(at: 1))
    XCTAssertFalse(session.isNodeVisible(at: 4))

    // Clear solo restores all layers.
    layers.soloLayer(nil)
    XCTAssertTrue(layers.getLayers().allSatisfy(\.visible))
    XCTAssertTrue(session.isNodeVisible(at: 1))

    // Declarative hidden-layers & solo-layer attributes.
    layers.applyAttributes(hiddenLayers: "Floor 2, Roofing", soloLayer: nil)
    XCTAssertFalse(session.isNodeVisible(at: 4))
    XCTAssertFalse(session.isNodeVisible(at: 6))
    XCTAssertTrue(session.isNodeVisible(at: 1))

    // Dispose restores initial visibility.
    layers.dispose()
    XCTAssertTrue(session.isNodeVisible(at: 4))
    XCTAssertTrue(session.isNodeVisible(at: 6))
  }

  func testSectionControllerOffsetsUnitsAndExplodedViewBridge() {
    let sec = SectionController(
      boundsMin: SIMD3<Double>(0, 0, 0),
      boundsMax: SIMD3<Double>(10, 4, 8)
    )
    var lastPlane: ExplodedView.SectionPlaneState?
    sec.onChange = { _, plane in lastPlane = plane }

    // Normalized fraction on Y axis ([0..4] -> 0.5 == 2.0m).
    sec.setSectionPlane(.y, offset: "0.5")
    XCTAssertEqual(sec.getSectionPlane().axis, .y)
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 2.0, accuracy: 1e-4)
    XCTAssertEqual(sec.getSectionPlane().normalized, 0.5, accuracy: 1e-4)
    XCTAssertEqual(sec.getSectionPlane().sectionPlaneAttribute, "y:2.0000")
    XCTAssertEqual(lastPlane?.enabled, true)
    XCTAssertEqual(lastPlane?.normal, SIMD3<Float>(0, 1, 0))

    // Physical unit strings: cm, mm, ft, in, m.
    sec.setSectionPlane(.y, offset: "120cm")
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 1.2, accuracy: 1e-4)
    XCTAssertEqual(sec.getSectionPlane().normalized, 0.3, accuracy: 1e-4)

    sec.setSectionPlane(.x, offset: "2500mm")
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 2.5, accuracy: 1e-4)
    XCTAssertEqual(sec.getSectionPlane().normalized, 0.25, accuracy: 1e-4)

    sec.setSectionPlane(.negZ, offset: "10ft")
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 3.048, accuracy: 1e-3)
    XCTAssertEqual(lastPlane?.normal, SIMD3<Float>(0, 0, -1))

    // Explicit meter overload & syncAttributes.
    sec.syncAttributes(sectionPlane: nil, sectionAxis: "y", sectionOffset: "48in")
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 1.2192, accuracy: 1e-4)

    sec.syncAttributes(sectionPlane: "x:7.5", sectionAxis: nil, sectionOffset: nil)
    XCTAssertEqual(sec.getSectionPlane().axis, .x)
    XCTAssertEqual(sec.getSectionPlane().offsetMeters, 7.5, accuracy: 1e-4)

    // Clear disables clipping.
    sec.clearSectionPlane()
    XCTAssertEqual(sec.getSectionPlane().axis, .none)
    XCTAssertEqual(sec.currentPlaneState().enabled, false)
  }
}
