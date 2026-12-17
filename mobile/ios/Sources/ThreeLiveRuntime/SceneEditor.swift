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

/// Status of a `SceneEditor` operation (mirrors `three-live/src/plugins/edits.ts`).
public enum SceneEditStatus: String, Sendable, Equatable {
  case preview
  case accepted
  case rejected
  case undone
}

/// Scene edit operation (mirrors Web `op: 'replace' | 'append' | 'remove'`).
/// - `replace`: splice the replacement's roots under the named target (target mesh dropped).
/// - `append`: add the replacement's roots under `parent` (or the active scene root list)
///   without reindexing existing nodes.
/// - `remove`: detach the named subtree (detach-only; node indices stay stable).
public enum SceneEditOp: String, Sendable, Equatable {
  case replace
  case append
  case remove
}

/// Local transform applied to each appended root, composed in the parent's space with the
/// root's own transform (see `SceneEditor.prepareSceneEditResult`).
public enum SceneEditTransform: Sendable, Equatable {
  /// Translation (3), unit-quaternion rotation `[x, y, z, w]` (4), and scale (3).
  case trs(translation: [Double]? = nil, rotation: [Double]? = nil, scale: [Double]? = nil)
  /// Column-major 4x4 matrix (16 values).
  case matrix([Double])
}

/// Geometric constraints graded when splicing a replacement subtree.
public struct SceneEditConstraints: Sendable, Equatable {
  public var preserveHeightTolerance: Double?
  public var preserveBoundsTolerance: Double?
  public var preserveFootprintTolerance: Double?
  public var maxBounds: (Double, Double, Double)?
  /// Every edited primitive must match the first material of this named node.
  public var matchMaterialOf: String?

  public init(
    preserveHeightTolerance: Double? = nil,
    preserveBoundsTolerance: Double? = nil,
    preserveFootprintTolerance: Double? = nil,
    maxBounds: (Double, Double, Double)? = nil,
    matchMaterialOf: String? = nil
  ) {
    self.preserveHeightTolerance = preserveHeightTolerance
    self.preserveBoundsTolerance = preserveBoundsTolerance
    self.preserveFootprintTolerance = preserveFootprintTolerance
    self.maxBounds = maxBounds
    self.matchMaterialOf = matchMaterialOf
  }

  public static func == (lhs: SceneEditConstraints, rhs: SceneEditConstraints) -> Bool {
    lhs.preserveHeightTolerance == rhs.preserveHeightTolerance
      && lhs.preserveBoundsTolerance == rhs.preserveBoundsTolerance
      && lhs.preserveFootprintTolerance == rhs.preserveFootprintTolerance
      && lhs.maxBounds?.0 == rhs.maxBounds?.0
      && lhs.maxBounds?.1 == rhs.maxBounds?.1
      && lhs.maxBounds?.2 == rhs.maxBounds?.2
      && lhs.matchMaterialOf == rhs.matchMaterialOf
  }
}

/// Options for `SceneEditor.previewNodeEdit`. `target` is required for `.replace` / `.remove`;
/// for `.append` it is an alias for `parent`.
public struct SceneEditOptions: Sendable, Equatable {
  public var target: String?
  public var replacementTarget: String?
  public var preserveTransform: Bool
  public var preserveTargetName: Bool
  public var constraints: SceneEditConstraints?
  public var op: SceneEditOp
  /// Append only: named node to attach under (default: active scene root list).
  public var parent: String?
  /// Append only: transform composed onto each appended root.
  public var transform: SceneEditTransform?
  /// Replace/append: assign a copy of this named node's first material to the new subtree.
  public var copyMaterialFrom: String?

  public init(
    target: String? = nil,
    replacementTarget: String? = nil,
    preserveTransform: Bool = true,
    preserveTargetName: Bool = true,
    constraints: SceneEditConstraints? = nil,
    op: SceneEditOp = .replace,
    parent: String? = nil,
    transform: SceneEditTransform? = nil,
    copyMaterialFrom: String? = nil
  ) {
    self.target = target
    self.replacementTarget = replacementTarget
    self.preserveTransform = preserveTransform
    self.preserveTargetName = preserveTargetName
    self.constraints = constraints
    self.op = op
    self.parent = parent
    self.transform = transform
    self.copyMaterialFrom = copyMaterialFrom
  }
}

/// Individual constraint check result.
public struct SceneEditConstraintResult: Sendable, Equatable {
  public var name: String
  public var passed: Bool

  public init(name: String, passed: Bool) {
    self.name = name
    self.passed = passed
  }
}

/// Receipt returned by `previewNodeEdit`, `acceptNodeEdit`, `rejectNodeEdit`, and `undoNodeEdit`.
public struct SceneEditReceipt: Sendable, Equatable {
  public var editId: Int
  public var revision: Int
  public var status: SceneEditStatus
  public var applied: Bool
  /// Replace/remove: the target; append: `[parent]`, or empty for the scene root.
  public var targets: [String]
  public var constraints: [SceneEditConstraintResult]
  public var errors: [String]
  public var warnings: [String]
  public var undoDepth: Int
  public var op: SceneEditOp = .replace
}

/// Result of `SceneEditor.prepareSceneEditResult`.
public struct PreparedSceneEdit: Sendable, Equatable {
  public var glb: Data
  public var constraints: [SceneEditConstraintResult]
  /// Non-fatal notes (name collisions, ignored constraints, empty scene).
  public var warnings: [String]
}

public enum SceneEditError: Error, LocalizedError, Equatable {
  case invalidGlb(String)
  case targetNotFound(String)
  case ambiguousTarget(String)
  case previewAlreadyPending
  case noPendingPreview
  case nothingToUndo
  case invalidEdit(String)

  public var errorDescription: String? {
    switch self {
    case .invalidGlb(let m): return "Invalid GLB: \(m)"
    case .targetNotFound(let n): return "Target node not found: \(n)"
    case .ambiguousTarget(let n): return "Target node name is ambiguous: \(n)"
    case .previewAlreadyPending: return "A preview edit is already pending; accept or reject it first."
    case .noPendingPreview: return "No pending preview edit."
    case .nothingToUndo: return "Undo stack is empty."
    case .invalidEdit(let m): return m
    }
  }
}

/// Native sub-node GLB subtree editor with preview/accept/reject staging, constraint grading,
/// and bounded undo (cross-platform parity with `three-live/edits`).
public final class SceneEditor {
  public static let maxGlbBytes = 64 * 1024 * 1024
  public static let maxJsonBytes = 4 * 1024 * 1024
  public static let defaultUndoDepth = 8
  public static let maxUndoDepthLimit = 16

  public private(set) var currentGlb: Data
  public private(set) var revision: Int = 0
  public let maxUndoDepth: Int

  private var editCounter: Int = 0
  private var undoStack: [Data] = []
  private var pendingPreview: (glb: Data, receipt: SceneEditReceipt)?

  /// Optional host callback invoked whenever the active GLB changes (preview, reject, undo).
  public var onApplyModel: ((Data) -> Void)?

  public init(baseGlb: Data, maxUndoDepth: Int = SceneEditor.defaultUndoDepth) {
    self.currentGlb = baseGlb
    self.maxUndoDepth = max(1, min(Self.maxUndoDepthLimit, maxUndoDepth))
  }

  public var undoDepth: Int { undoStack.count }
  public var hasPendingPreview: Bool { pendingPreview != nil }

  /// Receipt targets: replace/remove target, or `[parent]` for append.
  public static func editTargets(_ options: SceneEditOptions) -> [String] {
    if options.op == .append {
      return [options.parent ?? options.target].compactMap { $0 }
    }
    return [options.target].compactMap { $0 }
  }

  /// Stages a scene edit preview without committing it to the undo stack yet.
  /// `replacementGlb` is required for `.replace` / `.append` and must be nil for `.remove`.
  public func previewNodeEdit(replacementGlb: Data? = nil, options: SceneEditOptions) throws
    -> SceneEditReceipt
  {
    guard pendingPreview == nil else { throw SceneEditError.previewAlreadyPending }
    let prepared = try Self.prepareSceneEditResult(
      baseGlb: currentGlb,
      replacementGlb: replacementGlb,
      options: options
    )
    editCounter += 1
    let receipt = SceneEditReceipt(
      editId: editCounter,
      revision: revision,
      status: .preview,
      applied: true,
      targets: Self.editTargets(options),
      constraints: prepared.constraints,
      errors: [],
      warnings: prepared.warnings,
      undoDepth: undoStack.count,
      op: options.op
    )
    pendingPreview = (prepared.glb, receipt)
    onApplyModel?(prepared.glb)
    return receipt
  }

  /// Commits the staged preview edit, pushing the prior GLB onto the bounded undo stack.
  public func acceptNodeEdit() throws -> SceneEditReceipt {
    guard let pending = pendingPreview else { throw SceneEditError.noPendingPreview }
    undoStack.append(currentGlb)
    if undoStack.count > maxUndoDepth {
      undoStack.removeFirst(undoStack.count - maxUndoDepth)
    }
    currentGlb = pending.glb
    revision += 1
    pendingPreview = nil
    var rc = pending.receipt
    rc.revision = revision
    rc.status = .accepted
    rc.applied = true
    rc.errors = []
    rc.undoDepth = undoStack.count
    return rc
  }

  /// Discards the staged preview and restores the last accepted GLB.
  public func rejectNodeEdit() throws -> SceneEditReceipt {
    guard let pending = pendingPreview else { throw SceneEditError.noPendingPreview }
    pendingPreview = nil
    onApplyModel?(currentGlb)
    var rc = pending.receipt
    rc.revision = revision
    rc.status = .rejected
    rc.applied = false
    rc.errors = []
    rc.undoDepth = undoStack.count
    return rc
  }

  /// Undoes the most recently accepted edit and restores the previous GLB.
  public func undoNodeEdit() throws -> SceneEditReceipt {
    if pendingPreview != nil {
      pendingPreview = nil
    }
    guard let prev = undoStack.popLast() else { throw SceneEditError.nothingToUndo }
    currentGlb = prev
    revision += 1
    editCounter += 1
    onApplyModel?(currentGlb)
    return SceneEditReceipt(
      editId: editCounter,
      revision: revision,
      status: .undone,
      applied: true,
      targets: [],
      constraints: [],
      errors: [],
      warnings: [],
      undoDepth: undoStack.count
    )
  }

  // MARK: - Scene edits

  private static let allowedReplacementExtensions: Set<String> = [
    "KHR_materials_unlit", "KHR_materials_clearcoat", "KHR_materials_transmission",
    "KHR_materials_ior", "KHR_materials_volume", "KHR_materials_specular", "KHR_materials_sheen",
    "KHR_mesh_quantization", "KHR_node_visibility", "KHR_texture_transform",
    "EXT_meshopt_compression", "KHR_meshopt_compression",
  ]

  private static let safeTargetNodeExtensions: Set<String> = [
    "KHR_node_visibility", "ANDROID_xr_scenecore", "MOZ_hubs_components",
  ]

  /// Back-compat wrapper returning `(glb, constraints)`; see `prepareSceneEditResult`.
  public static func prepareSceneEdit(
    baseGlb: Data,
    replacementGlb: Data?,
    options: SceneEditOptions
  ) throws -> (Data, [SceneEditConstraintResult]) {
    let r = try prepareSceneEditResult(
      baseGlb: baseGlb, replacementGlb: replacementGlb, options: options)
    return (r.glb, r.constraints)
  }

  /// Applies a scene edit at the glTF document level and grades constraints (Web
  /// `prepareSceneEdit` parity). Existing node indices never move for append/remove.
  public static func prepareSceneEditResult(
    baseGlb: Data,
    replacementGlb: Data?,
    options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let (g, baseBin) = try unpackGlb(baseGlb)
    switch options.op {
    case .remove:
      guard replacementGlb == nil else {
        throw SceneEditError.invalidEdit("op 'remove' does not take a replacement")
      }
      return try prepareRemove(g, baseBin: baseBin, options: options)
    case .append:
      guard let rep = replacementGlb else {
        throw SceneEditError.invalidEdit("op 'append' needs a replacement")
      }
      return try prepareAppend(g, baseBin: baseBin, replacementGlb: rep, options: options)
    case .replace:
      guard let rep = replacementGlb else {
        throw SceneEditError.invalidEdit("op 'replace' needs a replacement")
      }
      guard options.parent == nil, options.transform == nil else {
        throw SceneEditError.invalidEdit("`parent` and `transform` are only valid for op 'append'")
      }
      return try prepareReplace(g, baseBin: baseBin, replacementGlb: rep, options: options)
    }
  }

  // MARK: JSON helpers

  private static func intVal(_ v: Any?) -> Int? {
    if let i = v as? Int { return i }
    if let n = v as? NSNumber { return n.intValue }
    return nil
  }

  private static func numVal(_ v: Any?) -> Double? {
    if let d = v as? Double { return d }
    if let i = v as? Int { return Double(i) }
    if let n = v as? NSNumber { return n.doubleValue }
    return nil
  }

  private static func ints(_ v: Any?) -> [Int] {
    ((v as? [Any]) ?? []).compactMap { intVal($0) }
  }

  private static func doubles(_ v: Any?) -> [Double]? {
    guard let a = v as? [Any] else { return nil }
    return a.map { numVal($0) ?? .nan }
  }

  private static func dicts(_ v: Any?) -> [[String: Any]] {
    (v as? [[String: Any]]) ?? []
  }

  private static func fail(_ m: String) -> SceneEditError { .invalidEdit(m) }

  private static func meshoptKey(_ holder: [String: Any]) -> String? {
    guard let ext = holder["extensions"] as? [String: Any] else { return nil }
    if ext["KHR_meshopt_compression"] is [String: Any] { return "KHR_meshopt_compression" }
    if ext["EXT_meshopt_compression"] is [String: Any] { return "EXT_meshopt_compression" }
    return nil
  }

  private static func meshoptExt(_ holder: [String: Any]?) -> [String: Any]? {
    guard let h = holder, let k = meshoptKey(h) else { return nil }
    return (h["extensions"] as? [String: Any])?[k] as? [String: Any]
  }

  // MARK: Graph helpers

  /// Nodes reachable from any scene, or nil when the document has no scenes.
  private static func attachedNodes(_ g: [String: Any]) -> Set<Int>? {
    let scenes = dicts(g["scenes"])
    if scenes.isEmpty { return nil }
    let nodes = dicts(g["nodes"])
    var out = Set<Int>()
    var pending = scenes.flatMap { ints($0["nodes"]) }
    while let i = pending.popLast() {
      guard i >= 0, i < nodes.count, !out.contains(i) else { continue }
      out.insert(i)
      pending.append(contentsOf: ints(nodes[i]["children"]))
    }
    return out
  }

  /// Resolves a unique node name; scene-attached nodes win over detached (removed) ones.
  private static func resolveNode(_ g: [String: Any], _ name: String) throws -> Int {
    guard !name.trimmingCharacters(in: .whitespaces).isEmpty else {
      throw fail("An edit needs named targets")
    }
    let nodes = dicts(g["nodes"])
    var found = nodes.indices.filter { (nodes[$0]["name"] as? String) == name }
    if let attached = attachedNodes(g) {
      let live = found.filter { attached.contains($0) }
      if !live.isEmpty { found = live }
    }
    if found.isEmpty { throw SceneEditError.targetNotFound(name) }
    if found.count > 1 { throw SceneEditError.ambiguousTarget(name) }
    return found[0]
  }

  /// Stack-order descendant walk (matches Web `collectDescendants` iteration order).
  private static func collectDescendants(_ g: [String: Any], _ roots: [Int]) throws -> [Int] {
    let nodes = dicts(g["nodes"])
    var seen = Set<Int>()
    var out: [Int] = []
    var pending = roots
    while let i = pending.popLast() {
      if seen.contains(i) { continue }
      guard i >= 0, i < nodes.count else { throw fail("Invalid node reference") }
      seen.insert(i)
      out.append(i)
      pending.append(contentsOf: ints(nodes[i]["children"]))
    }
    return out
  }

  private static func assertSafeSubtree(
    _ g: [String: Any], _ affected: Set<Int>, allowAnimatedRoots: Set<Int>
  ) throws {
    let nodes = dicts(g["nodes"])
    var unsafe = affected.contains { i in
      nodes[i]["skin"] != nil
        || ((nodes[i]["extensions"] as? [String: Any])?.keys.contains {
          !safeTargetNodeExtensions.contains($0)
        } ?? false)
    }
    if !unsafe {
      unsafe = nodes.indices.contains { ni in
        guard !affected.contains(ni) else { return false }
        let lod = ((nodes[ni]["extensions"] as? [String: Any])?["MSFT_lod"] as? [String: Any])?["ids"]
        return ints(lod).contains { affected.contains($0) }
      }
    }
    if !unsafe {
      for a in dicts(g["animations"]) {
        for ch in dicts(a["channels"]) {
          guard let target = ch["target"] as? [String: Any], let tn = intVal(target["node"]) else {
            continue
          }
          if (affected.contains(tn) && !allowAnimatedRoots.contains(tn))
            || (allowAnimatedRoots.contains(tn) && (target["path"] as? String) == "weights")
          {
            unsafe = true
          }
        }
      }
    }
    if unsafe { throw fail("Skinned, instanced, LOD, or animated targets unsupported") }
  }

  private static func assertNoOverlap(_ g: [String: Any], _ selected: [Int]) throws {
    for i in selected {
      for j in selected where j != i {
        if try collectDescendants(g, [j]).contains(i) { throw fail("Overlapping edit targets") }
      }
    }
  }

  private static func activeSceneHasMesh(_ g: [String: Any]) -> Bool {
    let scenes = dicts(g["scenes"])
    let si = intVal(g["scene"]) ?? 0
    guard si >= 0, si < scenes.count else { return false }
    let nodes = dicts(g["nodes"])
    var seen = Set<Int>()
    var pending = ints(scenes[si]["nodes"])
    while let i = pending.popLast() {
      guard i >= 0, i < nodes.count, !seen.contains(i) else { continue }
      seen.insert(i)
      if nodes[i]["mesh"] != nil { return true }
      pending.append(contentsOf: ints(nodes[i]["children"]))
    }
    return false
  }

  private enum PtrRef {
    case index(Int)
    case dynamic
  }

  private static func ptrNode(_ p: Any?) -> PtrRef? {
    guard let s = p as? String, s.hasPrefix("/nodes/") else { return nil }
    let rest = s.dropFirst("/nodes/".count)
    let seg = rest.split(separator: "/", omittingEmptySubsequences: false).first.map { String($0) } ?? ""
    if !seg.isEmpty, seg.allSatisfy({ $0.isASCII && $0.isNumber }), let i = Int(seg) {
      return .index(i)
    }
    return .dynamic
  }

  private struct DynamicSlot {}

  private static func slotValue(_ bag: [String: Any]?, _ key: String) -> Any? {
    guard let raw = bag?[key] else { return nil }
    if let d = raw as? [String: Any] {
      if let n = d["node"], !(n is NSNull) { return DynamicSlot() }
      let v = d["value"]
      if let a = v as? [Any], a.count == 1 { return a[0] }
      return v
    }
    if let a = raw as? [Any], a.count == 1 { return a[0] }
    return raw
  }

  private static func exactIndex(_ v: Any?) -> Int? {
    guard let d = XRJSON.number(v), d.isFinite, d == d.rounded() else { return nil }
    return Int(d)
  }

  /// Fail-closed scan: no interactivity/animation pointer may reach `nodes`.
  private static func assertNodesUnreferenced(_ g: [String: Any], _ nodes: Set<Int>) throws {
    for a in dicts(g["animations"]) {
      for ch in dicts(a["channels"]) {
        let kp =
          (((ch["target"] as? [String: Any])?["extensions"] as? [String: Any])?[
            "KHR_animation_pointer"] as? [String: Any])
        switch ptrNode(kp?["pointer"]) {
        case .dynamic?:
          throw fail("Edit detaches node referenced by KHR_animation_pointer")
        case .index(let i)? where nodes.contains(i):
          throw fail("Edit detaches node referenced by KHR_animation_pointer")
        default: break
        }
      }
    }
    guard let ext = (g["extensions"] as? [String: Any])?["KHR_interactivity"] else { return }
    let extMap = ext as? [String: Any]
    let graphs: [Any]
    if let gs = extMap?["graphs"] as? [Any] {
      graphs = gs
    } else if let em = extMap, em["nodes"] is [Any] {
      graphs = [em]
    } else {
      throw fail("Invalid KHR_interactivity extension")
    }
    for grAny in graphs {
      guard let gnodes = (grAny as? [String: Any])?["nodes"] as? [Any] else {
        throw fail("Invalid KHR_interactivity graph")
      }
      for gnAny in gnodes {
        guard let gn = gnAny as? [String: Any] else { continue }
        for bag in [gn["configuration"] as? [String: Any], gn["values"] as? [String: Any]] {
          guard let bag = bag else { continue }
          for key in bag.keys {
            let v = slotValue(bag, key)
            if key == "nodeIndex" || key == "node", XRJSON.number(v) != nil {
              if let i = exactIndex(v), nodes.contains(i) {
                throw fail("Edit detaches node referenced by KHR_interactivity")
              }
              continue
            }
            guard let ref = ptrNode(v) else { continue }
            if case .index(let i) = ref {
              if nodes.contains(i) {
                throw fail("Edit detaches node referenced by KHR_interactivity")
              }
              continue
            }
            var bound: [Any] = [DynamicSlot()]
            if let s = v as? String, let open = s.range(of: "/nodes/{"),
              let close = s.range(of: "}", range: open.upperBound..<s.endIndex)
            {
              let param = String(s[open.upperBound..<close.lowerBound])
              let valid =
                !param.isEmpty
                && param.unicodeScalars.allSatisfy {
                  CharacterSet.alphanumerics.contains($0) || $0 == "_"
                }
              if valid, open.lowerBound == s.startIndex {
                bound = [
                  slotValue(gn["values"] as? [String: Any], param) as Any?,
                  slotValue(gn["configuration"] as? [String: Any], param) as Any?,
                ].compactMap { $0 }
              }
            }
            let ok =
              !bound.isEmpty
              && bound.allSatisfy { b in
                if let i = exactIndex(b) { return !nodes.contains(i) }
                return false
              }
            if !ok {
              throw fail("Edit may detach node referenced by a dynamic KHR_interactivity pointer")
            }
          }
        }
      }
    }
  }

  private static func assertReplacementSupported(_ g: [String: Any], _ r: [String: Any]) throws {
    let disallowedNodeExt = dicts(r["nodes"]).contains { n in
      n["skin"] != nil
        || ((n["extensions"] as? [String: Any])?.keys.contains { $0 != "KHR_node_visibility" }
          ?? false)
    }
    let used =
      ((r["extensionsUsed"] as? [Any]) ?? []) + ((r["extensionsRequired"] as? [Any]) ?? [])
    let unsupported =
      used.contains { !allowedReplacementExtensions.contains(($0 as? String) ?? "") }
      || r["extensions"] != nil
      || !dicts(r["skins"]).isEmpty
      || !dicts(r["animations"]).isEmpty
      || !dicts(r["cameras"]).isEmpty
      || disallowedNodeExt
    if unsupported { throw fail("Unsupported replacement features") }
    func badBufs(_ v: Any?) -> Bool {
      dicts(v).enumerated().contains { i, b in
        b["uri"] != nil || (i > 0 && ((meshoptExt(b)?["fallback"] as? Bool) != true))
      }
    }
    if badBufs(g["buffers"]) || badBufs(r["buffers"]) {
      throw fail("Edits require a single embedded binary buffer")
    }
  }

  // MARK: Merge

  private struct Merged {
    var json: [String: Any]
    var bin: Data
    var newRoots: [Int]
    var nodeOffset: Int
  }

  private static func mapTextureInfos(
    _ value: Any, _ fn: (inout [String: Any]) throws -> Void
  ) rethrows -> Any {
    if var dict = value as? [String: Any] {
      for (k, c) in dict {
        if var cd = c as? [String: Any] {
          if k.hasSuffix("Texture"), intVal(cd["index"]) != nil { try fn(&cd) }
          dict[k] = try mapTextureInfos(cd, fn)
        } else if let arr = c as? [Any] {
          dict[k] = try arr.map { try mapTextureInfos($0, fn) }
        }
      }
      return dict
    }
    return value
  }

  /// Appends the subtree(s) of `roots` from the replacement after every existing resource
  /// (existing indices never move); see Android `SceneEditor.mergeSubtree`.
  private static func mergeSubtree(
    _ gIn: [String: Any], baseBin: Data, rep r: [String: Any], repBin: Data, roots: [Int]
  ) throws -> Merged {
    var g = gIn
    let rNodes = dicts(r["nodes"])
    let rMeshes = dicts(r["meshes"])
    let rMats = dicts(r["materials"])
    let rTex = dicts(r["textures"])
    let rAccs = dicts(r["accessors"])
    let rBvs = dicts(r["bufferViews"])
    let rImgs = dicts(r["images"])
    let rSamps = dicts(r["samplers"])

    let liveNodes = try collectDescendants(r, roots).sorted()
    var liveMeshes = Set<Int>()
    for i in liveNodes { if let m = intVal(rNodes[i]["mesh"]) { liveMeshes.insert(m) } }
    var liveMats = Set<Int>()
    var liveAccs = Set<Int>()
    for mi in liveMeshes {
      guard mi >= 0, mi < rMeshes.count else { throw fail("Invalid mesh reference") }
      for p in dicts(rMeshes[mi]["primitives"]) {
        if p["extensions"] != nil {
          throw fail("Replacement primitive extensions require an explicit adapter")
        }
        if let m = intVal(p["material"]) { liveMats.insert(m) }
        if let ix = intVal(p["indices"]) { liveAccs.insert(ix) }
        for attrs in [p["attributes"]] + ((p["targets"] as? [Any]) ?? []) {
          for v in ((attrs as? [String: Any]) ?? [:]).values {
            if let a = intVal(v) { liveAccs.insert(a) }
          }
        }
      }
    }
    var liveTex = Set<Int>()
    for mi in liveMats where mi >= 0 && mi < rMats.count {
      _ = mapTextureInfos(rMats[mi]) { t in
        if let ix = intVal(t["index"]) { liveTex.insert(ix) }
      }
    }
    var liveImgs = Set<Int>()
    var liveSamps = Set<Int>()
    for ti in liveTex {
      guard ti >= 0, ti < rTex.count else { throw fail("Invalid texture reference") }
      if rTex[ti]["extensions"] != nil {
        throw fail("Replacement texture extensions require an explicit adapter")
      }
      if let s = intVal(rTex[ti]["source"]) { liveImgs.insert(s) }
      if let s = intVal(rTex[ti]["sampler"]) { liveSamps.insert(s) }
    }
    var liveBvs = Set<Int>()
    for ai in liveAccs {
      guard ai >= 0, ai < rAccs.count else { throw fail("Invalid accessor reference") }
      let a = rAccs[ai]
      if let bv = intVal(a["bufferView"]) { liveBvs.insert(bv) }
      if let sparse = a["sparse"] as? [String: Any] {
        if let bv = intVal((sparse["indices"] as? [String: Any])?["bufferView"]) { liveBvs.insert(bv) }
        if let bv = intVal((sparse["values"] as? [String: Any])?["bufferView"]) { liveBvs.insert(bv) }
      }
    }
    for ii in liveImgs where ii >= 0 && ii < rImgs.count {
      if let bv = intVal(rImgs[ii]["bufferView"]) { liveBvs.insert(bv) }
    }

    var gNodes = dicts(g["nodes"])
    var gMeshes = dicts(g["meshes"])
    var gMats = dicts(g["materials"])
    var gTex = dicts(g["textures"])
    var gAccs = dicts(g["accessors"])
    var gBvs = dicts(g["bufferViews"])
    var gImgs = dicts(g["images"])
    var gSamps = dicts(g["samplers"])
    func remap(_ live: [Int], _ base: Int) -> [Int: Int] {
      var m: [Int: Int] = [:]
      for (k, old) in live.enumerated() { m[old] = base + k }
      return m
    }
    let sortedMeshes = liveMeshes.sorted()
    let sortedMats = liveMats.sorted()
    let sortedTex = liveTex.sorted()
    let sortedAccs = liveAccs.sorted()
    let sortedBvs = liveBvs.sorted()
    let sortedImgs = liveImgs.sorted()
    let sortedSamps = liveSamps.sorted()
    let nodeMap = remap(liveNodes, gNodes.count)
    let meshMap = remap(sortedMeshes, gMeshes.count)
    let matMap = remap(sortedMats, gMats.count)
    let texMap = remap(sortedTex, gTex.count)
    let accMap = remap(sortedAccs, gAccs.count)
    let bvMap = remap(sortedBvs, gBvs.count)
    let imgMap = remap(sortedImgs, gImgs.count)
    let sampMap = remap(sortedSamps, gSamps.count)
    func mapped(_ m: [Int: Int], _ v: Any?) throws -> Int? {
      guard let i = intVal(v) else { return nil }
      guard let n = m[i] else { throw fail("Invalid replacement reference") }
      return n
    }

    let binOffset = (baseBin.count + 3) & ~3
    if binOffset + repBin.count > maxGlbBytes { throw fail("Merged edit exceeds storage limit") }
    let baseBuffers = dicts(g["buffers"])
    let repBuffers = dicts(r["buffers"])
    let baseFallback: [String: Any]? = baseBuffers.count > 1 ? baseBuffers[1] : nil
    let repFallback: [String: Any]? = repBuffers.count > 1 ? repBuffers[1] : nil
    let baseFallbackLen = ((intVal(baseFallback?["byteLength"]) ?? 0) + 3) & ~3
    var repFallbackEnd = 0

    for bi in sortedBvs {
      guard bi >= 0, bi < rBvs.count else { throw fail("Invalid bufferView reference") }
      var bv = rBvs[bi]
      if let key = meshoptKey(bv), var ext = bv["extensions"] as? [String: Any],
        var m = ext[key] as? [String: Any]
      {
        if (intVal(m["buffer"]) ?? 0) != 0 { throw fail("Unsupported meshopt buffer") }
        m["buffer"] = 0
        m["byteOffset"] = (intVal(m["byteOffset"]) ?? 0) + binOffset
        ext[key] = m
        bv["extensions"] = ext
        if (intVal(bv["buffer"]) ?? 0) == 1 {
          let off = (intVal(bv["byteOffset"]) ?? 0) + baseFallbackLen
          bv["byteOffset"] = off
          repFallbackEnd = max(repFallbackEnd, off + (intVal(bv["byteLength"]) ?? 0))
        }
      } else {
        if (intVal(bv["buffer"]) ?? 0) != 0 { throw fail("Unsupported buffer reference") }
        bv["buffer"] = 0
        bv["byteOffset"] = (intVal(bv["byteOffset"]) ?? 0) + binOffset
      }
      gBvs.append(bv)
    }
    for ai in sortedAccs {
      var a = rAccs[ai]
      if let bv = try mapped(bvMap, a["bufferView"]) { a["bufferView"] = bv }
      if var sparse = a["sparse"] as? [String: Any] {
        for part in ["indices", "values"] {
          if var pm = sparse[part] as? [String: Any], let bv = try mapped(bvMap, pm["bufferView"]) {
            pm["bufferView"] = bv
            sparse[part] = pm
          }
        }
        a["sparse"] = sparse
      }
      gAccs.append(a)
    }
    for ii in sortedImgs {
      guard ii >= 0, ii < rImgs.count else { throw fail("Invalid image reference") }
      var im = rImgs[ii]
      if let bv = try mapped(bvMap, im["bufferView"]) { im["bufferView"] = bv }
      gImgs.append(im)
    }
    for si in sortedSamps {
      guard si >= 0, si < rSamps.count else { throw fail("Invalid sampler reference") }
      gSamps.append(rSamps[si])
    }
    for ti in sortedTex {
      var t = rTex[ti]
      if let s = try mapped(imgMap, t["source"]) { t["source"] = s }
      if let s = try mapped(sampMap, t["sampler"]) { t["sampler"] = s }
      gTex.append(t)
    }
    for mi in sortedMats {
      guard mi >= 0, mi < rMats.count else { throw fail("Invalid material reference") }
      let m = try mapTextureInfos(rMats[mi]) { t in
        if let ix = try mapped(texMap, t["index"]) { t["index"] = ix }
      }
      gMats.append((m as? [String: Any]) ?? [:])
    }
    for mi in sortedMeshes {
      var mesh = rMeshes[mi]
      var prims: [[String: Any]] = []
      for var p in dicts(mesh["primitives"]) {
        if let attrs = p["attributes"] as? [String: Any] {
          var na: [String: Any] = [:]
          for (k, v) in attrs { if let a = try mapped(accMap, v) { na[k] = a } }
          p["attributes"] = na
        }
        if let targets = p["targets"] as? [[String: Any]] {
          p["targets"] = try targets.map { t -> [String: Any] in
            var nt: [String: Any] = [:]
            for (k, v) in t { if let a = try mapped(accMap, v) { nt[k] = a } }
            return nt
          }
        }
        if let ix = try mapped(accMap, p["indices"]) { p["indices"] = ix }
        if let m = try mapped(matMap, p["material"]) { p["material"] = m }
        prims.append(p)
      }
      mesh["primitives"] = prims
      gMeshes.append(mesh)
    }
    let nodeOffset = gNodes.count
    for ni in liveNodes {
      var n = rNodes[ni]
      if let m = try mapped(meshMap, n["mesh"]) { n["mesh"] = m }
      let ch = ints(n["children"])
      if !ch.isEmpty { n["children"] = try ch.map { try mapped(nodeMap, $0)! } }
      gNodes.append(n)
    }
    for (key, items) in [
      ("nodes", gNodes), ("meshes", gMeshes), ("accessors", gAccs), ("bufferViews", gBvs),
      ("textures", gTex), ("samplers", gSamps), ("images", gImgs), ("materials", gMats),
    ] {
      if items.isEmpty { g.removeValue(forKey: key) } else { g[key] = items }
    }
    for key in ["extensionsUsed", "extensionsRequired"] {
      let add = (r[key] as? [String]) ?? []
      if add.isEmpty { continue }
      var merged = (g[key] as? [String]) ?? []
      for e in add where !merged.contains(e) { merged.append(e) }
      g[key] = merged
    }

    var bin = baseBin
    while bin.count < binOffset { bin.append(0) }
    bin.append(repBin)
    while bin.count % 4 != 0 { bin.append(0) }
    var buffers: [[String: Any]] = [["byteLength": bin.count]]
    if baseFallback != nil || (repFallback != nil && repFallbackEnd > 0) {
      var fb = baseFallback ?? repFallback ?? [:]
      fb["byteLength"] = max(baseFallbackLen, repFallbackEnd)
      buffers.append(fb)
    }
    g["buffers"] = buffers
    let newRoots = try roots.map { try mapped(nodeMap, $0)! }
    return Merged(json: g, bin: bin, newRoots: newRoots, nodeOffset: nodeOffset)
  }

  // MARK: Transforms & bounds

  private static func trsMatrix(_ t: [Double]?, _ q: [Double]?, _ s: [Double]?) -> [Double] {
    let x = q?[0] ?? 0, y = q?[1] ?? 0, z = q?[2] ?? 0, w = q?[3] ?? 1
    let sx = s?[0] ?? 1, sy = s?[1] ?? 1, sz = s?[2] ?? 1
    let c0: [Double] = [
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    ]
    let c1: [Double] = [
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    ]
    let c2: [Double] = [
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    ]
    let c3: [Double] = [t?[0] ?? 0, t?[1] ?? 0, t?[2] ?? 0, 1]
    return c0 + c1 + c2 + c3
  }

  private static func mulMat4(_ a: [Double], _ b: [Double]) -> [Double] {
    var out = [Double](repeating: 0, count: 16)
    for col in 0..<4 {
      for row in 0..<4 {
        var v = 0.0
        for k in 0..<4 { v += a[k * 4 + row] * b[col * 4 + k] }
        out[col * 4 + row] = v
      }
    }
    return out
  }

  private static func localMatrix(_ n: [String: Any]) -> [Double] {
    if let m = doubles(n["matrix"]), m.count == 16 { return m }
    return trsMatrix(doubles(n["translation"]), doubles(n["rotation"]), doubles(n["scale"]))
  }

  private static func finite(_ v: [Double]?, _ n: Int) -> Bool {
    guard let v = v else { return false }
    return v.count == n && v.allSatisfy { $0.isFinite }
  }

  private static func validateTransform(_ t: SceneEditTransform?) throws -> SceneEditTransform? {
    guard let t = t else { return nil }
    switch t {
    case .matrix(let m):
      if !finite(m, 16) { throw fail("transform.matrix must be 16 finite numbers") }
      return t
    case .trs(let tr, let rot, let sc):
      if let tr = tr, !finite(tr, 3) { throw fail("transform.translation must be 3 finite numbers") }
      if let rot = rot {
        if !finite(rot, 4) { throw fail("transform.rotation must be 4 finite numbers") }
        let len = (rot[0] * rot[0] + rot[1] * rot[1] + rot[2] * rot[2] + rot[3] * rot[3])
          .squareRoot()
        if abs(len - 1) > 1e-3 { throw fail("transform.rotation must be a unit quaternion") }
      }
      if let sc = sc, !finite(sc, 3) { throw fail("transform.scale must be 3 finite numbers") }
      return (tr == nil && rot == nil && sc == nil) ? nil : t
    }
  }

  /// Composes `t` (parent space) with an appended root's own transform: (1) root has no
  /// transform -> copy `t`; (2) `t` is translation-only and the root uses TRS -> translations
  /// add; (3) otherwise `matrix = M(t) * M(root)` (TRS removed).
  private static func applyAppendTransform(_ n: inout [String: Any], _ t: SceneEditTransform) throws {
    let hasOwn = ["matrix", "translation", "rotation", "scale"].contains { n[$0] != nil }
    if !hasOwn {
      switch t {
      case .matrix(let m): n["matrix"] = m
      case .trs(let tr, let rot, let sc):
        if let tr = tr { n["translation"] = tr }
        if let rot = rot { n["rotation"] = rot }
        if let sc = sc { n["scale"] = sc }
      }
      return
    }
    if case .trs(let tr?, nil, nil) = t, n["matrix"] == nil {
      let own = doubles(n["translation"]) ?? [0, 0, 0]
      n["translation"] = (0..<3).map { tr[$0] + own[$0] }
      return
    }
    let tm: [Double]
    switch t {
    case .matrix(let m): tm = m
    case .trs(let tr, let rot, let sc): tm = trsMatrix(tr, rot, sc)
    }
    let m = mulMat4(tm, localMatrix(n))
    if !m.allSatisfy({ $0.isFinite }) { throw fail("Appended transform is not representable") }
    n["matrix"] = m
    n.removeValue(forKey: "translation")
    n.removeValue(forKey: "rotation")
    n.removeValue(forKey: "scale")
  }

  /// World-space AABB size of `roots` from POSITION accessor min/max corners.
  private static func subtreeWorldSize(_ g: [String: Any], _ roots: [Int]) throws -> [Double]? {
    let nodes = dicts(g["nodes"])
    var parentOf: [Int: Int] = [:]
    for (i, n) in nodes.enumerated() { for c in ints(n["children"]) { parentOf[c] = i } }
    func world(_ i: Int, _ depth: Int = 0) -> [Double] {
      let local = localMatrix(nodes[i])
      guard let p = parentOf[i], depth <= nodes.count else { return local }
      return mulMat4(world(p, depth + 1), local)
    }
    var mn = [Double](repeating: .infinity, count: 3)
    var mx = [Double](repeating: -.infinity, count: 3)
    let meshes = dicts(g["meshes"])
    let accessors = dicts(g["accessors"])
    for i in try collectDescendants(g, roots) {
      guard let mi = intVal(nodes[i]["mesh"]), mi >= 0, mi < meshes.count else { continue }
      let wm = world(i)
      for p in dicts(meshes[mi]["primitives"]) {
        guard let pos = intVal((p["attributes"] as? [String: Any])?["POSITION"]),
          pos >= 0, pos < accessors.count,
          let amin = doubles(accessors[pos]["min"]), amin.count >= 3,
          let amax = doubles(accessors[pos]["max"]), amax.count >= 3
        else { continue }
        let acc = accessors[pos]
        let ct = intVal(acc["componentType"])
        let norm = XRJSON.bool(acc["normalized"]) == true
        let lo = (0..<3).map {
          XRLiveRuntimeSession.denormalizeAccessorValue(amin[$0], componentType: ct, normalized: norm)
        }
        let hi = (0..<3).map {
          XRLiveRuntimeSession.denormalizeAccessorValue(amax[$0], componentType: ct, normalized: norm)
        }
        for c in 0..<8 {
          let lp = (0..<3).map { ((c >> $0) & 1) == 1 ? hi[$0] : lo[$0] }
          for a in 0..<3 {
            let v = wm[a] * lp[0] + wm[4 + a] * lp[1] + wm[8 + a] * lp[2] + wm[12 + a]
            mn[a] = min(mn[a], v)
            mx[a] = max(mx[a], v)
          }
        }
      }
    }
    if !mn[0].isFinite { return nil }
    return (0..<3).map { mx[$0] - mn[$0] }
  }

  // MARK: Materials

  private static func firstMaterial(_ g: [String: Any], _ roots: [Int]) throws -> [String: Any] {
    let nodes = dicts(g["nodes"])
    let meshes = dicts(g["meshes"])
    let mats = dicts(g["materials"])
    for i in try collectDescendants(g, roots) {
      guard let mi = intVal(nodes[i]["mesh"]), mi >= 0, mi < meshes.count,
        let prim = dicts(meshes[mi]["primitives"]).first
      else { continue }
      if let m = intVal(prim["material"]), m >= 0, m < mats.count { return mats[m] }
      return [:]
    }
    throw fail("Material target has no primitives")
  }

  private static func sameMaterialProps(_ a: [String: Any], _ b: [String: Any]) -> Bool {
    func pick(_ m: [String: Any]) -> [[Double]] {
      var out: [[Double]] = []
      if let p = m["pbrMetallicRoughness"] as? [String: Any] {
        out.append(doubles(p["baseColorFactor"]) ?? [1, 1, 1, 1])
        out.append([numVal(p["metallicFactor"]) ?? 1, numVal(p["roughnessFactor"]) ?? 1])
      } else {
        out.append([])
      }
      out.append(doubles(m["emissiveFactor"]) ?? [0, 0, 0])
      return out
    }
    let alphaA = (a["alphaMode"] as? String) ?? "OPAQUE"
    let alphaB = (b["alphaMode"] as? String) ?? "OPAQUE"
    let dsA = XRJSON.bool(a["doubleSided"]) == true
    let dsB = XRJSON.bool(b["doubleSided"]) == true
    return pick(a) == pick(b) && alphaA == alphaB && dsA == dsB
  }

  private static func gradeSubtree(
    _ c: SceneEditConstraints, input: [String: Any], g: [String: Any], roots: [Int],
    into out: inout [SceneEditConstraintResult]
  ) throws {
    if let mb = c.maxBounds {
      let arr = [mb.0, mb.1, mb.2]
      if !arr.allSatisfy({ $0.isFinite && $0 >= 0 }) { throw fail("Invalid maxBounds constraint") }
      guard let size = try subtreeWorldSize(g, roots) else { throw fail("Target has no geometry") }
      out.append(
        SceneEditConstraintResult(name: "maxBounds", passed: (0..<3).allSatisfy { size[$0] <= arr[$0] }))
    }
    if let name = c.matchMaterialOf {
      let ref = try firstMaterial(input, [try resolveNode(input, name)])
      let nodes = dicts(g["nodes"])
      let meshes = dicts(g["meshes"])
      let mats = dicts(g["materials"])
      var all = true
      for i in try collectDescendants(g, roots) {
        guard let mi = intVal(nodes[i]["mesh"]), mi >= 0, mi < meshes.count else { continue }
        for p in dicts(meshes[mi]["primitives"]) {
          let m = intVal(p["material"]).flatMap { $0 >= 0 && $0 < mats.count ? mats[$0] : nil } ?? [:]
          if !sameMaterialProps(m, ref) { all = false }
        }
      }
      out.append(SceneEditConstraintResult(name: "matchMaterialOf", passed: all))
    }
  }

  private static func assignCopiedMaterial(
    _ g: inout [String: Any], _ material: [String: Any]?, _ roots: [Int]
  ) throws {
    guard let material = material else { return }
    var mats = dicts(g["materials"])
    mats.append(material)
    let idx = mats.count - 1
    g["materials"] = mats
    let nodes = dicts(g["nodes"])
    var meshes = dicts(g["meshes"])
    for i in try collectDescendants(g, roots) {
      guard let mi = intVal(nodes[i]["mesh"]), mi >= 0, mi < meshes.count else { continue }
      meshes[mi]["primitives"] = dicts(meshes[mi]["primitives"]).map { p -> [String: Any] in
        var p = p
        p["material"] = idx
        return p
      }
    }
    g["meshes"] = meshes
  }

  private static func replacementRoots(_ r: [String: Any], _ options: SceneEditOptions) throws
    -> [Int]
  {
    var roots: [Int]
    if let name = options.replacementTarget, !name.isEmpty {
      roots = [try resolveNode(r, name)]
    } else {
      let scenes = dicts(r["scenes"])
      let si = intVal(r["scene"]) ?? 0
      roots = si >= 0 && si < scenes.count ? ints(scenes[si]["nodes"]) : []
    }
    if roots.isEmpty { throw fail("Replacement has no scene roots") }
    try assertNoOverlap(r, roots)
    return roots
  }

  // MARK: Ops

  private static func prepareRemove(
    _ gIn: [String: Any], baseBin: Data, options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    var g = gIn
    guard let target = options.target else { throw fail("op 'remove' needs a target") }
    let idx = try resolveNode(g, target)
    if let attached = attachedNodes(g), !attached.contains(idx) {
      throw fail("Target \"\(target)\" is not attached to a scene")
    }
    let affected = Set(try collectDescendants(g, [idx]))
    try assertSafeSubtree(g, affected, allowAnimatedRoots: [])
    for skin in dicts(g["skins"]) {
      if ints(skin["joints"]).contains(where: { affected.contains($0) })
        || (intVal(skin["skeleton"]).map { affected.contains($0) } ?? false)
      {
        throw fail("Edit detaches skin joints")
      }
    }
    try assertNodesUnreferenced(g, affected)
    var warnings: [String] = []
    if options.constraints != nil { warnings.append("\"constraints\" is ignored for op 'remove'") }
    if options.copyMaterialFrom != nil {
      warnings.append("\"copyMaterialFrom\" is ignored for op 'remove'")
    }
    if options.parent != nil { warnings.append("\"parent\" is ignored for op 'remove'") }
    if options.transform != nil { warnings.append("\"transform\" is ignored for op 'remove'") }
    var nodes = dicts(g["nodes"])
    for i in nodes.indices {
      guard nodes[i]["children"] != nil else { continue }
      let kept = ints(nodes[i]["children"]).filter { $0 != idx }
      if kept.isEmpty { nodes[i].removeValue(forKey: "children") } else { nodes[i]["children"] = kept }
    }
    g["nodes"] = nodes
    if var scenes = g["scenes"] as? [[String: Any]] {
      for s in scenes.indices where scenes[s]["nodes"] != nil {
        scenes[s]["nodes"] = ints(scenes[s]["nodes"]).filter { $0 != idx }
      }
      g["scenes"] = scenes
    }
    if !activeSceneHasMesh(g) { warnings.append("Removal leaves the active scene without meshes") }
    return PreparedSceneEdit(glb: try packGlb(json: g, bin: baseBin), constraints: [], warnings: warnings)
  }

  private static func prepareAppend(
    _ gIn: [String: Any], baseBin: Data, replacementGlb: Data, options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let input = gIn
    let transform = try validateTransform(options.transform)
    if let t = options.target, let p = options.parent, t != p {
      throw fail("op 'append' takes a single `parent` (`target` is an alias)")
    }
    let parentName = options.parent ?? options.target
    var parentIdx: Int?
    if let parentName = parentName {
      let p = try resolveNode(gIn, parentName)
      if let attached = attachedNodes(gIn), !attached.contains(p) {
        throw fail("Parent \"\(parentName)\" is not attached to a scene")
      }
      // TRS animation on the parent is fine: appended content follows it.
      try assertSafeSubtree(gIn, [p], allowAnimatedRoots: [p])
      parentIdx = p
    }
    let (r, repBin) = try unpackGlb(replacementGlb)
    try assertReplacementSupported(gIn, r)
    let copied = try options.copyMaterialFrom.map { try firstMaterial(gIn, [try resolveNode(gIn, $0)]) }
    let roots = try replacementRoots(r, options)
    let merged = try mergeSubtree(gIn, baseBin: baseBin, rep: r, repBin: repBin, roots: roots)
    var g = merged.json
    let newRoots = merged.newRoots
    var nodes = dicts(g["nodes"])
    if let t = transform {
      for i in newRoots { try applyAppendTransform(&nodes[i], t) }
    }
    if let p = parentIdx {
      nodes[p]["children"] = ints(nodes[p]["children"]) + newRoots
    } else {
      var scenes = dicts(g["scenes"])
      let si = intVal(g["scene"]) ?? 0
      while scenes.count <= si { scenes.append([:]) }
      scenes[si]["nodes"] = ints(scenes[si]["nodes"]) + newRoots
      g["scenes"] = scenes
      if g["scene"] == nil { g["scene"] = si }
    }
    g["nodes"] = nodes
    try assignCopiedMaterial(&g, copied, newRoots)

    var warnings: [String] = []
    nodes = dicts(g["nodes"])
    let attached = attachedNodes(g)
    var existing = Set<String>()
    for i in 0..<merged.nodeOffset {
      if let name = nodes[i]["name"] as? String, attached?.contains(i) ?? true { existing.insert(name) }
    }
    var collisions: [String] = []
    for i in try collectDescendants(g, newRoots).sorted() {
      if let name = nodes[i]["name"] as? String, existing.contains(name), !collisions.contains(name) {
        collisions.append(name)
      }
    }
    for name in collisions {
      warnings.append(
        "Appended node name \"\(name)\" duplicates an existing node; targeting \"\(name)\" by name is now ambiguous"
      )
    }
    var checks: [SceneEditConstraintResult] = []
    if let c = options.constraints {
      if c.preserveHeightTolerance != nil {
        warnings.append("Constraint \"preserveHeight\" is ignored for op 'append'")
      }
      if c.preserveBoundsTolerance != nil {
        warnings.append("Constraint \"preserveBounds\" is ignored for op 'append'")
      }
      if c.preserveFootprintTolerance != nil {
        warnings.append("Constraint \"preserveFootprint\" is ignored for op 'append'")
      }
      try gradeSubtree(c, input: input, g: g, roots: newRoots, into: &checks)
    }
    return PreparedSceneEdit(
      glb: try packGlb(json: g, bin: merged.bin), constraints: checks, warnings: warnings)
  }

  private static func prepareReplace(
    _ gIn: [String: Any], baseBin: Data, replacementGlb: Data, options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let input = gIn
    guard let target = options.target else { throw fail("op 'replace' needs a target") }
    let targetIdx = try resolveNode(gIn, target)
    let affected = Set(try collectDescendants(gIn, [targetIdx]))
    try assertSafeSubtree(gIn, affected, allowAnimatedRoots: [targetIdx])
    let (r, repBin) = try unpackGlb(replacementGlb)
    try assertReplacementSupported(gIn, r)
    let copied = try options.copyMaterialFrom.map { try firstMaterial(gIn, [try resolveNode(gIn, $0)]) }
    let roots = try replacementRoots(r, options)

    // Grade geometric constraints before splicing (local mesh extents, unchanged semantics).
    let repNodes = dicts(r["nodes"])
    let repRootIdx: Int
    if let name = options.replacementTarget, !name.isEmpty {
      repRootIdx = roots[0]
    } else if let idx = repNodes.firstIndex(where: { $0["mesh"] != nil }) {
      repRootIdx = idx
    } else {
      repRootIdx = roots[0]
    }
    let baseExtent = nodeMeshExtent(gltf: gIn, nodeIndex: targetIdx)
    let repExtent = nodeMeshExtent(gltf: r, nodeIndex: repRootIdx)
    var constraintResults: [SceneEditConstraintResult] = []
    if let c = options.constraints, let re = repExtent {
      if let tol = c.preserveHeightTolerance, let be = baseExtent {
        constraintResults.append(
          SceneEditConstraintResult(name: "preserveHeight", passed: abs(re.1 - be.1) <= tol))
      }
      if let tol = c.preserveBoundsTolerance, let be = baseExtent {
        let ok = abs(re.0 - be.0) <= tol && abs(re.1 - be.1) <= tol && abs(re.2 - be.2) <= tol
        constraintResults.append(SceneEditConstraintResult(name: "preserveBounds", passed: ok))
      }
      if let tol = c.preserveFootprintTolerance, let be = baseExtent {
        let ok = abs(re.0 - be.0) <= tol && abs(re.2 - be.2) <= tol
        constraintResults.append(SceneEditConstraintResult(name: "preserveFootprint", passed: ok))
      }
      if let mb = c.maxBounds {
        let ok = re.0 <= mb.0 && re.1 <= mb.1 && re.2 <= mb.2
        constraintResults.append(SceneEditConstraintResult(name: "maxBounds", passed: ok))
      }
    }

    let merged = try mergeSubtree(gIn, baseBin: baseBin, rep: r, repBin: repBin, roots: roots)
    var g = merged.json
    var nodes = dicts(g["nodes"])
    // Web parity: the target keeps its name/transform, drops its mesh and old children
    // (detached here; Web compacts them away), and parents the replacement roots.
    nodes[targetIdx].removeValue(forKey: "mesh")
    nodes[targetIdx]["children"] = merged.newRoots
    let targetName = nodes[targetIdx]["name"] as? String
    if options.preserveTargetName {
      for root in merged.newRoots where (nodes[root]["name"] as? String) == targetName {
        nodes[root].removeValue(forKey: "name")
      }
    }
    if !options.preserveTransform {
      for k in ["matrix", "translation", "rotation", "scale"] {
        nodes[targetIdx].removeValue(forKey: k)
      }
    }
    if !options.preserveTargetName, merged.newRoots.count == 1 {
      let root = merged.newRoots[0]
      if let next = nodes[root]["name"] {
        nodes[targetIdx]["name"] = next
      } else {
        nodes[targetIdx].removeValue(forKey: "name")
      }
      nodes[root].removeValue(forKey: "name")
    }
    g["nodes"] = nodes
    try assignCopiedMaterial(&g, copied, merged.newRoots)
    if let name = options.constraints?.matchMaterialOf {
      try gradeSubtree(
        SceneEditConstraints(matchMaterialOf: name), input: input, g: g, roots: [targetIdx],
        into: &constraintResults)
    }
    return PreparedSceneEdit(
      glb: try packGlb(json: g, bin: merged.bin), constraints: constraintResults, warnings: [])
  }

  private static func nodeMeshExtent(gltf: [String: Any], nodeIndex: Int) -> (Double, Double, Double)? {
    guard let nodes = gltf["nodes"] as? [[String: Any]], nodeIndex < nodes.count,
      let meshIdx = (nodes[nodeIndex]["mesh"] as? NSNumber)?.intValue,
      let meshes = gltf["meshes"] as? [[String: Any]], meshIdx < meshes.count,
      let prims = meshes[meshIdx]["primitives"] as? [[String: Any]],
      let accessors = gltf["accessors"] as? [[String: Any]]
    else { return nil }
    var minV = (Double.infinity, Double.infinity, Double.infinity)
    var maxV = (-Double.infinity, -Double.infinity, -Double.infinity)
    var found = false
    for p in prims {
      guard let attrs = p["attributes"] as? [String: Any],
        let posIdx = (attrs["POSITION"] as? NSNumber)?.intValue,
        posIdx >= 0, posIdx < accessors.count,
        let mn = accessors[posIdx]["min"] as? [NSNumber], mn.count >= 3,
        let mx = accessors[posIdx]["max"] as? [NSNumber], mx.count >= 3
      else { continue }
      let acc = accessors[posIdx]
      let compType = XRJSON.number(acc["componentType"]).flatMap { Int(exactly: $0) }
      let isNorm = XRJSON.bool(acc["normalized"]) == true
      let x0 = XRLiveRuntimeSession.denormalizeAccessorValue(mn[0].doubleValue, componentType: compType, normalized: isNorm)
      let y0 = XRLiveRuntimeSession.denormalizeAccessorValue(mn[1].doubleValue, componentType: compType, normalized: isNorm)
      let z0 = XRLiveRuntimeSession.denormalizeAccessorValue(mn[2].doubleValue, componentType: compType, normalized: isNorm)
      let x1 = XRLiveRuntimeSession.denormalizeAccessorValue(mx[0].doubleValue, componentType: compType, normalized: isNorm)
      let y1 = XRLiveRuntimeSession.denormalizeAccessorValue(mx[1].doubleValue, componentType: compType, normalized: isNorm)
      let z1 = XRLiveRuntimeSession.denormalizeAccessorValue(mx[2].doubleValue, componentType: compType, normalized: isNorm)
      minV.0 = min(minV.0, min(x0, x1))
      minV.1 = min(minV.1, min(y0, y1))
      minV.2 = min(minV.2, min(z0, z1))
      maxV.0 = max(maxV.0, max(x0, x1))
      maxV.1 = max(maxV.1, max(y0, y1))
      maxV.2 = max(maxV.2, max(z0, z1))
      found = true
    }
    return found ? (maxV.0 - minV.0, maxV.1 - minV.1, maxV.2 - minV.2) : nil
  }

  private static func readU32LE(_ data: Data, at offset: Int) -> UInt32 {
    let base = data.startIndex + offset
    return UInt32(data[base])
      | (UInt32(data[base + 1]) << 8)
      | (UInt32(data[base + 2]) << 16)
      | (UInt32(data[base + 3]) << 24)
  }

  private static func appendU32LE(_ data: inout Data, _ value: UInt32) {
    data.append(contentsOf: [
      UInt8(value & 0xFF),
      UInt8((value >> 8) & 0xFF),
      UInt8((value >> 16) & 0xFF),
      UInt8((value >> 24) & 0xFF),
    ])
  }

  private static func unpackGlb(_ data: Data) throws -> ([String: Any], Data) {
    guard data.count >= 20, data.count <= maxGlbBytes else {
      throw SceneEditError.invalidGlb("GLB size out of bounds")
    }
    guard readU32LE(data, at: 0) == 0x4654_6C67, readU32LE(data, at: 4) == 2 else {
      throw SceneEditError.invalidGlb("Bad GLB v2 header")
    }
    let jsonLen = Int(readU32LE(data, at: 12))
    let jsonType = readU32LE(data, at: 16)
    guard jsonType == 0x4E4F_534A, jsonLen > 0, jsonLen <= maxJsonBytes, 20 + jsonLen <= data.count else {
      throw SceneEditError.invalidGlb("Invalid JSON chunk")
    }
    let s = data.startIndex
    let jsonSlice = data.subdata(in: (s + 20)..<(s + 20 + jsonLen))
    guard let parsed = try JSONSerialization.jsonObject(with: jsonSlice) as? [String: Any] else {
      throw SceneEditError.invalidGlb("JSON root is not an object")
    }
    var bin = Data()
    let binHeaderOffset = 20 + jsonLen
    if binHeaderOffset + 8 <= data.count {
      let binLen = Int(readU32LE(data, at: binHeaderOffset))
      let binType = readU32LE(data, at: binHeaderOffset + 4)
      if binType == 0x004E_4942, binHeaderOffset + 8 + binLen <= data.count {
        bin = data.subdata(in: (s + binHeaderOffset + 8)..<(s + binHeaderOffset + 8 + binLen))
      }
    }
    return (parsed, bin)
  }

  private static func packGlb(json: [String: Any], bin: Data) throws -> Data {
    var jsonBytes = try JSONSerialization.data(withJSONObject: json)
    while jsonBytes.count % 4 != 0 { jsonBytes.append(0x20) }
    var binBytes = bin
    while binBytes.count % 4 != 0 { binBytes.append(0x00) }
    let hasBin = !binBytes.isEmpty
    let totalLen = 12 + 8 + jsonBytes.count + (hasBin ? 8 + binBytes.count : 0)
    var out = Data(capacity: totalLen)
    appendU32LE(&out, 0x4654_6C67)
    appendU32LE(&out, 2)
    appendU32LE(&out, UInt32(totalLen))
    appendU32LE(&out, UInt32(jsonBytes.count))
    appendU32LE(&out, 0x4E4F_534A)
    out.append(jsonBytes)
    if hasBin {
      appendU32LE(&out, UInt32(binBytes.count))
      appendU32LE(&out, 0x004E_4942)
      out.append(binBytes)
    }
    return out
  }
}
