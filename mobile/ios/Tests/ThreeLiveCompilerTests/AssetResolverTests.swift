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
@testable import ThreeLiveRuntime

/// Phase N8 cross-platform parity tests for `AssetResolver` on iOS / visionOS.
final class AssetResolverTests: XCTestCase {

  private static func makeMinimalGlb(nodes: [[String: Any]]) -> Data {
    var pos: [Float] = [0, 0, 0, 1, 0, 0, 0, 1, 0]
    var idx: [UInt16] = [0, 1, 2]
    var bin = Data()
    pos.withUnsafeBytes { bin.append(contentsOf: $0) }
    idx.withUnsafeBytes { bin.append(contentsOf: $0) }
    while bin.count % 4 != 0 { bin.append(0) }

    let gltfNodes: [[String: Any]] = nodes.map { n in
      var out = n
      out["mesh"] = 0
      return out
    }
    let jsonObj: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [["nodes": Array(0..<gltfNodes.count)]],
      "nodes": gltfNodes,
      "meshes": [["name": "Mesh0", "primitives": [["attributes": ["POSITION": 0], "indices": 1]]]],
      "buffers": [["byteLength": bin.count]],
      "bufferViews": [
        ["buffer": 0, "byteOffset": 0, "byteLength": 36],
        ["buffer": 0, "byteOffset": 36, "byteLength": 6],
      ],
      "accessors": [
        [
          "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
          "min": [0, 0, 0], "max": [1, 1, 0],
        ],
        ["bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"],
      ],
    ]
    var jsonData = try! JSONSerialization.data(withJSONObject: jsonObj)
    while jsonData.count % 4 != 0 { jsonData.append(0x20) }

    let totalLen = UInt32(12 + 8 + jsonData.count + 8 + bin.count)
    var out = Data()
    func appendLE(_ v: UInt32) {
      var le = v.littleEndian
      withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
    }
    appendLE(0x46546C67)
    appendLE(2)
    appendLE(totalLen)
    appendLE(UInt32(jsonData.count))
    appendLE(0x4E4F534A)
    out.append(jsonData)
    appendLE(UInt32(bin.count))
    appendLE(0x004E4942)
    out.append(bin)
    return out
  }

  func testSafeAssetIdValidation() {
    XCTAssertTrue(AssetResolver.isSafeAssetId("furniture/chair_01"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("../secret"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("/etc/passwd"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("https://evil.example/a.glb"))
  }

  func testResolveDeduplicatesAndEmitsDiagnostics() {
    let sceneGlb = Self.makeMinimalGlb(nodes: [
      ["name": "Chair_1", "extras": ["asset": ["id": "chair", "license": "CC0"]]],
      ["name": "Chair_2", "extras": ["asset": ["id": "chair"]]],
      ["name": "Missing_Lamp", "extras": ["asset": ["id": "missing_lamp"]]],
      ["name": "Bad_Asset", "extras": ["asset": ["id": "../escape"]]],
    ])
    let chairGlb = Self.makeMinimalGlb(nodes: [["name": "ChairAsset"]])

    XCTAssertEqual(AssetResolver.findPlaceholders(inGlb: sceneGlb).count, 4)

    var calls: [String] = []
    let result = AssetResolver.resolve(sceneGlb: sceneGlb) { id, _ in
      calls.append(id)
      return id == "chair" ? chairGlb : nil
    }

    XCTAssertEqual(calls, ["chair", "missing_lamp"])
    XCTAssertEqual(result.resolved.count, 2)
    XCTAssertFalse(result.resolved[0].deduped)
    XCTAssertTrue(result.resolved[1].deduped)
    XCTAssertEqual(result.resolved[0].license, "CC0")
    XCTAssertEqual(result.diagnostics.count, 2)
    XCTAssertEqual(result.diagnostics[0].code, "ASSET_MISSING")
    XCTAssertEqual(result.diagnostics[1].code, "ASSET_INVALID_ID")
  }
}
