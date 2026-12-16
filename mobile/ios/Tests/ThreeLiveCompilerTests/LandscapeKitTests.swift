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

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Cross-platform parity tests for `kit-landscape` (`THREE.Landscape`) and its
/// pluggable Layer 4 semantic domain pack (`SemanticDomainTypePacks.landscape`).
final class LandscapeKitTests: XCTestCase {

  private func parse(_ s: String) throws -> [String: Any] {
    let data = try XCTUnwrap(s.data(using: .utf8))
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  private static let landscapeScript = """
    const mat = new THREE.MeshStandardMaterial({ color: 0x6b8e4e, roughness: 0.85 });

    const terrain = new THREE.Mesh(
      new THREE.Landscape.TerrainGeometry({
        width: 14,
        depth: 12,
        gradePoints: [[-7, 0, 6], [7, 0.8, -6]],
        detail: 'low',
      }),
      mat
    );
    terrain.name = 'LandTerrain';
    scene.add(terrain);

    const wall = new THREE.Mesh(
      new THREE.Landscape.RetainingWallGeometry({
        path: [[-4, 0, 1], [0, 0.2, 1.4], [4, 0.4, 1]],
        height: 0.8,
        detail: 'low',
      }),
      mat
    );
    wall.name = 'LandWall';
    scene.add(wall);

    const walk = new THREE.Mesh(
      new THREE.Landscape.PathGeometry({
        path: [[0, 0, 5], [0, 0.3, 0], [0, 0.6, -5]],
        width: 1.5,
        curb: true,
        detail: 'low',
      }),
      mat
    );
    walk.name = 'LandPath';
    scene.add(walk);

    const fenceGeo = new THREE.Landscape.FenceGeometry({
      path: [[-6, 0, 4], [-6, 0.5, -4]],
      style: 'shiplap',
      orientation: 'vertical',
      gradeMode: 'stepped',
      postSide: 'back',
      postEmbedDepth: 0.3,
      skirtHeight: 0.16,
      detail: 'low',
    });
    const fence = new THREE.Mesh(
      fenceGeo,
      THREE.Landscape.materials(fenceGeo, { boards: 0x8b6b4a, posts: 0x2c2e30, skirt: 0x5c4835 })
    );
    fence.name = 'LandFence';
    scene.add(fence);

    const oak = THREE.Landscape.createTree({
      habit: 'spreading',
      height: 7.0,
      spread: 6.5,
      trunkDiameter: 0.7,
      barkUvScale: 0.9,
      crown: { leafSize: 0.14, clearZones: [{ minX: 1.0, maxX: 5.0, clearHeight: 5.0 }] },
      seed: 11,
      detail: 'low',
    });
    oak.name = 'LandOak';
    oak.position.set(-3, 0, -2);
    scene.add(oak);

    const ferns = THREE.Landscape.createPlantPatch({
      kind: 'fern',
      radius: 1.4,
      count: 6,
      seed: 12,
      detail: 'low',
    });
    ferns.name = 'LandFerns';
    ferns.position.set(3, 0, 2);
    scene.add(ferns);
    """

  func testLandscapeKitCompilesAllConstructorsAndHelpers() async throws {
    let glb = try await ThreeCompiler.compile(Self.landscapeScript)
    XCTAssertGreaterThan(glb.count, 2000, "Compiled landscape GLB should be non-trivial")

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    for name in ["LandTerrain", "LandWall", "LandPath", "LandFence", "LandOak", "LandFerns"] {
      XCTAssertNotNil(session.nodeIndex(named: name), "Missing landscape node \(name)")
    }

    // Verify vertical shiplap fence with skirtHeight emits 4 primitives (boards, posts, skirt, backing)
    if let jsonLen = glb.count >= 20 ? Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) }) : nil,
       glb.count >= 20 + jsonLen,
       let gltf = try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any],
       let nodes = gltf["nodes"] as? [[String: Any]],
       let meshes = gltf["meshes"] as? [[String: Any]],
       let fenceNode = nodes.first(where: { ($0["name"] as? String) == "LandFence" }),
       let meshIdx = fenceNode["mesh"] as? Int,
       meshIdx < meshes.count,
       let prims = meshes[meshIdx]["primitives"] as? [[String: Any]] {
      XCTAssertEqual(prims.count, 4, "Vertical shiplap fence with skirtHeight should emit 4 primitives (boards, posts, skirt, backing)")
    } else {
      XCTFail("Unable to inspect LandFence primitives in compiled GLB")
    }

    // Verify LandOak Trunk emits neutral vertex-color AO (COLOR_0) with barkUvScale enabled
    if let jsonLen = glb.count >= 20 ? Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) }) : nil,
       glb.count >= 20 + jsonLen,
       let gltf = try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any],
       let nodes = gltf["nodes"] as? [[String: Any]],
       let meshes = gltf["meshes"] as? [[String: Any]],
       let oakNode = nodes.first(where: { ($0["name"] as? String) == "LandOak" }),
       let childIdxs = oakNode["children"] as? [Int],
       let trunkNode = childIdxs.compactMap({ $0 < nodes.count ? nodes[$0] : nil }).first(where: { ($0["name"] as? String) == "Trunk" }),
       let tMeshIdx = trunkNode["mesh"] as? Int,
       tMeshIdx < meshes.count,
       let tPrims = meshes[tMeshIdx]["primitives"] as? [[String: Any]],
       let attrs = tPrims.first?["attributes"] as? [String: Any] {
      XCTAssertNotNil(attrs["COLOR_0"], "createTree Trunk should emit vertex-color AO (COLOR_0)")
    } else {
      XCTFail("Unable to inspect LandOak Trunk primitive in compiled GLB")
    }
  }

  private static let texturedBarkScript = """
    const bark = new THREE.MeshStandardMaterial({
      ...THREE.ProceduralTexture.wood({ color: 0x6b4a32, scale: 6, seed: 3, normalStrength: 0 }),
      aoMap: null, // Exercise USDZ primvars:displayOcclusion fallback when no occlusionTexture is set
      roughness: 0.9,
    });
    const tree = THREE.Landscape.createTree(
      { habit: 'oval', height: 6, foliage: false, seed: 21, detail: 'low' },
      { bark }
    );
    tree.name = 'TexturedOak';
    scene.add(tree);
    """

  /// Custom textured bark keeps neutral COLOR_0 vertex AO (glTF COLOR_0 × baseColorTexture),
  /// texture images are stored as GLB BIN bufferViews, and USDZ wires the AO into
  /// UsdPreviewSurface `occlusion` via `primvars:displayOcclusion`.
  func testTexturedBarkKeepsVertexAOAndBufferViewImages() async throws {
    let glb = try await ThreeCompiler.compile(Self.texturedBarkScript)
    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any])
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let materials = try XCTUnwrap(gltf["materials"] as? [[String: Any]])
    let trunk = try XCTUnwrap(nodes.first { ($0["name"] as? String) == "Trunk" && $0["mesh"] != nil })
    let prim = try XCTUnwrap((meshes[try XCTUnwrap(trunk["mesh"] as? Int)]["primitives"] as? [[String: Any]])?.first)
    let attrs = try XCTUnwrap(prim["attributes"] as? [String: Any])
    XCTAssertNotNil(attrs["COLOR_0"], "Textured custom bark must keep COLOR_0 vertex AO")
    let mat = materials[try XCTUnwrap(prim["material"] as? Int)]
    let pbr = try XCTUnwrap(mat["pbrMetallicRoughness"] as? [String: Any])
    XCTAssertNotNil(pbr["baseColorTexture"], "Textured bark keeps its baseColorTexture")

    let images = try XCTUnwrap(gltf["images"] as? [[String: Any]])
    XCTAssertFalse(images.isEmpty)
    for img in images {
      XCTAssertNil(img["uri"], "GLB images must not use data: URIs")
      XCTAssertNotNil(img["bufferView"] as? Int)
      XCTAssertEqual(img["mimeType"] as? String, "image/png")
    }
    let jsonText = String(decoding: glb.subdata(in: 20..<(20 + jsonLen)), as: UTF8.self)
    XCTAssertFalse(jsonText.contains("data:image/"))

    let usdz = try await ThreeCompiler.compileUSDZ(Self.texturedBarkScript)
    let usda = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usda.contains("primvars:displayOcclusion"), "USDZ must carry bark vertex AO")
    XCTAssertTrue(usda.contains("VertexOcclusionReader.outputs:result"), "USDZ must wire AO into occlusion")
  }

  /// All 24 procedural presets (incl. asphalt, soil, turf) and packed orm.R cavity AO share
  /// occlusionTexture == metallicRoughnessTexture without extra images on iOS.
  func testProceduralPresets24AndPackedCavityAO() async throws {
    let script = """
      const all = THREE.ProceduralTexture.presets;
      if (all.length !== 24) throw new Error('expected 24 presets, got ' + all.length);
      const aoNames = ['wood','concrete','brick','fabric','rust','clapboard','shiplap','stucco','shingle','subwayTile','stackedTile','herringbone','hexTile','bark','asphalt','soil','turf'];
      if (aoNames.length !== 17) throw new Error('expected 17 AO presets');
      for (const n of aoNames) {
        const m = THREE.ProceduralTexture[n]({ size: 16, seed: 2, aoStrength: 0.8 });
        if (m.aoMap !== m.roughnessMap || m.aoMap !== m.metalnessMap) {
          throw new Error(n + ' missing shared ORM aoMap');
        }
        if (m.aoMapIntensity !== 0.8) throw new Error(n + ' missing aoMapIntensity');
      }
      for (const n of all) {
        if (!aoNames.includes(n) && THREE.ProceduralTexture[n]({ size: 16 }).aoMap !== undefined) {
          throw new Error(n + ' should not emit aoMap');
        }
      }
      const make = (name, preset, x) => {
        const mat = new THREE.MeshStandardMaterial(THREE.ProceduralTexture[preset]({ size: 16, seed: 3, repeat: [2, 2], aoStrength: 0.8 }));
        mat.name = name;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), mat);
        mesh.position.set(x, 0, 0);
        scene.add(mesh);
      };
      make('AsphaltMat', 'asphalt', -2);
      make('SoilMat', 'soil', 0);
      make('TurfMat', 'turf', 2);
      make('BrickMat', 'brick', 4);
      """
    let glb = try await ThreeCompiler.compile(script)
    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any])
    let materials = try XCTUnwrap(gltf["materials"] as? [[String: Any]])
    let images = try XCTUnwrap(gltf["images"] as? [[String: Any]])
    XCTAssertEqual(images.count, 12, "4 AO presets must emit 12 images total (zero extra AO PNGs)")
    for name in ["AsphaltMat", "SoilMat", "TurfMat", "BrickMat"] {
      let mat = try XCTUnwrap(materials.first { ($0["name"] as? String) == name })
      let pbr = try XCTUnwrap(mat["pbrMetallicRoughness"] as? [String: Any])
      let mrTex = try XCTUnwrap(pbr["metallicRoughnessTexture"] as? [String: Any])
      let mrIdx = try XCTUnwrap(mrTex["index"] as? Int)
      let occ = try XCTUnwrap(mat["occlusionTexture"] as? [String: Any])
      let occIdx = try XCTUnwrap(occ["index"] as? Int)
      let occStrength = try XCTUnwrap(occ["strength"] as? Double)
      XCTAssertEqual(occIdx, mrIdx, "\(name) must share ORM as occlusionTexture")
      XCTAssertEqual(occStrength, 0.8, accuracy: 1e-5)
    }
  }

  func testLandscapeSemanticPackRegistersAndCompiles() async throws {
    let doc = try SemanticSceneDocument(
      documentId: "ios_landscape_doc",
      domainPacks: SemanticDomainTypePacks.all
    )
    let typesRes = try parse(doc.call("{\"op\":\"listTypes\"}"))
    let types = Set(typesRes["result"] as? [String] ?? [])
    for expected in ["landscape.tree", "landscape.plantPatch", "landscape.terrain"] {
      XCTAssertTrue(types.contains(expected), "Missing semantic type \(expected)")
    }

    let applyRes = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "yard", "type": "landscape.terrain", "props": {"width": 16, "depth": 14, "detail": "low"}}},
          {"op": "addNode", "node": {"id": "oak", "type": "landscape.tree", "props": {"habit": "spreading", "height": 7.5, "spread": 6.5, "seed": 7, "detail": "low"}, "transform": {"position": [-3, 0, -2]}}},
          {"op": "addNode", "node": {"id": "ferns", "type": "landscape.plantPatch", "props": {"kind": "fern", "radius": 1.4, "count": 6, "seed": 9, "detail": "low"}, "transform": {"position": [2.5, 0, 1.5]}}}
        ]
      }
      """))
    XCTAssertEqual(applyRes["ok"] as? Bool, true)

    let script = doc.toScript()
    XCTAssertTrue(script.contains("THREE.Landscape.createTree"))
    XCTAssertTrue(script.contains("THREE.Landscape.createPlantPatch"))
    XCTAssertTrue(script.contains("THREE.Landscape.TerrainGeometry"))

    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 2000)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "yard"))
    XCTAssertNotNil(session.nodeIndex(named: "oak"))
    XCTAssertNotNil(session.nodeIndex(named: "ferns"))
  }
}
