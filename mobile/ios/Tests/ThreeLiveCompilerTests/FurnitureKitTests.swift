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

/// Cross-platform parity tests for `kit-furniture` (`THREE.Furniture`) and its
/// pluggable Layer 4 semantic domain pack (`SemanticDomainTypePacks.furniture`).
final class FurnitureKitTests: XCTestCase {

  private func parse(_ s: String) throws -> [String: Any] {
    let data = try XCTUnwrap(s.data(using: .utf8))
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  private static let furnitureScript = """
    const sofaG = new THREE.Furniture.SofaGeometry({ seats: 3, detail: 'low' });
    const sofa = new THREE.Mesh(sofaG, THREE.Furniture.materials(sofaG));
    sofa.name = 'FurnSofa';
    scene.add(sofa);

    const loungeG = new THREE.Furniture.LoungeChairGeometry({ type: 'chaise', detail: 'low' });
    const lounge = new THREE.Mesh(loungeG, THREE.Furniture.materials(loungeG));
    lounge.name = 'FurnChaise';
    lounge.position.set(3, 0, 0);
    scene.add(lounge);

    const bedG = new THREE.Furniture.BedGeometry({ size: 'queen', detail: 'low' });
    const bed = new THREE.Mesh(bedG, THREE.Furniture.materials(bedG));
    bed.name = 'FurnBed';
    bed.position.set(-3, 0, 0);
    scene.add(bed);

    const ns = THREE.Furniture.createNightstandGroup({ name: 'FurnNightstand', detail: 'low' });
    ns.position.set(-4.3, 0, -0.6);
    scene.add(ns);

    const dining = THREE.Furniture.createDiningSet({ name: 'FurnDining', chairCount: 4, detail: 'low' });
    dining.position.set(0, 0, 3);
    scene.add(dining);

    const deskG = new THREE.Furniture.DeskGeometry({ base: 'panel', detail: 'low' });
    const desk = new THREE.Mesh(deskG, THREE.Furniture.materials(deskG));
    desk.name = 'FurnDesk';
    desk.position.set(3, 0, 3);
    scene.add(desk);

    const stoolG = new THREE.Furniture.StoolGeometry({ base: 'pedestal', detail: 'low' });
    const stool = new THREE.Mesh(stoolG, THREE.Furniture.materials(stoolG));
    stool.name = 'FurnStool';
    stool.position.set(-3, 0, 3);
    scene.add(stool);

    const credenza = THREE.Furniture.createCredenzaGroup({ name: 'FurnCredenza', bays: 3, detail: 'low' });
    credenza.position.set(0, 0, -3);
    scene.add(credenza);

    const rugG = new THREE.Furniture.RugGeometry({ width: 2.2, depth: 1.6, detail: 'low' });
    const rug = new THREE.Mesh(rugG, THREE.Furniture.materials(rugG));
    rug.name = 'FurnRug';
    scene.add(rug);

    const lamp = THREE.Furniture.createLampGroup({ name: 'FurnLamp', mount: 'table', detail: 'low' });
    THREE.Frames.attach(lamp, 'base', ns, 'top');

    const planter = THREE.Furniture.createPlanter(
      { name: 'FurnPlanter', plant: { kind: 'shrub', detail: 'low' }, detail: 'low' },
      { ceramic: 0xeae5dc, bark: 0x5a4230, foliage: 0x2f5e32 }
    );
    planter.position.set(1.8, 0, -2.5);
    scene.add(planter);
    """

  func testFurnitureKitCompilesAllConstructorsAndHelpers() async throws {
    let glb = try await ThreeCompiler.compile(Self.furnitureScript)
    XCTAssertGreaterThan(glb.count, 3000, "Compiled furniture GLB should be non-trivial")

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    for name in [
      "FurnSofa", "FurnChaise", "FurnBed", "FurnNightstand", "FurnDining",
      "FurnDesk", "FurnStool", "FurnCredenza", "FurnRug", "FurnLamp", "FurnPlanter",
    ] {
      XCTAssertNotNil(session.nodeIndex(named: name), "Missing furniture node \(name)")
    }

    // Verify FurnLamp stays upright via Frames.attach and FurnPlanter forwarded green foliage + brown bark
    if let jsonLen = glb.count >= 20 ? Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) }) : nil,
       glb.count >= 20 + jsonLen,
       let gltf = try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any],
       let nodes = gltf["nodes"] as? [[String: Any]],
       let meshes = gltf["meshes"] as? [[String: Any]],
       let materials = gltf["materials"] as? [[String: Any]] {
      if let lampNode = nodes.first(where: { ($0["name"] as? String) == "FurnLamp" }),
         let rot = lampNode["rotation"] as? [Double], rot.count == 4 {
        let upY = 1.0 - 2.0 * (rot[0] * rot[0] + rot[2] * rot[2])
        XCTAssertGreaterThan(upY, 0.99, "FurnLamp must remain upright when attached via Frames.attach")
      }
      if let plantNode = nodes.first(where: { ($0["name"] as? String) == "FurnPlanter_plant" }),
         let meshIdx = plantNode["mesh"] as? Int, meshIdx < meshes.count,
         let prims = meshes[meshIdx]["primitives"] as? [[String: Any]], prims.count == 2,
         let fMat = prims[0]["material"] as? Int, let bMat = prims[1]["material"] as? Int,
         let fPbr = materials[fMat]["pbrMetallicRoughness"] as? [String: Any],
         let bPbr = materials[bMat]["pbrMetallicRoughness"] as? [String: Any],
         let fCol = fPbr["baseColorFactor"] as? [Double], fCol.count >= 3,
         let bCol = bPbr["baseColorFactor"] as? [Double], bCol.count >= 3 {
        XCTAssertGreaterThan(fCol[1], fCol[0] * 2.0, "FurnPlanter foliage should be green (0x2f5e32)")
        XCTAssertGreaterThan(bCol[0], bCol[1] * 1.5, "FurnPlanter bark should be brown (0x5a4230)")
      } else {
        XCTFail("Unable to inspect FurnPlanter_plant materials in compiled GLB")
      }
    } else {
      XCTFail("Unable to parse compiled furniture GLB JSON")
    }
  }

  func testFurnitureSemanticPackRegistersAndCompiles() async throws {
    let doc = try SemanticSceneDocument(
      documentId: "ios_furniture_doc",
      domainPacks: SemanticDomainTypePacks.all
    )
    let typesRes = try parse(doc.call("{\"op\":\"listTypes\"}"))
    let types = Set(typesRes["result"] as? [String] ?? [])
    let expectedTypes = [
      "furniture.sofa", "furniture.loungeChair", "furniture.bed", "furniture.nightstand",
      "furniture.table", "furniture.chair", "furniture.desk", "furniture.stool",
      "furniture.credenza", "furniture.rug", "furniture.lamp", "furniture.planter",
    ]
    for expected in expectedTypes {
      XCTAssertTrue(types.contains(expected), "Missing semantic type \(expected)")
    }

    let applyRes = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "sofa1", "type": "furniture.sofa", "props": {"seats": 3, "detail": "low"}}},
          {"op": "addNode", "node": {"id": "lounge1", "type": "furniture.loungeChair", "props": {"type": "accent", "detail": "low"}, "transform": {"position": [2, 0, 0]}}},
          {"op": "addNode", "node": {"id": "bed1", "type": "furniture.bed", "props": {"size": "queen", "detail": "low"}, "transform": {"position": [-3, 0, 0]}}},
          {"op": "addNode", "node": {"id": "ns1", "type": "furniture.nightstand", "props": {"storage": "two-drawer", "detail": "low"}, "transform": {"position": [-4.2, 0, -0.6]}}},
          {"op": "addNode", "node": {"id": "table1", "type": "furniture.table", "props": {"topShape": "oval", "base": "pedestal", "detail": "low"}, "transform": {"position": [0, 0, 2]}}},
          {"op": "addNode", "node": {"id": "chair1", "type": "furniture.chair", "props": {"base": "tapered-leg", "back": "crest", "detail": "low"}, "transform": {"position": [0, 0, 2.8]}}},
          {"op": "addNode", "node": {"id": "desk1", "type": "furniture.desk", "props": {"base": "panel", "detail": "low"}, "transform": {"position": [3, 0, 2]}}},
          {"op": "addNode", "node": {"id": "stool1", "type": "furniture.stool", "props": {"base": "pedestal", "detail": "low"}, "transform": {"position": [-2, 0, 2]}}},
          {"op": "addNode", "node": {"id": "credenza1", "type": "furniture.credenza", "props": {"bays": 3, "detail": "low"}, "transform": {"position": [0, 0, -2.5]}}},
          {"op": "addNode", "node": {"id": "rug1", "type": "furniture.rug", "props": {"width": 2.4, "depth": 1.7, "detail": "low"}}},
          {"op": "addNode", "node": {"id": "lamp1", "type": "furniture.lamp", "props": {"mount": "table", "detail": "low"}, "transform": {"position": [-4.2, 0.56, -0.6]}}},
          {"op": "addNode", "node": {"id": "planter1", "type": "furniture.planter", "props": {"plant": "shrub", "detail": "low"}, "transform": {"position": [2.2, 0, -2]}}}
        ]
      }
      """))
    XCTAssertEqual(XRJSON.bool(applyRes["ok"]), true)

    let script = doc.toScript()
    XCTAssertTrue(script.contains("THREE.Furniture.SofaGeometry"))
    XCTAssertTrue(script.contains("THREE.Furniture.BedGeometry"))
    XCTAssertTrue(script.contains("THREE.Furniture.createPlanter"))

    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 3000)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "sofa1"))
    XCTAssertNotNil(session.nodeIndex(named: "bed1"))
    XCTAssertNotNil(session.nodeIndex(named: "planter1"))
  }
}
