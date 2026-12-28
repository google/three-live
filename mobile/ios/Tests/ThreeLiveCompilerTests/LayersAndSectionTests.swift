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

    // SectionCapMode & SectionCapColor sync parity.
    sec.syncAttributes(sectionPlane: "y:1.0", sectionCap: "solid", sectionCapColor: "#ff5500")
    XCTAssertEqual(sec.getSectionPlane().capMode, .solid)
    XCTAssertEqual(sec.getSectionPlane().sectionCapAttribute, "solid")
    XCTAssertEqual(sec.getSectionPlane().capColor, "#ff5500")
    sec.setSectionCap(.none)
    XCTAssertEqual(sec.getSectionPlane().capMode, .none)
  }

  func testSectionCapBuilderParityBatchedAndInstanced() {
    func makeBox(
      cx: Float, cy: Float, cz: Float, sx: Float, sy: Float, sz: Float
    ) -> ([Float], [UInt32]) {
      let hx = sx * 0.5; let hy = sy * 0.5; let hz = sz * 0.5
      let x0 = cx - hx; let x1 = cx + hx
      let y0 = cy - hy; let y1 = cy + hy
      let z0 = cz - hz; let z1 = cz + hz
      let pos: [Float] = [
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
        x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0,
        x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1,
        x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0,
        x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0,
        x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1,
      ]
      var idx: [UInt32] = []
      for f in 0..<UInt32(6) {
        let b = f * 4
        idx.append(contentsOf: [b, b + 1, b + 2, b, b + 2, b + 3])
      }
      return (pos, idx)
    }

    func capArea(_ g: SectionCapGeometry, _ n: SIMD3<Double>) -> Double {
      var a = 0.0
      var t = 0
      while t + 2 < g.indices.count {
        let i = Int(g.indices[t]) * 3
        let j = Int(g.indices[t + 1]) * 3
        let k = Int(g.indices[t + 2]) * 3
        let u = SIMD3<Double>(
          Double(g.positions[j] - g.positions[i]),
          Double(g.positions[j + 1] - g.positions[i + 1]),
          Double(g.positions[j + 2] - g.positions[i + 2])
        )
        let v = SIMD3<Double>(
          Double(g.positions[k] - g.positions[i]),
          Double(g.positions[k + 1] - g.positions[i + 1]),
          Double(g.positions[k + 2] - g.positions[i + 2])
        )
        a += simd_dot(simd_cross(u, v), n) * 0.5
        t += 3
      }
      return a
    }

    // 1. Batched touching boxes of different depths + attached open sheet tail.
    let (p1, i1) = makeBox(cx: 0, cy: 0.5, cz: 0.5, sx: 2, sy: 1, sz: 1)
    let (p2, i2) = makeBox(cx: 0, cy: 0.5, cz: 1.5, sx: 4, sy: 1, sz: 1)
    var pos = p1 + p2
    let o2 = UInt32(p1.count / 3)
    let o3 = UInt32(pos.count / 3)
    pos.append(contentsOf: [-2, 1, 2, 2, 1, 2, 2, 1, 4, -2, 1, 4])
    var idx = i1 + i2.map { $0 + o2 }
    idx.append(contentsOf: [o3, o3 + 1, o3 + 2, o3, o3 + 2, o3 + 3])

    let batched = SectionCapBuilder.buildSectionCaps(
      sources: [SectionCapSource(positions: pos, indices: idx)],
      plane: SectionCapPlane(normal: SIMD3<Double>(1, 0, 0), constant: 0.25)
    )
    XCTAssertEqual(batched.cappedMeshes, 1)
    XCTAssertEqual(capArea(batched, SIMD3<Double>(1, 0, 0)), 2.0, accuracy: 1e-3)

    // 2. Instanced boxes cap only intersecting instances on a uniform plane.
    let (bp, bi) = makeBox(cx: 0, cy: 0, cz: 0, sx: 1, sy: 1, sz: 1)
    let insts: [[Double]] = [
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1],
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1],
    ]
    let instCap = SectionCapBuilder.buildSectionCaps(
      sources: [SectionCapSource(positions: bp, indices: bi, instanceMatrices: insts)],
      plane: SectionCapPlane(normal: SIMD3<Double>(0, 1, 0), constant: 0.1)
    )
    XCTAssertEqual(instCap.cappedMeshes, 2)
    XCTAssertEqual(capArea(instCap, SIMD3<Double>(0, 1, 0)), 2.0, accuracy: 1e-3)
    let y0 = instCap.positions[1]
    for p in stride(from: 1, to: instCap.positions.count, by: 3) {
      XCTAssertEqual(instCap.positions[p], y0, accuracy: 1e-5)
    }
    XCTAssertNil(SectionCapBuilder.chainSegments([("a", "b"), ("b", "c")]))
  }

  /// P5b cross-platform parity: real Rust `three-live-cli convert --batch-static` glTF JSON
  /// (pruned `{}` stubs at 0..<4, preserved interactive DoorPivot/DoorLeaf at 4/5, and batched
  /// static layers `Trim` at 6 and `Walls` at 7).
  func testBatchedStaticGltfPreservesLayersAndInteractivity() throws {
    let batchedJson = #"""
      {
        "asset": {"version": "2.0", "generator": "ThreeLiveConvert"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [4, 6, 7]}],
        "nodes": [
          {}, {}, {}, {},
          {"name": "DoorPivot", "translation": [0, 0, -1], "children": [5]},
          {"name": "DoorLeaf", "mesh": 0, "translation": [0, 0.9, 0]},
          {"name": "Batch_Trim_mat1_0", "mesh": 1, "extras": {"layer": "Trim", "xr": {"layer": "Trim"}}},
          {"name": "Batch_Walls_mat0_0", "mesh": 2, "extras": {"layer": "Walls", "xr": {"layer": "Walls"}}}
        ],
        "meshes": [
          {"name": "DoorLeaf", "primitives": []},
          {"name": "Batch_Trim_mat1_0", "primitives": []},
          {"name": "Batch_Walls_mat0_0", "primitives": []}
        ],
        "extensions": {
          "KHR_interactivity": {
            "graph": 0,
            "graphs": [{
              "declarations": [
                {"op": "variable/get"}, {"op": "math/not"}, {"op": "variable/set"},
                {"op": "pointer/set"}, {"op": "pointer/onSelect"}
              ],
              "variables": [{"id": "__vis_4_0", "type": "bool", "value": true}],
              "events": [],
              "nodes": [
                {"declaration": 0, "configuration": {"variable": 0}},
                {"declaration": 1, "values": {"a": {"node": 0, "socket": "value"}}},
                {"declaration": 2, "configuration": {"variable": 0}, "values": {"value": {"node": 1, "socket": "value"}}, "flows": {"out": {"node": 3}}},
                {"declaration": 3, "configuration": {"pointer": "/nodes/4/extensions/KHR_node_visibility/visible"}, "values": {"value": {"node": 0, "socket": "value"}}},
                {"declaration": 4, "configuration": {"nodeIndex": 4}, "flows": {"out": {"node": 2}}}
              ]
            }]
          }
        }
      }
      """#
    let session = try XCTUnwrap(XRLiveRuntimeSession(gltfJSONData: Data(batchedJson.utf8)))
    let layers = LayersController(session: session)

    // Pruned `{}` stubs are ignored; batched static nodes retain exact explicit layers.
    let discovered = layers.getLayers()
    XCTAssertEqual(discovered.map(\.name), ["DoorPivot", "Trim", "Walls"])
    XCTAssertEqual(discovered.map(\.meshCount), [1, 1, 1])

    XCTAssertTrue(layers.setLayerVisible("Walls", false))
    XCTAssertFalse(session.isNodeVisible(at: 7))
    XCTAssertTrue(session.isNodeVisible(at: 6))
    XCTAssertTrue(session.isNodeVisible(at: 5))
    XCTAssertTrue(layers.setLayerVisible("Trim", false))
    XCTAssertFalse(session.isNodeVisible(at: 6))

    // Preserved KHR_interactivity target on DoorPivot (node 4) fires when selecting DoorLeaf (5).
    XCTAssertTrue(session.hasInteractivity)
    XCTAssertNil(session.interactivityError)
    XCTAssertTrue(session.isSelectable(5))
    session.start()
    XCTAssertTrue(session.isVisible(4))
    session.dispatchSelect(nodeIndex: 5)
    XCTAssertFalse(session.isVisible(4))
    XCTAssertFalse(session.isEffectivelyVisible(5))
    session.dispatchSelect(nodeIndex: 5)
    XCTAssertTrue(session.isVisible(4))
  }
}
