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

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase G8 cross-platform domain semantic node tests (Industrial, Science, Electronics).
final class SemanticDomainTypesG8Tests: XCTestCase {

  private func parse(_ s: String) throws -> [String: Any] {
    let data = try XCTUnwrap(s.data(using: .utf8))
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  func testAllTenDomainTypesRegistered() throws {
    let doc = SemanticSceneDocument(documentId: "ios_g8_types")
    let res = try parse(doc.call("{\"op\":\"listTypes\"}"))
    let types = Set(res["result"] as? [String] ?? [])
    for expected in [
      "industrial.pump",
      "industrial.valve",
      "industrial.pipeRun",
      "industrial.conveyor",
      "science.moleculeDataset",
      "science.representation",
      "science.scalarField",
      "electronics.pcbBoard",
      "electronics.connector",
      "electronics.wire",
    ] {
      XCTAssertTrue(types.contains(expected), "Missing semantic type \(expected)")
    }
  }

  func testIndustrialPumpMoveUpdatesPipeRunAndCompiles() async throws {
    let doc = SemanticSceneDocument(documentId: "ios_g8_ind")
    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "pump_1", "type": "industrial.pump", "props": {"suctionSize": "DN80", "dischargeSize": "DN50"}, "transform": {"position": [0, 0, 0]}}},
          {"op": "addNode", "node": {"id": "valve_1", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50"}, "transform": {"position": [2.2, 0.7, 0.2]}}},
          {"op": "addNode", "node": {
            "id": "pipe_1",
            "type": "industrial.pipeRun",
            "props": {"size": "DN50", "flangedEnds": true},
            "relationships": [
              {"kind": "attachedTo", "targetId": "pump_1", "childFrame": "start", "parentFrame": "discharge"},
              {"kind": "attachedTo", "targetId": "valve_1", "childFrame": "end", "parentFrame": "inlet"}
            ]
          }},
          {"op": "addNode", "node": {"id": "conv_1", "type": "industrial.conveyor", "props": {"kind": "roller", "length": 2.5}, "transform": {"position": [0, 0, -1.5]}}}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)

    let r2 = try parse(doc.call("""
      {"op":"apply","baseRevision":1,"ops":[{"op":"setTransform","id":"pump_1","transform":{"position":[0.7,0.2,-0.3]}}]}
      """))
    XCTAssertEqual(r2["ok"] as? Bool, true)
    let script = doc.toScript()
    XCTAssertTrue(script.contains("CentrifugalPumpGeometry"))
    XCTAssertTrue(script.contains("PipeRunGeometry"))
    XCTAssertTrue(script.contains("scene.updateMatrixWorld(true)"))
    XCTAssertTrue(script.contains("0.7, 0.2, -0.3"))

    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 1000)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "pipe_1"))
    XCTAssertNotNil(session.nodeIndex(named: "pump_1"))
    XCTAssertNotNil(session.nodeIndex(named: "conv_1"))
  }

  func testScienceRepresentationSwitchPreservesAtomIdsAndCompiles() async throws {
    let doc = SemanticSceneDocument(documentId: "ios_g8_sci")
    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {
            "id": "heme_ds",
            "type": "science.moleculeDataset",
            "props": {"preset": "ethanol", "structureId": "1MBN-HEM"},
            "dataset": {
              "atoms": [
                {"id": "A:HEM1:FE", "element": "Fe", "position": [0, 0, 0]},
                {"id": "A:HEM1:NA", "element": "N", "position": [2, 0, 0]},
                {"id": "A:HEM1:NB", "element": "N", "position": [0, 2, 0]}
              ],
              "bonds": [[0, 1], [0, 2]],
              "caPoints": [[-2, 0, 0], [0, 1, 0.5], [2, 0, 0]]
            }
          }},
          {"op": "addNode", "node": {
            "id": "heme_rep",
            "type": "science.representation",
            "props": {"style": "ball-and-stick", "scale": 0.1},
            "relationships": [{"kind": "associatedWith", "targetId": "heme_ds"}]
          }},
          {"op": "addNode", "node": {
            "id": "iso_1",
            "type": "science.scalarField",
            "props": {"preset": "gyroid", "resolution": 10, "unit": "e/A^3"},
            "transform": {"position": [1.5, 0, 0]}
          }}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)
    let bsScript = doc.toScript()
    XCTAssertTrue(bsScript.contains("createMoleculeGroup"))
    XCTAssertTrue(bsScript.contains("A:HEM1:FE"))
    let bsGlb = try await doc.compile()
    XCTAssertGreaterThan(bsGlb.count, 1000)

    let r2 = try parse(doc.call("""
      {"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"heme_rep","props":{"style":"ribbon","colorScheme":"secondary"}}]}
      """))
    XCTAssertEqual(r2["ok"] as? Bool, true)
    let ribScript = doc.toScript()
    XCTAssertTrue(ribScript.contains("RibbonGeometry"))
    XCTAssertTrue(ribScript.contains("A:HEM1:FE"))
    XCTAssertTrue(ribScript.contains("A:HEM1:NA"))
    XCTAssertTrue(ribScript.contains("A:HEM1:NB"))
    let ribGlb = try await doc.compile()
    XCTAssertGreaterThan(ribGlb.count, 1000)
  }

  func testElectronicsConnectorMoveWireNetAndAtomicRollback() async throws {
    let doc = SemanticSceneDocument(documentId: "ios_g8_elec")
    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "pcb_1", "type": "electronics.pcbBoard", "props": {"width": 0.1, "depth": 0.08}}},
          {"op": "addNode", "node": {"id": "j1", "type": "electronics.connector", "props": {"kind": "jst-xh", "poles": 4, "designator": "J1", "net": "SPI_SCK"}, "transform": {"position": [-0.03, 0.002, 0]}, "relationships": [{"kind": "containedBy", "targetId": "pcb_1"}]}},
          {"op": "addNode", "node": {"id": "j2", "type": "electronics.connector", "props": {"kind": "jst-xh", "poles": 4, "designator": "J2", "net": "SPI_SCK"}, "transform": {"position": [0.03, 0.002, 0]}, "relationships": [{"kind": "containedBy", "targetId": "pcb_1"}]}},
          {"op": "addNode", "node": {
            "id": "wire_sck",
            "type": "electronics.wire",
            "props": {"archHeight": 0.012, "net": "SPI_SCK"},
            "relationships": [
              {"kind": "attachedTo", "targetId": "j1", "childFrame": "from", "parentFrame": "mate"},
              {"kind": "attachedTo", "targetId": "j2", "childFrame": "to", "parentFrame": "mate"}
            ]
          }}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)

    // Mid-batch invalid poles (999 > 16) rolls back net edit
    let fail = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 1,
        "ops": [
          {"op": "updateProps", "id": "wire_sck", "props": {"net": "BROKEN"}},
          {"op": "updateProps", "id": "j1", "props": {"poles": 999}}
        ]
      }
      """))
    XCTAssertEqual(fail["ok"] as? Bool, false)
    XCTAssertEqual(doc.currentRevision, 1)

    let move = try parse(doc.call("""
      {"op":"apply","baseRevision":1,"ops":[{"op":"setTransform","id":"j2","transform":{"position":[0.045,0.002,0.02]}}]}
      """))
    XCTAssertEqual(move["ok"] as? Bool, true)
    let script = doc.toScript()
    XCTAssertTrue(script.contains("WireHarnessGeometry"))
    XCTAssertTrue(script.contains("SPI_SCK"))
    XCTAssertTrue(script.contains("0.045, 0.002, 0.02"))

    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 1000)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "wire_sck"))
  }

  func testZeroOneNumericBridgingEnumAndInjectionHardening() async throws {
    let doc = SemanticSceneDocument(documentId: "ios_g8\nevil()\u{2028}")
    // JSON 0 and 1 on numeric/vec3 fields MUST succeed on Apple platforms (NSNumber/CFBoolean distinction)
    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "v_zero", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50", "openFraction": 0, "includeActuator": false}}},
          {"op": "addNode", "node": {"id": "v_one", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50", "openFraction": 1, "includeActuator": true}}},
          {"op": "addNode", "node": {"id": "w_zero", "type": "electronics.wire", "props": {"from": [0, 0.002, 0], "to": [0.03, 0.002, 0], "archHeight": 0, "net": "GND"}}},
          {"op": "addNode", "node": {"id": "sf_zero", "type": "science.scalarField", "props": {"preset": "gyroid", "isoLevel": 0, "bounds": 1, "resolution": 10, "colormap": "plddt"}}}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)

    // Boolean passed as number (0/1) or number passed as bool (true) MUST be rejected
    let badBool = try parse(doc.call("""
      {"op":"apply","ops":[{"op":"updateProps","id":"v_zero","props":{"includeActuator":1}}]}
      """))
    XCTAssertEqual(badBool["ok"] as? Bool, false)
    let badNum = try parse(doc.call("""
      {"op":"apply","ops":[{"op":"updateProps","id":"v_zero","props":{"openFraction":true}}]}
      """))
    XCTAssertEqual(badNum["ok"] as? Bool, false)
    let badEnum = try parse(doc.call("""
      {"op":"apply","ops":[{"op":"updateProps","id":"sf_zero","props":{"colormap":"grayscale"}}]}
      """))
    XCTAssertEqual(badEnum["ok"] as? Bool, false)
    let badMat = try parse(doc.call("""
      {"op":"apply","ops":[{"op":"setMaterial","id":"sf_zero","material":{"roughness":"0.5});evil();({"}}]}
      """))
    XCTAssertEqual(badMat["ok"] as? Bool, false)

    let script = doc.toScript()
    let firstLine = script.components(separatedBy: "\n").first ?? ""
    XCTAssertTrue(firstLine.hasPrefix("// SemanticDocument"))
    XCTAssertFalse(script.contains("\u{2028}"))
    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 500)
  }
}
