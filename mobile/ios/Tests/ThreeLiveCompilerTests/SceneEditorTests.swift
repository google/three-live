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

/// Phase P6 cross-platform parity tests for `SceneEditor` (`three-live/edits`) on iOS / visionOS.
final class SceneEditorTests: XCTestCase {

  func testPreviewRejectAcceptUndoConstraintsAndLiveGlbSplice() async throws {
    let baseScript = """
      const m = new THREE.MeshStandardMaterial({ color: 0x888888 });
      const chair = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.9, 0.5), m);
      chair.name = 'Chair';
      chair.position.set(1.5, 0, -1.0);
      scene.add(chair);
      const table = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.75, 0.8), m);
      table.name = 'Table';
      scene.add(table);
      """
    let replacementScript = """
      const m = new THREE.MeshStandardMaterial({ color: 0xcc4422 });
      const newChair = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.92, 16), m);
      newChair.name = 'SwivelChair';
      scene.add(newChair);
      """

    let baseGlb = try await ThreeCompiler.compile(baseScript)
    let repGlb = try await ThreeCompiler.compile(replacementScript)

    let editor = SceneEditor(baseGlb: baseGlb, maxUndoDepth: 2)
    var appliedCount = 0
    editor.onApplyModel = { _ in appliedCount += 1 }

    // 1. Preview + constraint grading + reject restores original GLB.
    let opts = SceneEditOptions(
      target: "Chair",
      preserveTransform: true,
      preserveTargetName: true,
      constraints: SceneEditConstraints(
        preserveHeightTolerance: 0.05,
        maxBounds: (1.0, 1.0, 1.0)
      )
    )
    let preview1 = try editor.previewNodeEdit(replacementGlb: repGlb, options: opts)
    XCTAssertEqual(preview1.status, .preview)
    XCTAssertTrue(preview1.applied)
    XCTAssertEqual(preview1.constraints.count, 2)
    XCTAssertTrue(preview1.constraints.allSatisfy(\.passed))
    XCTAssertTrue(editor.hasPendingPreview)
    XCTAssertEqual(appliedCount, 1)

    let rejected = try editor.rejectNodeEdit()
    XCTAssertEqual(rejected.status, .rejected)
    XCTAssertFalse(editor.hasPendingPreview)
    XCTAssertEqual(editor.revision, 0)
    XCTAssertEqual(appliedCount, 2)

    // 2. Preview + accept commits new GLB, bumps revision, and preserves transform & name.
    _ = try editor.previewNodeEdit(replacementGlb: repGlb, options: opts)
    let accepted = try editor.acceptNodeEdit()
    XCTAssertEqual(accepted.status, .accepted)
    XCTAssertEqual(accepted.revision, 1)
    XCTAssertEqual(accepted.undoDepth, 1)

    let parsed = try XCTUnwrap(XRLiveRuntimeSession(glbData: editor.currentGlb))
    let chairIdx = try XCTUnwrap(parsed.nodeIndex(named: "Chair"))
    XCTAssertNotNil(parsed.nodeIndex(named: "Table"))
    let chairPos = try XCTUnwrap(parsed.nodeTransform(at: chairIdx)).translation
    XCTAssertEqual(chairPos.x, 1.5, accuracy: 1e-3)
    XCTAssertEqual(chairPos.z, -1.0, accuracy: 1e-3)

    // 3. Undo restores original GLB and bumps revision.
    let undone = try editor.undoNodeEdit()
    XCTAssertEqual(undone.status, .undone)
    XCTAssertEqual(undone.revision, 2)
    XCTAssertEqual(undone.undoDepth, 0)
    XCTAssertEqual(editor.currentGlb, baseGlb)
  }
}
