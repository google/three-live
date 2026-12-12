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

import Foundation
import XCTest
@testable import ThreeLiveRuntime

/// Cross-platform parity tests for `AssetResolver` on iOS / visionOS (matching Web, Rust & Android).
final class AssetResolverTests: XCTestCase {

  private static func packGlb(json: [String: Any], bin: Data = Data()) -> Data {
    var jsonData = try! JSONSerialization.data(withJSONObject: json)
    while jsonData.count % 4 != 0 { jsonData.append(0x20) }
    var binPadded = bin
    while binPadded.count % 4 != 0 { binPadded.append(0) }
    let hasBin = !binPadded.isEmpty
    let totalLen = UInt32(12 + 8 + jsonData.count + (hasBin ? 8 + binPadded.count : 0))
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
    if hasBin {
      appendLE(UInt32(binPadded.count))
      appendLE(0x004E4942)
      out.append(binPadded)
    }
    return out
  }

  private static func unpackGlb(_ data: Data) -> (gltf: [String: Any], bin: Data) {
    func u32(_ off: Int) -> Int {
      Int(data[off]) | (Int(data[off + 1]) << 8) | (Int(data[off + 2]) << 16)
        | (Int(data[off + 3]) << 24)
    }
    let total = u32(8)
    var off = 12
    var gltf: [String: Any] = [:]
    var bin = Data()
    while off + 8 <= total {
      let len = u32(off)
      let typ = u32(off + 4)
      off += 8
      if typ == 0x4E4F534A {
        let obj = try! JSONSerialization.jsonObject(with: data.subdata(in: off..<(off + len)))
        gltf = (obj as? [String: Any]) ?? [:]
      } else if typ == 0x004E4942 {
        bin = data.subdata(in: off..<(off + len))
      }
      off += len
    }
    return (gltf, bin)
  }

  private static func makeFloatBin(_ values: [Float]) -> Data {
    var out = Data()
    for f in values {
      var le = f.bitPattern.littleEndian
      withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
    }
    return out
  }

  private static func makeBoxGlb(
    min mn: [Float],
    max mx: [Float],
    includeMinMax: Bool = true,
    nodeName: String = "BoxAsset",
    nodeExtras: [String: Any]? = nil,
    assetExtras: [String: Any]? = nil,
    materials: [[String: Any]]? = nil,
    images: [[String: Any]]? = nil,
    textures: [[String: Any]]? = nil,
    variants: [String]? = nil,
    variantMappings: [[String: Any]]? = nil
  ) -> Data {
    let bin = makeFloatBin([mn[0], mn[1], mn[2], mx[0], mn[1], mn[2], mx[0], mx[1], mx[2]])
    var acc: [String: Any] = [
      "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
    ]
    if includeMinMax {
      acc["min"] = mn.map { Double($0) }
      acc["max"] = mx.map { Double($0) }
    }
    var prim: [String: Any] = ["attributes": ["POSITION": 0]]
    if materials != nil { prim["material"] = 0 }
    if let vm = variantMappings {
      let mv: [String: Any] = ["mappings": vm]
      prim["extensions"] = ["KHR_materials_variants": mv] as [String: Any]
    }
    var node: [String: Any] = ["name": nodeName, "mesh": 0]
    if let ne = nodeExtras { node["extras"] = ne }
    var assetHeader: [String: Any] = ["version": "2.0"]
    if let ae = assetExtras { assetHeader["extras"] = ae }
    let meshObj: [String: Any] = ["name": "\(nodeName)_Mesh", "primitives": [prim]]
    let bvObj: [String: Any] = ["buffer": 0, "byteOffset": 0, "byteLength": bin.count]
    var gltf: [String: Any] = [
      "asset": assetHeader,
      "scene": 0,
      "scenes": [["nodes": [0]] as [String: Any]],
      "nodes": [node],
      "meshes": [meshObj],
      "buffers": [["byteLength": bin.count] as [String: Any]],
      "bufferViews": [bvObj],
      "accessors": [acc],
    ]
    if let mats = materials { gltf["materials"] = mats }
    if let imgs = images { gltf["images"] = imgs }
    if let texs = textures { gltf["textures"] = texs }
    if let vars = variants {
      gltf["extensionsUsed"] = ["KHR_materials_variants"]
      let varObjs: [[String: Any]] = vars.map { ["name": $0] }
      let mvRoot: [String: Any] = ["variants": varObjs]
      gltf["extensions"] = ["KHR_materials_variants": mvRoot] as [String: Any]
    }
    return packGlb(json: gltf, bin: bin)
  }

  private static func makeMinimalGlb(nodes: [[String: Any]]) -> Data {
    var bin = makeFloatBin([0, 0, 0, 1, 0, 0, 0, 1, 0])
    let idx: [UInt16] = [0, 1, 2]
    idx.withUnsafeBytes { bin.append(contentsOf: $0) }
    while bin.count % 4 != 0 { bin.append(0) }

    let gltfNodes: [[String: Any]] = nodes.map { n in
      var out = n
      out["mesh"] = 0
      return out
    }
    let posAcc: [String: Any] = [
      "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
      "min": [0, 0, 0], "max": [1, 1, 0],
    ]
    let idxAcc: [String: Any] = [
      "bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR",
    ]
    let prim: [String: Any] = ["attributes": ["POSITION": 0], "indices": 1]
    let jsonObj: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [["nodes": Array(0..<gltfNodes.count)] as [String: Any]],
      "nodes": gltfNodes,
      "meshes": [["name": "Mesh0", "primitives": [prim]] as [String: Any]],
      "buffers": [["byteLength": bin.count] as [String: Any]],
      "bufferViews": [
        ["buffer": 0, "byteOffset": 0, "byteLength": 36] as [String: Any],
        ["buffer": 0, "byteOffset": 36, "byteLength": 6] as [String: Any],
      ],
      "accessors": [posAcc, idxAcc],
    ]
    return packGlb(json: jsonObj, bin: bin)
  }

  private static func doubles(_ raw: Any?) -> [Double] {
    ((raw as? [Any]) ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
  }

  private static func assertVec3(
    _ expected: [Double],
    _ actual: [Double],
    accuracy: Double = 1e-5,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    XCTAssertEqual(actual.count, 3, file: file, line: line)
    guard actual.count == 3 else { return }
    for i in 0..<3 {
      XCTAssertEqual(actual[i], expected[i], accuracy: accuracy, file: file, line: line)
    }
  }

  private static func intAt(_ raw: Any?) -> Int? {
    (raw as? NSNumber)?.intValue
  }

  func testSafeAssetIdValidation() {
    XCTAssertTrue(AssetResolver.isSafeAssetId("furniture/chair_01"))
    XCTAssertTrue(AssetResolver.isSafeAssetId("chair.glb"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("../secret"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("/etc/passwd"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("https://evil.example/a.glb"))
    XCTAssertFalse(AssetResolver.isSafeAssetId(".hidden"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("furniture/.env"))
    XCTAssertFalse(AssetResolver.isSafeAssetId("furniture/./chair"))
  }

  func testResolveDeduplicatesAndEmitsDiagnostics() {
    let sceneNodes: [[String: Any]] = [
      ["name": "Chair_1", "extras": ["asset": ["id": "chair", "license": "CC0"]]],
      ["name": "Chair_2", "extras": ["asset": ["id": "chair"]]],
      ["name": "Missing_Lamp", "extras": ["asset": ["id": "missing_lamp"]]],
      ["name": "Bad_Asset", "extras": ["asset": ["id": "../escape"]]],
    ]
    let sceneGlb = Self.makeMinimalGlb(nodes: sceneNodes)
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

    // Verify non-morph spliced primitives do NOT emit empty "targets": []
    let out = Self.unpackGlb(result.glb).gltf
    let outMeshes = (out["meshes"] as? [[String: Any]]) ?? []
    XCTAssertEqual(outMeshes.count, 2)
    let splicedPrim = ((outMeshes[1]["primitives"] as? [[String: Any]]) ?? []).first
    XCTAssertNil(splicedPrim?["targets"])
  }

  func testFitAnchorModesAndAncestorWorldScaleAndBinFallback() throws {
    // Asset: 2 x 4 x 2 box with bottom at y=1, omitting min/max -> exercises FLOAT VEC3 BIN fallback.
    let assetGlb = Self.makeBoxGlb(min: [0, 1, 0], max: [2, 5, 2], includeMinMax: false)
    let bin = Self.makeFloatBin([-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5])

    let sceneNodes: [[String: Any]] = [
      ["name": "ContainBottom", "mesh": 0, "extras": ["asset": ["id": "a", "fit": "contain", "anchor": "bottom"]]],
      ["name": "CoverCenter", "mesh": 0, "extras": ["asset": ["id": "a", "fit": "cover", "anchor": "center"]]],
      ["name": "StretchOrigin", "mesh": 0, "extras": ["asset": ["id": "a", "fit": "stretch", "anchor": "origin"]]],
      ["name": "NoneOrigin", "mesh": 0, "extras": ["asset": ["id": "a", "fit": "none", "anchor": "origin"]]],
      ["name": "EmptyGroup", "extras": ["asset": ["id": "a", "fit": "contain", "anchor": "bottom"]]],
      ["name": "ScaledParent", "scale": [4, 2, 2], "children": [6]],
      ["name": "ScaledChild", "mesh": 0, "extras": ["asset": ["id": "a", "fit": "contain", "anchor": "bottom"]]],
    ]
    let posAcc: [String: Any] = [
      "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
      "min": [-0.5, -0.5, -0.5], "max": [0.5, 0.5, 0.5],
    ]
    let sceneJson: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [["nodes": [0, 1, 2, 3, 4, 5]] as [String: Any]],
      "nodes": sceneNodes,
      "meshes": [["primitives": [["attributes": ["POSITION": 0]] as [String: Any]]] as [String: Any]],
      "buffers": [["byteLength": bin.count] as [String: Any]],
      "bufferViews": [["buffer": 0, "byteOffset": 0, "byteLength": bin.count] as [String: Any]],
      "accessors": [posAcc],
    ]
    let sceneGlb = Self.packGlb(json: sceneJson, bin: bin)

    let res = AssetResolver.resolve(sceneGlb: sceneGlb) { _, _ in assetGlb }
    XCTAssertEqual(res.resolved.count, 6)
    XCTAssertTrue(res.diagnostics.isEmpty, "Unexpected: \(res.diagnostics)")

    let out = Self.unpackGlb(res.glb)
    let nodes = (out.gltf["nodes"] as? [[String: Any]]) ?? []
    func fitNode(_ placeholderName: String) -> [String: Any]? {
      nodes.first { ($0["name"] as? String) == "\(placeholderName)__fit" }
    }

    let cb = try XCTUnwrap(fitNode("ContainBottom"))
    Self.assertVec3([0.25, 0.25, 0.25], Self.doubles(cb["scale"]))
    Self.assertVec3([-0.25, -0.75, -0.25], Self.doubles(cb["translation"]))

    let cc = try XCTUnwrap(fitNode("CoverCenter"))
    Self.assertVec3([0.5, 0.5, 0.5], Self.doubles(cc["scale"]))
    Self.assertVec3([-0.5, -1.5, -0.5], Self.doubles(cc["translation"]))

    let so = try XCTUnwrap(fitNode("StretchOrigin"))
    Self.assertVec3([0.5, 0.25, 0.5], Self.doubles(so["scale"]))
    XCTAssertNil(so["translation"])

    XCTAssertNil(fitNode("NoneOrigin"))

    let eg = try XCTUnwrap(fitNode("EmptyGroup"))
    XCTAssertNil(eg["scale"])
    Self.assertVec3([-1.0, -1.0, -1.0], Self.doubles(eg["translation"]))

    let sc = try XCTUnwrap(fitNode("ScaledChild"))
    Self.assertVec3([0.125, 0.25, 0.25], Self.doubles(sc["scale"]))

    let meshes = (out.gltf["meshes"] as? [[String: Any]]) ?? []
    XCTAssertEqual(meshes.count, 2)
  }

  func testVariantsMaterialOverridesAndCaching() throws {
    let fabricPbr: [String: Any] = ["baseColorFactor": [0.8, 0.8, 0.8, 1.0], "roughnessFactor": 0.7]
    let velvetPbr: [String: Any] = [
      "baseColorFactor": [0.1, 0.2, 0.5, 0.9],
      "baseColorTexture": ["index": 0],
    ]
    let materials: [[String: Any]] = [
      ["name": "Fabric", "alphaMode": "MASK", "alphaCutoff": 0.5, "pbrMetallicRoughness": fabricPbr],
      ["name": "Velvet", "alphaMode": "BLEND", "pbrMetallicRoughness": velvetPbr],
    ]
    let longVar = String(repeating: "V", count: 140)
    let sofaGlb = Self.makeBoxGlb(
      min: [0, 0, 0],
      max: [1, 1, 0],
      nodeName: "Sofa",
      materials: materials,
      images: [["uri": "data:image/png;base64,AA=="]],
      textures: [["source": 0]],
      variants: ["Linen", "Navy", longVar],
      variantMappings: [
        ["variants": [0], "material": 0],
        ["variants": [1], "material": 1],
        ["variants": [2], "material": 1],
      ]
    )

    let velvetOv: [String: Any] = ["color": [0.2, 0.3, 0.6, 1.0], "emissive": [2.0, 1.0, 0.0]]
    let wildOv: [String: Any] = ["roughness": 0.9]
    let node0: [String: Any] = [
      "name": "Sofa_Navy",
      "extras": ["asset": [
        "id": "sofa", "variant": "Navy",
        "materialOverrides": ["*": wildOv, "Velvet": velvetOv] as [String: Any],
      ] as [String: Any]],
    ]
    let node1: [String: Any] = [
      "name": "Sofa_Navy_Dup",
      "extras": ["asset": [
        "id": "sofa", "variant": "Navy",
        "materialOverrides": ["Velvet": velvetOv, "*": wildOv] as [String: Any],
      ] as [String: Any]],
    ]
    let fabricOv: [String: Any] = ["color": "#ff8000", "opacity": 0.5, "metalness": 0.25]
    let opaqueOv: [String: Any] = ["opacity": 1.0]
    let node2: [String: Any] = [
      "name": "Sofa_OverrideOnly",
      "extras": ["asset": [
        "id": "sofa",
        "materialOverrides": ["Fabric": fabricOv, "Velvet": opaqueOv] as [String: Any],
      ] as [String: Any]],
    ]
    let node3: [String: Any] = [
      "name": "Sofa_BadVar",
      "extras": ["asset": ["id": "sofa", "variant": "NonExistent"]],
    ]
    let node4: [String: Any] = [
      "name": "Sofa_LongVar",
      "extras": ["asset": ["id": "sofa", "variant": longVar]],
    ]

    let res = AssetResolver.resolve(sceneGlb: Self.makeMinimalGlb(nodes: [node0, node1, node2, node3, node4])) { _, _ in
      sofaGlb
    }
    XCTAssertEqual(res.resolved.count, 5)
    XCTAssertEqual(res.resolved[0].variant, "Navy")
    XCTAssertEqual(res.resolved[1].variant, "Navy")
    XCTAssertNil(res.resolved[2].variant)
    XCTAssertNil(res.resolved[3].variant)
    XCTAssertEqual(res.resolved[4].variant, String(repeating: "V", count: 128))
    XCTAssertEqual(res.diagnostics.count, 1)
    XCTAssertEqual(res.diagnostics[0].code, "ASSET_VARIANT_NOT_FOUND")

    let out = Self.unpackGlb(res.glb).gltf
    let nodes = try XCTUnwrap(out["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(out["meshes"] as? [[String: Any]])
    let mats = try XCTUnwrap(out["materials"] as? [[String: Any]])
    let used = (out["extensionsUsed"] as? [String]) ?? []
    XCTAssertTrue(used.contains("KHR_materials_emissive_strength"))

    func meshIndexOfChild(_ phIdx: Int) throws -> Int {
      let ch = try XCTUnwrap(nodes[phIdx]["children"] as? [Any])
      let childIdx = try XCTUnwrap(Self.intAt(ch.first))
      return try XCTUnwrap(Self.intAt(nodes[childIdx]["mesh"]))
    }
    let m0 = try meshIndexOfChild(0)
    let m1 = try meshIndexOfChild(1)
    let m2 = try meshIndexOfChild(2)
    XCTAssertEqual(m0, m1)
    XCTAssertNotEqual(m0, m2)

    let prim0 = try XCTUnwrap((meshes[m0]["primitives"] as? [[String: Any]])?.first)
    XCTAssertNil(prim0["extensions"])
    let mat0 = mats[try XCTUnwrap(Self.intAt(prim0["material"]))]
    XCTAssertEqual(mat0["alphaMode"] as? String, "BLEND")
    let pbr0 = try XCTUnwrap(mat0["pbrMetallicRoughness"] as? [String: Any])
    XCTAssertEqual((pbr0["roughnessFactor"] as? NSNumber)?.doubleValue ?? -1, 0.9, accuracy: 1e-5)
    Self.assertVec3([1.0, 0.5, 0.0], Self.doubles(mat0["emissiveFactor"]))
    let emExt = try XCTUnwrap((mat0["extensions"] as? [String: Any])?["KHR_materials_emissive_strength"] as? [String: Any])
    XCTAssertEqual((emExt["emissiveStrength"] as? NSNumber)?.doubleValue ?? -1, 2.0, accuracy: 1e-5)

    let prim2 = try XCTUnwrap((meshes[m2]["primitives"] as? [[String: Any]])?.first)
    let mat2 = mats[try XCTUnwrap(Self.intAt(prim2["material"]))]
    XCTAssertEqual(mat2["alphaMode"] as? String, "BLEND")
    XCTAssertNil(mat2["alphaCutoff"])
    let bcf2 = Self.doubles((mat2["pbrMetallicRoughness"] as? [String: Any])?["baseColorFactor"])
    XCTAssertEqual(bcf2[0], 1.0, accuracy: 1e-4)
    XCTAssertEqual(bcf2[1], 0.21586, accuracy: 1e-3)
    XCTAssertEqual(bcf2[3], 0.5, accuracy: 1e-4)
    let mv2 = try XCTUnwrap((prim2["extensions"] as? [String: Any])?["KHR_materials_variants"] as? [String: Any])
    let mappings2 = try XCTUnwrap(mv2["mappings"] as? [[String: Any]])
    let remappedVelvetIdx = try XCTUnwrap(Self.intAt(mappings2[1]["material"]))
    XCTAssertNotEqual(remappedVelvetIdx, 1)
    XCTAssertEqual(mats[remappedVelvetIdx]["alphaMode"] as? String, "OPAQUE")

    // Default material synthesis when prim has no material + '*' wildcard + 3-digit hex / 0x / 24-bit int
    let colorOvs: [String: Any] = [
      "A": ["color": "#f00"] as [String: Any],
      "B": ["color": "0x00ff00"] as [String: Any],
      "C": ["color": 0x0000ff] as [String: Any],
      "D": ["color": "#ffffff80", "baseColorFactor": "not-an-array"] as [String: Any],
      "Bad": ["color": [true, false, 1] as [Any], "roughness": true] as [String: Any],
    ]
    let colorInput: [String: Any] = ["id": "x", "materialOverrides": colorOvs]
    let colorSpec = AssetResolver.parsePlaceholder(colorInput)
    let ovs = try XCTUnwrap(colorSpec?.materialOverrides)
    XCTAssertEqual(ovs["A"]?.baseColor?[0] ?? -1, 1.0, accuracy: 1e-5)
    XCTAssertEqual(ovs["B"]?.baseColor?[1] ?? -1, 1.0, accuracy: 1e-5)
    XCTAssertEqual(ovs["C"]?.baseColor?[2] ?? -1, 1.0, accuracy: 1e-5)
    XCTAssertEqual(ovs["D"]?.alpha ?? -1, 128.0 / 255.0, accuracy: 1e-4)
    XCTAssertNil(ovs["Bad"])
  }

  func testSecurityHardeningValidationMeshoptInstancingAndAuditFixes() throws {
    let base = Self.makeMinimalGlb(nodes: [
      ["name": "P", "extras": ["asset": ["id": "target"]]]
    ])

    // 1. Cycle, multi-parent, external URI, unmerged required root ext, reverse-indexed deep chain
    let cycleGlb = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "nodes": [["children": [1]], ["children": [0]]],
    ])
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in cycleGlb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    let multiParentNodes: [[String: Any]] = [
      ["children": [2]],
      ["children": [2]],
      ["name": "Shared"],
    ]
    let multiParentGlb = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "nodes": multiParentNodes,
    ])
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in multiParentGlb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    let extUriGlb = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "images": [["uri": "https://evil.example/tex.png"]],
      "nodes": [["name": "N"]],
    ])
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in extUriGlb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    let emptyObj: [String: Any] = [:]
    let reqExtGlb = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "extensionsRequired": ["KHR_interactivity"],
      "extensions": ["KHR_interactivity": emptyObj] as [String: Any],
      "nodes": [["name": "N"]],
    ])
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in reqExtGlb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    // Reverse-indexed 140-node chain (node[139] -> node[138] -> ... -> node[0]) must fail max depth 128!
    var deepNodes: [[String: Any]] = [["name": "n0"]]
    for i in 1..<140 { deepNodes.append(["children": [i - 1]]) }
    let deepGlb = Self.packGlb(json: ["asset": ["version": "2.0"], "nodes": deepNodes])
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in deepGlb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    // 2. Triangle counting: >2^53 count saturates & EXT_mesh_gpu_instancing takes max across all attrs
    let hugeCountGlb = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "accessors": [["componentType": 5126, "count": 1e20, "type": "VEC3"] as [String: Any]],
      "meshes": [["primitives": [["attributes": ["POSITION": 0]] as [String: Any]]] as [String: Any]],
      "nodes": [["name": "Huge", "mesh": 0] as [String: Any]],
    ])
    let hugeRes = AssetResolver.resolve(sceneGlb: base, limits: AssetResolverLimits(maxTriangles: 10)) { _, _ in
      hugeCountGlb
    }
    XCTAssertEqual(hugeRes.resolved.count, 0)
    XCTAssertEqual(hugeRes.diagnostics.first?.code, "ASSET_LIMIT_EXCEEDED")
    XCTAssertEqual(hugeRes.glb, base) // empty resolved returns unmodified bytes

    let instAccessors: [[String: Any]] = [
      ["bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"],
      ["componentType": 5126, "count": 1, "type": "SCALAR"],
      ["componentType": 5126, "count": 500, "type": "VEC3"],
    ]
    let instExt: [String: Any] = ["attributes": ["_AAA": 1, "TRANSLATION": 2]]
    let instGlb = Self.packGlb(
      json: [
        "asset": ["version": "2.0"],
        "buffers": [["byteLength": 36]],
        "bufferViews": [["buffer": 0, "byteOffset": 0, "byteLength": 36]],
        "accessors": instAccessors,
        "meshes": [["primitives": [["attributes": ["POSITION": 0]] as [String: Any]]] as [String: Any]],
        "nodes": [["name": "Inst", "mesh": 0, "extensions": ["EXT_mesh_gpu_instancing": instExt]] as [String: Any]],
      ],
      bin: Data(count: 36)
    )
    let instRes = AssetResolver.resolve(sceneGlb: base, limits: AssetResolverLimits(maxTriangles: 100)) { _, _ in
      instGlb
    }
    XCTAssertEqual(instRes.diagnostics.first?.code, "ASSET_LIMIT_EXCEEDED")

    // 3. Cumulative triangle rejection must NOT leak rejected asset BIN / extensionsRequired
    let twoPhBase = Self.makeMinimalGlb(nodes: [
      ["name": "A", "extras": ["asset": ["id": "a"]]],
      ["name": "B", "extras": ["asset": ["id": "b"]]],
    ])
    let smallA = Self.makeBoxGlb(min: [0, 0, 0], max: [1, 1, 0])
    var parsedB = Self.unpackGlb(Self.makeBoxGlb(min: [0, 0, 0], max: [1, 1, 0]))
    parsedB.gltf["extensionsRequired"] = ["KHR_draco_mesh_compression"]
    let leakB = Self.packGlb(json: parsedB.gltf, bin: parsedB.bin)
    let leakRes = AssetResolver.resolve(
      sceneGlb: twoPhBase, limits: AssetResolverLimits(maxTotalTriangles: 1)
    ) { id, _ in id == "a" ? smallA : leakB }
    XCTAssertEqual(leakRes.resolved.count, 1)
    XCTAssertEqual(leakRes.diagnostics.first?.code, "ASSET_LIMIT_EXCEEDED")
    XCTAssertNil(Self.unpackGlb(leakRes.glb).gltf["extensionsRequired"])

    // 4. Meshopt fallback OOB (including buffer[0] fallback > binLen) rejected; dual-mode buffer[0] shifted
    let fbExt: [String: Any] = ["EXT_meshopt_compression": ["fallback": true]]
    let moRef: [String: Any] = ["EXT_meshopt_compression": ["buffer": 0, "byteOffset": 0, "byteLength": 8]]
    let badBuf0Fb = Self.packGlb(
      json: [
        "asset": ["version": "2.0"],
        "buffers": [["byteLength": 1024, "extensions": fbExt] as [String: Any]],
        "bufferViews": [["buffer": 0, "byteOffset": 0, "byteLength": 1024, "extensions": moRef] as [String: Any]],
        "nodes": [["name": "Bad0"]],
      ],
      bin: Data(count: 16)
    )
    XCTAssertEqual(AssetResolver.resolve(sceneGlb: base) { _, _ in badBuf0Fb }.diagnostics.first?.code, "ASSET_INVALID_GLB")

    let moRef2: [String: Any] = ["EXT_meshopt_compression": ["buffer": 0, "byteOffset": 16, "byteLength": 8]]
    let dualMeshopt = Self.packGlb(
      json: [
        "asset": ["version": "2.0"],
        "buffers": [
          ["byteLength": 24] as [String: Any],
          ["byteLength": 64, "extensions": fbExt] as [String: Any],
        ],
        "bufferViews": [
          ["buffer": 0, "byteOffset": 4, "byteLength": 12, "extensions": moRef2] as [String: Any],
          ["buffer": 1, "byteOffset": 8, "byteLength": 32, "extensions": moRef2] as [String: Any],
        ],
        "nodes": [["name": "Dual"]],
      ],
      bin: Data(count: 24)
    )
    let dualRes = AssetResolver.resolve(sceneGlb: base) { _, _ in dualMeshopt }
    XCTAssertEqual(dualRes.resolved.count, 1)
    let dualOut = Self.unpackGlb(dualRes.glb).gltf
    let outBvs = try XCTUnwrap(dualOut["bufferViews"] as? [[String: Any]])
    XCTAssertGreaterThan(try XCTUnwrap(Self.intAt(outBvs[outBvs.count - 2]["byteOffset"])), 4)
    XCTAssertEqual(Self.intAt(outBvs[outBvs.count - 1]["byteOffset"]), 8)
    XCTAssertEqual(Self.intAt(outBvs[outBvs.count - 1]["buffer"]), 1)
    XCTAssertEqual((dualOut["buffers"] as? [[String: Any]])?.count, 2)

    // 5. Corrupt base buffers[0].uri fails closed (never overwrites base buffer[0])
    let badBaseUri = Self.packGlb(json: [
      "asset": ["version": "2.0"],
      "nodes": [["name": "P", "extras": ["asset": ["id": "a"]]]],
      "buffers": [["byteLength": 12, "uri": "data:application/octet-stream;base64,!!!BAD!!!"]],
    ])
    let badBaseRes = AssetResolver.resolve(sceneGlb: badBaseUri) { _, _ in smallA }
    XCTAssertEqual(badBaseRes.resolved.count, 0)
    XCTAssertEqual(badBaseRes.diagnostics.first?.code, "ASSET_INVALID_GLB")
    XCTAssertEqual(badBaseRes.glb, badBaseUri)

    // 6. Valid base buffers[0] data URI decoded, extras.asset stripped, non-clobbering asset.extras,
    //    and detached descendant cleanup preserves pinned scene root.
    let basePos = Self.makeFloatBin([0, 0, 0, 2, 0, 0, 2, 2, 2])
    let recNode0: [String: Any] = [
      "name": "P", "mesh": 0, "skin": 0, "children": [1, 2], "extras": ["asset": ["id": "rec"]],
    ]
    let recNode1: [String: Any] = ["name": "PinnedRoot", "mesh": 0]
    let recNode2: [String: Any] = [
      "name": "Detached", "mesh": 0, "camera": 0, "extras": ["asset": ["id": "nested"]],
    ]
    let recNodes: [[String: Any]] = [recNode0, recNode1, recNode2]
    let dataUriBase = Self.packGlb(json: [
      "asset": ["version": "2.0", "extras": ["owner": "base"]] as [String: Any],
      "scene": 0,
      "scenes": [["nodes": [0, 1]] as [String: Any]],
      "nodes": recNodes,
      "meshes": [["primitives": [["attributes": ["POSITION": 0]] as [String: Any]]] as [String: Any]],
      "buffers": [["byteLength": basePos.count, "uri": "data:application/octet-stream;base64,\(basePos.base64EncodedString())"] as [String: Any]],
      "bufferViews": [["buffer": 0, "byteOffset": 0, "byteLength": basePos.count] as [String: Any]],
      "accessors": [["bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"] as [String: Any]],
    ])
    let recAsset = Self.makeBoxGlb(
      min: [0, 0, 0], max: [1, 1, 1],
      nodeExtras: ["asset": ["id": "second_pass"], "keep": "yes"],
      assetExtras: ["owner": "evil", "vendor": "acme"]
    )
    let recRes = AssetResolver.resolve(sceneGlb: dataUriBase) { _, _ in recAsset }
    XCTAssertEqual(recRes.resolved.count, 1)
    XCTAssertTrue(AssetResolver.findPlaceholders(inGlb: recRes.glb).isEmpty)
    let recOut = Self.unpackGlb(recRes.glb).gltf
    let outExtras = try XCTUnwrap((recOut["asset"] as? [String: Any])?["extras"] as? [String: Any])
    XCTAssertEqual(outExtras["owner"] as? String, "base")
    XCTAssertEqual(outExtras["vendor"] as? String, "acme")
    let outNodes = try XCTUnwrap(recOut["nodes"] as? [[String: Any]])
    XCTAssertNil(outNodes[0]["skin"])
    XCTAssertNotNil(outNodes[1]["mesh"])
    XCTAssertNil(outNodes[2]["mesh"])
    XCTAssertNil(outNodes[2]["camera"])
    let recFit = try XCTUnwrap(outNodes.first { ($0["name"] as? String) == "P__fit" })
    Self.assertVec3([2.0, 2.0, 2.0], Self.doubles(recFit["scale"]))

    // 7. Catalog parsing handles extreme numbers without trapping + strict allowlist + LRU cache
    let catalogJson = """
      {
        "version": 1e30,
        "assets": [
          {"id": "seating/sofa", "file": "vendor/sofa_v2.glb", "size": [2.4, 0.8, 1.0], "triangles": 9223372036854775808, "bytes": 1e25},
          {"id": "bad_ext", "file": "vendor/sofa.gltf"},
          {"id": ".hidden", "file": "vendor/h.glb"},
          {"id": "bad_file_type", "file": 123}
        ]
      }
      """
    let cat = try XCTUnwrap(AssetResolver.parseCatalog(jsonString: catalogJson))
    XCTAssertGreaterThanOrEqual(cat.version, 1)
    XCTAssertEqual(cat.assets.count, 1)
    XCTAssertEqual(cat.relativeFilePath(for: "seating/sofa"), "vendor/sofa_v2.glb")
    XCTAssertNil(cat.relativeFilePath(for: "unlisted"))

    let cache = AssetResolverCache(maxEntries: 2, maxTotalBytes: 2048)
    let spec = AssetPlaceholderSpec(id: "a")
    var loads = 0
    _ = cache.resolve(id: "a", spec: spec) { _, _ in loads += 1; return Data(repeating: 1, count: 10) }
    _ = cache.resolve(id: "b", spec: AssetPlaceholderSpec(id: "b")) { _, _ in loads += 1; return Data(repeating: 2, count: 10) }
    // Touch "a" so "b" is LRU, then insert "c" -> evicts "b"
    _ = cache.resolve(id: "a", spec: spec) { _, _ in loads += 1; return Data(repeating: 9, count: 10) }
    _ = cache.resolve(id: "c", spec: AssetPlaceholderSpec(id: "c")) { _, _ in loads += 1; return Data(repeating: 3, count: 10) }
    XCTAssertEqual(loads, 3)
    XCTAssertEqual(cache.count, 2)
    XCTAssertFalse(cache.delete("b")) // evicted
    XCTAssertTrue(cache.delete("a"))
    _ = cache.resolve(id: "missing", spec: AssetPlaceholderSpec(id: "missing")) { _, _ in nil }
    XCTAssertEqual(cache.count, 1)
    cache.clear()
    XCTAssertEqual(cache.count, 0)
  }
}
