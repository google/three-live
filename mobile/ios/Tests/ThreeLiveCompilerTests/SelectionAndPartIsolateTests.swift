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

/// Phase N7 cross-platform parity tests for bounded/sanitized selection `extras`
/// and part-level hide/isolate/restore on iOS / visionOS.
final class SelectionAndPartIsolateTests: XCTestCase {

  private static var assemblyGltf: [String: Any] {
    [
      "nodes": [
        [
          "name": "Bolt_A",
          "mesh": 0,
          "extras": [
            "layer": "Fasteners",
            "partId": "M6_Bolt",
            "torqueNm": 12.5,
            "__proto__": ["polluted": true],
            "constructor": "bad",
            "__tlInternal": 99,
          ],
        ],
        ["name": "Bolt_B", "mesh": 0, "extras": ["layer": "Fasteners"]],
        ["name": "Cover_Top", "mesh": 0, "extras": ["layer": "Housing"]],
        ["name": "Base_Plate", "mesh": 0, "extras": ["layer": "Housing"]],
      ],
      "meshes": [["primitives": []]],
    ]
  }

  func testSelectionDetailIncludesSanitizedExtras() {
    let session = XRLiveRuntimeSession(gltf: Self.assemblyGltf)
    let detail = session.selectionDetail(forNode: 0)
    XCTAssertNotNil(detail)
    XCTAssertEqual(detail?.nodeName, "Bolt_A")
    XCTAssertNotNil(detail?.extrasJson)

    let extras = session.nodeExtras(at: 0)
    XCTAssertEqual(extras?["partId"] as? String, "M6_Bolt")
    XCTAssertEqual(extras?["torqueNm"] as? Double, 12.5)
    XCTAssertNil(extras?["__proto__"])
    XCTAssertNil(extras?["constructor"])
    XCTAssertNil(extras?["__tlInternal"])
  }

  func testPartHideIsolateAndExactRestore() {
    let sessionA = XRLiveRuntimeSession(gltf: Self.assemblyGltf)
    let sessionB = XRLiveRuntimeSession(gltf: Self.assemblyGltf)
    let layersA = LayersController(session: sessionA)
    let layersB = LayersController(session: sessionB)

    // Hide Bolt_A without affecting sibling Bolt_B
    XCTAssertTrue(layersA.hidePart(named: "Bolt_A"))
    XCTAssertFalse(sessionA.isNodeVisible(at: 0))
    XCTAssertTrue(sessionA.isNodeVisible(at: 1))
    XCTAssertTrue(sessionA.isNodeVisible(at: 2))

    // Isolate Cover_Top
    XCTAssertTrue(layersA.isolatePart(named: "Cover_Top"))
    XCTAssertFalse(sessionA.isNodeVisible(at: 0))
    XCTAssertFalse(sessionA.isNodeVisible(at: 1))
    XCTAssertTrue(sessionA.isNodeVisible(at: 2))
    XCTAssertFalse(sessionA.isNodeVisible(at: 3))

    // Second session shares zero state
    XCTAssertTrue(sessionB.isNodeVisible(at: 0))
    XCTAssertTrue(sessionB.isNodeVisible(at: 1))

    // Restore recovers exact original visibility
    layersA.restoreParts()
    for i in 0..<4 {
      XCTAssertTrue(sessionA.isNodeVisible(at: i))
    }
    layersA.dispose()
    layersB.dispose()
  }

  func testParseSelectedMeshesAndResolveNodeIndices() {
    XCTAssertEqual(XRLiveRuntimeSession.parseSelectedMeshes(nil), [])
    XCTAssertEqual(XRLiveRuntimeSession.parseSelectedMeshes("   "), [])
    XCTAssertEqual(XRLiveRuntimeSession.parseSelectedMeshes("Bolt_A"), ["Bolt_A"])
    XCTAssertEqual(XRLiveRuntimeSession.parseSelectedMeshes("Chair, Left"), ["Chair, Left"])
    XCTAssertEqual(
      XRLiveRuntimeSession.parseSelectedMeshes(#"["Bolt_A","Cover_Top","Bolt_A",""]"#),
      ["Bolt_A", "Cover_Top"]
    )
    XCTAssertEqual(
      XRLiveRuntimeSession.parseSelectedMeshes(#"["[Bracketed]"]"#),
      ["[Bracketed]"]
    )
    XCTAssertEqual(XRLiveRuntimeSession.parseSelectedMeshes("[invalid"), [])
    let many = "[" + (0..<80).map { #""M\#($0)""# }.joined(separator: ",") + "]"
    XCTAssertEqual(
      XRLiveRuntimeSession.parseSelectedMeshes(many).count,
      XRLiveRuntimeSession.maxSelectedMeshes
    )

    let session = XRLiveRuntimeSession(gltf: Self.assemblyGltf)
    XCTAssertEqual(session.resolveSelectedNodeIndices("Bolt_A"), [0])
    XCTAssertEqual(
      session.resolveSelectedNodeIndices(#"["Bolt_A","Missing","Cover_Top"]"#),
      [0, 2]
    )
    XCTAssertEqual(session.resolveSelectedNodeIndices(""), [])
  }
}
