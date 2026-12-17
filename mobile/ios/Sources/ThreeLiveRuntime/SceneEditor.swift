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
/// - `replace`: the target keeps its name/transform, drops its mesh and old children, and parents
///   the replacement's roots; the document is then compacted (Web parity).
/// - `append`: add the replacement's roots under `parent` (or the active scene root list)
///   without reindexing anything that already exists (`prepareSceneEditResult`).
/// - `remove`: detach the named subtree(s) (detach-only; `prepareSceneEditResult` keeps node
///   indices stable).
/// `SceneEditor` previews of append/remove may auto-compact (renumbering indices; see
/// `SceneEditAutoCompact`); use `SceneEditAutoCompact.disabled` to keep indices stable.
/// - `compact`: receipt-only op reported by `SceneEditor.compact()`; passing it to
///   `prepareSceneEditResult` throws `Unknown edit op "compact"` (Web parity).
public enum SceneEditOp: String, Sendable, Equatable {
  case replace
  case append
  case remove
  case compact
}

/// Auto-compaction policy for append/remove previews (Web `autoCompact`). Compaction runs when the
/// reclaimable BIN bytes reach `minWastedBytes` or `minWastedRatio` of the BIN (either one).
public struct SceneEditAutoCompact: Sendable, Equatable {
  public var enabled: Bool
  public var minWastedBytes: Int
  public var minWastedRatio: Double

  public init(enabled: Bool = true, minWastedBytes: Int = 4 * 1024 * 1024, minWastedRatio: Double = 0.25) {
    self.enabled = enabled
    self.minWastedBytes = minWastedBytes
    self.minWastedRatio = minWastedRatio
  }

  /// Never compact automatically (append/remove keep every existing index stable).
  public static let disabled = SceneEditAutoCompact(enabled: false)
}

/// Result of `SceneEditor.compactSceneDocument` (Web `SceneCompactionResult`).
public struct SceneCompactionResult: Sendable, Equatable {
  /// Compacted GLB, or the untouched input when compaction was skipped.
  public var glb: Data
  public var compacted: Bool
  /// BIN bytes reclaimed (4-byte padded input BIN minus compacted BIN).
  public var reclaimedBytes: Int
  /// `Compaction skipped: …` when a reference could not be proven safe.
  public var warnings: [String]
}

/// Local transform applied to each appended root, composed in the parent's space with the
/// root's own transform. Must be TRS-decomposable (no shear / projection).
public enum SceneEditTransform: Sendable, Equatable {
  /// Translation (3), unit-quaternion rotation `[x, y, z, w]` (4), and scale (3).
  case trs(translation: [Double]? = nil, rotation: [Double]? = nil, scale: [Double]? = nil)
  /// Column-major 4x4 affine matrix (16 values).
  case matrix([Double])
}

/// Constraints graded on the edited subtree in world space (Web parity): tolerances are relative
/// (`tol * max(beforeSize, 1e-6)`), `maxBounds` is an absolute world size.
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

/// Options for `SceneEditor.previewNodeEdit`. A target is required for `.replace` / `.remove`
/// (`target` and/or `targets`; empty `target` = unset); for `.append` it is an alias for `parent`.
public struct SceneEditOptions: Sendable, Equatable {
  /// Single-target convenience; prepended to `targets` when non-empty.
  public var target: String
  /// Multi-target replace/remove (Web `target: string[]`); append takes at most one.
  public var targets: [String]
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
    target: String = "",
    replacementTarget: String? = nil,
    preserveTransform: Bool = true,
    preserveTargetName: Bool = true,
    constraints: SceneEditConstraints? = nil,
    op: SceneEditOp = .replace,
    parent: String? = nil,
    transform: SceneEditTransform? = nil,
    copyMaterialFrom: String? = nil,
    targets: [String] = []
  ) {
    self.target = target
    self.targets = targets
    self.replacementTarget = replacementTarget
    self.preserveTransform = preserveTransform
    self.preserveTargetName = preserveTargetName
    self.constraints = constraints
    self.op = op
    self.parent = parent
    self.transform = transform
    self.copyMaterialFrom = copyMaterialFrom
  }

  /// Every requested target name: `target` (when non-empty) followed by `targets`.
  public var allTargets: [String] { (target.isEmpty ? [] : [target]) + targets }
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
  /// BIN bytes reclaimed by `compact()` or auto-compaction (when it ran).
  public var reclaimedBytes: Int? = nil
}

/// Result of `SceneEditor.prepareSceneEditResult`.
public struct PreparedSceneEdit: Sendable, Equatable {
  public var glb: Data
  public var constraints: [SceneEditConstraintResult]
  /// Non-fatal notes (name collisions, ignored options, empty scene).
  public var warnings: [String]
}

public enum SceneEditError: Error, LocalizedError, Equatable {
  case invalidGlb(String)
  case targetNotFound(String)
  case ambiguousTarget(String)
  case previewAlreadyPending
  case noPendingPreview
  case nothingToUndo
  /// Edit validation failure; the message matches Web `three-live/edits` verbatim.
  case invalidEdit(String)

  public var errorDescription: String? {
    switch self {
    case .invalidGlb(let m): return "Invalid GLB: \(m)"
    case .targetNotFound(let n), .ambiguousTarget(let n): return "Target \"\(n)\" is absent or ambiguous"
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
  /// Auto-compaction policy for append/remove previews (default on: 4 MiB or 25% of the BIN).
  public let autoCompact: SceneEditAutoCompact

  private var editCounter: Int = 0
  private var undoStack: [Data] = []
  private var pendingPreview: (glb: Data, receipt: SceneEditReceipt)?

  /// Optional host callback invoked whenever the active GLB changes (preview, reject, undo).
  public var onApplyModel: ((Data) -> Void)?

  public init(
    baseGlb: Data, maxUndoDepth: Int = SceneEditor.defaultUndoDepth,
    autoCompact: SceneEditAutoCompact = SceneEditAutoCompact()
  ) {
    self.currentGlb = baseGlb
    self.maxUndoDepth = max(1, min(Self.maxUndoDepthLimit, maxUndoDepth))
    self.autoCompact = autoCompact
  }

  public var undoDepth: Int { undoStack.count }
  public var hasPendingPreview: Bool { pendingPreview != nil }

  /// Receipt targets: replace/remove targets, or `[parent]` for append.
  public static func editTargets(_ options: SceneEditOptions) -> [String] {
    if options.op == .append {
      let p: String? = (options.parent?.isEmpty ?? true) ? nil : options.parent
      return p.map { [$0] } ?? options.allTargets
    }
    return options.allTargets
  }

  /// Stages a scene edit preview without committing it to the undo stack yet.
  /// `replacementGlb` is required for `.replace` / `.append` and must be nil for `.remove`.
  /// When a constraint fails nothing is published and a `.rejected` receipt
  /// (`errors == ["Edit constraints failed"]`) is returned.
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
    var receipt = SceneEditReceipt(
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
    if prepared.constraints.contains(where: { !$0.passed }) {
      receipt.status = .rejected
      receipt.applied = false
      receipt.errors = ["Edit constraints failed"]
      return receipt
    }
    var glb = prepared.glb
    // `replace` already compacts; append/remove only detach.
    if options.op != .replace {
      let (out, reclaimed) = try Self.autoCompactSceneDocument(glb, autoCompact, &receipt.warnings)
      glb = out
      if reclaimed > 0 { receipt.reclaimedBytes = reclaimed }
    }
    pendingPreview = (glb, receipt)
    onApplyModel?(glb)
    return receipt
  }

  /// Compacts the accepted GLB now (see `compactSceneDocument`). Not an undo step: undo still
  /// restores the exact pre-edit GLB of the last accepted edit. Throws while a preview is pending.
  @discardableResult
  public func compact() throws -> SceneEditReceipt {
    guard pendingPreview == nil else {
      throw SceneEditError.invalidEdit("Accept or reject the active preview before compacting")
    }
    let c = Self.compactSceneDocument(currentGlb)
    editCounter += 1
    if c.compacted {
      currentGlb = c.glb
      revision += 1
      onApplyModel?(currentGlb)
    }
    return SceneEditReceipt(
      editId: editCounter,
      revision: revision,
      status: .accepted,
      applied: c.compacted,
      targets: [],
      constraints: [],
      errors: [],
      warnings: c.warnings,
      undoDepth: undoStack.count,
      op: .compact,
      reclaimedBytes: c.reclaimedBytes
    )
  }

  /// Drops nodes unreachable from every scene plus the meshes, materials, textures, images,
  /// samplers, accessors, bufferViews, and BIN bytes only they used, remapping every reference with
  /// the `replace` compaction code (Web `compactSceneDocument`). Rendering is unchanged; indices are
  /// renumbered. Fails closed: on any unprovable reference the input is returned with a warning.
  public static func compactSceneDocument(_ glb: Data) -> SceneCompactionResult {
    compactDocument(glb).0
  }

  /// `compactSceneDocument` plus the 4-byte padded input BIN size (0 when skipped).
  private static func compactDocument(_ glb: Data) -> (SceneCompactionResult, Int) {
    do {
      let doc = try C.unpack(glb)
      let before = (doc.bin.count + 3) & ~3
      if (C.arr(doc.gltf["scenes"])?.count ?? 0) == 0 { throw C.err("Document has no scenes") }
      try C.assertSupportedBaseExtensions(doc.gltf)
      try C.assertBufferViewRanges(doc)
      let counts = listCounts(doc.gltf)
      try C.compactGltfDocument(doc)
      let reclaimed = before - doc.bin.count
      // Aliased bufferViews are repacked separately: never grow the BIN.
      if reclaimed < 0 { throw C.err("Compaction would grow the BIN") }
      // Already compact: keep the input (no renumbering, no host reload).
      if reclaimed <= 0 && counts == listCounts(doc.gltf) {
        return (SceneCompactionResult(glb: glb, compacted: false, reclaimedBytes: 0, warnings: []), before)
      }
      let out = try C.pack(doc)
      return (
        SceneCompactionResult(glb: out, compacted: true, reclaimedBytes: reclaimed, warnings: []),
        before
      )
    } catch {
      let m = (error as? SceneEditError)?.errorDescription ?? String(describing: error)
      return (
        SceneCompactionResult(
          glb: glb, compacted: false, reclaimedBytes: 0, warnings: ["Compaction skipped: \(m)"]),
        0
      )
    }
  }

  /// Compacts `glb` when the reclaimable BIN bytes reach the policy thresholds (Web
  /// `autoCompactSceneDocument`). Returns the GLB to publish and the reclaimed bytes (0 = as is).
  public static func autoCompactSceneDocument(
    _ glb: Data, _ policy: SceneEditAutoCompact, _ warnings: inout [String]
  ) throws -> (Data, Int) {
    if !policy.enabled { return (glb, 0) }
    if policy.minWastedBytes < 0 || !policy.minWastedRatio.isFinite || policy.minWastedRatio < 0 {
      throw C.err("Invalid autoCompact threshold")
    }
    let pre = try? C.unpack(glb)
    let padded = ((pre?.bin.count ?? 0) + 3) & ~3
    func due(_ w: Int) -> Bool {
      w > 0 && (w >= policy.minWastedBytes || Double(w) >= policy.minWastedRatio * Double(padded))
    }
    // Cheap estimate first: skip the full compaction (and its warnings) when even the upper
    // bound stays under the thresholds.
    if let pre = pre, !due(reclaimableUpperBound(pre)) { return (glb, 0) }
    let (c, _) = compactDocument(glb)
    warnings.append(contentsOf: c.warnings)
    return c.compacted && due(c.reclaimedBytes) ? (c.glb, c.reclaimedBytes) : (glb, 0)
  }

  private static func listCounts(_ g: SEObj) -> [Int] {
    [
      "nodes", "meshes", "materials", "textures", "images", "samplers", "accessors", "bufferViews",
      "animations", "skins", "cameras",
    ].map { C.arr(g[$0])?.count ?? 0 }
  }

  /// Cheap upper bound of the BIN bytes compaction could reclaim (Web `reclaimableUpperBound`):
  /// padded BIN minus the bufferViews provably kept by scene-attached content.
  static func reclaimableUpperBound(_ doc: SceneEditCore.Doc) -> Int {
    let g = doc.gltf
    guard let live = C.attachedNodes(g) else { return 0 }
    var bvs = Set<Int>()
    func at(_ key: String, _ i: Any?) -> SEObj? { C.obj(C.arr(g[key])?.at(C.int(i) ?? -1)) }
    func acc(_ i: Any?) {
      guard let a = at("accessors", i) else { return }
      let sp = C.obj(a["sparse"])
      for b in [a["bufferView"], C.obj(sp?["indices"])?["bufferView"], C.obj(sp?["values"])?["bufferView"]] {
        if let x = C.int(b) { bvs.insert(x) }
      }
    }
    func accs(_ o: Any?) {
      guard let d = C.obj(o)?.d else { return }
      for v in d.values { acc(v) }
    }
    let nodes = C.nodesOf(g)
    for ni in live {
      guard let n = C.obj(nodes[ni]) else { continue }
      for pAny in C.arr(at("meshes", n["mesh"])?["primitives"])?.a ?? [] {
        guard let p = C.obj(pAny) else { continue }
        accs(p["attributes"])
        for t in C.arr(p["targets"])?.a ?? [] { accs(t) }
        acc(p["indices"])
        C.visitMatTextures(at("materials", p["material"])) { t in
          if let b = C.int(at("images", at("textures", t["index"])?["source"])?["bufferView"]) { bvs.insert(b) }
        }
      }
      accs(C.obj(C.obj(n["extensions"])?["EXT_mesh_gpu_instancing"])?["attributes"])
      acc(at("skins", n["skin"])?["inverseBindMatrices"])
    }
    for aAny in C.arr(g["animations"])?.a ?? [] {
      guard let a = C.obj(aAny) else { continue }
      for chAny in C.arr(a["channels"])?.a ?? [] {
        let ch = C.obj(chAny)
        let node = C.obj(ch?["target"])?["node"]
        guard node == nil || (C.int(node).map { live.contains($0) } ?? false) else { continue }
        let sm = C.obj(C.arr(a["samplers"])?.at(C.int(ch?["sampler"]) ?? -1))
        acc(sm?["input"])
        acc(sm?["output"])
      }
    }
    var kept = 0
    for b in bvs {
      guard let bv = at("bufferViews", b) else { continue }
      if let m = C.meshoptExt(bv) {
        kept += C.int(m["byteLength"]) ?? 0
      } else if (C.num(bv["buffer"]) ?? 0) == 0 {
        kept += C.int(bv["byteLength"]) ?? 0
      }
    }
    return ((doc.bin.count + 3) & ~3) - kept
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

  /// Applies a scene edit at the glTF document level and grades constraints (line-by-line Web
  /// `prepareSceneEdit` parity, including error strings). Existing indices never move for
  /// append/remove; replace compacts like Web.
  public static func prepareSceneEditResult(
    baseGlb: Data,
    replacementGlb: Data?,
    options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    typealias C = SceneEditCore
    switch options.op {
    case .remove:
      return try prepareRemove(baseGlb, replacementGlb, options)
    case .append:
      guard let rep = replacementGlb else { throw C.err("op 'append' needs a replacement") }
      return try prepareAppend(baseGlb, rep, options)
    case .replace:
      guard let rep = replacementGlb else { throw C.err("op 'replace' needs a replacement") }
      if options.parent != nil || options.transform != nil {
        throw C.err("`parent` and `transform` are only valid for op 'append'")
      }
      if options.allTargets.isEmpty { throw C.err("op 'replace' needs a target") }
      return try prepareReplace(baseGlb, rep, options)
    case .compact:
      throw C.err("Unknown edit op \"compact\"")
    }
  }

  private typealias C = SceneEditCore

  private static func readTol(_ t: Double) throws -> Double {
    if !t.isFinite || t < 0 { throw C.err("Invalid constraint tolerance") }
    return t
  }

  private static func gradeSubtree(
    _ c: SceneEditConstraints, _ input: C.Doc, _ g: SEObj, _ after: C.Bounds, _ afterTargets: [Int],
    _ checks: inout [SceneEditConstraintResult]
  ) throws {
    if let mb = c.maxBounds {
      let a = [mb.0, mb.1, mb.2]
      if a.contains(where: { !$0.isFinite || $0 < 0 }) { throw C.err("Invalid maxBounds constraint") }
      let size = after.size
      checks.append(
        SceneEditConstraintResult(name: "maxBounds", passed: (0..<3).allSatisfy { size[$0] <= a[$0] }))
    }
    if let name = c.matchMaterialOf, !name.isEmpty {
      let refMat = try C.firstMaterial(input.gltf, try C.resolveTargets(input.gltf, [name]))
      var all = true
      for i in try C.collectDescendants(g, afterTargets) {
        let n = try C.nodeAt(g, i)
        guard let mesh = C.obj(C.arr(g["meshes"])?.at(C.int(n["mesh"]) ?? -1)) else { continue }
        for p in C.arr(mesh["primitives"])?.a ?? [] {
          let mat = C.obj(C.arr(g["materials"])?.at(C.int(C.obj(p)?["material"]) ?? -1)) ?? SEObj()
          if !C.sameMaterialProps(mat, refMat) { all = false }
        }
      }
      checks.append(SceneEditConstraintResult(name: "matchMaterialOf", passed: all))
    }
  }

  private static func assignMaterial(_ g: SEObj, _ copied: SEObj?, _ roots: [Int]) throws {
    guard let copied = copied else { return }
    let mats = C.list(g, "materials")
    mats.a.append(copied)
    let matIndex = Double(mats.count - 1)
    for i in try C.collectDescendants(g, roots) {
      guard let mesh = C.obj(C.arr(g["meshes"])?.at(C.int(try C.nodeAt(g, i)["mesh"]) ?? -1)) else {
        continue
      }
      for p in C.arr(mesh["primitives"])?.a ?? [] { C.obj(p)?["material"] = matIndex }
    }
  }

  private static func sceneRoots(_ r: SEObj) throws -> [Int] {
    let scene = C.obj(C.arr(r["scenes"])?.at(C.int(r["scene"] ?? 0.0) ?? -1))
    return try (C.arr(scene?["nodes"])?.a ?? []).map {
      guard let i = C.int($0) else { throw C.err("Invalid node reference") }
      return i
    }
  }

  private static func prepareRemove(
    _ baseGlb: Data, _ replacementGlb: Data?, _ options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let base = try C.unpack(baseGlb)
    let g = base.gltf
    try C.assertSupportedBaseExtensions(g)
    var warnings: [String] = []
    if replacementGlb != nil { throw C.err("op 'remove' does not take a replacement") }
    if options.allTargets.isEmpty { throw C.err("op 'remove' needs a target") }
    let selected = try C.resolveTargets(g, options.allTargets)
    let attached = C.attachedNodes(g)
    for i in selected where attached != nil && !attached!.contains(i) {
      let name = (try C.nodeAt(g, i)["name"] as? String) ?? ""
      throw C.err("Target \"\(name)\" is not attached to a scene")
    }
    try C.assertNoOverlap(g, selected)
    let affected = Set(try C.collectDescendants(g, selected))
    try C.assertSafeEditSubtree(g, affected, [])
    for sk in C.arr(g["skins"])?.a ?? [] {
      guard let skin = C.obj(sk) else { continue }
      let joints = C.arr(skin["joints"])?.a ?? []
      if joints.contains(where: { C.int($0).map { affected.contains($0) } ?? false })
        || (C.int(skin["skeleton"]).map { affected.contains($0) } ?? false)
      {
        throw C.err("Edit detaches skin joints")
      }
    }
    try C.assertNodesUnreferenced(g, affected)
    if options.constraints != nil { warnings.append("\"constraints\" is ignored for op 'remove'") }
    if !(options.copyMaterialFrom?.isEmpty ?? true) {
      warnings.append("\"copyMaterialFrom\" is ignored for op 'remove'")
    }
    if options.parent != nil { warnings.append("\"parent\" is ignored for op 'remove'") }
    if options.transform != nil { warnings.append("\"transform\" is ignored for op 'remove'") }
    if !(options.replacementTarget?.isEmpty ?? true) {
      warnings.append("\"replacementTarget\" is ignored for op 'remove'")
    }
    if !options.preserveTransform { warnings.append("\"preserveTransform\" is ignored for op 'remove'") }
    if !options.preserveTargetName { warnings.append("\"preserveTargetName\" is ignored for op 'remove'") }
    let removed = Set(selected)
    for nAny in C.arr(g["nodes"])?.a ?? [] {
      guard let n = C.obj(nAny), let ch = C.arr(n["children"]) else { continue }
      let kept = ch.a.filter { !(C.int($0).map { removed.contains($0) } ?? false) }
      if kept.isEmpty { n.remove("children") } else { n["children"] = SEArr(kept) }
    }
    for sAny in C.arr(g["scenes"])?.a ?? [] {
      guard let s = C.obj(sAny), let sn = C.arr(s["nodes"]) else { continue }
      s["nodes"] = SEArr(sn.a.filter { !(C.int($0).map { removed.contains($0) } ?? false) })
    }
    if !C.activeSceneHasMesh(g) { warnings.append("Removal leaves the active scene without meshes") }
    return PreparedSceneEdit(glb: try C.pack(base), constraints: [], warnings: warnings)
  }

  private static func prepareAppend(
    _ baseGlb: Data, _ replacementGlb: Data, _ options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let input = try C.unpack(baseGlb)
    let base = try C.unpack(baseGlb)
    let candidate = try C.unpack(replacementGlb)
    let g = base.gltf
    var warnings: [String] = []
    try C.assertSupportedBaseExtensions(g)
    let transform = try C.validateTransform(options.transform)

    var parentName = options.parent
    let t = options.allTargets
    if !t.isEmpty {
      if t.count != 1 || (parentName != nil && parentName != t[0]) {
        throw C.err("op 'append' takes a single `parent` (`target` is an alias)")
      }
      parentName = t[0]
    }
    var parentIdx: Int? = nil
    if let parentName = parentName {
      let p = try C.resolveTargets(g, [parentName])[0]
      if let attached = C.attachedNodes(g), !attached.contains(p) {
        throw C.err("Parent \"\(parentName)\" is not attached to a scene")
      }
      // TRS animation on the parent is fine: appended content follows it.
      try C.assertSafeEditSubtree(g, [p], [p])
      parentIdx = p
    }
    if !options.preserveTransform { warnings.append("\"preserveTransform\" is ignored for op 'append'") }
    if !options.preserveTargetName { warnings.append("\"preserveTargetName\" is ignored for op 'append'") }

    try C.assertReplacementSupported(g, candidate.gltf)
    try C.assertBufferViewRanges(base)
    var copied: SEObj? = nil
    if let name = options.copyMaterialFrom, !name.isEmpty {
      copied = C.cloneObj(try C.firstMaterial(g, try C.resolveTargets(g, [name])))
    }

    // Prune the replacement to the chosen roots (reindexes the replacement only).
    let r = candidate.gltf
    let pruneRoots: [Int]
    if let rt = options.replacementTarget, !rt.isEmpty {
      pruneRoots = try C.resolveTargets(r, [rt])
    } else {
      pruneRoots = try sceneRoots(r)
    }
    if pruneRoots.isEmpty { throw C.err("Replacement has no scene roots") }
    try C.assertNoOverlap(r, pruneRoots)
    r["scenes"] = SEArr([SEObj(["nodes": C.ints(pruneRoots)])])
    r["scene"] = 0.0
    try C.compactGltfDocument(candidate)
    let roots = try sceneRoots(r)
    let repFallback = C.obj(C.arr(r["buffers"])?.at(1))
    let baseFallback = C.obj(C.arr(g["buffers"])?.at(1))

    let offset = try C.mergeReplacementResources(base, candidate)
    let nodeOffset = offset["nodes"]!
    let newRoots = roots.map { $0 + nodeOffset }

    if baseFallback != nil || repFallback != nil {
      let baseLen =
        baseFallback.map { ((C.int($0["byteLength"] ?? 0.0) ?? 0) + 3) & ~3 } ?? 0
      var repLen = 0
      let bvs = C.list(g, "bufferViews")
      for k in offset["bufferViews"]!..<bvs.count {
        guard let bv = C.obj(bvs.a[k]) else { continue }
        if C.meshoptExt(bv) != nil, C.num(bv["buffer"]) == 1 {
          let off = (C.int(bv["byteOffset"] ?? 0.0) ?? 0) + baseLen
          bv["byteOffset"] = Double(off)
          repLen = max(repLen, off + (C.int(bv["byteLength"] ?? 0.0) ?? 0))
        }
      }
      if let src = baseFallback ?? repFallback {
        let fb = C.cloneObj(src)
        fb["byteLength"] = Double(max(baseLen, repLen))
        C.list(g, "buffers").a.append(fb)
      }
    }

    if let t = transform {
      for i in newRoots { try C.applyAppendTransform(try C.nodeAt(g, i), t) }
    }
    if let p = parentIdx {
      let parent = try C.nodeAt(g, p)
      var kids: [Any] = C.arr(parent["children"])?.a ?? []
      for r in newRoots { kids.append(Double(r)) }
      parent["children"] = SEArr(kids)
    } else {
      let scenes = C.list(g, "scenes")
      let si = g.has("scene") ? (C.int(g["scene"]) ?? -1) : 0
      if scenes.count == 0 && si == 0 { scenes.a.append(SEObj()) }
      guard let scene = C.obj(scenes.at(si)) else { throw C.err("Invalid active scene") }
      var sceneNodes: [Any] = C.arr(scene["nodes"])?.a ?? []
      for r in newRoots { sceneNodes.append(Double(r)) }
      scene["nodes"] = SEArr(sceneNodes)
      if !g.has("scene") { g["scene"] = Double(si) }
    }
    try assignMaterial(g, copied, newRoots)

    var existing = Set<String>()
    let attached = C.attachedNodes(g)
    for i in 0..<nodeOffset {
      if let name = try C.nodeAt(g, i)["name"] as? String, attached?.contains(i) ?? true {
        existing.insert(name)
      }
    }
    // Collisions with existing nodes first, then duplicates inside the appended set.
    var collisions: [String] = []
    var dupes: [String] = []
    var reported = Set<String>()
    var seenNames = Set<String>()
    for i in try C.collectDescendants(g, newRoots).sorted() {
      guard let name = try C.nodeAt(g, i)["name"] as? String else { continue }
      if existing.contains(name) {
        if reported.insert(name).inserted { collisions.append(name) }
      } else if seenNames.contains(name) {
        if reported.insert(name).inserted { dupes.append(name) }
      }
      seenNames.insert(name)
    }
    for name in collisions {
      warnings.append(
        "Appended node name \"\(name)\" duplicates an existing node; targeting \"\(name)\" by name is now ambiguous"
      )
    }
    for name in dupes {
      warnings.append(
        "Appended node name \"\(name)\" is used by more than one appended node; targeting \"\(name)\" by name is now ambiguous"
      )
    }

    let after = try C.computeSubtreeBounds(base, newRoots)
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
      try gradeSubtree(c, input, g, after, newRoots, &checks)
    }
    return PreparedSceneEdit(glb: try C.pack(base), constraints: checks, warnings: warnings)
  }

  private static func prepareReplace(
    _ baseGlb: Data, _ replacementGlb: Data, _ options: SceneEditOptions
  ) throws -> PreparedSceneEdit {
    let input = try C.unpack(baseGlb)
    let base = try C.unpack(baseGlb)
    let candidate = try C.unpack(replacementGlb)
    let g = base.gltf
    let r = candidate.gltf
    try C.assertSupportedBaseExtensions(g)
    let targetNames = options.allTargets
    let selected = try C.resolveTargets(g, targetNames)
    if let attached = C.attachedNodes(g) {
      for i in selected where !attached.contains(i) {
        let name = (try C.nodeAt(g, i)["name"] as? String) ?? ""
        throw C.err("Target \"\(name)\" is not attached to a scene")
      }
    }
    let selectedSet = Set(selected)
    let affected = Set(try C.collectDescendants(g, selected))
    try C.assertSafeEditSubtree(g, affected, selectedSet)
    try C.assertNoOverlap(g, selected)
    try C.assertReplacementSupported(g, r)

    var copied: SEObj? = nil
    if let name = options.copyMaterialFrom, !name.isEmpty {
      copied = C.cloneObj(try C.firstMaterial(g, try C.resolveTargets(g, [name])))
    }
    let roots: [Int]
    if let rt = options.replacementTarget, !rt.isEmpty {
      roots = try C.resolveTargets(r, [rt])
    } else {
      roots = try sceneRoots(r)
    }
    if roots.isEmpty { throw C.err("Replacement has no scene roots") }
    // Every root must be a real replacement node (no aliasing base nodes / cycles).
    _ = try C.collectDescendants(r, roots)

    let offset = try C.mergeReplacementResources(base, candidate)
    let nodes = C.list(g, "nodes")
    let repNodeCount = C.list(r, "nodes").count
    let nOff = offset["nodes"]!
    let repNodes = (nOff..<(nOff + repNodeCount)).compactMap { C.obj(nodes.a[$0]).map(C.cloneObj) }
    var inserted: [[Int]] = []
    for i in selected {
      let node = try C.nodeAt(g, i)
      node.remove("mesh")
      var nodeOffset = nOff
      if i != selected[0] {
        nodeOffset = nodes.count
        for cl in repNodes {
          let clone = C.cloneObj(cl)
          if let ch = C.arr(clone["children"]) {
            clone["children"] = C.ints(ch.a.compactMap { C.int($0) }.map { $0 - nOff + nodeOffset })
          }
          nodes.a.append(clone)
        }
      }
      let kids = roots.map { $0 + nodeOffset }
      node["children"] = C.ints(kids)
      inserted.append(kids)
      if options.preserveTargetName {
        for root in kids {
          let rn = try C.nodeAt(g, root)
          if (rn["name"] as? String) == (node["name"] as? String) { rn.remove("name") }
        }
      }
      if !options.preserveTransform {
        for k in ["matrix", "translation", "rotation", "scale"] { node.remove(k) }
      }
      if !options.preserveTargetName && roots.count == 1 {
        if let next = C.obj(C.list(r, "nodes").at(roots[0]))?["name"] {
          node["name"] = next
        } else {
          node.remove("name")
        }
        try C.nodeAt(g, kids[0]).remove("name")
      }
    }
    if let copied = copied {
      let mats = C.list(g, "materials")
      mats.a.append(copied)
      let matIndex = Double(mats.count - 1)
      for list in inserted {
        for i in try C.collectDescendants(g, list) {
          guard let mesh = C.obj(C.arr(g["meshes"])?.at(C.int(try C.nodeAt(g, i)["mesh"]) ?? -1)) else {
            continue
          }
          for p in C.arr(mesh["primitives"])?.a ?? [] { C.obj(p)?["material"] = matIndex }
        }
      }
    }

    let nodeRemap = try C.compactGltfDocument(base, replacedTargets: selectedSet)
    let afterTargets = try selected.map { i -> Int in
      guard let v = nodeRemap[i] else { throw C.err("Invalid node reference") }
      return v
    }
    let after = try C.computeSubtreeBounds(base, afterTargets)
    var checks: [SceneEditConstraintResult] = []
    if let c = options.constraints {
      let before = try C.computeSubtreeBounds(input, try C.resolveTargets(input.gltf, targetNames))
      let bs = before.size
      let asz = after.size
      func placement(_ ax: Int, _ tol: Double) -> Bool {
        let scale = max(bs[ax], 1e-6)
        return abs(after.min[ax] - before.min[ax]) <= tol * scale
          && abs(after.max[ax] - before.max[ax]) <= tol * scale
      }
      if let t = c.preserveHeightTolerance {
        let tol = try readTol(t)
        checks.append(
          SceneEditConstraintResult(
            name: "preserveHeight", passed: abs(asz[1] - bs[1]) <= tol * max(bs[1], 1e-6)))
      }
      if let t = c.preserveBoundsTolerance {
        let tol = try readTol(t)
        checks.append(
          SceneEditConstraintResult(name: "preserveBounds", passed: (0..<3).allSatisfy { placement($0, tol) }))
      }
      if let t = c.preserveFootprintTolerance {
        let tol = try readTol(t)
        let ok =
          [0, 2].allSatisfy { placement($0, tol) }
          && abs(after.min[1] - before.min[1]) <= tol * max(bs[1], 1e-6)
        checks.append(SceneEditConstraintResult(name: "preserveFootprint", passed: ok))
      }
      try gradeSubtree(c, input, g, after, afterTargets, &checks)
    }
    return PreparedSceneEdit(glb: try C.pack(base), constraints: checks, warnings: [])
  }
}
