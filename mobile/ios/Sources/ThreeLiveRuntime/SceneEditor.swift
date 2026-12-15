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

/// Geometric constraints graded when splicing a replacement subtree.
public struct SceneEditConstraints: Sendable, Equatable {
  public var preserveHeightTolerance: Double?
  public var preserveBoundsTolerance: Double?
  public var preserveFootprintTolerance: Double?
  public var maxBounds: (Double, Double, Double)?

  public init(
    preserveHeightTolerance: Double? = nil,
    preserveBoundsTolerance: Double? = nil,
    preserveFootprintTolerance: Double? = nil,
    maxBounds: (Double, Double, Double)? = nil
  ) {
    self.preserveHeightTolerance = preserveHeightTolerance
    self.preserveBoundsTolerance = preserveBoundsTolerance
    self.preserveFootprintTolerance = preserveFootprintTolerance
    self.maxBounds = maxBounds
  }

  public static func == (lhs: SceneEditConstraints, rhs: SceneEditConstraints) -> Bool {
    lhs.preserveHeightTolerance == rhs.preserveHeightTolerance
      && lhs.preserveBoundsTolerance == rhs.preserveBoundsTolerance
      && lhs.preserveFootprintTolerance == rhs.preserveFootprintTolerance
      && lhs.maxBounds?.0 == rhs.maxBounds?.0
      && lhs.maxBounds?.1 == rhs.maxBounds?.1
      && lhs.maxBounds?.2 == rhs.maxBounds?.2
  }
}

/// Options for `SceneEditor.previewNodeEdit`.
public struct SceneEditOptions: Sendable, Equatable {
  public var target: String
  public var replacementTarget: String?
  public var preserveTransform: Bool
  public var preserveTargetName: Bool
  public var constraints: SceneEditConstraints?

  public init(
    target: String,
    replacementTarget: String? = nil,
    preserveTransform: Bool = true,
    preserveTargetName: Bool = true,
    constraints: SceneEditConstraints? = nil
  ) {
    self.target = target
    self.replacementTarget = replacementTarget
    self.preserveTransform = preserveTransform
    self.preserveTargetName = preserveTargetName
    self.constraints = constraints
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
  public var targets: [String]
  public var constraints: [SceneEditConstraintResult]
  public var errors: [String]
  public var warnings: [String]
  public var undoDepth: Int
}

public enum SceneEditError: Error, LocalizedError, Equatable {
  case invalidGlb(String)
  case targetNotFound(String)
  case ambiguousTarget(String)
  case previewAlreadyPending
  case noPendingPreview
  case nothingToUndo

  public var errorDescription: String? {
    switch self {
    case .invalidGlb(let m): return "Invalid GLB: \(m)"
    case .targetNotFound(let n): return "Target node not found: \(n)"
    case .ambiguousTarget(let n): return "Target node name is ambiguous: \(n)"
    case .previewAlreadyPending: return "A preview edit is already pending; accept or reject it first."
    case .noPendingPreview: return "No pending preview edit."
    case .nothingToUndo: return "Undo stack is empty."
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

  /// Stages a subtree replacement preview without committing it to the undo stack yet.
  public func previewNodeEdit(replacementGlb: Data, options: SceneEditOptions) throws -> SceneEditReceipt {
    guard pendingPreview == nil else { throw SceneEditError.previewAlreadyPending }
    let (merged, constraints) = try Self.prepareSceneEdit(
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
      targets: [options.target],
      constraints: constraints,
      errors: [],
      warnings: [],
      undoDepth: undoStack.count
    )
    pendingPreview = (merged, receipt)
    onApplyModel?(merged)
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
    return SceneEditReceipt(
      editId: pending.receipt.editId,
      revision: revision,
      status: .accepted,
      applied: true,
      targets: pending.receipt.targets,
      constraints: pending.receipt.constraints,
      errors: [],
      warnings: [],
      undoDepth: undoStack.count
    )
  }

  /// Discards the staged preview and restores the last accepted GLB.
  public func rejectNodeEdit() throws -> SceneEditReceipt {
    guard let pending = pendingPreview else { throw SceneEditError.noPendingPreview }
    pendingPreview = nil
    onApplyModel?(currentGlb)
    return SceneEditReceipt(
      editId: pending.receipt.editId,
      revision: revision,
      status: .rejected,
      applied: false,
      targets: pending.receipt.targets,
      constraints: pending.receipt.constraints,
      errors: [],
      warnings: [],
      undoDepth: undoStack.count
    )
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

  // MARK: - GLB Splicing

  public static func prepareSceneEdit(
    baseGlb: Data,
    replacementGlb: Data,
    options: SceneEditOptions
  ) throws -> (Data, [SceneEditConstraintResult]) {
    var (baseJson, baseBin) = try unpackGlb(baseGlb)
    let (repJson, repBin) = try unpackGlb(replacementGlb)

    var baseNodes = (baseJson["nodes"] as? [[String: Any]]) ?? []
    let repNodes = (repJson["nodes"] as? [[String: Any]]) ?? []

    let matches = baseNodes.enumerated().compactMap { ($0.element["name"] as? String) == options.target ? $0.offset : nil }
    if matches.isEmpty { throw SceneEditError.targetNotFound(options.target) }
    if matches.count > 1 { throw SceneEditError.ambiguousTarget(options.target) }
    let targetIdx = matches[0]

    let repRootIdx: Int
    if let repName = options.replacementTarget, !repName.isEmpty {
      guard let idx = repNodes.firstIndex(where: { ($0["name"] as? String) == repName }) else {
        throw SceneEditError.targetNotFound(repName)
      }
      repRootIdx = idx
    } else if let idx = repNodes.firstIndex(where: { $0["mesh"] != nil }) {
      repRootIdx = idx
    } else if !repNodes.isEmpty {
      repRootIdx = 0
    } else {
      throw SceneEditError.invalidGlb("Replacement GLB contains no nodes")
    }

    // Grade geometric constraints before splicing.
    let baseExtent = nodeMeshExtent(gltf: baseJson, nodeIndex: targetIdx)
    let repExtent = nodeMeshExtent(gltf: repJson, nodeIndex: repRootIdx)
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

    // Pad base BIN to 4-byte boundary and append replacement BIN.
    while baseBin.count % 4 != 0 { baseBin.append(0) }
    let binByteOffset = baseBin.count
    baseBin.append(repBin)
    while baseBin.count % 4 != 0 { baseBin.append(0) }

    var baseBufferViews = (baseJson["bufferViews"] as? [[String: Any]]) ?? []
    let bvBase = baseBufferViews.count
    for var bv in (repJson["bufferViews"] as? [[String: Any]]) ?? [] {
      let oldOff = (bv["byteOffset"] as? NSNumber)?.intValue ?? 0
      bv["buffer"] = 0
      bv["byteOffset"] = oldOff + binByteOffset
      baseBufferViews.append(bv)
    }
    baseJson["bufferViews"] = baseBufferViews
    baseJson["buffers"] = [["byteLength": baseBin.count]]

    var baseAccessors = (baseJson["accessors"] as? [[String: Any]]) ?? []
    let accBase = baseAccessors.count
    for var acc in (repJson["accessors"] as? [[String: Any]]) ?? [] {
      if let bv = (acc["bufferView"] as? NSNumber)?.intValue {
        acc["bufferView"] = bv + bvBase
      }
      baseAccessors.append(acc)
    }
    baseJson["accessors"] = baseAccessors

    var baseMaterials = (baseJson["materials"] as? [[String: Any]]) ?? []
    let matBase = baseMaterials.count
    for mat in (repJson["materials"] as? [[String: Any]]) ?? [] {
      baseMaterials.append(mat)
    }
    if !baseMaterials.isEmpty { baseJson["materials"] = baseMaterials }

    var baseMeshes = (baseJson["meshes"] as? [[String: Any]]) ?? []
    let meshBase = baseMeshes.count
    for var mesh in (repJson["meshes"] as? [[String: Any]]) ?? [] {
      if let prims = mesh["primitives"] as? [[String: Any]] {
        var newPrims: [[String: Any]] = []
        for var p in prims {
          if let attrs = p["attributes"] as? [String: Any] {
            var newAttrs: [String: Any] = [:]
            for (k, v) in attrs {
              if let iv = (v as? NSNumber)?.intValue { newAttrs[k] = iv + accBase }
            }
            p["attributes"] = newAttrs
          }
          if let idx = (p["indices"] as? NSNumber)?.intValue { p["indices"] = idx + accBase }
          if let mat = (p["material"] as? NSNumber)?.intValue { p["material"] = mat + matBase }
          newPrims.append(p)
        }
        mesh["primitives"] = newPrims
      }
      baseMeshes.append(mesh)
    }
    baseJson["meshes"] = baseMeshes

    // Splice replacement root node onto targetIdx.
    var mergedTarget = baseNodes[targetIdx]
    let repNode = repNodes[repRootIdx]
    if let rm = (repNode["mesh"] as? NSNumber)?.intValue {
      mergedTarget["mesh"] = rm + meshBase
    } else {
      mergedTarget.removeValue(forKey: "mesh")
    }
    if !options.preserveTransform {
      for k in ["translation", "rotation", "scale", "matrix"] {
        if let v = repNode[k] { mergedTarget[k] = v } else { mergedTarget.removeValue(forKey: k) }
      }
    }
    if !options.preserveTargetName, let rn = repNode["name"] as? String {
      mergedTarget["name"] = rn
    }
    baseNodes[targetIdx] = mergedTarget
    baseJson["nodes"] = baseNodes

    let packed = try packGlb(json: baseJson, bin: baseBin)
    return (packed, constraintResults)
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
    UInt32(data[offset])
      | (UInt32(data[offset + 1]) << 8)
      | (UInt32(data[offset + 2]) << 16)
      | (UInt32(data[offset + 3]) << 24)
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
    let jsonSlice = data.subdata(in: 20..<(20 + jsonLen))
    guard let parsed = try JSONSerialization.jsonObject(with: jsonSlice) as? [String: Any] else {
      throw SceneEditError.invalidGlb("JSON root is not an object")
    }
    var bin = Data()
    let binHeaderOffset = 20 + jsonLen
    if binHeaderOffset + 8 <= data.count {
      let binLen = Int(readU32LE(data, at: binHeaderOffset))
      let binType = readU32LE(data, at: binHeaderOffset + 4)
      if binType == 0x004E_4942, binHeaderOffset + 8 + binLen <= data.count {
        bin = data.subdata(in: (binHeaderOffset + 8)..<(binHeaderOffset + 8 + binLen))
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
