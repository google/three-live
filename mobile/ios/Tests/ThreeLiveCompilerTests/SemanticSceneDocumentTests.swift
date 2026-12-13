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
    let doc = try SemanticSceneDocument(
      documentId: "n5_ios_doc",
      domainPacks: SemanticDomainTypePacks.all
    )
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

  func testPluggableDomainPacksAndCoreIsolation() throws {
    SemanticSceneDocument.clearDomainPacks()
    defer { SemanticSceneDocument.clearDomainPacks() }

    // 1. Default store exposes only core Layer 3 types and rejects Layer 4 types.
    let coreDoc = SemanticSceneDocument(documentId: "ios_core_only")
    let coreList = try parse(coreDoc.call("{\"op\":\"listTypes\"}"))
    XCTAssertEqual(coreList["result"] as? [String], ["core.box", "core.cylinder", "core.group"])
    let rej = try parse(coreDoc.call("""
      {"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"w1","type":"architecture.wall","props":{}}}]}
      """))
    XCTAssertEqual(rej["ok"] as? Bool, false)
    XCTAssertEqual(rej["code"] as? String, "UNKNOWN_TYPE")

    // 2. Selective single-pack opt-in.
    let mechOnly = try SemanticSceneDocument(
      documentId: "ios_mech_only",
      domainPacks: [SemanticDomainTypePacks.mechanical]
    )
    let mechTypes = Set((try parse(mechOnly.call("{\"op\":\"listTypes\"}")))["result"] as? [String] ?? [])
    XCTAssertTrue(mechTypes.contains("mechanical.spurGear"))
    XCTAssertFalse(mechTypes.contains("architecture.wall"))
    XCTAssertFalse(mechTypes.contains("industrial.pump"))

    // 3. Custom third-party pack: enumValues, defaultMaterial, endpointRouted, emitScript.
    let customPack = SemanticDomainPack(
      name: "acme.custom",
      types: [
        SemanticSceneDocument.TypeDefinition(
          type: "acme.conduit",
          typeVersion: 1,
          description: "Custom endpoint-routed conduit",
          fields: [
            SemanticSceneDocument.FieldSchema(
              name: "grade",
              kind: "string",
              defaultValue: "std",
              enumValues: ["std", "heavy"]
            ),
          ],
          defaultMaterial: SemanticSceneDocument.DefaultMaterial(
            color: 0x123456,
            roughness: 0.25,
            metalness: 0.8
          ),
          endpointRouted: true,
          emitScript: { ctx in
            let grade = ctx.props["grade"] as? String ?? "std"
            return [
              "const \(ctx.varName) = new THREE.Group(); \(ctx.varName).userData = {grade: \(SemanticSceneDocument.encodeJsonString(grade)), color: \(ctx.color), r: \(ctx.roughness), m: \(ctx.metalness)};"
            ]
          }
        ),
      ]
    )
    let customDoc = SemanticSceneDocument.core(documentId: "ios_custom")
    try customDoc.registerDomainPack(customPack)
    let desc = try parse(customDoc.call("{\"op\":\"describeType\",\"type\":\"acme.conduit\"}"))
    let fields = (desc["result"] as? [String: Any])?["fields"] as? [[String: Any]]
    XCTAssertEqual(fields?.first?["kind"] as? String, "enum")
    XCTAssertEqual(fields?.first?["values"] as? [String], ["std", "heavy"])

    let badEnum = try parse(customDoc.call("""
      {"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"invalid"}}}]}
      """))
    XCTAssertEqual(badEnum["ok"] as? Bool, false)
    XCTAssertEqual(badEnum["code"] as? String, "VALIDATION_ERROR")

    let okAdd = try parse(customDoc.call("""
      {"op":"apply","baseRevision":0,"ops":[
        {"op":"addNode","node":{"id":"anchor","type":"core.box","props":{}}},
        {"op":"addNode","node":{"id":"c1","type":"acme.conduit","props":{"grade":"heavy"},"transform":{"position":[9,8,7]},"relationships":[{"kind":"attachedTo","targetId":"anchor","childFrame":"start","parentFrame":"out"}]}}
      ]}
      """))
    XCTAssertEqual(okAdd["ok"] as? Bool, true)
    let script = customDoc.toScript()
    XCTAssertTrue(script.contains("grade: \"heavy\""))
    XCTAssertTrue(script.contains("r: 0.25, m: 0.8"))
    XCTAssertTrue(script.contains("color: \(0x123456)"))
    XCTAssertFalse(script.contains("THREE.Frames.attach"))
    XCTAssertFalse(script.contains("position.set(9.0, 8.0, 7.0)"))
    XCTAssertTrue(customDoc.unregisterType("  acme.conduit\u{FEFF} "))
    XCTAssertFalse(customDoc.unregisterType("acme.conduit"))

    // 4. Global registry: register, replace-in-place, core() isolation, unregister.
    try SemanticSceneDocument.registerDomainPack(customPack)
    try SemanticSceneDocument.registerDomainPack(
      SemanticDomainPack(
        name: "  acme.custom  ",
        types: [
          SemanticSceneDocument.TypeDefinition(
            type: "acme.beacon",
            typeVersion: 1,
            description: "Replacement",
            fields: []
          ),
        ]
      )
    )
    XCTAssertEqual(SemanticSceneDocument.registeredDomainPackNames, ["acme.custom"])
    let inherited = SemanticSceneDocument(documentId: "ios_inherits")
    let isolated = SemanticSceneDocument.core(documentId: "ios_isolated")
    let inhTypes = Set((try parse(inherited.call("{\"op\":\"listTypes\"}")))["result"] as? [String] ?? [])
    let isoTypes = (try parse(isolated.call("{\"op\":\"listTypes\"}")))["result"] as? [String]
    XCTAssertTrue(inhTypes.contains("acme.beacon"))
    XCTAssertFalse(inhTypes.contains("acme.conduit"))
    XCTAssertEqual(isoTypes, ["core.box", "core.cylinder", "core.group"])
    XCTAssertTrue(SemanticSceneDocument.unregisterDomainPack(named: "acme.custom"))
    XCTAssertFalse(SemanticSceneDocument.unregisterDomainPack(named: "acme.custom"))

    // 5. Validation + atomic pack registration + 64-pack cap.
    XCTAssertThrowsError(try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "   ", types: [])))
    XCTAssertThrowsError(try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "bad\0name", types: [])))
    XCTAssertThrowsError(
      try SemanticSceneDocument.registerDomainPack(
        SemanticDomainPack(name: String(repeating: "a", count: SemanticSceneDocument.maxDomainPackNameLength + 1), types: [])
      )
    )
    XCTAssertThrowsError(
      try SemanticSceneDocument(documentId: "ios_bad_init", domainPacks: [SemanticDomainPack(name: "", types: [])])
    )
    XCTAssertThrowsError(
      try isolated.registerDomainPack(
        SemanticDomainPack(
          name: "partial",
          types: [
            SemanticSceneDocument.TypeDefinition(type: "partial.ok", typeVersion: 1, description: "ok", fields: []),
            SemanticSceneDocument.TypeDefinition(type: "  ", typeVersion: 1, description: "bad", fields: []),
          ]
        )
      )
    )
    let isoAfter = Set((try parse(isolated.call("{\"op\":\"listTypes\"}")))["result"] as? [String] ?? [])
    XCTAssertFalse(isoAfter.contains("partial.ok"))

    SemanticSceneDocument.clearDomainPacks()
    for i in 0..<SemanticSceneDocument.maxDomainPacks {
      try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "cap.pack.\(i)", types: []))
    }
    XCTAssertThrowsError(
      try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "cap.pack.overflow", types: []))
    )
    XCTAssertNoThrow(
      try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "cap.pack.0", types: []))
    )

    // registerAll(into:) loads all 14 standard domain types + 3 core = 17.
    let fullDoc = SemanticSceneDocument.core(documentId: "ios_full")
    SemanticDomainTypePacks.registerAll(into: fullDoc)
    let fullTypes = (try parse(fullDoc.call("{\"op\":\"listTypes\"}")))["result"] as? [String] ?? []
    XCTAssertEqual(fullTypes.count, 17)

    // Atomic bulk global registration near 64-pack cap leaves zero partial registrations.
    SemanticSceneDocument.clearDomainPacks()
    for i in 0..<(SemanticSceneDocument.maxDomainPacks - 2) {
      try SemanticSceneDocument.registerDomainPack(SemanticDomainPack(name: "bulk.pre.\(i)", types: []))
    }
    XCTAssertThrowsError(try SemanticDomainTypePacks.registerAllAsDefaults())
    XCTAssertEqual(SemanticSceneDocument.registeredDomainPackNames.count, SemanticSceneDocument.maxDomainPacks - 2)

    // Duplicate normalized type name in a single pack is rejected, and empty kind="enum" rejects strings.
    XCTAssertThrowsError(
      try isolated.registerDomainPack(
        SemanticDomainPack(
          name: "dup.pack",
          types: [
            SemanticSceneDocument.TypeDefinition(type: "dup.a", typeVersion: 1, description: "a", fields: []),
            SemanticSceneDocument.TypeDefinition(type: "  dup.a  ", typeVersion: 1, description: "b", fields: []),
          ]
        )
      )
    )
    try isolated.registerType(
      SemanticSceneDocument.TypeDefinition(
        type: "edge.emptyEnum",
        typeVersion: 1,
        description: "empty enum",
        fields: [
          SemanticSceneDocument.FieldSchema(name: "e", kind: "enum", defaultValue: "", enumValues: []),
          SemanticSceneDocument.FieldSchema(name: "n", kind: "number", defaultValue: 1.0, enumValues: ["ignored"]),
        ]
      )
    )
    let edgeDesc = try parse(isolated.call("{\"op\":\"describeType\",\"type\":\"edge.emptyEnum\"}"))
    let edgeFields = (edgeDesc["result"] as? [String: Any])?["fields"] as? [[String: Any]]
    XCTAssertEqual(edgeFields?.first?["kind"] as? String, "enum")
    XCTAssertEqual(edgeFields?.first?["values"] as? [String], [])
    XCTAssertEqual(edgeFields?.last?["kind"] as? String, "number")
    let emptyEnumRej = try parse(isolated.call("""
      {"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"e1","type":"edge.emptyEnum","props":{"e":"x"}}}]}
      """))
    XCTAssertEqual(emptyEnumRej["ok"] as? Bool, false)
  }
}
