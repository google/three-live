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

/// Shared Web/iOS/Android scene edit parity goldens (`testdata/golden/scene_edits`) plus
/// append/remove semantics, guards, hostile-input hardening, and exact error strings.
final class SceneEditGoldenTests: XCTestCase {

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
          URL(fileURLWithPath: src).appendingPathComponent("_main").appendingPathComponent(envDir))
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

  private func jsonLen(_ b: [UInt8]) -> Int {
    Int(b[12]) | Int(b[13]) << 8 | Int(b[14]) << 16 | Int(b[15]) << 24
  }

  private func unpackJson(_ glb: Data) throws -> [String: Any] {
    let b = [UInt8](glb)
    return try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(b[20..<(20 + jsonLen(b))])) as? [String: Any])
  }

  private func makeGlb(_ json: [String: Any], bin: Data) throws -> Data {
    var j = try JSONSerialization.data(withJSONObject: json)
    while j.count % 4 != 0 { j.append(0x20) }
    var out = Data()
    func u32(_ v: Int) {
      let u = UInt32(truncatingIfNeeded: v)
      out.append(contentsOf: [UInt8(u & 0xff), UInt8((u >> 8) & 0xff), UInt8((u >> 16) & 0xff), UInt8(u >> 24)])
    }
    u32(0x4654_6C67)
    u32(2)
    u32(12 + 8 + j.count + 8 + bin.count)
    u32(j.count)
    u32(0x4E4F_534A)
    out.append(j)
    u32(bin.count)
    u32(0x004E_4942)
    out.append(bin)
    return out
  }

  private func binOf(_ glb: Data) -> Data {
    let b = [UInt8](glb)
    let start = 28 + jsonLen(b)
    return start <= b.count ? Data(b[start...]) : Data()
  }

  private func withJson(_ glb: Data, _ mutate: (inout [String: Any]) -> Void) throws -> Data {
    var j = try unpackJson(glb)
    mutate(&j)
    return try makeGlb(j, bin: binOf(glb))
  }

  private func js(_ text: String) -> Any {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8))) ?? NSNull()
  }

  private func num(_ v: Any?) -> Double? { XRJSON.number(v) }
  private func nums(_ v: Any?) -> [Double]? { (v as? [Any])?.map { num($0) ?? .nan } }
  private func ints(_ v: Any?) -> [Int] { ((v as? [Any]) ?? []).compactMap { num($0).map { Int($0) } } }

  private func localMatrix(_ n: [String: Any]) -> [Double] {
    if let m = nums(n["matrix"]), m.count == 16 { return m }
    let q = nums(n["rotation"]) ?? [0, 0, 0, 1]
    let s = nums(n["scale"]) ?? [1, 1, 1]
    let t = nums(n["translation"]) ?? [0, 0, 0]
    let x = q[0], y = q[1], z = q[2], w = q[3]
    var m = [Double](repeating: 0, count: 16)
    m[0] = (1 - 2 * (y * y + z * z)) * s[0]
    m[1] = 2 * (x * y + z * w) * s[0]
    m[2] = 2 * (x * z - y * w) * s[0]
    m[4] = 2 * (x * y - z * w) * s[1]
    m[5] = (1 - 2 * (x * x + z * z)) * s[1]
    m[6] = 2 * (y * z + x * w) * s[1]
    m[8] = 2 * (x * z + y * w) * s[2]
    m[9] = 2 * (y * z - x * w) * s[2]
    m[10] = (1 - 2 * (x * x + y * y)) * s[2]
    m[12] = t[0]
    m[13] = t[1]
    m[14] = t[2]
    m[15] = 1
    return m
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
    var lo: [Double]?
    var hi: [Double]?
  }

  private struct Summary {
    var roots: [String?]
    var nodes: [SNode]
    var meshCount: Int
    var materialCount: Int
    var textureCount: Int
    var rawNodeCount: Int
  }

  private func collectTextures(_ v: Any?, _ out: inout Set<Int>) {
    guard let m = v as? [String: Any] else { return }
    for (k, c) in m {
      if k.hasSuffix("Texture"), let i = num((c as? [String: Any])?["index"]) { out.insert(Int(i)) }
      collectTextures(c, &out)
    }
  }

  /// DFS pre-order over the active scene; world AABBs from POSITION min/max corners.
  private func summarize(_ glb: Data) throws -> Summary {
    let g = try unpackJson(glb)
    let nodes = (g["nodes"] as? [[String: Any]]) ?? []
    let meshes = (g["meshes"] as? [[String: Any]]) ?? []
    let accessors = (g["accessors"] as? [[String: Any]]) ?? []
    let materials = (g["materials"] as? [Any]) ?? []
    let scenes = (g["scenes"] as? [[String: Any]]) ?? []
    let si = num(g["scene"]).map { Int($0) } ?? 0
    let rootIdx = si < scenes.count ? ints(scenes[si]["nodes"]) : []
    var out: [SNode] = []
    var meshSet = Set<Int>()
    var matSet = Set<Int>()
    func visit(_ i: Int, _ parent: Int, _ pm: [Double]) {
      let n = nodes[i]
      let wm = mul(pm, localMatrix(n))
      var lo: [Double]?
      var hi: [Double]?
      let mi = num(n["mesh"]).map { Int($0) }
      if let mi = mi {
        meshSet.insert(mi)
        var l = [Double](repeating: .infinity, count: 3)
        var h = [Double](repeating: -.infinity, count: 3)
        for p in (meshes[mi]["primitives"] as? [[String: Any]]) ?? [] {
          if let m = num(p["material"]) { matSet.insert(Int(m)) }
          let pos = Int(num((p["attributes"] as? [String: Any])?["POSITION"]) ?? 0)
          let amin = nums(accessors[pos]["min"]) ?? [0, 0, 0]
          let amax = nums(accessors[pos]["max"]) ?? [0, 0, 0]
          for c in 0..<8 {
            var lp: [Double] = [0, 0, 0]
            for k in 0..<3 { lp[k] = ((c >> k) & 1) == 1 ? amax[k] : amin[k] }
            for a in 0..<3 {
              var v: Double = wm[12 + a]
              v += wm[a] * lp[0]
              v += wm[4 + a] * lp[1]
              v += wm[8 + a] * lp[2]
              l[a] = Swift.min(l[a], v)
              h[a] = Swift.max(h[a], v)
            }
          }
        }
        lo = l
        hi = h
      }
      let me = out.count
      out.append(SNode(name: n["name"] as? String, parent: parent, mesh: mi != nil, lo: lo, hi: hi))
      for c in ints(n["children"]) { visit(c, me, wm) }
    }
    let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    for r in rootIdx { visit(r, -1, identity) }
    var texSet = Set<Int>()
    for mi in matSet where mi < materials.count { collectTextures(materials[mi], &texSet) }
    return Summary(
      roots: rootIdx.map { nodes[$0]["name"] as? String }, nodes: out, meshCount: meshSet.count,
      materialCount: matSet.count, textureCount: texSet.count, rawNodeCount: nodes.count)
  }

  private func assertSummary(
    _ label: String, _ actual: Summary, _ expected: [String: Any], _ tol: Double,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    let eRoots = ((expected["roots"] as? [Any]) ?? []).map { $0 as? String }
    XCTAssertEqual(actual.roots, eRoots, "\(label) roots", file: file, line: line)
    XCTAssertEqual(actual.meshCount, Int(num(expected["meshCount"]) ?? -1), "\(label) meshCount", file: file, line: line)
    XCTAssertEqual(
      actual.materialCount, Int(num(expected["materialCount"]) ?? -1), "\(label) materialCount", file: file, line: line)
    XCTAssertEqual(
      actual.textureCount, Int(num(expected["textureCount"]) ?? -1), "\(label) textureCount", file: file, line: line)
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
      XCTAssertEqual(eb == nil, a.lo == nil, "\(label) node \(i) bounds presence", file: file, line: line)
      if let eb = eb, let lo = a.lo, let hi = a.hi {
        let emin = nums(eb["min"]) ?? []
        let emax = nums(eb["max"]) ?? []
        for k in 0..<3 {
          XCTAssertEqual(lo[k], emin[k], accuracy: tol, "\(label) node \(i) min[\(k)]", file: file, line: line)
          XCTAssertEqual(hi[k], emax[k], accuracy: tol, "\(label) node \(i) max[\(k)]", file: file, line: line)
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
    func tol(_ v: Any?, _ fallback: Double) -> Double? {
      if let b = XRJSON.bool(v) { return b ? fallback : nil }
      if let d = v as? [String: Any] { return num(d["tolerance"]) ?? fallback }
      return nil
    }
    var constraints: SceneEditConstraints?
    if let c = o["constraints"] as? [String: Any] {
      let mb = nums(c["maxBounds"])
      constraints = SceneEditConstraints(
        preserveHeightTolerance: tol(c["preserveHeight"], 0.05),
        preserveBoundsTolerance: tol(c["preserveBounds"], 0.1),
        preserveFootprintTolerance: tol(c["preserveFootprint"], 0.1),
        maxBounds: mb.map { ($0[0], $0[1], $0[2]) },
        matchMaterialOf: c["matchMaterialOf"] as? String)
    }
    return SceneEditOptions(
      target: (o["target"] as? String) ?? "",
      replacementTarget: o["replacementTarget"] as? String,
      preserveTransform: XRJSON.bool(o["preserveTransform"]) != false,
      preserveTargetName: XRJSON.bool(o["preserveTargetName"]) != false,
      constraints: constraints,
      op: try XCTUnwrap(SceneEditOp(rawValue: (o["op"] as? String) ?? "")),
      parent: o["parent"] as? String,
      transform: transform,
      copyMaterialFrom: o["copyMaterialFrom"] as? String,
      targets: (o["target"] as? [String]) ?? []
    )
  }

  /// Order-sensitive JSON equality with numbers compared as doubles.
  private func jsonEqual(_ a: Any?, _ b: Any?) -> Bool {
    if let x = num(a), let y = num(b) { return abs(x - y) <= 1e-9 * max(1, abs(y)) }
    if let x = a as? String, let y = b as? String { return x == y }
    if let x = XRJSON.bool(a), let y = XRJSON.bool(b) { return x == y }
    if let x = a as? [Any], let y = b as? [Any] {
      return x.count == y.count && zip(x, y).allSatisfy { jsonEqual($0, $1) }
    }
    if let x = a as? [String: Any], let y = b as? [String: Any] {
      return Set(x.keys) == Set(y.keys) && x.keys.allSatisfy { jsonEqual(x[$0], y[$0]) }
    }
    return (a == nil || a is NSNull) && (b == nil || b is NSNull)
  }

  private func message(_ block: () throws -> Void) -> String? {
    do {
      try block()
      return nil
    } catch let e as SceneEditError {
      return e.errorDescription
    } catch {
      return String(describing: error)
    }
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
    XCTAssertEqual(cases.count, 13)
    for c in cases {
      let name = (c["name"] as? String) ?? "?"
      let opts = try options(from: try XCTUnwrap(c["options"] as? [String: Any]))
      let caseRep = try (c["replacement"] as? String).map {
        try Data(contentsOf: dir.appendingPathComponent($0))
      } ?? rep
      let replacement: Data? = opts.op == .remove ? nil : caseRep
      let prepared = try SceneEditor.prepareSceneEditResult(
        baseGlb: base, replacementGlb: replacement, options: opts)
      XCTAssertEqual(prepared.warnings, (c["warnings"] as? [String]) ?? [], "\(name) warnings")
      let expectedChecks = ((c["constraints"] as? [[String: Any]]) ?? []).map {
        SceneEditConstraintResult(name: ($0["name"] as? String) ?? "", passed: XRJSON.bool($0["passed"]) == true)
      }
      XCTAssertEqual(prepared.constraints, expectedChecks, "\(name) constraints")
      let expected = try XCTUnwrap(c["expected"] as? [String: Any])
      assertSummary(name, try summarize(prepared.glb), expected, tol)
      // Explicit compaction: same live graph, fewer raw entries / BIN bytes.
      let compactedExpected = try XCTUnwrap(c["compacted"] as? [String: Any])
      let compaction = SceneEditor.compactSceneDocument(prepared.glb)
      XCTAssertEqual(compaction.compacted, XRJSON.bool(compactedExpected["changed"]) == true, "\(name) changed")
      XCTAssertEqual(compaction.warnings, [], "\(name) compaction warnings")
      assertSummary("\(name) compacted", try summarize(compaction.glb), compactedExpected, tol)
      XCTAssertEqual(
        compaction.reclaimedBytes, Int(num(compactedExpected["reclaimedBytes"]) ?? -1), "\(name) reclaimed")
      XCTAssertEqual(
        binOf(compaction.glb).count, Int(num(compactedExpected["binByteLength"]) ?? -1), "\(name) compacted BIN")
      let autoCompacted = XRJSON.bool(c["autoCompacted"]) == true

      // preview -> accept -> undo restores the base bytes exactly.
      let editor = SceneEditor(baseGlb: base)
      var applied = 0
      editor.onApplyModel = { _ in applied += 1 }
      let pv = try editor.previewNodeEdit(replacementGlb: replacement, options: opts)
      XCTAssertEqual(pv.op, opts.op)
      XCTAssertEqual(pv.warnings, prepared.warnings)
      XCTAssertEqual(pv.reclaimedBytes, autoCompacted ? compaction.reclaimedBytes : nil, "\(name) auto-compaction")
      if expectedChecks.contains(where: { !$0.passed }) {
        XCTAssertEqual(pv.status, .rejected, "\(name) rejected")
        XCTAssertEqual(pv.errors, ["Edit constraints failed"])
        XCTAssertFalse(editor.hasPendingPreview)
        XCTAssertEqual(applied, 0)
        XCTAssertEqual(editor.currentGlb, base)
        continue
      }
      _ = try editor.acceptNodeEdit()
      assertSummary(
        "\(name) accepted", try summarize(editor.currentGlb), autoCompacted ? compactedExpected : expected, tol)
      _ = try editor.undoNodeEdit()
      XCTAssertEqual(editor.currentGlb, base, "\(name) undo")
    }

    // Reference remapping: the full compacted glTF matches Web.
    let refsGolden = try XCTUnwrap(golden["compactionRefs"] as? [String: Any])
    let refsGlb = try Data(contentsOf: dir.appendingPathComponent(try XCTUnwrap(refsGolden["file"] as? String)))
    let refs = SceneEditor.compactSceneDocument(refsGlb)
    XCTAssertEqual(refs.warnings, [])
    XCTAssertEqual(refs.reclaimedBytes, Int(num(refsGolden["reclaimedBytes"]) ?? -1))
    XCTAssertEqual(binOf(refs.glb).count, Int(num(refsGolden["binByteLength"]) ?? -1))
    let refsJson = try unpackJson(refs.glb)
    let refsText = String(
      data: try JSONSerialization.data(withJSONObject: refsJson, options: [.sortedKeys]), encoding: .utf8) ?? ""
    XCTAssertTrue(jsonEqual(refsJson, refsGolden["gltf"]), "compaction_refs glTF mismatch: \(refsText)")
  }

  func testMultiTargetCompactionAndBoundedGrowth() throws {
    let dir = goldenDir()
    let base = try Data(contentsOf: dir.appendingPathComponent("base.glb"))
    let rep = try Data(contentsOf: dir.appendingPathComponent("replacement.glb"))
    let refsGlb = try Data(contentsOf: dir.appendingPathComponent("compaction_refs.glb"))

    // Multi-target replace/remove; receipts list every target.
    let multi = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: rep, options: SceneEditOptions(targets: ["Table", "Lamp"]))
    XCTAssertEqual(try summarize(multi.glb).nodes.filter { $0.name == "HotPad" }.count, 2)
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(targets: ["Lamp", "LampShade"]))
      }, "Overlapping edit targets")
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, targets: ["Lamp", "Table"]))
      }, "op 'append' takes a single `parent` (`target` is an alias)")
    XCTAssertEqual(
      SceneEditor.editTargets(SceneEditOptions(target: "Lamp", op: .remove, targets: ["Table"])), ["Lamp", "Table"])
    let multiEditor = SceneEditor(baseGlb: base)
    let mr = try multiEditor.previewNodeEdit(options: SceneEditOptions(op: .remove, targets: ["Lamp", "Table"]))
    XCTAssertEqual(mr.targets, ["Lamp", "Table"])
    XCTAssertEqual(try summarize(multiEditor.currentGlb).nodes.count, 6)
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: nil, options: SceneEditOptions(op: .compact))
      }, "Unknown edit op \"compact\"")

    // Fail closed: unprovable references leave the document untouched.
    func mutateIx(_ glb: Data, _ f: @escaping (inout [[String: Any]]) -> Void) throws -> Data {
      try withJson(glb) {
        var ext = ($0["extensions"] as? [String: Any]) ?? [:]
        var ix = (ext["KHR_interactivity"] as? [String: Any]) ?? [:]
        var graphs = (ix["graphs"] as? [[String: Any]]) ?? []
        var nodes = (graphs[0]["nodes"] as? [[String: Any]]) ?? []
        f(&nodes)
        graphs[0]["nodes"] = nodes
        ix["graphs"] = graphs
        ext["KHR_interactivity"] = ix
        $0["extensions"] = ext
      }
    }
    let dangling = try mutateIx(refsGlb) {
      $0.append(["op": "pointer/get", "configuration": ["pointer": ["value": ["/nodes/4/translation"]]]])
    }
    let skipped = SceneEditor.compactSceneDocument(dangling)
    XCTAssertFalse(skipped.compacted)
    XCTAssertEqual(skipped.glb, dangling)
    XCTAssertEqual(skipped.warnings, ["Compaction skipped: Edit detaches resource referenced by pointer"])
    let dynamic = try mutateIx(refsGlb) { $0[1]["values"] = ["n": ["node": 0, "socket": "value"] as [String: Any]] as [String: Any] }
    XCTAssertEqual(
      SceneEditor.compactSceneDocument(dynamic).warnings,
      ["Compaction skipped: Dynamic interactivity reference cannot be remapped"])
    let sceneless = try withJson(base) {
      $0.removeValue(forKey: "scenes")
      $0.removeValue(forKey: "scene")
    }
    XCTAssertEqual(
      SceneEditor.compactSceneDocument(sceneless).warnings, ["Compaction skipped: Document has no scenes"])
    let noop = SceneEditor.compactSceneDocument(base)
    XCTAssertEqual(noop.reclaimedBytes, 0)
    XCTAssertFalse(noop.compacted)
    XCTAssertEqual(noop.glb, base)
    XCTAssertEqual(noop.warnings, [])
    var idleApplied = 0
    let idle = SceneEditor(baseGlb: base)
    idle.onApplyModel = { _ in idleApplied += 1 }
    let idleRc = try idle.compact()
    XCTAssertFalse(idleRc.applied)
    XCTAssertEqual(idleApplied, 0)
    XCTAssertEqual(idle.revision, 0)
    // Material MSFT_lod ids must resolve; MOZ_hubs node links fail closed.
    let badLod = try withJson(refsGlb) {
      var mats = ($0["materials"] as? [[String: Any]]) ?? []
      mats[1]["extensions"] = ["MSFT_lod": ["ids": [7]]]
      $0["materials"] = mats
    }
    XCTAssertEqual(
      SceneEditor.compactSceneDocument(badLod).warnings, ["Compaction skipped: Detached MSFT_lod material"])
    let hubs = try withJson(refsGlb) {
      $0["extensionsUsed"] = (($0["extensionsUsed"] as? [String]) ?? []) + ["MOZ_hubs_components"]
      var ns = ($0["nodes"] as? [[String: Any]]) ?? []
      ns[2]["extensions"] = self.js(
        #"{"MOZ_hubs_components":{"link":{"target":{"__mhc_link_type":"node","index":5}}}}"#)
      $0["nodes"] = ns
    }
    XCTAssertEqual(
      SceneEditor.compactSceneDocument(hubs).warnings,
      ["Compaction skipped: Unsupported MOZ_hubs_components node link"])
    let sceneHubs = try withJson(refsGlb) {
      $0["extensionsUsed"] = (($0["extensionsUsed"] as? [String]) ?? []) + ["MOZ_hubs_components"]
      var sc = ($0["scenes"] as? [[String: Any]]) ?? []
      sc[0]["extensions"] = self.js(#"{"MOZ_hubs_components":{"link":{"__mhc_link_type":"node","index":5}}}"#)
      $0["scenes"] = sc
    }
    XCTAssertEqual(
      SceneEditor.compactSceneDocument(sceneHubs).warnings,
      ["Compaction skipped: Unsupported MOZ_hubs_components node link"])
    // Aliased bufferViews would be repacked twice: never grow the BIN.
    let aliased = try withJson(base) {
      var bvs = ($0["bufferViews"] as? [[String: Any]]) ?? []
      bvs.append(["buffer": 0, "byteOffset": 0, "byteLength": 96])
      $0["bufferViews"] = bvs
      var accs = ($0["accessors"] as? [[String: Any]]) ?? []
      var a2 = accs[0]
      a2["bufferView"] = 2
      accs.append(a2)
      $0["accessors"] = accs
      $0["meshes"] = self.js(
        #"[{"primitives":[{"attributes":{"POSITION":0},"indices":1,"material":0}]},{"primitives":[{"attributes":{"POSITION":2},"indices":1,"material":1}]}]"#)
    }
    let grown = SceneEditor.compactSceneDocument(aliased)
    XCTAssertFalse(grown.compacted)
    XCTAssertEqual(grown.glb, aliased)
    XCTAssertEqual(grown.warnings, ["Compaction skipped: Compaction would grow the BIN"])
    // The cheap estimate skips the full measurement (and its warnings) when nothing is reclaimable.
    let appendedDynamic = try SceneEditor.prepareSceneEditResult(
      baseGlb: try mutateIx(refsGlb) { $0[1]["values"] = ["n": ["node": 0, "socket": "value"] as [String: Any]] as [String: Any] },
      replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Room"))
    var quiet: [String] = []
    let estimateOnly = try SceneEditor.autoCompactSceneDocument(
      appendedDynamic.glb, SceneEditAutoCompact(minWastedRatio: 0.9), &quiet)
    XCTAssertEqual(estimateOnly.1, 0)
    XCTAssertEqual(quiet, [])
    XCTAssertThrowsError(
      try SceneEditor.autoCompactSceneDocument(base, SceneEditAutoCompact(minWastedRatio: .infinity), &quiet))

    // compact(): explicit, not an undo step, undo stays byte-exact.
    let manual = SceneEditor(baseGlb: base, autoCompact: .disabled)
    _ = try manual.previewNodeEdit(replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
    XCTAssertEqual(message { _ = try manual.compact() }, "Accept or reject the active preview before compacting")
    _ = try manual.acceptNodeEdit()
    let afterAppend = manual.currentGlb
    let pv = try manual.previewNodeEdit(options: SceneEditOptions(target: "HotPad", op: .remove))
    XCTAssertNil(pv.reclaimedBytes)
    _ = try manual.acceptNodeEdit()
    let detached = try summarize(manual.currentGlb)
    XCTAssertEqual(detached.rawNodeCount, 8)
    let cr = try manual.compact()
    XCTAssertEqual(cr.status, .accepted)
    XCTAssertEqual(cr.op, .compact)
    XCTAssertTrue(cr.applied)
    XCTAssertEqual(cr.reclaimedBytes, 176)
    XCTAssertEqual(cr.undoDepth, 2)
    let compacted = try summarize(manual.currentGlb)
    XCTAssertEqual(compacted.rawNodeCount, 6)
    XCTAssertEqual(compacted.nodes.map { $0.name }, detached.nodes.map { $0.name })
    _ = try manual.undoNodeEdit()
    XCTAssertEqual(manual.currentGlb, afterAppend)
    _ = try manual.undoNodeEdit()
    XCTAssertEqual(manual.currentGlb, base)
    let invalid = SceneEditor(baseGlb: base, autoCompact: SceneEditAutoCompact(minWastedRatio: -1))
    XCTAssertEqual(
      message { _ = try invalid.previewNodeEdit(options: SceneEditOptions(target: "Lamp", op: .remove)) },
      "Invalid autoCompact threshold")

    // 50 append/remove/undo cycles stay bounded with the default auto-compaction.
    func cycles(_ policy: SceneEditAutoCompact) throws -> (maxBin: Int, maxNodes: Int, last: Data) {
      let editor = SceneEditor(baseGlb: base, autoCompact: policy)
      var maxBin = 0
      var maxNodes = 0
      for _ in 0..<50 {
        _ = try editor.previewNodeEdit(replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
        _ = try editor.acceptNodeEdit()
        _ = try editor.previewNodeEdit(options: SceneEditOptions(target: "HotPad", op: .remove))
        _ = try editor.acceptNodeEdit()
        _ = try editor.undoNodeEdit()
        _ = try editor.previewNodeEdit(options: SceneEditOptions(target: "HotPad", op: .remove))
        _ = try editor.acceptNodeEdit()
        maxBin = max(maxBin, binOf(editor.currentGlb).count)
        maxNodes = max(maxNodes, try summarize(editor.currentGlb).rawNodeCount)
      }
      return (maxBin, maxNodes, editor.currentGlb)
    }
    let bounded = try cycles(SceneEditAutoCompact())
    XCTAssertLessThanOrEqual(bounded.maxBin, 2 * (168 + 176))
    XCTAssertLessThanOrEqual(bounded.maxNodes, 8)
    XCTAssertEqual(try summarize(bounded.last).nodes.map { $0.name }, try summarize(base).nodes.map { $0.name })
    let unbounded = try cycles(.disabled)
    XCTAssertGreaterThanOrEqual(unbounded.maxBin, 168 + 50 * 176)
  }

  func testAppendRemoveSemanticsGuardsAndHardening() throws {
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
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Room", op: .append, parent: "Lamp"))
      }, "op 'append' takes a single `parent` (`target` is an alias)")
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Nope"))
      }, "Target \"Nope\" is absent or ambiguous")
    for bad: SceneEditTransform in [
      .trs(translation: [0, .nan, 0]), .trs(rotation: [0, 0, 0, 2]), .trs(scale: [1, 1]),
      .matrix([Double](repeating: 0, count: 15)),
      .matrix([1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    ] {
      XCTAssertNotNil(
        message {
          _ = try SceneEditor.prepareSceneEditResult(
            baseGlb: base, replacementGlb: rep, options: SceneEditOptions(op: .append, transform: bad))
        })
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Table", parent: "Room"))
      }, "`parent` and `transform` are only valid for op 'append'")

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
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: removed.glb, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Target \"Lamp\" is not attached to a scene")
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: removed.glb, replacementGlb: rep, options: SceneEditOptions(target: "Lamp"))
      }, "Target \"Lamp\" is not attached to a scene")
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rep, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "op 'remove' does not take a replacement")

    // Fail-closed guards (remove and replace share the reference checks).
    let animated = try withJson(base) {
      $0["animations"] = self.js(
        #"[{"samplers":[{"input":0,"output":0}],"channels":[{"sampler":0,"target":{"node":4,"path":"translation"}}]}]"#)
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: animated, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Skinned, instanced, LOD, or animated targets unsupported")
    let pointer = try withJson(base) {
      $0["extensionsUsed"] = ["KHR_interactivity"]
      $0["extensions"] = self.js(
        #"{"KHR_interactivity":{"graphs":[{"nodes":[{"op":"pointer/set","configuration":{"pointer":{"value":["/nodes/4/translation"]}}}]}]}}"#)
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: pointer, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Edit detaches node referenced by KHR_interactivity")
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: pointer, replacementGlb: rep, options: SceneEditOptions(target: "Lamp"))
      }, "Edit detaches resource referenced by pointer")
    XCTAssertNoThrow(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: pointer, replacementGlb: nil, options: SceneEditOptions(target: "Table", op: .remove)))
    let hit = try withJson(base) {
      $0["extensionsUsed"] = ["KHR_interactivity"]
      $0["extensions"] = self.js(
        #"{"KHR_interactivity":{"graphs":[{"nodes":[{"op":"event/onSelect","configuration":{"nodeIndex":{"value":[3]}}}]}]}}"#)
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: hit, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Edit detaches node referenced by KHR_interactivity")
    let skinned = try withJson(base) { $0["skins"] = self.js(#"[{"joints":[4]}]"#) }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: skinned, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Edit detaches skin joints")
    let instanced = try withJson(base) {
      $0["extensionsUsed"] = ["EXT_mesh_gpu_instancing"]
      var ns = ($0["nodes"] as? [[String: Any]]) ?? []
      ns[1]["extensions"] = self.js(#"{"EXT_mesh_gpu_instancing":{"attributes":{}}}"#)
      $0["nodes"] = ns
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: instanced, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
      }, "Skinned, instanced, LOD, or animated targets unsupported")
    let draco = try withJson(base) { $0["extensionsUsed"] = ["KHR_draco_mesh_compression"] }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: draco, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Unsupported extension \"KHR_draco_mesh_compression\"")

    // Hostile input fails with errors, never crashes.
    let badScene = try withJson(base) { $0["scene"] = 3_000_000_000.0 }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: badScene, replacementGlb: rep, options: SceneEditOptions(op: .append))
      }, "Invalid active scene")
    let negScene = try withJson(base) { $0["scene"] = -1 }
    XCTAssertNotNil(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: negScene, replacementGlb: rep, options: SceneEditOptions(op: .append))
      })
    let shortTrs = try withJson(base) {
      var ns = ($0["nodes"] as? [[String: Any]]) ?? []
      ns[2]["rotation"] = [0, 0]
      $0["nodes"] = ns
    }
    // Malformed TRS outside the edited subtree does not block an edit (Web parity).
    XCTAssertNil(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: shortTrs, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
      })
    // Replace on a scene-less base and bad replacement roots fail cleanly.
    let sceneless = try withJson(base) {
      $0.removeValue(forKey: "scenes")
      $0.removeValue(forKey: "scene")
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: sceneless, replacementGlb: rep, options: SceneEditOptions(target: "Table"))
      }, "Invalid node reference")
    for badRoot in [-6, 99] {
      let badRep = try withJson(rep) { $0["scenes"] = self.js("[{\"nodes\":[\(badRoot)]}]") }
      XCTAssertEqual(
        message {
          _ = try SceneEditor.prepareSceneEditResult(
            baseGlb: base, replacementGlb: badRep, options: SceneEditOptions(target: "Table"))
        }, "Invalid node reference")
    }
    let hugeIndex = try withJson(base) {
      $0["extensionsUsed"] = ["KHR_interactivity"]
      $0["extensions"] = self.js(
        #"{"KHR_interactivity":{"graphs":[{"nodes":[{"op":"event/onSelect","configuration":{"nodeIndex":{"value":[1e300]}}}]}]}}"#)
    }
    XCTAssertNoThrow(
      try SceneEditor.prepareSceneEditResult(
        baseGlb: hugeIndex, replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove)))
    var truncated = [UInt8](base.prefix(base.count - 8))
    let tl = truncated.count
    truncated[8] = UInt8(tl & 0xff)
    truncated[9] = UInt8((tl >> 8) & 0xff)
    truncated[10] = UInt8((tl >> 16) & 0xff)
    truncated[11] = UInt8((tl >> 24) & 0xff)
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: Data(truncated), replacementGlb: nil, options: SceneEditOptions(target: "Lamp", op: .remove))
      }, "Truncated GLB BIN")
    let evilRep = try withJson(rep) {
      var bvs = ($0["bufferViews"] as? [[String: Any]]) ?? []
      bvs[0]["byteOffset"] = -168
      $0["bufferViews"] = bvs
    }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: evilRep, options: SceneEditOptions(op: .append))
      }, "Invalid bufferView byte range")
    let hugeOffset = try withJson(rep) {
      var bvs = ($0["bufferViews"] as? [[String: Any]]) ?? []
      bvs[0]["byteOffset"] = 9.2e18
      $0["bufferViews"] = bvs
    }
    XCTAssertNotNil(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: hugeOffset, options: SceneEditOptions(op: .append))
      })
    let nullNode = try withJson(base) {
      var ns = ($0["nodes"] as? [Any]) ?? []
      ns.append(NSNull())
      $0["nodes"] = ns
    }
    XCTAssertNotNil(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: nullNode, replacementGlb: rep, options: SceneEditOptions(op: .append, parent: "Counter"))
      })
    let rotated = try withJson(rep) {
      var ns = ($0["nodes"] as? [[String: Any]]) ?? []
      ns[0]["rotation"] = [0, 0.3826834323650898, 0, 0.9238795325112867]
      $0["nodes"] = ns
    }
    XCTAssertTrue(
      (message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: rotated,
          options: SceneEditOptions(op: .append, transform: .trs(scale: [3, 1, 1])))
      } ?? "").contains("would shear"))

    // Repeated replace stays bounded (compaction reclaims the old subtree).
    var cycled = base
    var sizes: [Int] = []
    for _ in 0..<6 {
      cycled = try SceneEditor.prepareSceneEditResult(
        baseGlb: cycled, replacementGlb: rep, options: SceneEditOptions(target: "Table")
      ).glb
      sizes.append(cycled.count)
    }
    XCTAssertEqual(Array(sizes.dropFirst()), Array(sizes.dropLast()))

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

    // Replacements may carry safe KHR material extensions (emissive_strength, iridescence,
    // anisotropy, dispersion), while KHR_materials_variants remains rejected.
    let emExts = [
      "KHR_materials_emissive_strength",
      "KHR_materials_iridescence",
      "KHR_materials_anisotropy",
      "KHR_materials_dispersion",
    ]
    let emRep = try withJson(rep) {
      $0["extensionsUsed"] = emExts
      var mats = ($0["materials"] as? [[String: Any]]) ?? []
      mats[0]["extensions"] = [
        "KHR_materials_emissive_strength": ["emissiveStrength": 2.5],
        "KHR_materials_iridescence": ["iridescenceFactor": 0.4],
        "KHR_materials_anisotropy": ["anisotropyStrength": 0.3],
        "KHR_materials_dispersion": ["dispersion": 0.1],
      ]
      $0["materials"] = mats
    }
    let emMerged = try SceneEditor.prepareSceneEditResult(
      baseGlb: base, replacementGlb: emRep, options: SceneEditOptions(op: .append))
    let emUsed = Set((try unpackJson(emMerged.glb)["extensionsUsed"] as? [String]) ?? [])
    for extName in emExts {
      XCTAssertTrue(emUsed.contains(extName), "Expected appended model to preserve \(extName)")
    }
    let varRep = try withJson(rep) { $0["extensionsUsed"] = ["KHR_materials_variants"] }
    XCTAssertEqual(
      message {
        _ = try SceneEditor.prepareSceneEditResult(
          baseGlb: base, replacementGlb: varRep, options: SceneEditOptions(op: .append))
      }, "Unsupported replacement features")
  }
}
