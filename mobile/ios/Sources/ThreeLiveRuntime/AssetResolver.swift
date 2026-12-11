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

/// Parsed `node.extras.asset` placeholder specification (Phase N8).
public struct AssetPlaceholderSpec: Sendable, Equatable {
  public var id: String
  public var fit: String
  public var anchor: String
  public var provenance: String?
  public var license: String?

  public init(
    id: String,
    fit: String = "contain",
    anchor: String = "bottom",
    provenance: String? = nil,
    license: String? = nil
  ) {
    self.id = id
    self.fit = fit
    self.anchor = anchor
    self.provenance = provenance
    self.license = license
  }
}

/// Discovered asset placeholder inside a compiled GLB scene.
public struct AssetPlaceholderRef: Sendable, Equatable {
  public var nodeIndex: Int
  public var nodeName: String
  public var spec: AssetPlaceholderSpec

  public init(nodeIndex: Int, nodeName: String, spec: AssetPlaceholderSpec) {
    self.nodeIndex = nodeIndex
    self.nodeName = nodeName
    self.spec = spec
  }
}

/// Resource limits enforced by `AssetResolver`.
public struct AssetResolverLimits: Sendable, Equatable {
  public var maxAssetBytes: Int
  public var maxTriangles: Int
  public var maxAssetRefs: Int

  public init(
    maxAssetBytes: Int = 16 * 1024 * 1024,
    maxTriangles: Int = 250_000,
    maxAssetRefs: Int = 64
  ) {
    self.maxAssetBytes = max(1024, maxAssetBytes)
    self.maxTriangles = max(1, maxTriangles)
    self.maxAssetRefs = max(1, maxAssetRefs)
  }
}

/// Structured diagnostic emitted when an asset placeholder cannot be resolved.
public struct AssetResolveDiagnostic: Sendable, Equatable {
  public var code: String
  public var id: String
  public var nodeName: String
  public var message: String

  public init(code: String, id: String, nodeName: String, message: String) {
    self.code = code
    self.id = id
    self.nodeName = nodeName
    self.message = message
  }
}

/// Summary record for each successfully resolved placeholder.
public struct AssetResolutionRecord: Sendable, Equatable {
  public var id: String
  public var nodeName: String
  public var bytes: Int
  public var triangles: Int
  public var deduped: Bool
  public var provenance: String?
  public var license: String?

  public init(
    id: String,
    nodeName: String,
    bytes: Int,
    triangles: Int,
    deduped: Bool,
    provenance: String? = nil,
    license: String? = nil
  ) {
    self.id = id
    self.nodeName = nodeName
    self.bytes = bytes
    self.triangles = triangles
    self.deduped = deduped
    self.provenance = provenance
    self.license = license
  }
}

/// Result of `AssetResolver.resolve(sceneGlb:limits:resolver:)`.
public struct AssetResolveResult: Sendable {
  public var glb: Data
  public var resolved: [AssetResolutionRecord]
  public var diagnostics: [AssetResolveDiagnostic]

  public init(glb: Data, resolved: [AssetResolutionRecord], diagnostics: [AssetResolveDiagnostic]) {
    self.glb = glb
    self.resolved = resolved
    self.diagnostics = diagnostics
  }
}

/// Deduplicated host GLB asset placeholder resolver built on `SceneEditor.prepareSceneEdit`
/// (cross-platform parity with `three-live/src/asset-resolver.ts`).
public enum AssetResolver {
  private static let validFits: Set<String> = ["none", "contain", "cover", "stretch"]
  private static let validAnchors: Set<String> = ["bottom", "center", "origin"]

  /// Validates that `id` is a safe catalog identifier (no traversal or URL scheme).
  public static func isSafeAssetId(_ id: String) -> Bool {
    guard !id.isEmpty, id.count <= 128 else { return false }
    if id.hasPrefix("/") || id.hasSuffix("/") || id.contains("..") || id.contains("//") {
      return false
    }
    for scalar in id.unicodeScalars {
      let v = scalar.value
      let ok =
        (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || v == 45
        || v == 46 || v == 47 || v == 95
      if !ok { return false }
    }
    return true
  }

  /// Parses `node.extras.asset`, returning `nil` if absent or invalid.
  public static func parsePlaceholder(_ raw: Any?) -> AssetPlaceholderSpec? {
    guard let dict = XRJSON.object(raw),
      let rawId = XRJSON.string(dict["id"])?.trimmingCharacters(in: .whitespacesAndNewlines),
      !rawId.isEmpty
    else { return nil }
    let rawFit = XRJSON.string(dict["fit"]) ?? "contain"
    let fit = validFits.contains(rawFit) ? rawFit : "contain"
    let rawAnchor = XRJSON.string(dict["anchor"]) ?? "bottom"
    let anchor = validAnchors.contains(rawAnchor) ? rawAnchor : "bottom"
    let provenance = XRJSON.shortString(dict["provenance"], max: 256)
    let license = XRJSON.shortString(dict["license"], max: 128)
    return AssetPlaceholderSpec(
      id: rawId, fit: fit, anchor: anchor, provenance: provenance, license: license
    )
  }

  /// Extracts JSON chunk from a GLB v2 binary buffer.
  private static func parseGlbJson(_ data: Data) -> [String: Any]? {
    guard data.count >= 20 else { return nil }
    let magic = data.withUnsafeBytes { $0.load(fromByteOffset: 0, as: UInt32.self).littleEndian }
    guard magic == 0x46546C67 else { return nil }
    let jsonLen = Int(
      data.withUnsafeBytes { $0.load(fromByteOffset: 12, as: UInt32.self).littleEndian }
    )
    let jsonType = data.withUnsafeBytes { $0.load(fromByteOffset: 16, as: UInt32.self).littleEndian }
    guard jsonType == 0x4E4F534A, 20 + jsonLen <= data.count else { return nil }
    let slice = data.subdata(in: 20..<(20 + jsonLen))
    return (try? JSONSerialization.jsonObject(with: slice)) as? [String: Any]
  }

  private static func countTriangles(_ json: [String: Any]) -> Int {
    let meshes = (json["meshes"] as? [[String: Any]]) ?? []
    let accessors = (json["accessors"] as? [[String: Any]]) ?? []
    var tris = 0
    for mesh in meshes {
      let prims = (mesh["primitives"] as? [[String: Any]]) ?? []
      for prim in prims {
        if let idx = XRJSON.number(prim["indices"]).flatMap({ Int(exactly: $0) }),
          idx >= 0, idx < accessors.count,
          let c = XRJSON.number(accessors[idx]["count"]).flatMap({ Int(exactly: $0) })
        {
          tris += c / 3
        } else if let attrs = XRJSON.object(prim["attributes"]),
          let pos = XRJSON.number(attrs["POSITION"]).flatMap({ Int(exactly: $0) }),
          pos >= 0, pos < accessors.count,
          let c = XRJSON.number(accessors[pos]["count"]).flatMap({ Int(exactly: $0) })
        {
          tris += c / 3
        }
      }
    }
    return tris
  }

  /// Finds all nodes carrying `extras.asset` in a compiled GLB scene.
  public static func findPlaceholders(inGlb sceneGlb: Data) -> [AssetPlaceholderRef] {
    guard let json = parseGlbJson(sceneGlb),
      let nodes = json["nodes"] as? [[String: Any]]
    else { return [] }
    var out: [AssetPlaceholderRef] = []
    for (i, node) in nodes.enumerated() {
      guard let extras = XRJSON.object(node["extras"]),
        let spec = parsePlaceholder(extras["asset"])
      else { continue }
      let name = (node["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      out.append(
        AssetPlaceholderRef(
          nodeIndex: i,
          nodeName: (name != nil && !name!.isEmpty) ? name! : "node_\(i)",
          spec: spec
        ))
    }
    return out
  }

  /// Resolves `extras.asset` placeholders in `sceneGlb` via `resolver`, deduplicating
  /// repeated IDs and splicing approved GLBs via `SceneEditor.prepareSceneEdit`.
  public static func resolve(
    sceneGlb: Data,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> Data?
  ) -> AssetResolveResult {
    var currentGlb = sceneGlb
    let placeholders = findPlaceholders(inGlb: currentGlb)
    var resolved: [AssetResolutionRecord] = []
    var diagnostics: [AssetResolveDiagnostic] = []

    enum CacheEntry {
      case ok(Data, Int)
      case fail(String, String)
    }
    var cache: [String: CacheEntry] = [:]

    for (idx, ph) in placeholders.enumerated() {
      if idx >= limits.maxAssetRefs {
        diagnostics.append(
          AssetResolveDiagnostic(
            code: "ASSET_LIMIT_EXCEEDED",
            id: ph.spec.id,
            nodeName: ph.nodeName,
            message: "Exceeded maxAssetRefs (\(limits.maxAssetRefs))."
          ))
        continue
      }
      if !isSafeAssetId(ph.spec.id) {
        diagnostics.append(
          AssetResolveDiagnostic(
            code: "ASSET_INVALID_ID",
            id: ph.spec.id,
            nodeName: ph.nodeName,
            message: "Rejected unsafe asset id \"\(ph.spec.id)\"."
          ))
        continue
      }

      let deduped = cache[ph.spec.id] != nil
      let entry: CacheEntry
      if let existing = cache[ph.spec.id] {
        entry = existing
      } else {
        if let raw = resolver(ph.spec.id, ph.spec) {
          if raw.count > limits.maxAssetBytes {
            entry = .fail("ASSET_LIMIT_EXCEEDED", "Asset \"\(ph.spec.id)\" exceeds maxAssetBytes.")
          } else if let assetJson = parseGlbJson(raw) {
            let tris = countTriangles(assetJson)
            if tris > limits.maxTriangles {
              entry = .fail("ASSET_LIMIT_EXCEEDED", "Asset \"\(ph.spec.id)\" exceeds maxTriangles.")
            } else {
              entry = .ok(raw, tris)
            }
          } else {
            entry = .fail("ASSET_INVALID_GLB", "Asset \"\(ph.spec.id)\" is not a valid GLB.")
          }
        } else {
          entry = .fail("ASSET_MISSING", "Asset \"\(ph.spec.id)\" not found by host resolver.")
        }
        cache[ph.spec.id] = entry
      }

      switch entry {
      case .fail(let code, let msg):
        diagnostics.append(
          AssetResolveDiagnostic(code: code, id: ph.spec.id, nodeName: ph.nodeName, message: msg)
        )
      case .ok(let assetData, let tris):
        do {
          let (spliced, _) = try SceneEditor.prepareSceneEdit(
            baseGlb: currentGlb,
            replacementGlb: assetData,
            options: SceneEditOptions(target: ph.nodeName)
          )
          currentGlb = spliced
          resolved.append(
            AssetResolutionRecord(
              id: ph.spec.id,
              nodeName: ph.nodeName,
              bytes: assetData.count,
              triangles: tris,
              deduped: deduped,
              provenance: ph.spec.provenance,
              license: ph.spec.license
            ))
        } catch {
          diagnostics.append(
            AssetResolveDiagnostic(
              code: "ASSET_SPLICE_FAILED",
              id: ph.spec.id,
              nodeName: ph.nodeName,
              message: "Failed to splice \"\(ph.spec.id)\": \(error)"
            ))
        }
      }
    }

    return AssetResolveResult(glb: currentGlb, resolved: resolved, diagnostics: diagnostics)
  }
}
