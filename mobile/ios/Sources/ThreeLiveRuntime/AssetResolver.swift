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

/// Deduplicated host GLB asset placeholder resolver supporting full multi-node GLB subtree
/// splicing (cross-platform parity with `three-live/src/asset-resolver.ts`, Rust
/// `asset_resolver.rs`, and Android `AssetResolver.kt`).
public enum AssetResolver {
  private static let validFits: Set<String> = ["none", "contain", "cover", "stretch"]
  private static let validAnchors: Set<String> = ["bottom", "center", "origin"]
  private static let glbMagic: UInt32 = 0x46546C67
  private static let chunkJson: UInt32 = 0x4E4F534A
  private static let chunkBin: UInt32 = 0x004E4942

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

  private static func readU32LE(_ data: Data, offset: Int) -> UInt32 {
    let b0 = UInt32(data[data.startIndex + offset])
    let b1 = UInt32(data[data.startIndex + offset + 1]) << 8
    let b2 = UInt32(data[data.startIndex + offset + 2]) << 16
    let b3 = UInt32(data[data.startIndex + offset + 3]) << 24
    return b0 | b1 | b2 | b3
  }

  private static func appendU32LE(_ out: inout Data, _ value: UInt32) {
    var le = value.littleEndian
    withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
  }

  private static func parseGlbChunks(_ data: Data) -> (gltf: [String: Any], bin: Data)? {
    guard data.count >= 20 else { return nil }
    guard readU32LE(data, offset: 0) == glbMagic else { return nil }
    guard readU32LE(data, offset: 4) == 2 else { return nil }
    let totalLen = Int(readU32LE(data, offset: 8))
    guard totalLen >= 20, totalLen <= data.count else { return nil }

    var offset = 12
    var gltf: [String: Any]?
    var bin = Data()
    while offset + 8 <= totalLen {
      let chunkLen = Int(readU32LE(data, offset: offset))
      let chunkType = readU32LE(data, offset: offset + 4)
      offset += 8
      guard chunkLen >= 0, offset + chunkLen <= totalLen else { return nil }
      let start = data.startIndex + offset
      let end = start + chunkLen
      if chunkType == chunkJson && gltf == nil {
        let slice = data.subdata(in: start..<end)
        guard let parsed = (try? JSONSerialization.jsonObject(with: slice)) as? [String: Any] else {
          return nil
        }
        gltf = parsed
      } else if chunkType == chunkBin && bin.isEmpty {
        bin = data.subdata(in: start..<end)
      }
      offset += chunkLen
    }
    guard let root = gltf else { return nil }
    return (root, bin)
  }

  private static func packGlbChunks(gltf: [String: Any], bin: Data) -> Data? {
    guard var jsonData = try? JSONSerialization.data(withJSONObject: gltf) else { return nil }
    while jsonData.count % 4 != 0 { jsonData.append(0x20) }
    var binPadded = bin
    while binPadded.count % 4 != 0 { binPadded.append(0x00) }

    let hasBin = !binPadded.isEmpty
    let totalLen = 12 + 8 + jsonData.count + (hasBin ? 8 + binPadded.count : 0)
    var out = Data(capacity: totalLen)
    appendU32LE(&out, glbMagic)
    appendU32LE(&out, 2)
    appendU32LE(&out, UInt32(totalLen))
    appendU32LE(&out, UInt32(jsonData.count))
    appendU32LE(&out, chunkJson)
    out.append(jsonData)
    if hasBin {
      appendU32LE(&out, UInt32(binPadded.count))
      appendU32LE(&out, chunkBin)
      out.append(binPadded)
    }
    return out
  }

  private static func intValue(_ raw: Any?) -> Int? {
    if let i = raw as? Int { return i }
    if let n = raw as? NSNumber {
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
      let d = n.doubleValue
      if d.isFinite, d >= 0, d <= Double(Int.max), d.rounded() == d { return Int(d) }
    }
    return nil
  }

  private static func shiftIntField(_ dict: inout [String: Any], _ key: String, by offset: Int) {
    if let v = intValue(dict[key]) {
      dict[key] = v + offset
    }
  }

  private static let texInfoAllowedKeys: Set<String> = [
    "index", "texCoord", "scale", "strength", "extensions", "extras",
  ]

  private static func shiftMaterialTextures(_ value: Any, texBase: Int) -> Any {
    if var dict = value as? [String: Any] {
      let isTexInfo =
        intValue(dict["index"]) != nil
        && dict.keys.allSatisfy { texInfoAllowedKeys.contains($0) }
      if isTexInfo {
        shiftIntField(&dict, "index", by: texBase)
      }
      for (k, v) in dict where k != "extras" {
        dict[k] = shiftMaterialTextures(v, texBase: texBase)
      }
      return dict
    }
    if let arr = value as? [Any] {
      return arr.map { shiftMaterialTextures($0, texBase: texBase) }
    }
    return value
  }

  private static func countTriangles(_ json: [String: Any]) -> Int {
    let meshes = (json["meshes"] as? [[String: Any]]) ?? []
    let accessors = (json["accessors"] as? [[String: Any]]) ?? []
    var tris = 0
    for mesh in meshes {
      let prims = (mesh["primitives"] as? [[String: Any]]) ?? []
      for prim in prims {
        if let idx = intValue(prim["indices"]),
          idx >= 0, idx < accessors.count,
          let c = intValue(accessors[idx]["count"])
        {
          tris = tris.addingReportingOverflow(c / 3).overflow ? Int.max : tris + (c / 3)
        } else if let attrs = XRJSON.object(prim["attributes"]),
          let pos = intValue(attrs["POSITION"]),
          pos >= 0, pos < accessors.count,
          let c = intValue(accessors[pos]["count"])
        {
          tris = tris.addingReportingOverflow(c / 3).overflow ? Int.max : tris + (c / 3)
        }
      }
    }
    return tris
  }

  /// Finds all nodes carrying `extras.asset` in a compiled GLB scene.
  public static func findPlaceholders(inGlb sceneGlb: Data) -> [AssetPlaceholderRef] {
    guard let parsed = parseGlbChunks(sceneGlb),
      let nodes = parsed.gltf["nodes"] as? [[String: Any]]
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
  /// repeated IDs and losslessly splicing full multi-node GLB subtrees (preserving
  /// hierarchy, materials, textures, `extras`, `urdfJoint`, copper layers, pins, nets,
  /// `interactivity`, and `asset.extras`).
  public static func resolve(
    sceneGlb: Data,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> Data?
  ) -> AssetResolveResult {
    guard let parsedBase = parseGlbChunks(sceneGlb) else {
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: [])
    }
    var baseGltf = parsedBase.gltf
    var baseBin = parsedBase.bin
    let placeholders = findPlaceholders(inGlb: sceneGlb)
    if placeholders.isEmpty {
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: [])
    }

    var resolved: [AssetResolutionRecord] = []
    var diagnostics: [AssetResolveDiagnostic] = []

    struct CachedSubtree {
      let templateNodes: [[String: Any]]
      let templateSkins: [[String: Any]]
      let rootLocalIndices: [Int]
      let bytes: Int
      let triangles: Int
    }
    enum CacheEntry {
      case ok(CachedSubtree)
      case fail(String, String)
    }
    var cache: [String: CacheEntry] = [:]
    var clearedNodes: Set<Int> = []
    var seenRefs = 0

    for ph in placeholders {
      if clearedNodes.contains(ph.nodeIndex) {
        continue
      }
      if seenRefs >= limits.maxAssetRefs {
        diagnostics.append(
          AssetResolveDiagnostic(
            code: "ASSET_LIMIT_EXCEEDED",
            id: ph.spec.id,
            nodeName: ph.nodeName,
            message: "Exceeded maxAssetRefs (\(limits.maxAssetRefs))."
          ))
        continue
      }
      seenRefs += 1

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
          } else if let assetChunks = parseGlbChunks(raw) {
            let assetGltf = assetChunks.gltf
            let assetBin = assetChunks.bin
            let tris = countTriangles(assetGltf)
            let assetMeshes = (assetGltf["meshes"] as? [[String: Any]]) ?? []
            if tris > limits.maxTriangles {
              entry = .fail("ASSET_LIMIT_EXCEEDED", "Asset \"\(ph.spec.id)\" exceeds maxTriangles.")
            } else if assetMeshes.isEmpty {
              entry = .fail("ASSET_INVALID_GLB", "Asset \"\(ph.spec.id)\" contains no meshes.")
            } else {
              // Merge asset resources into base ONCE per unique ID
              while baseBin.count % 4 != 0 { baseBin.append(0) }
              let binOffset = baseBin.count
              baseBin.append(assetBin)

              var baseBvs = (baseGltf["bufferViews"] as? [[String: Any]]) ?? []
              let bvBase = baseBvs.count
              if let assetBvs = assetGltf["bufferViews"] as? [[String: Any]] {
                for bv in assetBvs {
                  var m = bv
                  m["buffer"] = 0
                  let curOff = intValue(m["byteOffset"]) ?? 0
                  m["byteOffset"] = curOff + binOffset
                  if var exts = m["extensions"] as? [String: Any] {
                    for extName in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
                      if var mo = exts[extName] as? [String: Any] {
                        mo["buffer"] = 0
                        mo["byteOffset"] = (intValue(mo["byteOffset"]) ?? 0) + binOffset
                        exts[extName] = mo
                      }
                    }
                    m["extensions"] = exts
                  }
                  baseBvs.append(m)
                }
                baseGltf["bufferViews"] = baseBvs
              }

              var baseAccs = (baseGltf["accessors"] as? [[String: Any]]) ?? []
              let accBase = baseAccs.count
              if let assetAccs = assetGltf["accessors"] as? [[String: Any]] {
                for acc in assetAccs {
                  var m = acc
                  shiftIntField(&m, "bufferView", by: bvBase)
                  if var sp = m["sparse"] as? [String: Any] {
                    if var si = sp["indices"] as? [String: Any] {
                      shiftIntField(&si, "bufferView", by: bvBase)
                      sp["indices"] = si
                    }
                    if var sv = sp["values"] as? [String: Any] {
                      shiftIntField(&sv, "bufferView", by: bvBase)
                      sp["values"] = sv
                    }
                    m["sparse"] = sp
                  }
                  baseAccs.append(m)
                }
                baseGltf["accessors"] = baseAccs
              }

              var baseSamps = (baseGltf["samplers"] as? [[String: Any]]) ?? []
              let sampBase = baseSamps.count
              if let assetSamps = assetGltf["samplers"] as? [[String: Any]], !assetSamps.isEmpty {
                baseSamps.append(contentsOf: assetSamps)
                baseGltf["samplers"] = baseSamps
              }

              var baseImgs = (baseGltf["images"] as? [[String: Any]]) ?? []
              let imgBase = baseImgs.count
              if let assetImgs = assetGltf["images"] as? [[String: Any]], !assetImgs.isEmpty {
                for img in assetImgs {
                  var m = img
                  shiftIntField(&m, "bufferView", by: bvBase)
                  baseImgs.append(m)
                }
                baseGltf["images"] = baseImgs
              }

              var baseTexs = (baseGltf["textures"] as? [[String: Any]]) ?? []
              let texBase = baseTexs.count
              if let assetTexs = assetGltf["textures"] as? [[String: Any]], !assetTexs.isEmpty {
                for tex in assetTexs {
                  var m = tex
                  shiftIntField(&m, "sampler", by: sampBase)
                  shiftIntField(&m, "source", by: imgBase)
                  if var exts = m["extensions"] as? [String: Any] {
                    for extName in ["EXT_texture_webp", "KHR_texture_basisu"] {
                      if var te = exts[extName] as? [String: Any] {
                        shiftIntField(&te, "source", by: imgBase)
                        exts[extName] = te
                      }
                    }
                    m["extensions"] = exts
                  }
                  baseTexs.append(m)
                }
                baseGltf["textures"] = baseTexs
              }

              var baseMats = (baseGltf["materials"] as? [[String: Any]]) ?? []
              let matBase = baseMats.count
              if let assetMats = assetGltf["materials"] as? [[String: Any]], !assetMats.isEmpty {
                for mat in assetMats {
                  if let shifted = shiftMaterialTextures(mat, texBase: texBase) as? [String: Any] {
                    baseMats.append(shifted)
                  }
                }
                baseGltf["materials"] = baseMats
              }

              var baseMeshes = (baseGltf["meshes"] as? [[String: Any]]) ?? []
              let meshBase = baseMeshes.count
              for mesh in assetMeshes {
                var m = mesh
                if let prims = m["primitives"] as? [[String: Any]] {
                  m["primitives"] = prims.map { prim -> [String: Any] in
                    var p = prim
                    shiftIntField(&p, "indices", by: accBase)
                    shiftIntField(&p, "material", by: matBase)
                    if var attrs = p["attributes"] as? [String: Any] {
                      for (k, v) in attrs {
                        if let i = intValue(v) { attrs[k] = i + accBase }
                      }
                      p["attributes"] = attrs
                    }
                    if let targets = p["targets"] as? [[String: Any]] {
                      p["targets"] = targets.map { t -> [String: Any] in
                        var mt = t
                        for (k, v) in mt {
                          if let i = intValue(v) { mt[k] = i + accBase }
                        }
                        return mt
                      }
                    }
                    return p
                  }
                }
                baseMeshes.append(m)
              }
              baseGltf["meshes"] = baseMeshes

              var baseCams = (baseGltf["cameras"] as? [[String: Any]]) ?? []
              let camBase = baseCams.count
              if let assetCams = assetGltf["cameras"] as? [[String: Any]], !assetCams.isEmpty {
                baseCams.append(contentsOf: assetCams)
                baseGltf["cameras"] = baseCams
              }

              var lightBase = 0
              if let assetLights =
                ((assetGltf["extensions"] as? [String: Any])?["KHR_lights_punctual"]
                  as? [String: Any])?["lights"] as? [[String: Any]],
                !assetLights.isEmpty
              {
                var exts = (baseGltf["extensions"] as? [String: Any]) ?? [:]
                var khr = (exts["KHR_lights_punctual"] as? [String: Any]) ?? [:]
                var baseLights = (khr["lights"] as? [[String: Any]]) ?? []
                lightBase = baseLights.count
                baseLights.append(contentsOf: assetLights)
                khr["lights"] = baseLights
                exts["KHR_lights_punctual"] = khr
                baseGltf["extensions"] = exts
              }

              for extKey in ["extensionsUsed", "extensionsRequired"] {
                if let assetExts = assetGltf[extKey] as? [String], !assetExts.isEmpty {
                  var dst = (baseGltf[extKey] as? [String]) ?? []
                  for e in assetExts where !dst.contains(e) { dst.append(e) }
                  baseGltf[extKey] = dst
                }
              }

              if let srcExtras = (assetGltf["asset"] as? [String: Any])?["extras"] as? [String: Any]
              {
                var baseAsset = (baseGltf["asset"] as? [String: Any]) ?? ["version": "2.0"]
                var dstExtras = (baseAsset["extras"] as? [String: Any]) ?? [:]
                for (k, v) in srcExtras { dstExtras[k] = v }
                baseAsset["extras"] = dstExtras
                baseGltf["asset"] = baseAsset
              }

              let assetSkins = ((assetGltf["skins"] as? [[String: Any]]) ?? []).map {
                sk -> [String: Any] in
                var s = sk
                shiftIntField(&s, "inverseBindMatrices", by: accBase)
                return s
              }

              let templateNodes = ((assetGltf["nodes"] as? [[String: Any]]) ?? []).map {
                node -> [String: Any] in
                var n = node
                shiftIntField(&n, "mesh", by: meshBase)
                shiftIntField(&n, "camera", by: camBase)
                if var exts = n["extensions"] as? [String: Any] {
                  if var inst = exts["EXT_mesh_gpu_instancing"] as? [String: Any],
                    var attrs = inst["attributes"] as? [String: Any]
                  {
                    for (k, v) in attrs {
                      if let i = intValue(v) { attrs[k] = i + accBase }
                    }
                    inst["attributes"] = attrs
                    exts["EXT_mesh_gpu_instancing"] = inst
                  }
                  if var lp = exts["KHR_lights_punctual"] as? [String: Any] {
                    shiftIntField(&lp, "light", by: lightBase)
                    exts["KHR_lights_punctual"] = lp
                  }
                  n["extensions"] = exts
                }
                return n
              }

              let sceneIdx = intValue(assetGltf["scene"]) ?? 0
              let scenes = (assetGltf["scenes"] as? [[String: Any]]) ?? []
              var rootLocals: [Int] = []
              if sceneIdx >= 0, sceneIdx < scenes.count,
                let rArr = scenes[sceneIdx]["nodes"] as? [Any]
              {
                rootLocals = rArr.compactMap { intValue($0) }.filter {
                  $0 >= 0 && $0 < templateNodes.count
                }
              }
              if rootLocals.isEmpty && !templateNodes.isEmpty {
                rootLocals = [0]
              }

              entry = .ok(
                CachedSubtree(
                  templateNodes: templateNodes,
                  templateSkins: assetSkins,
                  rootLocalIndices: rootLocals,
                  bytes: raw.count,
                  triangles: tris
                ))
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
      case .ok(let subtree):
        var baseNodes = (baseGltf["nodes"] as? [[String: Any]]) ?? []
        let nodeBase = baseNodes.count

        var skinBase = 0
        if !subtree.templateSkins.isEmpty {
          var baseSkins = (baseGltf["skins"] as? [[String: Any]]) ?? []
          skinBase = baseSkins.count
          for sk in subtree.templateSkins {
            var s = sk
            shiftIntField(&s, "skeleton", by: nodeBase)
            if let joints = s["joints"] as? [Any] {
              s["joints"] = joints.compactMap { intValue($0).map { $0 + nodeBase } }
            }
            baseSkins.append(s)
          }
          baseGltf["skins"] = baseSkins
        }

        for tmpl in subtree.templateNodes {
          var n = tmpl
          if !subtree.templateSkins.isEmpty {
            shiftIntField(&n, "skin", by: skinBase)
          }
          if let children = n["children"] as? [Any] {
            n["children"] = children.compactMap { intValue($0).map { $0 + nodeBase } }
          }
          baseNodes.append(n)
        }

        // Clear stale stand-in placeholder descendants so LayersController sees only spliced nodes
        var staleStack: [Int] = []
        if ph.nodeIndex < baseNodes.count,
          let oldChildren = baseNodes[ph.nodeIndex]["children"] as? [Any]
        {
          staleStack = oldChildren.compactMap { intValue($0) }.filter { $0 >= 0 && $0 < nodeBase }
        }
        while let descIdx = staleStack.popLast() {
          if clearedNodes.contains(descIdx) || descIdx >= baseNodes.count { continue }
          clearedNodes.insert(descIdx)
          var dNode = baseNodes[descIdx]
          if let ch = dNode.removeValue(forKey: "children") as? [Any] {
            for c in ch {
              if let ci = intValue(c), ci >= 0, ci < nodeBase { staleStack.append(ci) }
            }
          }
          dNode.removeValue(forKey: "mesh")
          dNode.removeValue(forKey: "extras")
          baseNodes[descIdx] = dNode
        }

        if ph.nodeIndex < baseNodes.count {
          var phNode = baseNodes[ph.nodeIndex]
          phNode.removeValue(forKey: "mesh")
          phNode["children"] = subtree.rootLocalIndices.map { nodeBase + $0 }
          if var extras = phNode["extras"] as? [String: Any] {
            extras.removeValue(forKey: "asset")
            phNode["extras"] = extras
          }
          baseNodes[ph.nodeIndex] = phNode
        }
        baseGltf["nodes"] = baseNodes

        resolved.append(
          AssetResolutionRecord(
            id: ph.spec.id,
            nodeName: ph.nodeName,
            bytes: subtree.bytes,
            triangles: subtree.triangles,
            deduped: deduped,
            provenance: ph.spec.provenance,
            license: ph.spec.license
          ))
      }
    }

    if !baseBin.isEmpty {
      baseGltf["buffers"] = [["byteLength": baseBin.count]]
    }
    let outGlb = packGlbChunks(gltf: baseGltf, bin: baseBin) ?? sceneGlb
    return AssetResolveResult(glb: outGlb, resolved: resolved, diagnostics: diagnostics)
  }
}
