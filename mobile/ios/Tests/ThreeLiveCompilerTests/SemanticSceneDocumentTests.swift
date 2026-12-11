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

/// Phase N4 cross-platform Semantic Scene Document tests on iOS / visionOS.
final class SemanticSceneDocumentTests: XCTestCase {

  private func parse(_ s: String) throws -> [String: Any] {
    let data = try XCTUnwrap(s.data(using: .utf8))
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  func testTransactionsConflictCycleUndoRedoIsolationAndCompile() async throws {
    let doc = SemanticSceneDocument(documentId: "ios_doc")

    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "root_grp", "type": "core.group", "props": {}}},
          {"op": "addNode", "node": {
            "id": "box_1",
            "type": "core.box",
            "props": {"width": 1.2, "height": 0.8, "depth": 0.6},
            "transform": {"position": [0, 0.4, 0]},
            "relationships": [{"kind": "containedBy", "targetId": "root_grp"}]
          }}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)
    XCTAssertEqual(r1["revision"] as? Int, 1)
    XCTAssertTrue(doc.ownsNode("box_1"))

    // Stale baseRevision rejected
    let stale = try parse(doc.call("""
      {"op":"apply","baseRevision":0,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.0}}]}
      """))
    XCTAssertEqual(stale["ok"] as? Bool, false)
    XCTAssertEqual(stale["code"] as? String, "CONFLICT")

    // Cycle rejected atomically
    let cyc = try parse(doc.call("""
      {"op":"apply","baseRevision":1,"ops":[{"op":"setRelationships","id":"root_grp","relationships":[{"kind":"containedBy","targetId":"box_1"}]}]}
      """))
    XCTAssertEqual(cyc["ok"] as? Bool, false)
    XCTAssertEqual(cyc["code"] as? String, "CYCLE_ERROR")

    // Update, undo, redo
    _ = try parse(doc.call("""
      {"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"box_1","props":{"width":2.4}}]}
      """))
    let undo = try parse(doc.call("{\"op\":\"undo\"}"))
    XCTAssertEqual(undo["ok"] as? Bool, true)
    let afterUndo = try parse(doc.call("{\"op\":\"get\",\"id\":\"box_1\"}"))
    XCTAssertEqual(((afterUndo["result"] as? [String: Any])?["props"] as? [String: Any])?["width"] as? Double, 1.2)
    let redo = try parse(doc.call("{\"op\":\"redo\"}"))
    XCTAssertEqual(redo["ok"] as? Bool, true)

    // Serialize -> load into isolated docB
    let ser = try parse(doc.call("{\"op\":\"serialize\"}"))
    let docB = SemanticSceneDocument(documentId: "ios_doc_b")
    let loadRes = try parse(docB.call(try String(data: JSONSerialization.data(withJSONObject: ["op": "load", "json": ser["json"] as? String ?? ""]), encoding: .utf8)!))
    XCTAssertEqual(loadRes["ok"] as? Bool, true)
    _ = docB.call("{\"op\":\"apply\",\"ops\":[{\"op\":\"updateProps\",\"id\":\"box_1\",\"props\":{\"width\":5.0}}]}")
    let docAGet = try parse(doc.call("{\"op\":\"get\",\"id\":\"box_1\"}"))
    XCTAssertEqual(((docAGet["result"] as? [String: Any])?["props"] as? [String: Any])?["width"] as? Double, 2.4)

    // Live full-rebuild compile into XRLiveRuntimeSession
    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 500)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "box_1"))
  }

  func testDomainTypesWindowResizeGearTeethAndCabinetAttachedTo() async throws {
    let doc = SemanticSceneDocument(documentId: "n5_ios_doc")
    let r1 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 0,
        "ops": [
          {"op": "addNode", "node": {"id": "wall_1", "type": "architecture.wall", "props": {"length": 5.0, "height": 2.8}}},
          {"op": "addNode", "node": {
            "id": "win_1",
            "type": "architecture.window",
            "props": {"width": 1.2192, "height": 1.2192, "sillHeight": 0.9, "style": "arched", "arch": "semicircular"},
            "relationships": [{"kind": "hostedBy", "targetId": "wall_1"}]
          }},
          {"op": "addNode", "node": {"id": "gear_1", "type": "mechanical.spurGear", "props": {"teeth": 16, "module": 0.008}, "transform": {"position": [-3, 0.5, 0]}}},
          {"op": "addNode", "node": {"id": "cab_1", "type": "interior.cabinet", "props": {"width": 0.8}, "transform": {"position": [3, 0, 0]}}},
          {"op": "addNode", "node": {
            "id": "cab_2",
            "type": "interior.cabinet",
            "props": {"width": 0.6},
            "relationships": [{"kind": "attachedTo", "targetId": "cab_1", "childFrame": "left", "parentFrame": "right"}]
          }}
        ]
      }
      """))
    XCTAssertEqual(r1["ok"] as? Bool, true)

    let r2 = try parse(doc.call("""
      {
        "op": "apply",
        "baseRevision": 1,
        "ops": [
          {"op": "updateProps", "id": "win_1", "props": {"width": 1.3716, "height": 1.3716}},
          {"op": "updateProps", "id": "gear_1", "props": {"teeth": 24}}
        ]
      }
      """))
    XCTAssertEqual(r2["ok"] as? Bool, true)

    let glb = try await doc.compile()
    XCTAssertGreaterThan(glb.count, 4000)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "wall_1"))
    XCTAssertNotNil(session.nodeIndex(named: "win_1"))
    XCTAssertNotNil(session.nodeIndex(named: "gear_1"))
    XCTAssertNotNil(session.nodeIndex(named: "cab_1"))
    XCTAssertNotNil(session.nodeIndex(named: "cab_2"))
  }
}
