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

  /// Cross-platform parity for `FenceGeometry` `doubleSided: true` good-neighbor mode:
  /// shared centered posts/rails/widened cap, doubled boards + skirt, and outward +Z/-Z
  /// shiplap backing groove faces on both GLB and USDZ.
  func testFenceGeometryDoubleSidedParity() async throws {
    let script = """
      const sOpts = {
        path: [[0, 0, 0], [4, 0, 0]],
        style: 'shiplap',
        orientation: 'vertical',
        postSide: 'back',
        skirtHeight: 0.16,
        height: 1.8,
        postSize: 0.10,
        thickness: 0.04,
        postSpacing: 2.0,
        detail: 'medium',
      };
      const vSingle = new THREE.Landscape.FenceGeometry(sOpts);
      const vDouble = new THREE.Landscape.FenceGeometry({ ...sOpts, doubleSided: true });
      if (vDouble.groups[1].count !== vSingle.groups[1].count) {
        throw new Error('posts/rails/cap should not be duplicated');
      }
      if (vDouble.groups[0].count !== vSingle.groups[0].count * 2) {
        throw new Error('boards should double');
      }
      if (vDouble.groups[2].count !== vSingle.groups[2].count * 2) {
        throw new Error('skirt should double');
      }
      const bg = vDouble.groups[3];
      const pos = vDouble.attributes.position.array;
      const idx = vDouble.index.array;
      let posZ = 0, negZ = 0;
      for (let t = 0; t < bg.count; t += 3) {
        const i0 = idx[bg.start + t] * 3, i1 = idx[bg.start + t + 1] * 3, i2 = idx[bg.start + t + 2] * 3;
        const zAvg = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
        const nz = (pos[i1] - pos[i0]) * (pos[i2 + 1] - pos[i0 + 1]) - (pos[i1 + 1] - pos[i0 + 1]) * (pos[i2] - pos[i0]);
        if (nz > 0 && zAvg > 0.01) posZ++;
        else if (nz < 0 && zAvg < -0.01) negZ++;
      }
      if (posZ !== 4 || negZ !== 4) {
        throw new Error('expected 4 +Z and 4 -Z backing tris, got ' + posZ + '/' + negZ);
      }
      const groupZ = (geo, gi) => {
        const g = geo.groups[gi];
        const p = geo.attributes.position.array;
        const ix = geo.index.array;
        let lo = Infinity, hi = -Infinity;
        for (let t = 0; t < g.count; t++) {
          const z = p[ix[g.start + t] * 3 + 2];
          if (z < lo) lo = z;
          if (z > hi) hi = z;
        }
        return [lo, hi];
      };
      const [dbMin, dbMax] = groupZ(vDouble, 0);
      const [dpMin, dpMax] = groupZ(vDouble, 1);
      if (Math.abs(dbMin + dbMax) > 1e-4 || Math.abs(dpMin + dpMax) > 1e-4) {
        throw new Error('doubleSided Z bounds not symmetric');
      }
      if (!(dpMin < dbMin - 0.005 && dpMax > dbMax + 0.005)) {
        throw new Error('widened top cap must overhang both board faces');
      }
      const vSingleMesh = new THREE.Mesh(
        vSingle,
        THREE.Landscape.materials(vSingle, { boards: 0xc2b9ac, posts: 0x3b3834, skirt: 0x5c4835, backing: 0x1e1c1a })
      );
      vSingleMesh.name = 'SingleShiplapFence';
      vSingleMesh.position.set(0, 0, -2);
      scene.add(vSingleMesh);
      const vMesh = new THREE.Mesh(
        vDouble,
        THREE.Landscape.materials(vDouble, { boards: 0xc2b9ac, posts: 0x3b3834, skirt: 0x5c4835, backing: 0x1e1c1a })
      );
      vMesh.name = 'DoubleShiplapFence';
      scene.add(vMesh);

      const bSingle = new THREE.Landscape.FenceGeometry({
        path: [[0, 0, 0], [4, 0, 0]],
        style: 'board',
        postSide: 'center',
        topCap: true,
        thickness: 0.03,
        postSpacing: 2.0,
        detail: 'low',
      });
      const bDouble = new THREE.Landscape.FenceGeometry({
        path: [[0, 0, 0], [4, 0, 0]],
        style: 'board',
        postSide: 'center',
        topCap: true,
        thickness: 0.03,
        postSpacing: 2.0,
        detail: 'low',
        doubleSided: true,
      });
      if (bDouble.groups[1].count !== bSingle.groups[1].count || bDouble.groups[0].count !== bSingle.groups[0].count * 2) {
        throw new Error('board doubleSided group counts mismatch');
      }
      const bSingleMesh = new THREE.Mesh(bSingle, THREE.Landscape.materials(bSingle, { boards: 0x8e6b48, posts: 0x3f3831 }));
      bSingleMesh.name = 'SingleBoardFence';
      bSingleMesh.position.set(0, 0, 2);
      scene.add(bSingleMesh);
      const bMesh = new THREE.Mesh(bDouble, THREE.Landscape.materials(bDouble, { boards: 0x8e6b48, posts: 0x3f3831 }));
      bMesh.name = 'DoubleBoardFence';
      bMesh.position.set(0, 0, 4);
      scene.add(bMesh);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "SingleShiplapFence"))
    XCTAssertNotNil(session.nodeIndex(named: "DoubleShiplapFence"))
    XCTAssertNotNil(session.nodeIndex(named: "SingleBoardFence"))
    XCTAssertNotNil(session.nodeIndex(named: "DoubleBoardFence"))

    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any])
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let accessors = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])

    func prims(named name: String) throws -> [[String: Any]] {
      let node = try XCTUnwrap(nodes.first { ($0["name"] as? String) == name })
      let meshIdx = try XCTUnwrap(node["mesh"] as? Int)
      return try XCTUnwrap(meshes[meshIdx]["primitives"] as? [[String: Any]])
    }

    func indexCount(for prim: [String: Any]) throws -> Int {
      let idxAcc = try XCTUnwrap(prim["indices"] as? Int)
      return try XCTUnwrap(accessors[idxAcc]["count"] as? Int)
    }

    func meshZBounds(for prim: [String: Any]) throws -> (Double, Double) {
      let attrs = try XCTUnwrap(prim["attributes"] as? [String: Any])
      let posIdx = try XCTUnwrap(attrs["POSITION"] as? Int)
      let mins = try XCTUnwrap((accessors[posIdx]["min"] as? [NSNumber])?.map { $0.doubleValue })
      let maxs = try XCTUnwrap((accessors[posIdx]["max"] as? [NSNumber])?.map { $0.doubleValue })
      XCTAssertEqual(mins.count, 3)
      XCTAssertEqual(maxs.count, 3)
      XCTAssertTrue(mins[2].isFinite && maxs[2].isFinite)
      return (mins[2], maxs[2])
    }

    let sPrims = try prims(named: "SingleShiplapFence")
    let dPrims = try prims(named: "DoubleShiplapFence")
    XCTAssertEqual(sPrims.count, 4)
    XCTAssertEqual(dPrims.count, 4, "Double-sided vertical shiplap with skirt should emit 4 primitives")
    XCTAssertEqual(try indexCount(for: dPrims[0]), try indexCount(for: sPrims[0]) * 2, "boards indices double")
    XCTAssertEqual(try indexCount(for: dPrims[1]), try indexCount(for: sPrims[1]), "posts/rails/cap indices match single-sided")
    XCTAssertEqual(try indexCount(for: dPrims[2]), try indexCount(for: sPrims[2]) * 2, "skirt indices double")
    XCTAssertEqual(try indexCount(for: dPrims[3]), 24, "backing emits 8 outward groove tris (24 indices) for 2 bays")
    let (sMinZ, sMaxZ) = try meshZBounds(for: sPrims[0])
    let (dMinZ, dMaxZ) = try meshZBounds(for: dPrims[0])
    XCTAssertEqual(dMinZ + dMaxZ, 0.0, accuracy: 1e-4, "Double-sided shiplap fence must be symmetric in Z")
    XCTAssertGreaterThan(dMaxZ - dMinZ, sMaxZ - sMinZ, "Double-sided shiplap cap/depth must widen vs single-sided")

    let bsPrims = try prims(named: "SingleBoardFence")
    let bdPrims = try prims(named: "DoubleBoardFence")
    XCTAssertEqual(bsPrims.count, 2, "Single-sided board fence should emit 2 primitives")
    XCTAssertEqual(bdPrims.count, 2, "Double-sided board fence should emit 2 primitives")
    XCTAssertEqual(try indexCount(for: bdPrims[0]), try indexCount(for: bsPrims[0]) * 2, "board fence boards double")
    XCTAssertEqual(try indexCount(for: bdPrims[1]), try indexCount(for: bsPrims[1]), "board fence posts/rails/cap not duplicated")
    let (bdMinZ, bdMaxZ) = try meshZBounds(for: bdPrims[0])
    XCTAssertEqual(bdMinZ + bdMaxZ, 0.0, accuracy: 1e-4, "Double-sided board fence must be symmetric in Z")

    let usdz = try await ThreeCompiler.compileUSDZ(script)
    let usda = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usda.contains("DoubleShiplapFence"))
    XCTAssertTrue(usda.contains("DoubleBoardFence"))
  }

  /// Default `createTree()` across all 6 habits auto-wires a single shared neutral
  /// `ProceduralTexture.bark` set (<= 3 images total) with per-habit tinting, `COLOR_0`
  /// basal vertex AO, calm botanical foliage tones with `[0.88, 0.84, 0.76]` roughness,
  /// and clean USDZ export.
  func testCreateTreeDefaultRealismPolishParity() async throws {
    let script = """
      const habits = ['spreading', 'oval', 'columnar', 'conifer', 'multi-stem', 'palm'];
      for (let i = 0; i < habits.length; i++) {
        const t = THREE.Landscape.createTree({ habit: habits[i], gnarl: 0.7, seed: 30 + i, detail: 'low' });
        t.name = 'Tree_' + habits[i];
        t.position.set(i * 6, 0, 0);
        scene.add(t);
      }
      """
    let glb = try await ThreeCompiler.compile(script)
    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any])
    let images = try XCTUnwrap(gltf["images"] as? [[String: Any]])
    XCTAssertEqual(images.count, 3, "6 tree habits must share 3 procedural bark images total")

    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let materials = try XCTUnwrap(gltf["materials"] as? [[String: Any]])
    let trunkNodes = nodes.filter { ($0["name"] as? String) == "Trunk" && $0["mesh"] != nil }
    XCTAssertEqual(trunkNodes.count, 6)
    for tn in trunkNodes {
      let meshIdx = try XCTUnwrap(tn["mesh"] as? Int)
      let prim = try XCTUnwrap((meshes[meshIdx]["primitives"] as? [[String: Any]])?.first)
      let attrs = try XCTUnwrap(prim["attributes"] as? [String: Any])
      XCTAssertNotNil(attrs["COLOR_0"], "Default procedural bark Trunk must keep COLOR_0 vertex AO")
      let mat = materials[try XCTUnwrap(prim["material"] as? Int)]
      let pbr = try XCTUnwrap(mat["pbrMetallicRoughness"] as? [String: Any])
      XCTAssertNotNil(pbr["baseColorTexture"])
      XCTAssertNotNil(mat["normalTexture"])
      XCTAssertNotNil(mat["occlusionTexture"])
    }

    let usdz = try await ThreeCompiler.compileUSDZ(script)
    let usda = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usda.contains("DiffuseTexture"))
    XCTAssertTrue(usda.contains("OcclusionTexture"))
  }

  /// Verifies default `barkUvScale` (1.25 m) and distinct deterministic per-limb bark UV phase
  /// offsets with exact integer `uReps` seam wrap on iOS `ThreeCompiler`.
  func testCreateTreeDefaultBarkUvScaleAndPerLimbOffsets() async throws {
    let script = """
      const cfg = {
        habit: 'spreading',
        height: 8,
        spread: 7,
        trunkDiameter: 1.2,
        limbs: [
          { azimuthDeg: 0, elevationDeg: 30, length: 3.2, radius: 0.24 },
          { azimuthDeg: 90, elevationDeg: 32, length: 3.0, radius: 0.22 },
          { azimuthDeg: 180, elevationDeg: 28, length: 3.1, radius: 0.23 },
          { azimuthDeg: 270, elevationDeg: 34, length: 2.9, radius: 0.21 },
        ],
        foliage: false,
        seed: 17,
        detail: 'low',
        maxTriangles: 1000,
      };
      const tree = THREE.Landscape.createTree(cfg);
      const uv = tree.children.find((c) => c.name === 'Trunk').geometry.attributes.uv.array;
      const trunkUReps = uv[6 * 2];
      if (Math.abs(uv[0]) > 1e-6 || trunkUReps !== 2) {
        throw new Error('Expected default barkUvScale=1.25 trunk uReps=2 at u0=0, got ' + uv[0] + ',' + trunkUReps);
      }
      const trunkVerts = 9 * 7;
      const limbVerts = 7 * 5;
      const origins = new Set();
      for (let i = 0; i < 4; i++) {
        const b = trunkVerts + i * limbVerts;
        const u0 = uv[b * 2], v0 = uv[b * 2 + 1], u1 = uv[(b + 4) * 2];
        const span = u1 - u0;
        if (Math.round(span) < 1 || Math.abs(span - Math.round(span)) > 1e-5) {
          throw new Error('Limb ' + i + ' UV seam wrap is not integer: ' + span);
        }
        origins.add(u0.toFixed(5) + ',' + v0.toFixed(5));
      }
      if (origins.size !== 4) {
        throw new Error('Expected 4 distinct per-limb UV origins, got ' + origins.size);
      }
      tree.name = 'OffsetUvOak';
      scene.add(tree);
      """
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 500)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    XCTAssertNotNil(session.nodeIndex(named: "OffsetUvOak"))
  }
}
