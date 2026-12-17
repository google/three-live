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

  // MARK: - Shared Web/iOS/Android goldens (testdata/golden/scene_edits)

  private func goldenDir() -> URL {
    let spm = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("testdata/golden")
    var candidates = [spm]
    if let envDir = ProcessInfo.processInfo.environment["THREE_LIVE_GOLDEN_DIR"] {
      if let src = ProcessInfo.processInfo.environment["TEST_SRCDIR"] {
        candidates.append(URL(fileURLWithPath: src).appendingPathComponent(envDir))
        candidates.append(
          URL(fileURLWithPath: src).appendingPathComponent("_main").appendingPathComponent(envDir)
        )
      }
      candidates.append(URL(fileURLWithPath: envDir))
    }
    if let res = Bundle(for: Self.self).resourceURL {
      candidates.append(res.appendingPathComponent("testdata/golden"))
      candidates.append(res)
    }
    let dirs = candidates.map { $0.appendingPathComponent("scene_edits") }
    return dirs.first {
      FileManager.default.fileExists(atPath: $0.appendingPathComponent("expected.json").path)
    } ?? dirs[0]
  }

  private func unpackJson(_ glb: Data) throws -> [String: Any] {
    let b = [UInt8](glb)
    let len = Int(b[12]) | Int(b[13]) << 8 | Int(b[14]) << 16 | Int(b[15]) << 24
    return try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(b[20..<(20 + len)])) as? [String: Any])
  }

  private func num(_ v: Any?) -> Double? {
    if let d = v as? Double { return d }
    if let i = v as? Int { return Double(i) }
    return (v as? NSNumber)?.doubleValue
  }

  private func nums(_ v: Any?) -> [Double]? { (v as? [Any])?.map { num($0) ?? .nan } }

  private func ints(_ v: Any?) -> [Int] { ((v as? [Any]) ?? []).compactMap { num($0).map { Int($0) } } }

  private func localMatrix(_ n: [String: Any]) -> [Double] {
    if let m = nums(n["matrix"]), m.count == 16 { return m }
    let q = nums(n["rotation"]) ?? [0, 0, 0, 1]
    let s = nums(n["scale"]) ?? [1, 1, 1]
    let t = nums(n["translation"]) ?? [0, 0, 0]
    let (x, y, z, w) = (q[0], q[1], q[2], q[3])
    let c0: [Double] = [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0]
    let c1: [Double] = [2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0]
    let c2: [Double] = [2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0]
    return c0 + c1 + c2 + [t[0], t[1], t[2], 1]
  }

  private func mul(_ a: [Double], _ b: [Double]) -> [Double] {
    var o = [Double](repeating: 0, count: 16)
    for c in 0..<4 {
      for r in 0..<4 {
        var v = 0.0
        for k in 0..<4 { v += a[k * 4 + r] * b[c * 4 + k] }
        o[c * 4 + r] = v
      }
    }
    return o
  }

  private struct SNode {
    var name: String?
    var parent: Int
    var mesh: Bool
    var min: [Double]?
    var max: [Double]?
  }

  private struct Summary {
    var roots: [String?]
    var nodes: [SNode]
    var meshCount: Int
    var materialCount: Int
    var rawNodeCount: Int
  }

  /// DFS pre-order over the active scene; world AABBs from POSITION min/max corners.
  private func summarize(_ glb: Data) throws -> Summary {
    let g = try unpackJson(glb)
    let nodes = (g["nodes"] as? [[String: Any]]) ?? []
    let meshes = (g["meshes"] as? [[String: Any]]) ?? []
    let accessors = (g["accessors"] as? [[String: Any]]) ?? []
    let scenes = (g["scenes"] as? [[String: Any]]) ?? []
    let si = num(g["scene"]).map { Int($0) } ?? 0
    let rootIdx = si < scenes.count ? ints(scenes[si]["nodes"]) : []
    var out: [SNode] = []
    var meshSet = Set<Int>()
    var matSet = Set<Int>()
    func visit(_ i: Int, _ parent: Int, _ pm: [Double]) {
      let n = nodes[i]
      let wm = mul(pm, localMatrix(n))
      var mn: [Double]?
      var mx: [Double]?
      let mi = num(n["mesh"]).map { Int($0) }
      if let mi = mi {
        meshSet.insert(mi)
        var lo = [Double](repeating: .infinity, count: 3)
        var hi = [Double](repeating: -.infinity, count: 3)
        for p in (meshes[mi]["primitives"] as? [[String: Any]]) ?? [] {
          if let m = num(p["material"]) { matSet.insert(Int(m)) }
          let pos = Int(num((p["attributes"] as? [String: Any])?["POSITION"]) ?? 0)
          let amin = nums(accessors[pos]["min"]) ?? [0, 0, 0]
          let amax = nums(accessors[pos]["max"]) ?? [0, 0, 0]
          for c in 0..<8 {
            let lp = (0..<3).map { ((c >> $0) & 1) == 1 ? amax[$0] : amin[$0] }
            for a in 0..<3 {
              let v = wm[a] * lp[0] + wm[4 + a] * lp[1] + wm[8 + a] * lp[2] + wm[12 + a]
              lo[a] = Swift.min(lo[a], v)
              hi[a] = Swift.max(hi[a], v)
            }
          }
        }
        mn = lo
        mx = hi
      }
      let me = out.count
      out.append(SNode(name: n["name"] as? String, parent: parent, mesh: mi != nil, min: mn, max: mx))
      for c in ints(n["children"]) { visit(c, me, wm) }
    }
    let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    for r in rootIdx { visit(r, -1, identity) }
    return Summary(
      roots: rootIdx.map { nodes[$0]["name"] as? String },
      nodes: out,
      meshCount: meshSet.count,
      materialCount: matSet.count,
      rawNodeCount: nodes.count
    )
  }

  private func assertSummary(
    _ label: String, _ actual: Summary, _ expected: [String: Any], _ tol: Double,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    let eRoots = ((expected["roots"] as? [Any]) ?? []).map { $0 as? String }
    XCTAssertEqual(actual.roots, eRoots, "\(label) roots", file: file, line: line)
    XCTAssertEqual(actual.meshCount, Int(num(expected["meshCount"]) ?? -1), "\(label) meshCount", file: file, line: line)
    XCTAssertEqual(
      actual.materialCount, Int(num(expected["materialCount"]) ?? -1), "\(label) materialCount",
      file: file, line: line)
    if let raw = num(expected["rawNodeCount"]) {
      XCTAssertEqual(actual.rawNodeCount, Int(raw), "\(label) rawNodeCount", file: file, line: line)
    }
    let en = (expected["nodes"] as? [[String: Any]]) ?? []
    XCTAssertEqual(actual.nodes.count, en.count, "\(label) node count", file: file, line: line)
    for (i, a) in actual.nodes.enumerated() where i < en.count {
      let e = en[i]
      XCTAssertEqual(a.name, e["name"] as? String, "\(label) node \(i) name", file: file, line: line)
      XCTAssertEqual(a.parent, Int(num(e["parent"]) ?? -99), "\(label) node \(i) parent", file: file, line: line)
      XCTAssertEqual(a.mesh, XRJSON.bool(e["mesh"]) ?? false, "\(label) node \(i) mesh", file: file, line: line)
      let eb = e["bounds"] as? [String: Any]
      XCTAssertEqual(eb == nil, a.min == nil, "\(label) node \(i) bounds presence", file: file, line: line)
      if let eb = eb, let amin = a.min, let amax = a.max {
        let emin = nums(eb["min"]) ?? []
        let emax = nums(eb["max"]) ?? []
        for k in 0..<3 {
          XCTAssertEqual(amin[k], emin[k], accuracy: tol, "\(label) node \(i) min[\(k)]", file: file, line: line)
          XCTAssertEqual(amax[k], emax[k], accuracy: tol, "\(label) node \(i) max[\(k)]", file: file, line: line)
        }
      }
    }
  }

  private func options(from o: [String: Any]) throws -> SceneEditOptions {
    var transform: SceneEditTransform?
    if let t = o["transform"] as? [String: Any] {
      if let m = nums(t["matrix"]) {
        transform = .matrix(m)
      } else {
        transform = .trs(translation: nums(t["translation"]), rotation: nums(t["rotation"]), scale: nums(t["scale"]))
      }
    }
    return SceneEditOptions(
      target: o["target"] as? String,
      replacementTarget: o["replacementTarget"] as? String,
      op: try XCTUnwrap(SceneEditOp(rawValue: (o["op"] as? String) ?? "")),
      parent: o["parent"] as? String,
      transform: transform
    )
  }

  func testMatchesSharedSceneEditGoldens() throws {
    let dir = goldenDir()
    let base = try Data(contentsOf: dir.appendingPathComponent("base.glb"))
    let rep = try Data(contentsOf: dir.appendingPathComponent("replacement.glb"))
    let golden = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("expected.json")))
        as? [String: Any])
    let tol = num(golden["tolerance"]) ?? 1e-5
    assertSummary("base", try summarize(base), try XCTUnwrap(golden["base"] as? [String: Any]), tol)
    let cases = try XCTUnwrap(golden["cases"] as? [[String: Any]])
    XCTAssertEqual(cases.count, 6)
    for c in cases {
      let name = (c["name"] as? String) ?? "?"
      let opts = try options(from: try XCTUnwrap(c["options"] as? [String: Any]))
      let replacement: Data? = opts.op == .remove ? nil : rep
      let prepared = try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: replacement, options: opts)
      XCTAssertEqual(prepared.warnings, (c["warnings"] as? [String]) ?? [], "\(name) warnings")
      let expected = try XCTUnwrap(c["expected"] as? [String: Any])
      assertSummary(name, try summarize(prepared.glb), expected, tol)

      // preview -> accept -> undo restores the base bytes exactly.
      let editor = SceneEditor(baseGlb: base)
      let pv = try editor.previewNodeEdit(replacementGlb: replacement, options: opts)
      XCTAssertEqual(pv.op, opts.op)
      XCTAssertEqual(pv.warnings, prepared.warnings)
      _ = try editor.acceptNodeEdit()
      assertSummary("\(name) accepted", try summarize(editor.currentGlb), expected, tol)
      _ = try editor.undoNodeEdit()
      XCTAssertEqual(editor.currentGlb, base, "\(name) undo")
    }
  }

  func testAppendAndRemoveSemanticsAndGuards() throws {
    let dir = goldenDir()
    let base = try Data(contentsOf: dir.appendingPathComponent("base.glb"))
    let rep = try Data(contentsOf: dir.appendingPathComponent("replacement.glb"))

    // Append keeps existing indices and prunes unreachable replacement content.
    let appended = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
    let g = try unpackJson(appended.glb)
    let g0 = try unpackJson(base)
    let nodes = try XCTUnwrap(g["nodes"] as? [[String: Any]])
    let nodes0 = try XCTUnwrap(g0["nodes"] as? [[String: Any]])
    XCTAssertEqual(nodes.count, 8)
    XCTAssertEqual(ints(nodes[1]["children"]), [2, 6])
    for i in 0..<6 { XCTAssertEqual(nodes[i]["name"] as? String, nodes0[i]["name"] as? String) }
    XCTAssertEqual((g["materials"] as? [Any])?.count, 3)

    // target is an alias for parent; conflicts and missing parents are rejected.
    let viaTarget = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Lamp", op: .append))
    let vt = try XCTUnwrap(try unpackJson(viaTarget.glb)["nodes"] as? [[String: Any]])
    XCTAssertEqual(ints(vt[3]["children"]), [4, 6])
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: rep,
        options: SceneEditOptions(target: "Room", op: .append, parent: "Lamp")))
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Nope")))
    for bad: SceneEditTransform in [
      .trs(translation: [0, .nan, 0]),
      .trs(rotation: [0, 0, 0, 2]),
      .trs(scale: [1, 1]),
      .matrix([Double](repeating: 0, count: 15)),
    ] {
      XCTAssertThrowsError(
        try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, transform: bad)))
    }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Table", parent: "Room")))

    // Constraints: maxBounds + matchMaterialOf graded, preserve* ignored with a warning.
    let graded = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: rep,
      options: SceneEditOptions(
        constraints: SceneEditConstraints(
          preserveHeightTolerance: 0.05, maxBounds: (1, 1, 1), matchMaterialOf: "LampShade"),
        op: .append, parent: "Counter", copyMaterialFrom: "Lamp"))
    XCTAssertEqual(
      graded.constraints,
      [
        SceneEditConstraintResult(name: "maxBounds", passed: true),
        SceneEditConstraintResult(name: "matchMaterialOf", passed: true),
      ])
    XCTAssertEqual(graded.warnings, ["Constraint \"preserveHeight\" is ignored for op 'append'"])

    // Remove: detach-only; removing a detached node or passing a replacement fails.
    let removed = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
    let rn = try XCTUnwrap(try unpackJson(removed.glb)["nodes"] as? [[String: Any]])
    XCTAssertEqual(rn.count, 6)
    XCTAssertEqual(ints(rn[0]["children"]), [1, 5])
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: removed.glb, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Lamp", op: .remove)))

    // Fail-closed guards: animated descendant, interactivity pointer, skin joint, instanced parent.
    func withJson(_ mutate: (inout [String: Any]) -> Void) throws -> Data {
      var j = try unpackJson(base)
      mutate(&j)
      let b = [UInt8](base)
      let jsonLen = Int(b[12]) | Int(b[13]) << 8 | Int(b[14]) << 16 | Int(b[15]) << 24
      let bin = Data(b[(28 + jsonLen)...])
      var json = try JSONSerialization.data(withJSONObject: j)
      while json.count % 4 != 0 { json.append(0x20) }
      var out = Data()
      func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { out.append(contentsOf: $0) } }
      u32(0x4654_6C67)
      u32(2)
      u32(12 + 8 + json.count + 8 + bin.count)
      u32(json.count)
      u32(0x4E4F_534A)
      out.append(json)
      u32(bin.count)
      u32(0x004E_4942)
      out.append(bin)
      return out
    }
    func js(_ text: String) -> Any {
      (try? JSONSerialization.jsonObject(with: Data(text.utf8))) ?? NSNull()
    }
    let animated = try withJson {
      $0["animations"] = js(
        #"[{"samplers":[{"input":0,"output":0}],"channels":[{"sampler":0,"target":{"node":4,"path":"translation"}}]}]"#
      )
    }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: animated, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    let pointer = try withJson {
      $0["extensionsUsed"] = ["KHR_interactivity"]
      $0["extensions"] = js(
        #"{"KHR_interactivity":{"graphs":[{"nodes":[{"op":"pointer/set","configuration":{"pointer":{"value":["/nodes/4/translation"]}}}]}]}}"#
      )
    }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: pointer, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    XCTAssertNoThrow(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: pointer, replacementGlb: nil, options: SceneEditOptions(target: "Table", op: .remove)))
    let hit = try withJson {
      $0["extensionsUsed"] = ["KHR_interactivity"]
      $0["extensions"] = js(
        #"{"KHR_interactivity":{"graphs":[{"nodes":[{"op":"event/onSelect","configuration":{"nodeIndex":{"value":[3]}}}]}]}}"#
      )
    }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: hit, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    let skinned = try withJson { $0["skins"] = js(#"[{"joints":[4]}]"#) }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: skinned, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    let instanced = try withJson {
      $0["extensionsUsed"] = ["EXT_mesh_gpu_instancing"]
      var ns = ($0["nodes"] as? [[String: Any]]) ?? []
      ns[1]["extensions"] = js(#"{"EXT_mesh_gpu_instancing":{"attributes":{}}}"#)
      $0["nodes"] = ns
    }
    XCTAssertThrowsError(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: instanced, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter")))

    // Receipts and multi-step undo across ops.
    let editor = SceneEditor(baseGlb: base)
    let p1 = try editor.previewNodeEdit(replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
    XCTAssertEqual(p1.targets, ["Counter"])
    _ = try editor.acceptNodeEdit()
    let afterAppend = editor.currentGlb
    let p2 = try editor.previewNodeEdit(options: SceneEditOptions(target: "Lamp", op: .remove))
    XCTAssertEqual(p2.targets, ["Lamp"])
    XCTAssertEqual(p2.op, .remove)
    _ = try editor.acceptNodeEdit()
    _ = try editor.undoNodeEdit()
    XCTAssertEqual(editor.currentGlb, afterAppend)
    _ = try editor.undoNodeEdit()
    XCTAssertEqual(editor.currentGlb, base)
    XCTAssertEqual(SceneEditor.editTargets(SceneEditOptions(op: .append)), [])
  }
}
