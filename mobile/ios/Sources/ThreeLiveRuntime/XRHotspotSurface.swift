// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import Foundation
import simd

/// Parsed `<model-viewer>` `data-surface` triangle/barycentric pin:
/// - 8 numbers: `meshIndex primitiveIndex v0 v1 v2 w0 w1 w2` (`modelIndex = 0`)
/// - 9 numbers: `modelIndex meshIndex primitiveIndex v0 v1 v2 w0 w1 w2`
public struct XRHotspotSurface: Sendable, Equatable {
  public let modelIndex: Int
  public let meshIndex: Int
  public let primitiveIndex: Int
  public let tri: SIMD3<Int>
  public let bary: SIMD3<Double>

  public init(
    modelIndex: Int = 0,
    meshIndex: Int,
    primitiveIndex: Int,
    tri: SIMD3<Int>,
    bary: SIMD3<Double>
  ) {
    self.modelIndex = modelIndex
    self.meshIndex = meshIndex
    self.primitiveIndex = primitiveIndex
    self.tri = tri
    self.bary = bary
  }

  /// Parses an upstream `<model-viewer>` surface string, returning `nil` if malformed.
  public static func parse(_ raw: String?) -> XRHotspotSurface? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty
    else { return nil }
    let tokens = trimmed.split(whereSeparator: { $0.isWhitespace })
    guard tokens.count == 8 || tokens.count == 9 else { return nil }
    let offset = tokens.count - 8
    var ints: [Int] = []
    ints.reserveCapacity(offset + 5)
    for i in 0..<(offset + 5) {
      guard let v = Int(tokens[i]), v >= 0 else { return nil }
      ints.append(v)
    }
    var weights: [Double] = []
    weights.reserveCapacity(3)
    for i in (offset + 5)..<tokens.count {
      guard let w = Double(tokens[i]), w.isFinite else { return nil }
      weights.append(w)
    }
    return XRHotspotSurface(
      modelIndex: offset == 1 ? ints[0] : 0,
      meshIndex: ints[offset],
      primitiveIndex: ints[offset + 1],
      tri: SIMD3<Int>(ints[offset + 2], ints[offset + 3], ints[offset + 4]),
      bary: SIMD3<Double>(weights[0], weights[1], weights[2])
    )
  }

  /// Serializes to the exact `<model-viewer>` `surfaceFromPoint` format.
  public func serialize() -> String {
    let weights = String(
      format: "%.3f %.3f %.3f",
      locale: Locale(identifier: "en_US_POSIX"),
      bary.x, bary.y, bary.z
    )
    let base = "\(meshIndex) \(primitiveIndex) \(tri.x) \(tri.y) \(tri.z) \(weights)"
    return modelIndex == 0 ? base : "\(modelIndex) \(base)"
  }

  /// Computes a surface pin from a mesh triangle hit (`surfaceFromPoint` parity).
  public static func fromHit(
    meshIndex: Int,
    primitiveIndex: Int,
    v0: Int,
    v1: Int,
    v2: Int,
    p0: SIMD3<Double>,
    p1: SIMD3<Double>,
    p2: SIMD3<Double>,
    localHitPoint: SIMD3<Double>,
    modelIndex: Int = 0
  ) -> XRHotspotSurface? {
    guard modelIndex >= 0, meshIndex >= 0, primitiveIndex >= 0, v0 >= 0, v1 >= 0, v2 >= 0 else {
      return nil
    }
    let e0 = p2 - p0
    let e1 = p1 - p0
    let ep = localHitPoint - p0
    let d00 = simd_dot(e0, e0)
    let d01 = simd_dot(e0, e1)
    let d02 = simd_dot(e0, ep)
    let d11 = simd_dot(e1, e1)
    let d12 = simd_dot(e1, ep)
    let denom = d00 * d11 - d01 * d01
    guard denom != 0, denom.isFinite else { return nil }
    let w2 = (d11 * d02 - d01 * d12) / denom
    let w1 = (d00 * d12 - d01 * d02) / denom
    let w0 = 1.0 - w1 - w2
    guard w0.isFinite, w1.isFinite, w2.isFinite else { return nil }
    return XRHotspotSurface(
      modelIndex: modelIndex,
      meshIndex: meshIndex,
      primitiveIndex: primitiveIndex,
      tri: SIMD3<Int>(v0, v1, v2),
      bary: SIMD3<Double>(w0, w1, w2)
    )
  }

  /// Evaluates the barycentric position and unit face normal from current (static, morphed, or
  /// skinned) triangle vertex positions.
  public func evaluate(
    p0: SIMD3<Double>,
    p1: SIMD3<Double>,
    p2: SIMD3<Double>
  ) -> (position: SIMD3<Double>, normal: SIMD3<Double>) {
    let pos = p0 * bary.x + p1 * bary.y + p2 * bary.z
    let rawNormal = simd_cross(p1 - p0, p2 - p0)
    let len = simd_length(rawNormal)
    let normal = len > 1e-12 ? (rawNormal / len) : SIMD3<Double>(0, 1, 0)
    return (pos, normal)
  }
}

/// Snapshot returned by `XRHotspotRegistry.queryHotspot(_:...)` (`<model-viewer>` `queryHotspot` parity).
public struct XRHotspotData: Sendable, Equatable {
  public let name: String
  public let position: SIMD3<Double>
  public let normal: SIMD3<Double>
  public let canvasPosition: SIMD3<Double>
  public let facingCamera: Bool

  public var positionString: String { "\(position.x)m \(position.y)m \(position.z)m" }
  public var normalString: String { "\(normal.x)m \(normal.y)m \(normal.z)m" }

  public init(
    name: String,
    position: SIMD3<Double>,
    normal: SIMD3<Double>,
    canvasPosition: SIMD3<Double>,
    facingCamera: Bool
  ) {
    self.name = name
    self.position = position
    self.normal = normal
    self.canvasPosition = canvasPosition
    self.facingCamera = facingCamera
  }
}

/// Stored hotspot configuration (either static position/normal or surface-pinned).
public struct XRHotspotRecord: Sendable, Equatable {
  public let name: String
  public var position: SIMD3<Double>
  public var normal: SIMD3<Double>
  public var surface: XRHotspotSurface?
  /// Optional `<model-viewer>` `data-model-index` override (`0` = primary, `1..N` = `<extra-model>`).
  public var modelIndex: Int?

  public init(
    name: String,
    position: SIMD3<Double> = .zero,
    normal: SIMD3<Double> = SIMD3<Double>(0, 1, 0),
    surface: XRHotspotSurface? = nil,
    modelIndex: Int? = nil
  ) {
    self.name = name
    self.position = position
    self.normal = normal
    self.surface = surface
    self.modelIndex = modelIndex
  }
}

/// Native registry mirroring `<model-viewer>` `updateHotspot` and `queryHotspot`.
public struct XRHotspotRegistry: Sendable, Equatable {
  public private(set) var hotspots: [String: XRHotspotRecord] = [:]

  public init() {}

  public mutating func register(_ record: XRHotspotRecord) {
    if hotspots[record.name] == nil {
      hotspots[record.name] = record
    }
  }

  /// Updates position, normal, surface, or `data-model-index` on an existing hotspot. Passing
  /// `surface: nil` clears surface pinning just like `<model-viewer>` `updateHotspot`.
  public mutating func updateHotspot(
    name: String,
    position: SIMD3<Double>? = nil,
    normal: SIMD3<Double>? = nil,
    surface: XRHotspotSurface? = nil,
    modelIndex: Int? = nil
  ) {
    guard var record = hotspots[name] else { return }
    if let p = position { record.position = p }
    if let n = normal { record.normal = n }
    record.surface = surface
    if let mi = modelIndex, mi >= 0 { record.modelIndex = mi }
    hotspots[name] = record
  }

  /// Resolves the effective model index (`data-model-index` overrides 8-number `data-surface`).
  public func resolvedModelIndex(for name: String) -> Int {
    guard let record = hotspots[name] else { return 0 }
    return record.modelIndex ?? record.surface?.modelIndex ?? 0
  }

  public mutating func remove(name: String) {
    hotspots.removeValue(forKey: name)
  }

  /// Queries a hotspot's live position, normal, screen-space coordinates, and camera-facing visibility.
  public func queryHotspot(
    _ name: String,
    cameraPosition: SIMD3<Double>,
    project: (SIMD3<Double>) -> SIMD3<Double>?,
    evaluateSurface: ((XRHotspotSurface) -> (position: SIMD3<Double>, normal: SIMD3<Double>)?)? = nil,
    transformForModel: ((Int, SIMD3<Double>, SIMD3<Double>) -> (position: SIMD3<Double>, normal: SIMD3<Double>))? = nil
  ) -> XRHotspotData? {
    guard let record = hotspots[name] else { return nil }
    let resolvedIndex = record.modelIndex ?? record.surface?.modelIndex ?? 0
    var pos = record.position
    var norm = record.normal
    if let surf = record.surface {
      let coerced = XRHotspotSurface(
        modelIndex: resolvedIndex,
        meshIndex: surf.meshIndex,
        primitiveIndex: surf.primitiveIndex,
        tri: surf.tri,
        bary: surf.bary
      )
      if let eval = evaluateSurface?(coerced) {
        pos = eval.position
        norm = eval.normal
      }
    } else if resolvedIndex > 0, let xform = transformForModel {
      let transformed = xform(resolvedIndex, pos, norm)
      pos = transformed.position
      norm = transformed.normal
    }
    guard let canvasPos = project(pos), canvasPos.x.isFinite, canvasPos.y.isFinite else {
      return nil
    }
    let view = cameraPosition - pos
    let facing = simd_dot(view, norm) >= 0.0 && canvasPos.z >= -1.0 && canvasPos.z <= 1.0
    return XRHotspotData(
      name: name,
      position: pos,
      normal: norm,
      canvasPosition: canvasPos,
      facingCamera: facing
    )
  }
}

/// Result of `<model-viewer>` `materialFromPoint` resolution for a native raycast hit.
public struct XRMaterialPickResult: Sendable, Equatable {
  public let materialIndex: Int
  public let material: XRMaterialState

  public init(materialIndex: Int, material: XRMaterialState) {
    self.materialIndex = materialIndex
    self.material = material
  }
}

/// Resolves a raycast hit (`nodeIndex`, `primitiveIndex`) to its active glTF material in
/// `XRLiveRuntimeSession` (`materialFromPoint` parity).
public enum XRMaterialPicker {
  public static func materialFromHit(
    nodeIndex: Int,
    primitiveIndex: Int = 0,
    in session: XRLiveRuntimeSession
  ) -> XRMaterialPickResult? {
    let indices = session.materialIndices(forNode: nodeIndex)
    guard !indices.isEmpty else { return nil }
    let resolvedIndex =
      (primitiveIndex >= 0 && primitiveIndex < indices.count) ? indices[primitiveIndex] : indices[0]
    guard let mat = session.material(at: resolvedIndex) else { return nil }
    return XRMaterialPickResult(materialIndex: resolvedIndex, material: mat)
  }
}
