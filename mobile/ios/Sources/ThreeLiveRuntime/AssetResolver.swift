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

/// Normalized per-material PBR override applied to a resolved asset instance.
///
/// All RGB triples are stored in linear glTF 2.0 space (`baseColor` in `[0, 1]`,
/// `emissive` in `[0, 100]` where `peak > 1` emits `KHR_materials_emissive_strength`).
/// Hex strings (`"#d6cfc4"`, `"#fff"`, `"#d6cfc4cc"`, `"0xd6cfc4"`) and 24-bit integers
/// (`0xd6cfc4`) parsed from `extras.asset.materialOverrides` are converted from sRGB to linear;
/// numeric `[r, g, b]` / `[r, g, b, a]` arrays are treated as direct linear values.
public struct AssetMaterialOverride: Sendable, Equatable {
  public var baseColor: [Double]?
  public var alpha: Double?
  public var explicitOpacity: Bool
  public var roughness: Double?
  public var metalness: Double?
  public var emissive: [Double]?

  public init(
    baseColor: [Double]? = nil,
    alpha: Double? = nil,
    explicitOpacity: Bool = false,
    roughness: Double? = nil,
    metalness: Double? = nil,
    emissive: [Double]? = nil
  ) {
    self.baseColor = baseColor
    self.alpha = alpha
    self.explicitOpacity = explicitOpacity
    self.roughness = roughness
    self.metalness = metalness
    self.emissive = emissive
  }
}

/// Parsed `node.extras.asset` placeholder specification (cross-platform parity with Web & Rust).
public struct AssetPlaceholderSpec: Sendable, Equatable {
  public var id: String
  public var fit: String
  public var anchor: String
  public var provenance: String?
  public var license: String?
  public var variant: String?
  public var materialOverrides: [String: AssetMaterialOverride]?

  public init(
    id: String,
    fit: String = "contain",
    anchor: String = "bottom",
    provenance: String? = nil,
    license: String? = nil,
    variant: String? = nil,
    materialOverrides: [String: AssetMaterialOverride]? = nil
  ) {
    self.id = id
    self.fit = fit
    self.anchor = anchor
    self.provenance = provenance
    self.license = license
    self.variant = variant
    self.materialOverrides = materialOverrides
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
  /// Optional cumulative byte cap (defaults to `max(maxAssetBytes * 8, 128 MiB)` when `nil`).
  public var maxTotalBytes: Int?
  /// Optional cumulative triangle cap across resolved instances (defaults to `max(maxTriangles * 16, 4_000_000)` when `nil`).
  public var maxTotalTriangles: Int?

  public init(
    maxAssetBytes: Int = 16 * 1024 * 1024,
    maxTriangles: Int = 250_000,
    maxAssetRefs: Int = 64,
    maxTotalBytes: Int? = nil,
    maxTotalTriangles: Int? = nil
  ) {
    self.maxAssetBytes = Swift.max(1024, maxAssetBytes)
    self.maxTriangles = Swift.max(1, maxTriangles)
    self.maxAssetRefs = Swift.max(0, maxAssetRefs)
    self.maxTotalBytes = maxTotalBytes.map { Swift.max(1024, $0) }
    self.maxTotalTriangles = maxTotalTriangles.map { Swift.max(1, $0) }
  }
}

/// Structured diagnostic emitted when an asset placeholder cannot be resolved (or a requested
/// variant is absent).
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
  public var variant: String?

  public init(
    id: String,
    nodeName: String,
    bytes: Int,
    triangles: Int,
    deduped: Bool,
    provenance: String? = nil,
    license: String? = nil,
    variant: String? = nil
  ) {
    self.id = id
    self.nodeName = nodeName
    self.bytes = bytes
    self.triangles = triangles
    self.deduped = deduped
    self.provenance = provenance
    self.license = license
    self.variant = variant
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

/// Optional host catalog manifest entry (`catalog.json`).
public struct AssetCatalogEntry: Sendable, Equatable {
  public var id: String
  public var file: String?
  public var title: String?
  public var category: String?
  public var tags: [String]?
  public var size: [Double]?
  public var frontAxis: String?
  public var defaultFit: String?
  public var defaultAnchor: String?
  public var license: String?
  public var provenance: String?
  public var variants: [String]?
  public var materials: [String]?
  public var triangles: Int?
  public var bytes: Int?
  public var notes: String?

  public init(
    id: String,
    file: String? = nil,
    title: String? = nil,
    category: String? = nil,
    tags: [String]? = nil,
    size: [Double]? = nil,
    frontAxis: String? = nil,
    defaultFit: String? = nil,
    defaultAnchor: String? = nil,
    license: String? = nil,
    provenance: String? = nil,
    variants: [String]? = nil,
    materials: [String]? = nil,
    triangles: Int? = nil,
    bytes: Int? = nil,
    notes: String? = nil
  ) {
    self.id = id
    self.file = file
    self.title = title
    self.category = category
    self.tags = tags
    self.size = size
    self.frontAxis = frontAxis
    self.defaultFit = defaultFit
    self.defaultAnchor = defaultAnchor
    self.license = license
    self.provenance = provenance
    self.variants = variants
    self.materials = materials
    self.triangles = triangles
    self.bytes = bytes
    self.notes = notes
  }
}

/// Parsed optional `catalog.json` manifest describing approved GLB assets.
public struct AssetCatalog: Sendable, Equatable {
  public var version: Int
  public var assets: [AssetCatalogEntry]
  public var byId: [String: AssetCatalogEntry]

  public init(version: Int = 1, assets: [AssetCatalogEntry] = []) {
    self.version = Swift.max(1, version)
    self.assets = assets
    var index: [String: AssetCatalogEntry] = [:]
    index.reserveCapacity(assets.count)
    for entry in assets where index[entry.id] == nil {
      index[entry.id] = entry
    }
    self.byId = index
  }

  /// Resolves a logical asset `id` to its validated relative `.glb` path using this catalog
  /// as a strict allowlist; returns `nil` if `id` is unsafe, unlisted, or maps to a non-`.glb` path.
  public func relativeFilePath(for id: String) -> String? {
    guard AssetResolver.isSafeAssetId(id), let entry = byId[id] else { return nil }
    let rel = entry.file ?? (id.lowercased().hasSuffix(".glb") ? id : "\(id).glb")
    guard AssetResolver.isSafeAssetId(rel), rel.lowercased().hasSuffix(".glb") else { return nil }
    return rel
  }
}

/// Thread-safe bounded LRU byte cache for host GLB resolvers (parity with
/// `createCachedAssetResolver` in `three-live/assets`).
public final class AssetResolverCache: @unchecked Sendable {
  private struct Entry {
    var data: Data?
    var byteCount: Int
  }

  private let lock = NSLock()
  private let maxEntries: Int
  private let maxTotalBytes: Int
  private let cacheMissing: Bool
  private var entries: [String: Entry] = [:]
  private var lruOrder: [String] = []
  private var totalBytes: Int = 0
  private var generation: UInt64 = 0

  public init(
    maxEntries: Int = 64,
    maxTotalBytes: Int = 128 * 1024 * 1024,
    cacheMissing: Bool = false
  ) {
    self.maxEntries = Swift.max(1, maxEntries)
    self.maxTotalBytes = Swift.max(1024, maxTotalBytes)
    self.cacheMissing = cacheMissing
  }

  public var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return entries.count
  }

  public func clear() {
    lock.lock()
    defer { lock.unlock() }
    entries.removeAll()
    lruOrder.removeAll()
    totalBytes = 0
    generation &+= 1
  }

  @discardableResult
  public func delete(_ id: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    generation &+= 1
    guard let removed = entries.removeValue(forKey: id) else { return false }
    totalBytes = Swift.max(0, totalBytes - removed.byteCount)
    if let idx = lruOrder.firstIndex(of: id) {
      lruOrder.remove(at: idx)
    }
    return true
  }

  /// Looks up `id` in the LRU cache, invoking `loader` outside the lock on a miss.
  public func resolve(
    id: String,
    spec: AssetPlaceholderSpec,
    loader: (String, AssetPlaceholderSpec) -> Data?
  ) -> Data? {
    lock.lock()
    if let hit = entries[id] {
      if let idx = lruOrder.firstIndex(of: id) {
        lruOrder.remove(at: idx)
        lruOrder.append(id)
      }
      lock.unlock()
      return hit.data
    }
    let startGen = generation
    lock.unlock()

    let fetched = loader(id, spec)

    lock.lock()
    defer { lock.unlock() }
    guard generation == startGen else { return fetched }
    if fetched == nil && !cacheMissing { return nil }
    let size = fetched?.count ?? 0
    if size > maxTotalBytes { return fetched }

    if let old = entries.removeValue(forKey: id) {
      totalBytes = Swift.max(0, totalBytes - old.byteCount)
      if let idx = lruOrder.firstIndex(of: id) { lruOrder.remove(at: idx) }
    }
    while !lruOrder.isEmpty && (entries.count >= maxEntries || size > maxTotalBytes - totalBytes) {
      let oldest = lruOrder.removeFirst()
      if let evicted = entries.removeValue(forKey: oldest) {
        totalBytes = Swift.max(0, totalBytes - evicted.byteCount)
      }
    }
    entries[id] = Entry(data: fetched, byteCount: size)
    lruOrder.append(id)
    totalBytes += size
    return fetched
  }
}

/// Deduplicated host GLB asset placeholder resolver supporting full multi-node GLB subtree
/// splicing, per-instance `fit`/`anchor` alignment (with ancestor world-scale compensation),
/// `KHR_materials_variants` baking, PBR `materialOverrides`, `catalog.json` parsing, and full
/// glTF 2.0 safety validation (cross-platform parity with `three-live/src/asset-resolver.ts`,
/// Rust `compiler/src/asset_resolver.rs`, and Android `AssetResolver.kt`).
public enum AssetResolver {
  public static let defaultMaxAssetBytes = 16 * 1024 * 1024
  public static let defaultMaxTotalBytes = 128 * 1024 * 1024
  public static let defaultMaxTriangles = 250_000
  public static let defaultMaxAssetRefs = 64

  private static let maxMaterialOverrides = 32
  private static let maxAssetMeshes = 512
  private static let maxAssetImages = 128
  private static let maxClonedMeshes = 512
  private static let maxTotalSplicedNodes = 65_536
  private static let maxMeshoptFallbackBytes: Int64 = 256 * 1024 * 1024
  private static let maxGraphDepth = 128
  private static let maxGraphVisits = 65_536
  private static let maxCatalogManifestEntries = 2_048
  private static let maxCatalogJsonBytes = 4 * 1024 * 1024
  private static let maxExactDoubleInt: Double = 9_007_199_254_740_991.0

  private static let validFits: Set<String> = ["none", "contain", "cover", "stretch"]
  private static let validAnchors: Set<String> = ["bottom", "center", "origin"]
  private static let validFrontAxes: Set<String> = ["+z", "-z", "+x", "-x"]
  private static let forbiddenKeys: Set<String> = ["__proto__", "constructor", "prototype"]
  private static let mergedRootExtensions: Set<String> = [
    "KHR_materials_variants",
    "KHR_lights_punctual",
  ]
  private static let texInfoAllowedKeys: Set<String> = [
    "index", "texCoord", "scale", "strength", "intensity", "extensions", "extras",
  ]
  private static let explicitTexInfoKeys: Set<String> = ["MOZ_lightmap", "EXT_lightmap"]
  private static let safeImageDataUriPrefixes: [String] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/webp;base64,",
    "data:image/ktx2;base64,",
    "data:image/avif;base64,",
  ]
  private static let safeBufferDataUriPrefixes: [String] = [
    "data:application/octet-stream;base64,",
    "data:application/gltf-buffer;base64,",
  ]

  private static let glbMagic: UInt32 = 0x46546C67
  private static let chunkJson: UInt32 = 0x4E4F534A
  private static let chunkBin: UInt32 = 0x004E4942
  private static let identityMat4: [Double] = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]

  // MARK: - Validation & Parsing Helpers

  /// Validates that `id` is a safe catalog identifier (no traversal, dotfiles, or URL scheme).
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
    for seg in id.split(separator: "/", omittingEmptySubsequences: false) {
      if seg.isEmpty || seg.hasPrefix(".") { return false }
    }
    return true
  }

  private static func trimmedShortString(_ raw: Any?, max: Int) -> String? {
    guard let s = XRJSON.string(raw)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty
    else { return nil }
    return s.count > max ? String(s.prefix(max)) : s
  }

  private static func finiteDouble(_ raw: Any?) -> Double? {
    guard let d = XRJSON.number(raw), d.isFinite else { return nil }
    return d
  }

  private static func intValue(_ raw: Any?) -> Int? {
    guard let raw = raw else { return nil }
    if type(of: raw) == Int.self, let i = raw as? Int {
      return i >= 0 ? i : nil
    }
    guard let d = XRJSON.number(raw), d.isFinite, d >= 0, d <= maxExactDoubleInt,
      d <= Double(Int.max), d.rounded() == d
    else { return nil }
    return Int(d)
  }

  private static func int64Value(_ raw: Any?) -> Int64? {
    guard let raw = raw else { return nil }
    if type(of: raw) == Int.self, let i = raw as? Int {
      return i >= 0 ? Int64(i) : nil
    }
    if type(of: raw) == Int64.self, let i = raw as? Int64 {
      return i >= 0 ? i : nil
    }
    guard let d = XRJSON.number(raw), d.isFinite, d >= 0, d <= maxExactDoubleInt,
      d.rounded() == d
    else { return nil }
    return Int64(d)
  }

  private static func saturatingCount64(_ raw: Any?) -> Int64? {
    guard let raw = raw else { return nil }
    if type(of: raw) == Int.self, let i = raw as? Int {
      return i >= 0 ? Int64(i) : nil
    }
    if type(of: raw) == Int64.self, let i = raw as? Int64 {
      return i >= 0 ? i : nil
    }
    guard let d = XRJSON.number(raw), d.isFinite, d >= 0 else { return nil }
    if d >= maxExactDoubleInt { return Int64.max }
    return Int64(floor(d))
  }

  private static func safeFloorInt(_ raw: Any?, min minVal: Int = 0) -> Int? {
    guard let d = finiteDouble(raw), d >= Double(minVal) else { return nil }
    let upper = Swift.min(maxExactDoubleInt, Double(Int.max / 2))
    let clamped = Swift.min(floor(d), upper)
    return Swift.max(minVal, Int(clamped))
  }

  private static func satAdd64(_ a: Int64, _ b: Int64) -> Int64 {
    let (res, overflow) = a.addingReportingOverflow(b)
    return overflow ? Int64.max : res
  }

  private static func satMul64(_ a: Int64, _ b: Int64) -> Int64 {
    let (res, overflow) = a.multipliedReportingOverflow(by: b)
    return overflow ? Int64.max : res
  }

  private static func clampDouble(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
    Swift.max(lo, Swift.min(hi, v))
  }

  private static func srgbByteToLinear(_ b: Int) -> Double {
    let c = clampDouble(Double(b), 0, 255) / 255.0
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
  }

  private static func hexDigitValue(_ u: UInt8) -> Int? {
    if u >= 48 && u <= 57 { return Int(u - 48) }
    if u >= 65 && u <= 70 { return Int(u - 55) }
    if u >= 97 && u <= 102 { return Int(u - 87) }
    return nil
  }

  private static func parseColorRgba(
    _ raw: Any?,
    maxLinear: Double
  ) -> (r: Double, g: Double, b: Double, a: Double?)? {
    if let d = finiteDouble(raw) {
      guard d >= 0, d <= Double(0xFF_FFFF) else { return nil }
      let u = Int(floor(d))
      return (
        srgbByteToLinear((u >> 16) & 0xFF),
        srgbByteToLinear((u >> 8) & 0xFF),
        srgbByteToLinear(u & 0xFF),
        nil
      )
    }
    if let s = XRJSON.string(raw) {
      let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
      let hexSub: Substring
      if t.hasPrefix("#") {
        hexSub = t.dropFirst(1)
      } else if t.hasPrefix("0x") || t.hasPrefix("0X") {
        hexSub = t.dropFirst(2)
      } else {
        return nil
      }
      let bytes = Array(hexSub.utf8)
      if bytes.count == 3 {
        guard let d0 = hexDigitValue(bytes[0]),
          let d1 = hexDigitValue(bytes[1]),
          let d2 = hexDigitValue(bytes[2])
        else { return nil }
        return (
          srgbByteToLinear(d0 * 17),
          srgbByteToLinear(d1 * 17),
          srgbByteToLinear(d2 * 17),
          nil
        )
      }
      if bytes.count == 6 || bytes.count == 8 {
        var digits: [Int] = []
        digits.reserveCapacity(bytes.count)
        for b in bytes {
          guard let d = hexDigitValue(b) else { return nil }
          digits.append(d)
        }
        let r = (digits[0] << 4) | digits[1]
        let g = (digits[2] << 4) | digits[3]
        let b = (digits[4] << 4) | digits[5]
        let a: Double? = bytes.count == 8 ? Double((digits[6] << 4) | digits[7]) / 255.0 : nil
        return (srgbByteToLinear(r), srgbByteToLinear(g), srgbByteToLinear(b), a)
      }
      return nil
    }
    if let arr = XRJSON.array(raw), arr.count == 3 || arr.count == 4 {
      guard let r = finiteDouble(arr[0]),
        let g = finiteDouble(arr[1]),
        let b = finiteDouble(arr[2])
      else { return nil }
      var a: Double? = nil
      if arr.count == 4 {
        guard let av = finiteDouble(arr[3]) else { return nil }
        a = clampDouble(av, 0, 1)
      }
      return (
        clampDouble(r, 0, maxLinear),
        clampDouble(g, 0, maxLinear),
        clampDouble(b, 0, maxLinear),
        a
      )
    }
    return nil
  }

  private static func parseMaterialOverride(_ raw: Any?) -> AssetMaterialOverride? {
    guard let dict = XRJSON.object(raw) else { return nil }
    var ov = AssetMaterialOverride()
    let col: (r: Double, g: Double, b: Double, a: Double?)?
    if let bcf = dict["baseColorFactor"], XRJSON.array(bcf) != nil,
      let parsedBcf = parseColorRgba(bcf, maxLinear: 1.0)
    {
      col = parsedBcf
    } else if let c = dict["color"] {
      col = parseColorRgba(c, maxLinear: 1.0)
    } else {
      col = nil
    }
    if let col = col {
      ov.baseColor = [col.r, col.g, col.b]
      if let a = col.a { ov.alpha = a }
    }
    if let op = finiteDouble(dict["opacity"]) {
      ov.alpha = clampDouble(op, 0, 1)
      ov.explicitOpacity = true
    }
    if let r = finiteDouble(dict["roughness"]) {
      ov.roughness = clampDouble(r, 0, 1)
    }
    if let m = finiteDouble(dict["metalness"]) {
      ov.metalness = clampDouble(m, 0, 1)
    }
    if let e = parseColorRgba(dict["emissive"], maxLinear: 100.0) {
      ov.emissive = [e.r, e.g, e.b]
    }
    if ov.baseColor == nil && ov.alpha == nil && ov.roughness == nil && ov.metalness == nil
      && ov.emissive == nil
    {
      return nil
    }
    return ov
  }

  private static func parseMaterialOverridesMap(_ raw: Any?) -> [String: AssetMaterialOverride]? {
    guard let dict = XRJSON.object(raw) else { return nil }
    var out: [String: AssetMaterialOverride] = [:]
    for key in dict.keys.sorted() {
      if out.count >= maxMaterialOverrides { break }
      if key.isEmpty || key.count > 128 || forbiddenKeys.contains(key) { continue }
      if let ov = parseMaterialOverride(dict[key]) {
        out[key] = ov
      }
    }
    return out.isEmpty ? nil : out
  }

  private static func sanitizeOverride(_ ov: AssetMaterialOverride) -> AssetMaterialOverride? {
    var out = AssetMaterialOverride()
    if let bc = ov.baseColor, bc.count >= 3, bc[0].isFinite, bc[1].isFinite, bc[2].isFinite {
      out.baseColor = [
        clampDouble(bc[0], 0, 1), clampDouble(bc[1], 0, 1), clampDouble(bc[2], 0, 1),
      ]
    }
    if let a = ov.alpha, a.isFinite {
      out.alpha = clampDouble(a, 0, 1)
      out.explicitOpacity = ov.explicitOpacity
    }
    if let r = ov.roughness, r.isFinite {
      out.roughness = clampDouble(r, 0, 1)
    }
    if let m = ov.metalness, m.isFinite {
      out.metalness = clampDouble(m, 0, 1)
    }
    if let em = ov.emissive, em.count >= 3, em[0].isFinite, em[1].isFinite, em[2].isFinite {
      out.emissive = [
        clampDouble(em[0], 0, 100), clampDouble(em[1], 0, 100), clampDouble(em[2], 0, 100),
      ]
    }
    if out.baseColor == nil && out.alpha == nil && out.roughness == nil && out.metalness == nil
      && out.emissive == nil
    {
      return nil
    }
    return out
  }

  private static func mergeOverrides(
    wild: AssetMaterialOverride?,
    named: AssetMaterialOverride?
  ) -> AssetMaterialOverride? {
    if wild == nil && named == nil { return nil }
    let namedHasAlpha = named?.alpha != nil
    return AssetMaterialOverride(
      baseColor: named?.baseColor ?? wild?.baseColor,
      alpha: named?.alpha ?? wild?.alpha,
      explicitOpacity: namedHasAlpha ? (named?.explicitOpacity ?? false) : (wild?.explicitOpacity ?? false),
      roughness: named?.roughness ?? wild?.roughness,
      metalness: named?.metalness ?? wild?.metalness,
      emissive: named?.emissive ?? wild?.emissive
    )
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
    let provenance = trimmedShortString(dict["provenance"], max: 256)
    let license = trimmedShortString(dict["license"], max: 128)
    let variant = trimmedShortString(dict["variant"], max: 128)
    let materialOverrides = parseMaterialOverridesMap(dict["materialOverrides"])
    return AssetPlaceholderSpec(
      id: rawId,
      fit: fit,
      anchor: anchor,
      provenance: provenance,
      license: license,
      variant: variant,
      materialOverrides: materialOverrides
    )
  }

  /// Parses and sanitizes an optional `catalog.json` manifest from decoded JSON.
  public static func parseCatalog(_ raw: Any?) -> AssetCatalog {
    guard let obj = XRJSON.object(raw) else { return AssetCatalog() }
    let version = safeFloorInt(obj["version"], min: 1) ?? 1
    guard let list = XRJSON.array(obj["assets"]) else {
      return AssetCatalog(version: version, assets: [])
    }
    var assets: [AssetCatalogEntry] = []
    var seenIds: Set<String> = []
    for item in list {
      if assets.count >= maxCatalogManifestEntries { break }
      guard let rec = XRJSON.object(item),
        let id = XRJSON.string(rec["id"])?.trimmingCharacters(in: .whitespacesAndNewlines),
        isSafeAssetId(id),
        !seenIds.contains(id)
      else { continue }

      var file: String? = nil
      if let rawFile = rec["file"], !(rawFile is NSNull) {
        guard let fs = XRJSON.string(rawFile) else { continue }
        let trimmed = fs.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
          guard isSafeAssetId(trimmed), trimmed.lowercased().hasSuffix(".glb") else { continue }
          file = trimmed
        }
      }

      func strArr(_ key: String, maxItems: Int) -> [String]? {
        guard let arr = XRJSON.array(rec[key]) else { return nil }
        var out: [String] = []
        for elem in arr {
          if out.count >= maxItems { break }
          if let s = trimmedShortString(elem, max: 128) {
            out.append(s)
          }
        }
        return out.isEmpty ? nil : out
      }

      var size: [Double]? = nil
      if let sz = XRJSON.array(rec["size"]), sz.count == 3,
        let sx = finiteDouble(sz[0]), sx >= 0,
        let sy = finiteDouble(sz[1]), sy >= 0,
        let szv = finiteDouble(sz[2]), szv >= 0
      {
        size = [sx, sy, szv]
      }
      let frontAxis = XRJSON.string(rec["frontAxis"]).flatMap { validFrontAxes.contains($0) ? $0 : nil }
      let defaultFit = XRJSON.string(rec["defaultFit"]).flatMap { validFits.contains($0) ? $0 : nil }
      let defaultAnchor = XRJSON.string(rec["defaultAnchor"]).flatMap {
        validAnchors.contains($0) ? $0 : nil
      }
      let triangles = safeFloorInt(rec["triangles"], min: 0)
      let bytes = safeFloorInt(rec["bytes"], min: 0)

      seenIds.insert(id)
      assets.append(
        AssetCatalogEntry(
          id: id,
          file: file,
          title: trimmedShortString(rec["title"], max: 160),
          category: trimmedShortString(rec["category"], max: 80),
          tags: strArr("tags", maxItems: 24),
          size: size,
          frontAxis: frontAxis,
          defaultFit: defaultFit,
          defaultAnchor: defaultAnchor,
          license: trimmedShortString(rec["license"], max: 128),
          provenance: trimmedShortString(rec["provenance"], max: 256),
          variants: strArr("variants", maxItems: 64),
          materials: strArr("materials", maxItems: 128),
          triangles: triangles,
          bytes: bytes,
          notes: trimmedShortString(rec["notes"], max: 512)
        ))
    }
    return AssetCatalog(version: version, assets: assets)
  }

  /// Parses and sanitizes an optional `catalog.json` manifest from UTF-8 JSON data.
  public static func parseCatalog(jsonData: Data) -> AssetCatalog? {
    guard jsonData.count <= maxCatalogJsonBytes,
      let parsed = try? JSONSerialization.jsonObject(with: jsonData)
    else { return nil }
    return parseCatalog(parsed)
  }

  /// Parses and sanitizes an optional `catalog.json` manifest from a JSON string.
  public static func parseCatalog(jsonString: String) -> AssetCatalog? {
    guard let data = jsonString.data(using: .utf8) else { return nil }
    return parseCatalog(jsonData: data)
  }

  // MARK: - GLB Binary Chunk & Data URI Helpers

  private static func readU32LE(_ data: Data, offset: Int) -> UInt32 {
    let base = data.startIndex + offset
    let b0 = UInt32(data[base])
    let b1 = UInt32(data[base + 1]) << 8
    let b2 = UInt32(data[base + 2]) << 16
    let b3 = UInt32(data[base + 3]) << 24
    return b0 | b1 | b2 | b3
  }

  private static func readF32LE(_ data: Data, offset: Int) -> Double {
    Double(Float(bitPattern: readU32LE(data, offset: offset)))
  }

  private static func appendU32LE(_ out: inout Data, _ value: UInt32) {
    var le = value.littleEndian
    withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
  }

  private static func parseGlbChunks(_ data: Data) -> (gltf: [String: Any], bin: Data)? {
    guard data.count >= 20 else { return nil }
    guard readU32LE(data, offset: 0) == glbMagic else { return nil }
    guard readU32LE(data, offset: 4) == 2 else { return nil }
    let totalLen = Int64(readU32LE(data, offset: 8))
    guard totalLen >= 20, totalLen <= Int64(data.count) else { return nil }

    var offset: Int64 = 12
    var gltf: [String: Any]?
    var bin = Data()
    while offset + 8 <= totalLen {
      let chunkLen = Int64(readU32LE(data, offset: Int(offset)))
      let chunkType = readU32LE(data, offset: Int(offset + 4))
      offset += 8
      guard chunkLen >= 0, offset + chunkLen <= totalLen else { return nil }
      let start = data.startIndex + Int(offset)
      let end = start + Int(chunkLen)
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
    guard JSONSerialization.isValidJSONObject(gltf),
      var jsonData = try? JSONSerialization.data(withJSONObject: gltf)
    else { return nil }
    let jsonPad = (4 - (jsonData.count % 4)) % 4
    if jsonPad > 0 { jsonData.append(contentsOf: repeatElement(UInt8(0x20), count: jsonPad)) }
    let binPad = (4 - (bin.count % 4)) % 4
    let binPaddedLen = bin.count + binPad

    let hasBin = binPaddedLen > 0
    let totalLen64: Int64 =
      12 + 8 + Int64(jsonData.count) + (hasBin ? 8 + Int64(binPaddedLen) : 0)
    guard totalLen64 <= Int64(UInt32.max), totalLen64 <= Int64(Int.max) else { return nil }
    var out = Data(capacity: Int(totalLen64))
    appendU32LE(&out, glbMagic)
    appendU32LE(&out, 2)
    appendU32LE(&out, UInt32(totalLen64))
    appendU32LE(&out, UInt32(jsonData.count))
    appendU32LE(&out, chunkJson)
    out.append(jsonData)
    if hasBin {
      appendU32LE(&out, UInt32(binPaddedLen))
      appendU32LE(&out, chunkBin)
      out.append(bin)
      if binPad > 0 { out.append(contentsOf: repeatElement(UInt8(0x00), count: binPad)) }
    }
    return out
  }

  private static func asciiCaseInsensitivePrefixMatch(
    _ utf8: String.UTF8View,
    prefix: String
  ) -> String.UTF8View.Index? {
    var ui = utf8.startIndex
    for pb in prefix.utf8 {
      guard ui < utf8.endIndex else { return nil }
      var ub = utf8[ui]
      if ub >= 65 && ub <= 90 { ub += 32 }
      if ub != pb { return nil }
      ui = utf8.index(after: ui)
    }
    return ui
  }

  private static func hasSafeImageDataUri(_ uri: String) -> Bool {
    let u = uri.utf8
    return safeImageDataUriPrefixes.contains { asciiCaseInsensitivePrefixMatch(u, prefix: $0) != nil }
  }

  private static func safeBufferDataUriPayloadStart(_ uri: String) -> String.UTF8View.Index? {
    let u = uri.utf8
    for prefix in safeBufferDataUriPrefixes {
      if let idx = asciiCaseInsensitivePrefixMatch(u, prefix: prefix) {
        return idx
      }
    }
    return nil
  }

  private static func base64Value(_ b: UInt8) -> UInt8? {
    if b >= 65 && b <= 90 { return b - 65 }
    if b >= 97 && b <= 122 { return b - 71 }
    if b >= 48 && b <= 57 { return b + 4 }
    if b == 43 { return 62 }
    if b == 47 { return 63 }
    return nil
  }

  /// Strict RFC 4648 base64 decoder rejecting non-zero trailing pad bits and overflowing lengths.
  private static func decodeBase64Bounded(
    _ utf8: String.UTF8View,
    from start: String.UTF8View.Index,
    maxBytes: Int
  ) -> Data? {
    let maxCap = Swift.min(maxBytes, 1_048_576)
    var out = Data()
    out.reserveCapacity(Swift.min(maxCap, Swift.max(16, (utf8.distance(from: start, to: utf8.endIndex) / 4) * 3)))
    var q0: UInt8 = 0
    var q1: UInt8 = 0
    var q2: UInt8 = 0
    var q2IsPad = false
    var qLen = 0
    var seenPad = false
    var idx = start
    while idx < utf8.endIndex {
      let b = utf8[idx]
      idx = utf8.index(after: idx)
      if b == 0x20 || b == 0x0A || b == 0x0D || b == 0x09 { continue }
      if b == 0x3D { // '='
        if qLen < 2 { return nil }
        seenPad = true
        if qLen == 2 {
          q2IsPad = true
          qLen = 3
        } else {
          if q2IsPad {
            if (q1 & 0x0F) != 0 || out.count > maxBytes - 1 { return nil }
            out.append((q0 << 2) | (q1 >> 4))
          } else {
            if (q2 & 0x03) != 0 || out.count > maxBytes - 2 { return nil }
            out.append((q0 << 2) | (q1 >> 4))
            out.append(((q1 & 0x0F) << 4) | (q2 >> 2))
          }
          q2IsPad = false
          qLen = 0
        }
        continue
      }
      if seenPad { return nil }
      guard let v = base64Value(b) else { return nil }
      switch qLen {
      case 0: q0 = v; qLen = 1
      case 1: q1 = v; qLen = 2
      case 2: q2 = v; q2IsPad = false; qLen = 3
      default:
        if out.count > maxBytes - 3 { return nil }
        out.append((q0 << 2) | (q1 >> 4))
        out.append(((q1 & 0x0F) << 4) | (q2 >> 2))
        out.append(((q2 & 0x03) << 6) | v)
        qLen = 0
      }
    }
    return qLen == 0 ? out : nil
  }

  /// Decodes a self-contained `buffers[0].uri` base64 data URI when `bin` is empty.
  /// Returns `false` if a safe data URI was present but failed decoding / exceeded `maxBytes`.
  private static func decodeBuffer0DataUri(
    gltf: inout [String: Any],
    bin: inout Data,
    maxBytes: Int
  ) -> Bool {
    guard bin.isEmpty,
      var bufs = gltf["buffers"] as? [Any],
      !bufs.isEmpty,
      var b0 = bufs[0] as? [String: Any],
      let uri = XRJSON.string(b0["uri"]),
      let payloadStart = safeBufferDataUriPayloadStart(uri)
    else { return true }
    guard let decoded = decodeBase64Bounded(uri.utf8, from: payloadStart, maxBytes: maxBytes) else {
      return false
    }
    bin = decoded
    b0.removeValue(forKey: "uri")
    b0["byteLength"] = decoded.count
    bufs[0] = b0
    gltf["buffers"] = bufs
    return true
  }

  private static func hasBuffer0Uri(_ gltf: [String: Any]) -> Bool {
    guard let bufs = XRJSON.array(gltf["buffers"]), !bufs.isEmpty,
      let b0 = XRJSON.object(bufs[0])
    else { return false }
    return b0["uri"] != nil
  }

  // MARK: - Matrix & AABB Bounds Math (exact match with TS & Rust)

  private struct Aabb {
    var minX: Double
    var minY: Double
    var minZ: Double
    var maxX: Double
    var maxY: Double
    var maxZ: Double

    mutating func expand(_ x: Double, _ y: Double, _ z: Double) {
      if x < minX { minX = x }
      if y < minY { minY = y }
      if z < minZ { minZ = z }
      if x > maxX { maxX = x }
      if y > maxY { maxY = y }
      if z > maxZ { maxZ = z }
    }
  }

  private static func expandAabb(_ dst: inout Aabb?, _ x: Double, _ y: Double, _ z: Double) {
    if dst == nil {
      dst = Aabb(minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z)
    } else {
      dst!.expand(x, y, z)
    }
  }

  private static func expandTransformedAabb(_ dst: inout Aabb?, src: Aabb, m: [Double]) {
    let xs = (src.minX, src.maxX)
    let ys = (src.minY, src.maxY)
    let zs = (src.minZ, src.maxZ)
    for ix in 0..<2 {
      let x = ix == 0 ? xs.0 : xs.1
      for iy in 0..<2 {
        let y = iy == 0 ? ys.0 : ys.1
        for iz in 0..<2 {
          let z = iz == 0 ? zs.0 : zs.1
          let wx = m[0] * x + m[4] * y + m[8] * z + m[12]
          let wy = m[1] * x + m[5] * y + m[9] * z + m[13]
          let wz = m[2] * x + m[6] * y + m[10] * z + m[14]
          if wx.isFinite && wy.isFinite && wz.isFinite {
            expandAabb(&dst, wx, wy, wz)
          }
        }
      }
    }
  }

  private static func mat4Mul(_ a: [Double], _ b: [Double]) -> [Double] {
    var out = [Double](repeating: 0, count: 16)
    for c in 0..<4 {
      let b0 = b[c * 4]
      let b1 = b[c * 4 + 1]
      let b2 = b[c * 4 + 2]
      let b3 = b[c * 4 + 3]
      for r in 0..<4 {
        out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3
      }
    }
    return out
  }

  private static func mat4FromNode(_ node: [String: Any]) -> [Double] {
    if let mat = XRJSON.array(node["matrix"]), mat.count == 16 {
      var vals: [Double] = []
      vals.reserveCapacity(16)
      var allOk = true
      for item in mat {
        if let d = finiteDouble(item) {
          vals.append(d)
        } else {
          allOk = false
          break
        }
      }
      if allOk { return vals }
    }
    func elem(_ arr: [Any]?, _ idx: Int, _ fallback: Double) -> Double {
      guard let a = arr, idx < a.count, let v = finiteDouble(a[idx]) else { return fallback }
      return v
    }
    let t = XRJSON.array(node["translation"])
    let r = XRJSON.array(node["rotation"])
    let s = XRJSON.array(node["scale"])
    let tx = elem(t, 0, 0.0)
    let ty = elem(t, 1, 0.0)
    let tz = elem(t, 2, 0.0)
    let sx = elem(s, 0, 1.0)
    let sy = elem(s, 1, 1.0)
    let sz = elem(s, 2, 1.0)
    var qx = elem(r, 0, 0.0)
    var qy = elem(r, 1, 0.0)
    var qz = elem(r, 2, 0.0)
    var qw = elem(r, 3, 1.0)
    let ql = hypot(hypot(qx, qy), hypot(qz, qw))
    if ql.isFinite && ql > 1e-8 {
      qx /= ql
      qy /= ql
      qz /= ql
      qw /= ql
    } else {
      qx = 0
      qy = 0
      qz = 0
      qw = 1
    }
    let x2 = qx + qx
    let y2 = qy + qy
    let z2 = qz + qz
    let xx = qx * x2
    let xy = qx * y2
    let xz = qx * z2
    let yy = qy * y2
    let yz = qy * z2
    let zz = qz * z2
    let wx = qw * x2
    let wy = qw * y2
    let wz = qw * z2
    return [
      (1.0 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0.0,
      (xy - wz) * sy, (1.0 - (xx + zz)) * sy, (yz + wx) * sy, 0.0,
      (xz + wy) * sz, (yz - wx) * sz, (1.0 - (xx + yy)) * sz, 0.0,
      tx, ty, tz, 1.0,
    ]
  }

  private static func worldScaleMagnitudes(
    nodes: [Any],
    parentOf: [Int: Int],
    nodeIndex: Int
  ) -> (Double, Double, Double) {
    var chain: [Int] = []
    var seen: Set<Int> = []
    var cur: Int? = nodeIndex
    while let idx = cur, !seen.contains(idx), chain.count < maxGraphDepth {
      seen.insert(idx)
      chain.append(idx)
      cur = parentOf[idx]
    }
    var m = identityMat4
    for idx in chain.reversed() {
      if idx >= 0, idx < nodes.count, let n = XRJSON.object(nodes[idx]) {
        m = mat4Mul(m, mat4FromNode(n))
      }
    }
    func safe(_ x: Double, _ y: Double, _ z: Double) -> Double {
      let l = hypot(hypot(x, y), z)
      return (l.isFinite && l > 1e-6) ? l : 1.0
    }
    return (
      safe(m[0], m[1], m[2]),
      safe(m[4], m[5], m[6]),
      safe(m[8], m[9], m[10])
    )
  }

  private static func computeMeshBounds(gltf: [String: Any], bin: Data, meshIdx: Int) -> Aabb? {
    guard let meshes = XRJSON.array(gltf["meshes"]),
      meshIdx >= 0, meshIdx < meshes.count,
      let mesh = XRJSON.object(meshes[meshIdx]),
      let prims = XRJSON.array(mesh["primitives"])
    else { return nil }
    let accessors = XRJSON.array(gltf["accessors"]) ?? []
    let bufferViews = XRJSON.array(gltf["bufferViews"]) ?? []
    var box: Aabb? = nil

    for pRaw in prims {
      guard let prim = XRJSON.object(pRaw),
        let attrs = XRJSON.object(prim["attributes"]),
        let posIdx = intValue(attrs["POSITION"]),
        posIdx < accessors.count,
        let acc = XRJSON.object(accessors[posIdx])
      else { continue }

      if let mn = XRJSON.array(acc["min"]), mn.count >= 3,
        let mx = XRJSON.array(acc["max"]), mx.count >= 3,
        let mn0 = finiteDouble(mn[0]), let mn1 = finiteDouble(mn[1]), let mn2 = finiteDouble(mn[2]),
        let mx0 = finiteDouble(mx[0]), let mx1 = finiteDouble(mx[1]), let mx2 = finiteDouble(mx[2])
      {
        let compType = intValue(acc["componentType"])
        let isNorm = XRJSON.bool(acc["normalized"]) == true
        expandAabb(
          &box,
          XRLiveRuntimeSession.denormalizeAccessorValue(mn0, componentType: compType, normalized: isNorm),
          XRLiveRuntimeSession.denormalizeAccessorValue(mn1, componentType: compType, normalized: isNorm),
          XRLiveRuntimeSession.denormalizeAccessorValue(mn2, componentType: compType, normalized: isNorm)
        )
        expandAabb(
          &box,
          XRLiveRuntimeSession.denormalizeAccessorValue(mx0, componentType: compType, normalized: isNorm),
          XRLiveRuntimeSession.denormalizeAccessorValue(mx1, componentType: compType, normalized: isNorm),
          XRLiveRuntimeSession.denormalizeAccessorValue(mx2, componentType: compType, normalized: isNorm)
        )
        continue
      }

      // Fallback: scan uncompressed FLOAT VEC3 POSITION bytes when min/max omitted.
      guard intValue(acc["componentType"]) == 5126,
        XRJSON.string(acc["type"]) == "VEC3",
        let bvIdx = intValue(acc["bufferView"]),
        bvIdx < bufferViews.count,
        let count = intValue(acc["count"]), count > 0,
        let bv = XRJSON.object(bufferViews[bvIdx])
      else { continue }

      if bv["buffer"] != nil && intValue(bv["buffer"]) != 0 { continue }
      if let exts = XRJSON.object(bv["extensions"]),
        exts["EXT_meshopt_compression"] != nil || exts["KHR_meshopt_compression"] != nil
      {
        continue
      }
      let bvOff: Int64
      if let rawOff = bv["byteOffset"] {
        guard let v = int64Value(rawOff) else { continue }
        bvOff = v
      } else {
        bvOff = 0
      }
      guard let bvLen = int64Value(bv["byteLength"]), bvLen >= 12 else { continue }
      let accOff: Int64
      if let rawAccOff = acc["byteOffset"] {
        guard let v = int64Value(rawAccOff) else { continue }
        accOff = v
      } else {
        accOff = 0
      }
      let stride: Int64
      if let rawStride = bv["byteStride"] {
        guard let v = int64Value(rawStride), v >= 12 else { continue }
        stride = v
      } else {
        stride = 12
      }
      let baseOff = satAdd64(bvOff, accOff)
      let maxEnd = Swift.min(Int64(bin.count), satAdd64(bvOff, bvLen))
      if baseOff > maxEnd - 12 { continue }
      let avail = (maxEnd - baseOff - 12) / stride + 1
      let n = Swift.min(Int64(count), avail)
      var i: Int64 = 0
      while i < n {
        let o = Int(baseOff + i * stride)
        let x = readF32LE(bin, offset: o)
        let y = readF32LE(bin, offset: o + 4)
        let z = readF32LE(bin, offset: o + 8)
        if x.isFinite && y.isFinite && z.isFinite {
          expandAabb(&box, x, y, z)
        }
        i += 1
      }
    }
    return box
  }

  private static func computeSubtreeBounds(
    gltf: [String: Any],
    bin: Data,
    startIndices: [Int],
    includeStartTransform: Bool
  ) -> Aabb? {
    guard let nodes = XRJSON.array(gltf["nodes"]) else { return nil }
    var meshCache: [Int: Aabb?] = [:]
    var total: Aabb? = nil
    var visits = 0
    var ancestors: Set<Int> = []

    func walk(_ idx: Int, _ parentMat: [Double], _ applyOwn: Bool, _ depth: Int) {
      if idx < 0 || idx >= nodes.count || depth > maxGraphDepth || visits >= maxGraphVisits
        || ancestors.contains(idx)
      {
        return
      }
      visits += 1
      guard let node = XRJSON.object(nodes[idx]) else { return }
      let mat = applyOwn ? mat4Mul(parentMat, mat4FromNode(node)) : parentMat
      if let mi = intValue(node["mesh"]) {
        let mb: Aabb?
        if let cached = meshCache[mi] {
          mb = cached
        } else {
          let computed = computeMeshBounds(gltf: gltf, bin: bin, meshIdx: mi)
          meshCache[mi] = computed
          mb = computed
        }
        if let mb = mb {
          expandTransformedAabb(&total, src: mb, m: mat)
        }
      }
      if let children = XRJSON.array(node["children"]), !children.isEmpty {
        ancestors.insert(idx)
        for ch in children {
          if let ci = intValue(ch) {
            walk(ci, mat, true, depth + 1)
          }
        }
        ancestors.remove(idx)
      }
    }

    for s in startIndices {
      walk(s, identityMat4, includeStartTransform, 0)
    }
    return total
  }

  private struct FitTransform {
    var translation: [Double]?
    var scale: [Double]?
  }

  private static func computeFitTransform(
    pBounds: Aabb?,
    aBounds: Aabb?,
    pScaleMag: (Double, Double, Double),
    fit: String,
    anchor: String
  ) -> FitTransform? {
    guard let a = aBounds else { return nil }
    if fit == "none" && anchor == "origin" { return nil }

    let aSize = (a.maxX - a.minX, a.maxY - a.minY, a.maxZ - a.minZ)
    var sx = 1.0
    var sy = 1.0
    var sz = 1.0

    if let p = pBounds, fit != "none" {
      let pSize = (p.maxX - p.minX, p.maxY - p.minY, p.maxZ - p.minZ)
      if fit == "stretch" {
        sx = (aSize.0 > 1e-6 && pSize.0 > 1e-6) ? (pSize.0 / aSize.0) : 1.0
        sy = (aSize.1 > 1e-6 && pSize.1 > 1e-6) ? (pSize.1 / aSize.1) : 1.0
        sz = (aSize.2 > 1e-6 && pSize.2 > 1e-6) ? (pSize.2 / aSize.2) : 1.0
      } else {
        var ratios: [Double] = []
        let aArr = [aSize.0, aSize.1, aSize.2]
        let pArr = [pSize.0, pSize.1, pSize.2]
        let sArr = [pScaleMag.0, pScaleMag.1, pScaleMag.2]
        for i in 0..<3 {
          let effP = pArr[i] * sArr[i]
          if aArr[i] > 1e-6 && effP > 1e-6 {
            ratios.append(effP / aArr[i])
          }
        }
        if let first = ratios.first {
          var k = first
          for r in ratios.dropFirst() {
            k = (fit == "cover") ? Swift.max(k, r) : Swift.min(k, r)
          }
          sx = k / pScaleMag.0
          sy = k / pScaleMag.1
          sz = k / pScaleMag.2
        }
      }
      if !sx.isFinite || sx <= 0 { sx = 1.0 }
      if !sy.isFinite || sy <= 0 { sy = 1.0 }
      if !sz.isFinite || sz <= 0 { sz = 1.0 }
    }

    var tx = 0.0
    var ty = 0.0
    var tz = 0.0
    if anchor != "origin" {
      let aCx = 0.5 * (a.minX + a.maxX)
      let aCy = anchor == "bottom" ? a.minY : 0.5 * (a.minY + a.maxY)
      let aCz = 0.5 * (a.minZ + a.maxZ)
      let pCx = pBounds.map { 0.5 * ($0.minX + $0.maxX) } ?? 0.0
      let pCy = pBounds.map { anchor == "bottom" ? $0.minY : 0.5 * ($0.minY + $0.maxY) } ?? 0.0
      let pCz = pBounds.map { 0.5 * ($0.minZ + $0.maxZ) } ?? 0.0
      tx = pCx - sx * aCx
      ty = pCy - sy * aCy
      tz = pCz - sz * aCz
      if !tx.isFinite { tx = 0.0 }
      if !ty.isFinite { ty = 0.0 }
      if !tz.isFinite { tz = 0.0 }
    }

    let hasScale = abs(sx - 1.0) > 1e-5 || abs(sy - 1.0) > 1e-5 || abs(sz - 1.0) > 1e-5
    let hasTrans = abs(tx) > 1e-5 || abs(ty) > 1e-5 || abs(tz) > 1e-5
    if !hasScale && !hasTrans { return nil }
    return FitTransform(
      translation: hasTrans ? [tx, ty, tz] : nil,
      scale: hasScale ? [sx, sy, sz] : nil
    )
  }

  // MARK: - glTF 2.0 Safety Validation & Triangle Counting

  private static func checkOptIdx(_ raw: Any?, limit: Int) -> Bool {
    guard let raw = raw else { return true }
    guard let idx = intValue(raw) else { return false }
    return idx >= 0 && idx < limit
  }

  private static func optionalObjectArray(
    _ dict: [String: Any],
    _ key: String
  ) -> [[String: Any]]? {
    guard let raw = dict[key] else { return [] }
    guard let arr = XRJSON.array(raw) else { return nil }
    var out: [[String: Any]] = []
    out.reserveCapacity(arr.count)
    for item in arr {
      guard let obj = XRJSON.object(item) else { return nil }
      out.append(obj)
    }
    return out
  }

  private static func isMeshoptFallbackBuffer(_ b: [String: Any]?) -> Bool {
    guard let b = b, b["uri"] == nil, let exts = XRJSON.object(b["extensions"]) else {
      return false
    }
    let extFb = XRJSON.bool(XRJSON.object(exts["EXT_meshopt_compression"])?["fallback"]) == true
    let khrFb = XRJSON.bool(XRJSON.object(exts["KHR_meshopt_compression"])?["fallback"]) == true
    return extFb || khrFb
  }

  private static func validateExtrasLightmapMoods(_ extras: Any, nTex: Int) -> Bool {
    guard let dict = XRJSON.object(extras) else { return true }
    func checkMoodMap(_ raw: Any?) -> Bool {
      guard let moods = XRJSON.object(raw) else { return true }
      for (k, v) in moods where !forbiddenKeys.contains(k) {
        if let entry = XRJSON.object(v), entry["index"] != nil {
          guard let idx = intValue(entry["index"]), idx < nTex else { return false }
        }
      }
      return true
    }
    func checkSingle(_ raw: Any?) -> Bool {
      guard let entry = XRJSON.object(raw), entry["index"] != nil else { return true }
      guard let idx = intValue(entry["index"]), idx < nTex else { return false }
      return true
    }
    if !checkMoodMap(dict["lightMapMoods"]) { return false }
    if !checkSingle(dict["lightMapElectric"]) { return false }
    for ns in ["xr", "threeLive"] {
      let sub = XRJSON.object(dict[ns])
      if !checkMoodMap(sub?["lightMapMoods"]) { return false }
      if !checkSingle(sub?["lightMapElectric"]) { return false }
    }
    return true
  }

  private static func validateMaterialTextureIndices(
    _ value: Any,
    nTex: Int,
    depth: Int,
    forceTexInfo: Bool = false
  ) -> Bool {
    if depth > maxGraphDepth { return false }
    if let dict = XRJSON.object(value) {
      if dict["index"] != nil
        && (forceTexInfo || dict.keys.allSatisfy({ texInfoAllowedKeys.contains($0) }))
      {
        guard let idx = intValue(dict["index"]), idx < nTex else { return false }
      }
      for (k, v) in dict {
        if k == "extras" {
          if !validateExtrasLightmapMoods(v, nTex: nTex) { return false }
        } else if !validateMaterialTextureIndices(
          v,
          nTex: nTex,
          depth: depth + 1,
          forceTexInfo: explicitTexInfoKeys.contains(k)
        ) {
          return false
        }
      }
      return true
    }
    if let arr = XRJSON.array(value) {
      for item in arr {
        if !validateMaterialTextureIndices(item, nTex: nTex, depth: depth + 1) { return false }
      }
      return true
    }
    return true
  }

  private static func validateAssetGltfSafety(_ gltf: [String: Any], binLen: Int) -> String? {
    guard let nodes = optionalObjectArray(gltf, "nodes"), !nodes.isEmpty else {
      return "Asset GLB contains no valid nodes."
    }
    let nNode = nodes.count
    if nNode > maxGraphVisits {
      return "Asset GLB exceeds max node count (\(maxGraphVisits))."
    }
    guard let buffers = optionalObjectArray(gltf, "buffers"),
      let bufferViews = optionalObjectArray(gltf, "bufferViews"),
      let accessors = optionalObjectArray(gltf, "accessors"),
      let samplers = optionalObjectArray(gltf, "samplers"),
      let images = optionalObjectArray(gltf, "images"),
      let textures = optionalObjectArray(gltf, "textures"),
      let materials = optionalObjectArray(gltf, "materials"),
      let meshes = optionalObjectArray(gltf, "meshes"),
      let cameras = optionalObjectArray(gltf, "cameras"),
      let skins = optionalObjectArray(gltf, "skins"),
      let scenes = optionalObjectArray(gltf, "scenes")
    else {
      return "Asset GLB contains malformed root table."
    }
    let nBv = bufferViews.count
    let nAcc = accessors.count
    let nSamp = samplers.count
    let nImg = images.count
    let nTex = textures.count
    let nMat = materials.count
    let nMesh = meshes.count
    let nCam = cameras.count
    let nSkin = skins.count
    if nMesh > maxAssetMeshes { return "Asset exceeds max meshes (\(maxAssetMeshes))." }
    if nImg > maxAssetImages { return "Asset exceeds max images (\(maxAssetImages))." }

    let rootExts = XRJSON.object(gltf["extensions"])
    let nLight: Int
    if let lp = XRJSON.object(rootExts?["KHR_lights_punctual"]),
      let lights = XRJSON.array(lp["lights"])
    {
      nLight = lights.count
    } else {
      nLight = 0
    }
    let nVar: Int
    if let mv = XRJSON.object(rootExts?["KHR_materials_variants"]),
      let vars = XRJSON.array(mv["variants"])
    {
      nVar = vars.count
    } else {
      nVar = 0
    }

    // Reject required extensions whose root-level tables are not merged by the splicer.
    if let reqs = XRJSON.array(gltf["extensionsRequired"]), let rootExts = rootExts {
      for req in reqs {
        if let name = XRJSON.string(req), rootExts[name] != nil,
          !mergedRootExtensions.contains(name)
        {
          return "Unsupported required root extension \"\(name)\" in asset GLB."
        }
      }
    }

    // Buffers (disallow external URIs; buffers[0] is bounded by BIN; buffers[1..] allow meshopt fallback with cumulative cap).
    var fallbackBufs: [Int: Int64] = [:]
    var totalFallbackBytes: Int64 = 0
    let binLen64 = Int64(binLen)
    for (i, b) in buffers.enumerated() {
      if b["uri"] != nil {
        return "Rejected external or unsupported buffer[\(i)].uri in asset GLB."
      }
      if i > 0 {
        if isMeshoptFallbackBuffer(b) {
          let bl = b["byteLength"] == nil ? Int64(0) : (int64Value(b["byteLength"]) ?? -1)
          totalFallbackBytes = satAdd64(totalFallbackBytes, Swift.max(0, bl))
          if bl < 0 || totalFallbackBytes > maxMeshoptFallbackBytes {
            return "Invalid meshopt fallback buffer[\(i)].byteLength."
          }
          fallbackBufs[i] = bl
        } else if (int64Value(b["byteLength"]) ?? (b["byteLength"] == nil ? 0 : 1)) > 0 {
          return "Unsupported multi-buffer GLB (buffer[\(i)])."
        }
      }
    }

    // Images
    for (i, img) in images.enumerated() {
      if let rawUri = img["uri"] {
        guard let uri = XRJSON.string(rawUri), hasSafeImageDataUri(uri) else {
          return "Rejected external or unsupported image[\(i)].uri in asset GLB."
        }
      }
      if !checkOptIdx(img["bufferView"], limit: nBv) {
        return "Out-of-range image[\(i)].bufferView."
      }
    }

    // BufferViews
    for (i, bv) in bufferViews.enumerated() {
      let off: Int64
      if let rawOff = bv["byteOffset"] {
        guard let v = int64Value(rawOff) else {
          return "Invalid byteOffset in bufferView[\(i)]."
        }
        off = v
      } else {
        off = 0
      }
      guard let len = int64Value(bv["byteLength"]) else {
        return "Invalid byteLength in bufferView[\(i)]."
      }
      let exts = XRJSON.object(bv["extensions"])
      let extM = XRJSON.object(exts?["EXT_meshopt_compression"])
      let khrM = XRJSON.object(exts?["KHR_meshopt_compression"])
      if extM != nil || khrM != nil {
        let bufIdx: Int
        if let rawBuf = bv["buffer"] {
          guard let bi = intValue(rawBuf) else {
            return "Unsupported buffer index in meshopt bufferView[\(i)]."
          }
          bufIdx = bi
        } else {
          bufIdx = 0
        }
        let targetLen: Int64
        if let fbLen = fallbackBufs[bufIdx] {
          targetLen = fbLen
        } else if bufIdx == 0 {
          targetLen = binLen64
        } else {
          return "Unsupported buffer index \(bufIdx) in meshopt bufferView[\(i)]."
        }
        if len > maxMeshoptFallbackBytes || satAdd64(off, len) > targetLen {
          return "Meshopt bufferView[\(i)] exceeds target buffer bounds."
        }
        for mo in [extM, khrM].compactMap({ $0 }) {
          if mo["buffer"] != nil && intValue(mo["buffer"]) != 0 {
            return "Unsupported meshopt buffer index in bufferView[\(i)]."
          }
          let moOff: Int64
          if let rawMo = mo["byteOffset"] {
            guard let v = int64Value(rawMo) else {
              return "Meshopt bufferView[\(i)] invalid byteOffset."
            }
            moOff = v
          } else {
            moOff = 0
          }
          guard let moLen = int64Value(mo["byteLength"]), satAdd64(moOff, moLen) <= binLen64 else {
            return "Meshopt bufferView[\(i)] out of BIN bounds."
          }
        }
        continue
      }
      if bv["buffer"] != nil && intValue(bv["buffer"]) != 0 {
        return "Unsupported buffer index in bufferView[\(i)]."
      }
      if satAdd64(off, len) > binLen64 {
        return "bufferView[\(i)] exceeds BIN size."
      }
    }

    // Accessors
    for (i, acc) in accessors.enumerated() {
      let sp = XRJSON.object(acc["sparse"])
      let spIdx = XRJSON.object(sp?["indices"])
      let spVal = XRJSON.object(sp?["values"])
      if !checkOptIdx(acc["bufferView"], limit: nBv)
        || !checkOptIdx(spIdx?["bufferView"], limit: nBv)
        || !checkOptIdx(spVal?["bufferView"], limit: nBv)
      {
        return "Out-of-range bufferView in accessor[\(i)]."
      }
    }

    // Textures
    for (i, tex) in textures.enumerated() {
      let exts = XRJSON.object(tex["extensions"])
      if !checkOptIdx(tex["sampler"], limit: nSamp)
        || !checkOptIdx(tex["source"], limit: nImg)
        || !checkOptIdx(XRJSON.object(exts?["EXT_texture_webp"])?["source"], limit: nImg)
        || !checkOptIdx(XRJSON.object(exts?["KHR_texture_basisu"])?["source"], limit: nImg)
        || !checkOptIdx(XRJSON.object(exts?["EXT_texture_avif"])?["source"], limit: nImg)
      {
        return "Out-of-range reference in texture[\(i)]."
      }
    }

    // Materials
    for (i, mat) in materials.enumerated() {
      if !validateMaterialTextureIndices(mat, nTex: nTex, depth: 0) {
        return "Out-of-range texture index in material[\(i)]."
      }
    }

    // Meshes
    for (i, mesh) in meshes.enumerated() {
      guard mesh["primitives"] != nil, let prims = optionalObjectArray(mesh, "primitives") else {
        return "Invalid mesh[\(i)]."
      }
      for p in prims {
        if !checkOptIdx(p["indices"], limit: nAcc) || !checkOptIdx(p["material"], limit: nMat) {
          return "Out-of-range indices/material in mesh[\(i)]."
        }
        if let rawAttrs = p["attributes"] {
          guard let attrs = XRJSON.object(rawAttrs) else {
            return "Invalid attributes in mesh[\(i)]."
          }
          for (_, v) in attrs {
            if !checkOptIdx(v, limit: nAcc) { return "Out-of-range attribute in mesh[\(i)]." }
          }
        }
        if let rawTargets = p["targets"] {
          guard let targets = XRJSON.array(rawTargets) else {
            return "Invalid targets in mesh[\(i)]."
          }
          for tRaw in targets {
            guard let tgt = XRJSON.object(tRaw) else {
              return "Invalid morph target in mesh[\(i)]."
            }
            for (_, v) in tgt {
              if !checkOptIdx(v, limit: nAcc) { return "Out-of-range target in mesh[\(i)]." }
            }
          }
        }
        let pExts = XRJSON.object(p["extensions"])
        if !checkOptIdx(
          XRJSON.object(pExts?["KHR_draco_mesh_compression"])?["bufferView"], limit: nBv)
        {
          return "Out-of-range Draco bufferView in mesh[\(i)]."
        }
        if let mv = XRJSON.object(pExts?["KHR_materials_variants"]),
          let mappings = XRJSON.array(mv["mappings"])
        {
          for mpRaw in mappings {
            guard let mp = XRJSON.object(mpRaw) else { continue }
            if !checkOptIdx(mp["material"], limit: nMat) {
              return "Out-of-range variant material in mesh[\(i)]."
            }
            if let vars = XRJSON.array(mp["variants"]) {
              for v in vars {
                guard let vi = intValue(v), vi < nVar else {
                  return "Out-of-range variant index in mesh[\(i)]."
                }
              }
            }
          }
        }
      }
    }

    // Skins
    for (i, sk) in skins.enumerated() {
      if !checkOptIdx(sk["inverseBindMatrices"], limit: nAcc)
        || !checkOptIdx(sk["skeleton"], limit: nNode)
      {
        return "Out-of-range reference in skin[\(i)]."
      }
      if let joints = XRJSON.array(sk["joints"]) {
        for j in joints {
          guard let ji = intValue(j), ji < nNode else {
            return "Out-of-range joint in skin[\(i)]."
          }
        }
      }
    }

    // Nodes + single-parent check
    var parentCount = [UInt8](repeating: 0, count: nNode)
    var childrenByNode = [[Int]](repeating: [], count: nNode)
    for (i, n) in nodes.enumerated() {
      let nExts = XRJSON.object(n["extensions"])
      if !checkOptIdx(n["mesh"], limit: nMesh)
        || !checkOptIdx(n["camera"], limit: nCam)
        || !checkOptIdx(n["skin"], limit: nSkin)
        || !checkOptIdx(XRJSON.object(nExts?["KHR_lights_punctual"])?["light"], limit: nLight)
      {
        return "Out-of-range reference in node[\(i)]."
      }
      if let inst = XRJSON.object(nExts?["EXT_mesh_gpu_instancing"]),
        let attrs = XRJSON.object(inst["attributes"])
      {
        for (_, v) in attrs {
          if !checkOptIdx(v, limit: nAcc) {
            return "Out-of-range instancing accessor in node[\(i)]."
          }
        }
      }
      if let lod = XRJSON.object(nExts?["MSFT_lod"]),
        let ids = XRJSON.array(lod["ids"])
      {
        for li in ids {
          guard let idx = intValue(li), idx < nNode else {
            return "Out-of-range MSFT_lod id in node[\(i)]."
          }
        }
      }
      if let rawCh = n["children"] {
        guard let ch = XRJSON.array(rawCh) else { return "Invalid children in node[\(i)]." }
        var parsedCh: [Int] = []
        parsedCh.reserveCapacity(ch.count)
        for c in ch {
          guard let ci = intValue(c), ci < nNode else {
            return "Out-of-range child in node[\(i)]."
          }
          if parentCount[ci] > 0 {
            return "Node[\(ci)] has multiple parents (invalid glTF hierarchy)."
          }
          parentCount[ci] = 1
          parsedCh.append(ci)
        }
        childrenByNode[i] = parsedCh
      }
    }

    // Iterative 3-color DFS: traverse roots (parentCount == 0) first so reverse-indexed chains
    // cannot mask depth, then traverse remaining unvisited nodes to catch disconnected cycles.
    var color = [UInt8](repeating: 0, count: nNode) // 0=unvisited, 1=visiting, 2=done
    for pass in 0..<2 {
      for start in 0..<nNode {
        if color[start] != 0 { continue }
        if pass == 0 && parentCount[start] != 0 { continue }
        var stack: [(node: Int, nextChild: Int)] = [(start, 0)]
        color[start] = 1
        while !stack.isEmpty {
          if stack.count > maxGraphDepth {
            return "Asset node hierarchy exceeds max depth."
          }
          let topIdx = stack.count - 1
          let curNode = stack[topIdx].node
          let ci = stack[topIdx].nextChild
          let ch = childrenByNode[curNode]
          if ci >= ch.count {
            color[curNode] = 2
            stack.removeLast()
            continue
          }
          stack[topIdx].nextChild = ci + 1
          let next = ch[ci]
          if color[next] == 1 {
            return "Cyclic node hierarchy detected at node[\(next)]."
          }
          if color[next] == 0 {
            color[next] = 1
            stack.append((next, 0))
          }
        }
      }
    }

    // Scenes
    for (i, sc) in scenes.enumerated() {
      if let sn = XRJSON.array(sc["nodes"]) {
        for r in sn {
          guard let ri = intValue(r), ri < nNode else {
            return "Out-of-range root node in scene[\(i)]."
          }
        }
      }
    }

    return nil
  }

  private static func countTriangles(_ json: [String: Any]) -> Int {
    let meshes = XRJSON.array(json["meshes"]) ?? []
    let accessors = XRJSON.array(json["accessors"]) ?? []
    var meshTris = [Int64](repeating: 0, count: meshes.count)
    var defSum: Int64 = 0

    for (mi, mRaw) in meshes.enumerated() {
      guard let mesh = XRJSON.object(mRaw), let prims = XRJSON.array(mesh["primitives"]) else {
        continue
      }
      var mt: Int64 = 0
      for pRaw in prims {
        guard let prim = XRJSON.object(pRaw) else { continue }
        let mode = intValue(prim["mode"]) ?? 4
        var count: Int64 = 0
        if let idx = intValue(prim["indices"]), idx < accessors.count,
          let c = saturatingCount64(XRJSON.object(accessors[idx])?["count"])
        {
          count = c
        } else if let attrs = XRJSON.object(prim["attributes"]),
          let pos = intValue(attrs["POSITION"]), pos < accessors.count,
          let c = saturatingCount64(XRJSON.object(accessors[pos])?["count"])
        {
          count = c
        }
        if count <= 0 { continue }
        let add: Int64
        if mode == 4 {
          add = count / 3
        } else if mode == 5 || mode == 6 {
          add = Swift.max(0, count - 2)
        } else if mode >= 0 && mode <= 3 {
          add = satAdd64(count, 2) / 3
        } else {
          add = 0
        }
        mt = satAdd64(mt, add)
      }
      meshTris[mi] = mt
      defSum = satAdd64(defSum, mt)
    }

    var nodeSum: Int64 = 0
    for nRaw in XRJSON.array(json["nodes"]) ?? [] {
      guard let n = XRJSON.object(nRaw), let mi = intValue(n["mesh"]), mi < meshTris.count else {
        continue
      }
      var instances: Int64 = 1
      if let exts = XRJSON.object(n["extensions"]),
        let inst = XRJSON.object(exts["EXT_mesh_gpu_instancing"]),
        let attrs = XRJSON.object(inst["attributes"])
      {
        // Inspect ALL attributes to take the maximum instance count (saturating on > 2^53).
        for (_, v) in attrs {
          if let ai = intValue(v), ai < accessors.count,
            let c = saturatingCount64(XRJSON.object(accessors[ai])?["count"])
          {
            instances = Swift.max(instances, c)
          }
        }
      }
      nodeSum = satAdd64(nodeSum, satMul64(meshTris[mi], instances))
    }
    return Int(Swift.min(Int64(Int.max), Swift.max(defSum, nodeSum)))
  }

  // MARK: - Shifting, Merging, Variant Baking & Material Overrides

  private static func shiftIntField(_ dict: inout [String: Any], _ key: String, by offset: Int) {
    guard offset != 0, let v = intValue(dict[key]) else { return }
    dict[key] = v + offset
  }

  private static func shiftExtrasLightmapMoods(_ extras: Any, texBase: Int) -> Any {
    guard var dict = XRJSON.object(extras) else { return extras }
    func shiftMoodMap(_ raw: Any) -> Any {
      guard var moods = XRJSON.object(raw) else { return raw }
      for (k, v) in moods where !forbiddenKeys.contains(k) {
        if var entry = XRJSON.object(v) {
          shiftIntField(&entry, "index", by: texBase)
          moods[k] = entry
        }
      }
      return moods
    }
    if let lm = dict["lightMapMoods"] {
      dict["lightMapMoods"] = shiftMoodMap(lm)
    }
    if var le = XRJSON.object(dict["lightMapElectric"]) {
      shiftIntField(&le, "index", by: texBase)
      dict["lightMapElectric"] = le
    }
    for ns in ["xr", "threeLive"] {
      if var sub = XRJSON.object(dict[ns]) {
        var changed = false
        if let lm = sub["lightMapMoods"] {
          sub["lightMapMoods"] = shiftMoodMap(lm)
          changed = true
        }
        if var le = XRJSON.object(sub["lightMapElectric"]) {
          shiftIntField(&le, "index", by: texBase)
          sub["lightMapElectric"] = le
          changed = true
        }
        if changed { dict[ns] = sub }
      }
    }
    return dict
  }

  private static func shiftMaterialTextures(
    _ value: Any,
    texBase: Int,
    depth: Int = 0,
    forceTexInfo: Bool = false
  ) -> Any {
    if texBase == 0 || depth > maxGraphDepth { return value }
    if var dict = XRJSON.object(value) {
      let isTexInfo =
        intValue(dict["index"]) != nil
        && (forceTexInfo || dict.keys.allSatisfy { texInfoAllowedKeys.contains($0) })
      if isTexInfo {
        shiftIntField(&dict, "index", by: texBase)
      }
      for (k, v) in dict {
        if k == "extras" {
          dict[k] = shiftExtrasLightmapMoods(v, texBase: texBase)
        } else {
          dict[k] = shiftMaterialTextures(
            v,
            texBase: texBase,
            depth: depth + 1,
            forceTexInfo: explicitTexInfoKeys.contains(k)
          )
        }
      }
      return dict
    }
    if let arr = XRJSON.array(value) {
      return arr.map { shiftMaterialTextures($0, texBase: texBase, depth: depth + 1) }
    }
    return value
  }

  private struct PrimVariantMapping {
    let variants: [Int]
    let material: Int
  }

  private final class CachedSubtree {
    let templateNodes: [[String: Any]]
    let templateSkins: [[String: Any]]
    let rootLocalIndices: [Int]
    let bounds: Aabb?
    let bytes: Int
    let triangles: Int
    let variantIndexByName: [String: Int]
    let primVariantMaps: [Int: [[PrimVariantMapping]?]]
    var instanceMeshCache: [String: [Int: Int]] = [:]

    init(
      templateNodes: [[String: Any]],
      templateSkins: [[String: Any]],
      rootLocalIndices: [Int],
      bounds: Aabb?,
      bytes: Int,
      triangles: Int,
      variantIndexByName: [String: Int],
      primVariantMaps: [Int: [[PrimVariantMapping]?]]
    ) {
      self.templateNodes = templateNodes
      self.templateSkins = templateSkins
      self.rootLocalIndices = rootLocalIndices
      self.bounds = bounds
      self.bytes = bytes
      self.triangles = triangles
      self.variantIndexByName = variantIndexByName
      self.primVariantMaps = primVariantMaps
    }
  }

  private enum CacheEntry {
    case ok(CachedSubtree)
    case fail(String, String)
  }

  private static func validateBaseTableShapes(_ baseGltf: [String: Any]) -> Bool {
    let arrayKeys = [
      "buffers", "bufferViews", "accessors", "samplers", "images", "textures",
      "materials", "meshes", "cameras", "skins", "nodes", "extensionsUsed", "extensionsRequired",
    ]
    for k in arrayKeys {
      if let v = baseGltf[k], XRJSON.array(v) == nil { return false }
    }
    if let v = baseGltf["extensions"] {
      guard let exts = XRJSON.object(v) else { return false }
      if let mvRaw = exts["KHR_materials_variants"] {
        guard let mv = XRJSON.object(mvRaw) else { return false }
        if let vars = mv["variants"], XRJSON.array(vars) == nil { return false }
      }
      if let lpRaw = exts["KHR_lights_punctual"] {
        guard let lp = XRJSON.object(lpRaw) else { return false }
        if let lights = lp["lights"], XRJSON.array(lights) == nil { return false }
      }
    }
    if let v = baseGltf["asset"] {
      guard let asset = XRJSON.object(v) else { return false }
      if let ex = asset["extras"], XRJSON.object(ex) == nil { return false }
    }
    return true
  }

  private static func mergeAssetResources(
    baseGltf: inout [String: Any],
    baseBin: inout Data,
    assetGltf: [String: Any],
    assetBin: Data,
    bytes: Int,
    triangles: Int
  ) -> CachedSubtree? {
    guard validateBaseTableShapes(baseGltf) else { return nil }

    let rawNodes = optionalObjectArray(assetGltf, "nodes") ?? []
    let sceneIdx = intValue(assetGltf["scene"]) ?? 0
    let scenes = optionalObjectArray(assetGltf, "scenes") ?? []
    var rootLocals: [Int] = []
    var seenRoots: Set<Int> = []
    if sceneIdx < scenes.count, let rArr = XRJSON.array(scenes[sceneIdx]["nodes"]) {
      for r in rArr {
        if let ri = intValue(r), ri < rawNodes.count, seenRoots.insert(ri).inserted {
          rootLocals.append(ri)
        }
      }
    }
    if rootLocals.isEmpty && !rawNodes.isEmpty {
      rootLocals = [0]
    }

    // Compute asset bounds in asset-root space BEFORE shifting bufferViews/accessors/meshes.
    let bounds = computeSubtreeBounds(
      gltf: assetGltf, bin: assetBin, startIndices: rootLocals, includeStartTransform: true)

    let assetBuffers = optionalObjectArray(assetGltf, "buffers") ?? []

    // Append meshopt fallback buffers (buffers[1..]) preserving indices.
    var bufRemap: [Int: Int] = [:]
    if assetBuffers.count > 1 {
      var baseBufs = XRJSON.array(baseGltf["buffers"]) ?? []
      if baseBufs.isEmpty { baseBufs.append(["byteLength": 0] as [String: Any]) }
      var changed = false
      for bi in 1..<assetBuffers.count where isMeshoptFallbackBuffer(assetBuffers[bi]) {
        bufRemap[bi] = baseBufs.count
        baseBufs.append(assetBuffers[bi])
        changed = true
      }
      if changed { baseGltf["buffers"] = baseBufs }
    }

    // Append BIN aligned to 4 bytes.
    let pad = (4 - (baseBin.count % 4)) % 4
    if pad > 0 { baseBin.append(contentsOf: repeatElement(UInt8(0), count: pad)) }
    let binOffset = baseBin.count
    if !assetBin.isEmpty { baseBin.append(assetBin) }

    // bufferViews
    var baseBvs = XRJSON.array(baseGltf["bufferViews"]) ?? []
    let bvBase = baseBvs.count
    let assetBvs = optionalObjectArray(assetGltf, "bufferViews") ?? []
    if !assetBvs.isEmpty {
      for bv in assetBvs {
        var m = bv
        let exts = XRJSON.object(m["extensions"])
        let hasExtM = XRJSON.object(exts?["EXT_meshopt_compression"]) != nil
        let hasKhrM = XRJSON.object(exts?["KHR_meshopt_compression"]) != nil
        if hasExtM || hasKhrM {
          if let origBuf = intValue(m["buffer"]), let remapped = bufRemap[origBuf] {
            m["buffer"] = remapped
          } else {
            m["buffer"] = 0
            m["byteOffset"] = (intValue(m["byteOffset"]) ?? 0) + binOffset
          }
          if var e = exts {
            for extName in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
              if var mo = XRJSON.object(e[extName]) {
                mo["buffer"] = 0
                mo["byteOffset"] = (intValue(mo["byteOffset"]) ?? 0) + binOffset
                e[extName] = mo
              }
            }
            m["extensions"] = e
          }
        } else {
          m["buffer"] = 0
          m["byteOffset"] = (intValue(m["byteOffset"]) ?? 0) + binOffset
        }
        baseBvs.append(m)
      }
      baseGltf["bufferViews"] = baseBvs
    }

    // accessors
    var baseAccs = XRJSON.array(baseGltf["accessors"]) ?? []
    let accBase = baseAccs.count
    let assetAccs = optionalObjectArray(assetGltf, "accessors") ?? []
    if !assetAccs.isEmpty {
      for acc in assetAccs {
        var m = acc
        shiftIntField(&m, "bufferView", by: bvBase)
        if var sp = XRJSON.object(m["sparse"]) {
          if var si = XRJSON.object(sp["indices"]) {
            shiftIntField(&si, "bufferView", by: bvBase)
            sp["indices"] = si
          }
          if var sv = XRJSON.object(sp["values"]) {
            shiftIntField(&sv, "bufferView", by: bvBase)
            sp["values"] = sv
          }
          m["sparse"] = sp
        }
        baseAccs.append(m)
      }
      baseGltf["accessors"] = baseAccs
    }

    // samplers
    var baseSamps = XRJSON.array(baseGltf["samplers"]) ?? []
    let sampBase = baseSamps.count
    let assetSamps = optionalObjectArray(assetGltf, "samplers") ?? []
    if !assetSamps.isEmpty {
      baseSamps.append(contentsOf: assetSamps as [Any])
      baseGltf["samplers"] = baseSamps
    }

    // images
    var baseImgs = XRJSON.array(baseGltf["images"]) ?? []
    let imgBase = baseImgs.count
    let assetImgs = optionalObjectArray(assetGltf, "images") ?? []
    if !assetImgs.isEmpty {
      for img in assetImgs {
        var m = img
        shiftIntField(&m, "bufferView", by: bvBase)
        baseImgs.append(m)
      }
      baseGltf["images"] = baseImgs
    }

    // textures
    var baseTexs = XRJSON.array(baseGltf["textures"]) ?? []
    let texBase = baseTexs.count
    let assetTexs = optionalObjectArray(assetGltf, "textures") ?? []
    if !assetTexs.isEmpty {
      for tex in assetTexs {
        var m = tex
        shiftIntField(&m, "sampler", by: sampBase)
        shiftIntField(&m, "source", by: imgBase)
        if var exts = XRJSON.object(m["extensions"]) {
          for extName in ["EXT_texture_webp", "KHR_texture_basisu", "EXT_texture_avif"] {
            if var te = XRJSON.object(exts[extName]) {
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

    // materials
    var baseMats = XRJSON.array(baseGltf["materials"]) ?? []
    let matBase = baseMats.count
    let assetMats = optionalObjectArray(assetGltf, "materials") ?? []
    if !assetMats.isEmpty {
      for mat in assetMats {
        baseMats.append(shiftMaterialTextures(mat, texBase: texBase))
      }
      baseGltf["materials"] = baseMats
    }

    // KHR_materials_variants root table merged lazily by trimmed (<= 128-char) name.
    var variantIndexByName: [String: Int] = [:]
    var variantLocalToBase: [Int: Int] = [:]
    let assetRootExts = XRJSON.object(assetGltf["extensions"])
    if let mv = XRJSON.object(assetRootExts?["KHR_materials_variants"]),
      let srcVariants = XRJSON.array(mv["variants"]),
      !srcVariants.isEmpty
    {
      var parsedSrc: [(localIdx: Int, name: String)] = []
      for (i, vRaw) in srcVariants.enumerated() {
        if let nm = trimmedShortString(XRJSON.object(vRaw)?["name"], max: 128) {
          parsedSrc.append((i, nm))
        }
      }
      if !parsedSrc.isEmpty {
        var baseExts = XRJSON.object(baseGltf["extensions"]) ?? [:]
        var baseMv = XRJSON.object(baseExts["KHR_materials_variants"]) ?? [:]
        var baseVariants = XRJSON.array(baseMv["variants"]) ?? []
        var baseNameToIdx: [String: Int] = [:]
        for (i, vRaw) in baseVariants.enumerated() {
          if let nm = trimmedShortString(XRJSON.object(vRaw)?["name"], max: 128),
            baseNameToIdx[nm] == nil
          {
            baseNameToIdx[nm] = i
          }
        }
        for (i, nm) in parsedSrc {
          if variantIndexByName[nm] == nil { variantIndexByName[nm] = i }
          let bi: Int
          if let existing = baseNameToIdx[nm] {
            bi = existing
          } else {
            bi = baseVariants.count
            baseVariants.append(["name": nm] as [String: Any])
            baseNameToIdx[nm] = bi
          }
          variantLocalToBase[i] = bi
        }
        baseMv["variants"] = baseVariants
        baseExts["KHR_materials_variants"] = baseMv
        baseGltf["extensions"] = baseExts
      }
    }

    // meshes
    var baseMeshes = XRJSON.array(baseGltf["meshes"]) ?? []
    let meshBase = baseMeshes.count
    var primVariantMaps: [Int: [[PrimVariantMapping]?]] = [:]
    let assetMeshes = optionalObjectArray(assetGltf, "meshes") ?? []
    if !assetMeshes.isEmpty {
      for (mi, mesh) in assetMeshes.enumerated() {
        var m = mesh
        let baseMeshIdx = meshBase + mi
        var pMaps: [[PrimVariantMapping]?] = []
        var anyVariantMap = false
        if let prims = optionalObjectArray(m, "primitives") {
          var newPrims: [[String: Any]] = []
          newPrims.reserveCapacity(prims.count)
          for prim in prims {
            var p = prim
            shiftIntField(&p, "indices", by: accBase)
            shiftIntField(&p, "material", by: matBase)
            if var attrs = XRJSON.object(p["attributes"]) {
              for (k, v) in attrs {
                if let i = intValue(v) { attrs[k] = i + accBase }
              }
              p["attributes"] = attrs
            }
            if p["targets"] != nil, let targets = optionalObjectArray(p, "targets"), !targets.isEmpty
            {
              p["targets"] = targets.map { t -> [String: Any] in
                var mt = t
                for (k, v) in mt {
                  if let i = intValue(v) { mt[k] = i + accBase }
                }
                return mt
              }
            }
            var primLocalMappings: [PrimVariantMapping]? = nil
            if var pExts = XRJSON.object(p["extensions"]) {
              if var draco = XRJSON.object(pExts["KHR_draco_mesh_compression"]) {
                shiftIntField(&draco, "bufferView", by: bvBase)
                pExts["KHR_draco_mesh_compression"] = draco
              }
              if var mv = XRJSON.object(pExts["KHR_materials_variants"]),
                let mappings = XRJSON.array(mv["mappings"])
              {
                var localMappings: [PrimVariantMapping] = []
                var remappedMappings: [[String: Any]] = []
                for mpRaw in mappings {
                  guard var mp = XRJSON.object(mpRaw) else { continue }
                  shiftIntField(&mp, "material", by: matBase)
                  guard let shiftedMat = intValue(mp["material"]),
                    let rawVars = XRJSON.array(mp["variants"])
                  else { continue }
                  var origVars: [Int] = []
                  var remappedVars: [Int] = []
                  var seenBaseVar: Set<Int> = []
                  for v in rawVars {
                    if let vi = intValue(v), let bi = variantLocalToBase[vi] {
                      origVars.append(vi)
                      if seenBaseVar.insert(bi).inserted {
                        remappedVars.append(bi)
                      }
                    }
                  }
                  if !origVars.isEmpty {
                    localMappings.append(PrimVariantMapping(variants: origVars, material: shiftedMat))
                    mp["variants"] = remappedVars
                    remappedMappings.append(mp)
                  }
                }
                if !remappedMappings.isEmpty {
                  mv["mappings"] = remappedMappings
                  pExts["KHR_materials_variants"] = mv
                } else {
                  pExts.removeValue(forKey: "KHR_materials_variants")
                }
                if !localMappings.isEmpty {
                  anyVariantMap = true
                  primLocalMappings = localMappings
                }
              }
              if pExts.isEmpty {
                p.removeValue(forKey: "extensions")
              } else {
                p["extensions"] = pExts
              }
            }
            pMaps.append(primLocalMappings)
            newPrims.append(p)
          }
          m["primitives"] = newPrims
        }
        if anyVariantMap { primVariantMaps[baseMeshIdx] = pMaps }
        baseMeshes.append(m)
      }
      baseGltf["meshes"] = baseMeshes
    }

    // cameras
    var baseCams = XRJSON.array(baseGltf["cameras"]) ?? []
    let camBase = baseCams.count
    let assetCams = optionalObjectArray(assetGltf, "cameras") ?? []
    if !assetCams.isEmpty {
      baseCams.append(contentsOf: assetCams as [Any])
      baseGltf["cameras"] = baseCams
    }

    // KHR_lights_punctual
    var lightBase = 0
    if let lp = XRJSON.object(assetRootExts?["KHR_lights_punctual"]),
      let assetLights = XRJSON.array(lp["lights"]),
      !assetLights.isEmpty
    {
      var baseExts = XRJSON.object(baseGltf["extensions"]) ?? [:]
      var baseLp = XRJSON.object(baseExts["KHR_lights_punctual"]) ?? [:]
      var baseLights = XRJSON.array(baseLp["lights"]) ?? []
      lightBase = baseLights.count
      baseLights.append(contentsOf: assetLights)
      baseLp["lights"] = baseLights
      baseExts["KHR_lights_punctual"] = baseLp
      baseGltf["extensions"] = baseExts
    }

    // extensionsUsed / extensionsRequired (strings only, deduplicated)
    for extKey in ["extensionsUsed", "extensionsRequired"] {
      if let assetExts = XRJSON.array(assetGltf[extKey]), !assetExts.isEmpty {
        var dst = XRJSON.array(baseGltf[extKey]) ?? []
        var existing = Set(dst.compactMap { XRJSON.string($0) })
        for raw in assetExts {
          if let name = XRJSON.string(raw), existing.insert(name).inserted {
            dst.append(name)
          }
        }
        baseGltf[extKey] = dst
      }
    }
    for lmExt in ["MOZ_lightmap", "EXT_lightmap"] {
      if assetMats.contains(where: { XRJSON.object(XRJSON.object($0["extensions"])?[lmExt]) != nil })
      {
        var dst = XRJSON.array(baseGltf["extensionsUsed"]) ?? []
        if !dst.contains(where: { XRJSON.string($0) == lmExt }) {
          dst.append(lmExt)
          baseGltf["extensionsUsed"] = dst
        }
      }
    }

    // asset.extras (shallow, non-clobbering, skip forbidden keys)
    if let srcExtras = XRJSON.object(XRJSON.object(assetGltf["asset"])?["extras"]) {
      var baseAsset = XRJSON.object(baseGltf["asset"]) ?? ["version": "2.0"]
      var dstExtras = XRJSON.object(baseAsset["extras"]) ?? [:]
      for (k, v) in srcExtras where !forbiddenKeys.contains(k) && dstExtras[k] == nil {
        dstExtras[k] = v
      }
      baseAsset["extras"] = dstExtras
      baseGltf["asset"] = baseAsset
    }

    // skins (inverseBindMatrices shifted; skeleton/joints remain asset-local)
    let templateSkins = (optionalObjectArray(assetGltf, "skins") ?? []).map { sk -> [String: Any] in
      var s = sk
      shiftIntField(&s, "inverseBindMatrices", by: accBase)
      return s
    }

    // templateNodes (mesh/camera/light/instancing shifted; children/skin/MSFT_lod remain local)
    let templateNodes = rawNodes.map { node -> [String: Any] in
      var n = node
      shiftIntField(&n, "mesh", by: meshBase)
      shiftIntField(&n, "camera", by: camBase)
      if var exts = XRJSON.object(n["extensions"]) {
        if var inst = XRJSON.object(exts["EXT_mesh_gpu_instancing"]),
          var attrs = XRJSON.object(inst["attributes"])
        {
          for (k, v) in attrs {
            if let i = intValue(v) { attrs[k] = i + accBase }
          }
          inst["attributes"] = attrs
          exts["EXT_mesh_gpu_instancing"] = inst
        }
        if var lp = XRJSON.object(exts["KHR_lights_punctual"]) {
          shiftIntField(&lp, "light", by: lightBase)
          exts["KHR_lights_punctual"] = lp
        }
        n["extensions"] = exts
      }
      return n
    }

    return CachedSubtree(
      templateNodes: templateNodes,
      templateSkins: templateSkins,
      rootLocalIndices: rootLocals,
      bounds: bounds,
      bytes: bytes,
      triangles: triangles,
      variantIndexByName: variantIndexByName,
      primVariantMaps: primVariantMaps
    )
  }

  private static func doubleKey(_ v: Double?) -> String {
    guard let v = v, v.isFinite else { return "-" }
    let norm = v == 0.0 ? 0.0 : v
    return String(norm.bitPattern, radix: 16)
  }

  private static func overrideKey(_ ov: AssetMaterialOverride) -> String {
    let bc = ov.baseColor.map { $0.prefix(3).map { doubleKey($0) }.joined(separator: ",") } ?? "-"
    let em = ov.emissive.map { $0.prefix(3).map { doubleKey($0) }.joined(separator: ",") } ?? "-"
    return
      "\(bc)|\(doubleKey(ov.alpha))|\(ov.explicitOpacity ? 1 : 0)|\(doubleKey(ov.roughness))|\(doubleKey(ov.metalness))|\(em)"
  }

  private static func canonicalOverridesKey(
    variantIdx: Int?,
    overrides: [String: AssetMaterialOverride]
  ) -> String {
    let vPart = variantIdx.map { String($0) } ?? "none"
    if overrides.isEmpty { return "v:\(vPart)" }
    let parts = overrides.keys.sorted().compactMap { k -> String? in
      guard let ov = overrides[k] else { return nil }
      return "\(k.utf8.count):\(k)=\(overrideKey(ov))"
    }
    return "v:\(vPart);\(parts.joined(separator: ";"))"
  }

  private static func applyOverrideToMaterial(
    _ mat: inout [String: Any],
    override ov: AssetMaterialOverride,
    needsEmissiveStrengthExt: inout Bool
  ) {
    var pbr = XRJSON.object(mat["pbrMetallicRoughness"]) ?? [:]
    if ov.baseColor != nil || ov.alpha != nil {
      var cur: [Double] = [1.0, 1.0, 1.0, 1.0]
      if let existing = XRJSON.array(pbr["baseColorFactor"]), existing.count == 4,
        let c0 = finiteDouble(existing[0]), let c1 = finiteDouble(existing[1]),
        let c2 = finiteDouble(existing[2]), let c3 = finiteDouble(existing[3])
      {
        cur = [c0, c1, c2, c3]
      }
      if let bc = ov.baseColor, bc.count >= 3 {
        cur[0] = clampDouble(bc[0], 0, 1)
        cur[1] = clampDouble(bc[1], 0, 1)
        cur[2] = clampDouble(bc[2], 0, 1)
      }
      if let a = ov.alpha {
        let clampedA = clampDouble(a, 0, 1)
        cur[3] = clampedA
        let curMode = XRJSON.string(mat["alphaMode"])
        if clampedA < 1.0 {
          if curMode == "MASK" { mat.removeValue(forKey: "alphaCutoff") }
          mat["alphaMode"] = "BLEND"
        } else if clampedA >= 1.0 && curMode == "BLEND"
          && (ov.explicitOpacity || XRJSON.object(pbr["baseColorTexture"]) == nil)
        {
          mat["alphaMode"] = "OPAQUE"
        }
      }
      pbr["baseColorFactor"] = cur
    }
    if let r = ov.roughness { pbr["roughnessFactor"] = clampDouble(r, 0, 1) }
    if let m = ov.metalness { pbr["metallicFactor"] = clampDouble(m, 0, 1) }
    mat["pbrMetallicRoughness"] = pbr

    if let em = ov.emissive, em.count >= 3 {
      let e0 = clampDouble(em[0], 0, 100)
      let e1 = clampDouble(em[1], 0, 100)
      let e2 = clampDouble(em[2], 0, 100)
      let peak = Swift.max(e0, Swift.max(e1, e2))
      if peak > 1.0 {
        mat["emissiveFactor"] = [e0 / peak, e1 / peak, e2 / peak]
        var exts = XRJSON.object(mat["extensions"]) ?? [:]
        exts["KHR_materials_emissive_strength"] = ["emissiveStrength": peak]
        mat["extensions"] = exts
        needsEmissiveStrengthExt = true
      } else {
        mat["emissiveFactor"] = [e0, e1, e2]
        if var exts = XRJSON.object(mat["extensions"]),
          exts["KHR_materials_emissive_strength"] != nil
        {
          exts.removeValue(forKey: "KHR_materials_emissive_strength")
          if exts.isEmpty {
            mat.removeValue(forKey: "extensions")
          } else {
            mat["extensions"] = exts
          }
        }
      }
    }
  }

  /// Atomically clones only the mesh/material headers affected by `(variantIdx, overrides)`.
  /// Returns `nil` if `cloneBudget` would be exceeded (leaving `baseGltf` untouched).
  private static func getOrCloneInstanceMeshes(
    baseGltf: inout [String: Any],
    subtree: CachedSubtree,
    variantIdx: Int?,
    rawOverrides: [String: AssetMaterialOverride]?,
    cloneBudget: inout Int
  ) -> [Int: Int]? {
    var overrides: [String: AssetMaterialOverride] = [:]
    if let raw = rawOverrides {
      for key in raw.keys.sorted() {
        if overrides.count >= maxMaterialOverrides { break }
        if key.isEmpty || key.count > 128 || forbiddenKeys.contains(key) { continue }
        if let rawOv = raw[key], let clean = sanitizeOverride(rawOv) {
          overrides[key] = clean
        }
      }
    }
    if variantIdx == nil && overrides.isEmpty { return [:] }

    let cacheKey = canonicalOverridesKey(variantIdx: variantIdx, overrides: overrides)
    if let hit = subtree.instanceMeshCache[cacheKey] {
      return hit
    }

    let origMats = XRJSON.array(baseGltf["materials"]) ?? []
    let origMeshes = XRJSON.array(baseGltf["meshes"]) ?? []
    var stagedMats: [[String: Any]] = []
    var matCloneCache: [String: Int] = [:]
    var needsEmissiveExt = false
    let wildOv = overrides["*"]

    func overrideMatIndex(_ matIdx: Int?) -> Int? {
      if overrides.isEmpty { return matIdx }
      let origMat: [String: Any]? =
        matIdx.flatMap { ($0 >= 0 && $0 < origMats.count) ? XRJSON.object(origMats[$0]) : nil }
      let matName = XRJSON.string(origMat?["name"]) ?? ""
      guard let merged = mergeOverrides(wild: wildOv, named: matName.isEmpty ? nil : overrides[matName])
      else { return matIdx }
      let mk = "\(matIdx.map { String($0) } ?? "default"):\(overrideKey(merged))"
      if let existing = matCloneCache[mk] { return existing }
      let defaultPbr: [String: Any] = [
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "metallicFactor": 1.0,
        "roughnessFactor": 1.0,
      ]
      var clonedMat: [String: Any] = origMat ?? ["pbrMetallicRoughness": defaultPbr]
      applyOverrideToMaterial(&clonedMat, override: merged, needsEmissiveStrengthExt: &needsEmissiveExt)
      let newIdx = origMats.count + stagedMats.count
      stagedMats.append(clonedMat)
      matCloneCache[mk] = newIdx
      return newIdx
    }

    var seenMeshes: [Int] = []
    var seenSet: Set<Int> = []
    for n in subtree.templateNodes {
      if let mi = intValue(n["mesh"]), seenSet.insert(mi).inserted {
        seenMeshes.append(mi)
      }
    }

    var prepared: [(Int, [String: Any])] = []
    for baseMeshIdx in seenMeshes {
      guard baseMeshIdx < origMeshes.count,
        let srcMesh = XRJSON.object(origMeshes[baseMeshIdx]),
        let srcPrims = XRJSON.array(srcMesh["primitives"])
      else { continue }
      let pMaps = subtree.primVariantMaps[baseMeshIdx]
      var meshChanged = false
      var outPrims = srcPrims

      for pi in 0..<srcPrims.count {
        guard var p = XRJSON.object(srcPrims[pi]) else { continue }
        var matIdx = intValue(p["material"])
        var primChanged = false
        var stripVariants = false

        if let vi = variantIdx {
          if let pExts = XRJSON.object(p["extensions"]), pExts["KHR_materials_variants"] != nil {
            stripVariants = true
            primChanged = true
          }
          if let pMaps = pMaps, pi < pMaps.count, let mappings = pMaps[pi],
            let match = mappings.first(where: { $0.variants.contains(vi) })
          {
            matIdx = match.material
            primChanged = true
          }
        }

        let nextMat = overrideMatIndex(matIdx)
        if nextMat != matIdx {
          matIdx = nextMat
          primChanged = true
        }

        // If materialOverrides applies without baking a variant, remap variant mapping materials.
        var remappedVarMats: [Int]? = nil
        if !stripVariants && !overrides.isEmpty,
          let pExts = XRJSON.object(p["extensions"]),
          let mv = XRJSON.object(pExts["KHR_materials_variants"]),
          let mappings = XRJSON.array(mv["mappings"])
        {
          for (mi, mpRaw) in mappings.enumerated() {
            guard let mp = XRJSON.object(mpRaw), let origVm = intValue(mp["material"]) else {
              continue
            }
            if let ovVm = overrideMatIndex(origVm), ovVm != origVm {
              if remappedVarMats == nil {
                remappedVarMats = mappings.map { intValue(XRJSON.object($0)?["material"]) ?? -1 }
              }
              remappedVarMats![mi] = ovVm
              primChanged = true
            }
          }
        }

        if primChanged {
          meshChanged = true
          if let mi = matIdx { p["material"] = mi }
          if stripVariants, var pExts = XRJSON.object(p["extensions"]) {
            pExts.removeValue(forKey: "KHR_materials_variants")
            if pExts.isEmpty {
              p.removeValue(forKey: "extensions")
            } else {
              p["extensions"] = pExts
            }
          } else if let remapped = remappedVarMats,
            var pExts = XRJSON.object(p["extensions"]),
            var mv = XRJSON.object(pExts["KHR_materials_variants"]),
            var mappings = XRJSON.array(mv["mappings"])
          {
            for mi in 0..<Swift.min(remapped.count, mappings.count) where remapped[mi] >= 0 {
              if var mp = XRJSON.object(mappings[mi]) {
                mp["material"] = remapped[mi]
                mappings[mi] = mp
              }
            }
            mv["mappings"] = mappings
            pExts["KHR_materials_variants"] = mv
            p["extensions"] = pExts
          }
          outPrims[pi] = p
        }
      }

      if meshChanged {
        if prepared.count + 1 > cloneBudget {
          return nil
        }
        var clonedMesh = srcMesh
        clonedMesh["primitives"] = outPrims
        prepared.append((baseMeshIdx, clonedMesh))
      }
    }

    // Atomic commit.
    if !stagedMats.isEmpty {
      var dstMats = origMats
      dstMats.append(contentsOf: stagedMats as [Any])
      baseGltf["materials"] = dstMats
    }
    if needsEmissiveExt {
      var used = XRJSON.array(baseGltf["extensionsUsed"]) ?? []
      if !used.contains(where: { XRJSON.string($0) == "KHR_materials_emissive_strength" }) {
        used.append("KHR_materials_emissive_strength")
        baseGltf["extensionsUsed"] = used
      }
    }
    var meshRemap: [Int: Int] = [:]
    if !prepared.isEmpty {
      var dstMeshes = origMeshes
      for (baseMeshIdx, clonedMesh) in prepared {
        meshRemap[baseMeshIdx] = dstMeshes.count
        dstMeshes.append(clonedMesh)
        cloneBudget -= 1
      }
      baseGltf["meshes"] = dstMeshes
    }
    subtree.instanceMeshCache[cacheKey] = meshRemap
    return meshRemap
  }

  private static func clearMeshAttachments(_ node: inout [String: Any], isDetachedDescendant: Bool) {
    node.removeValue(forKey: "mesh")
    node.removeValue(forKey: "skin")
    node.removeValue(forKey: "weights")
    if isDetachedDescendant {
      node.removeValue(forKey: "camera")
      node.removeValue(forKey: "extras")
    }
    if var exts = XRJSON.object(node["extensions"]) {
      exts.removeValue(forKey: "EXT_mesh_gpu_instancing")
      if isDetachedDescendant {
        exts.removeValue(forKey: "KHR_lights_punctual")
      }
      if exts.isEmpty {
        node.removeValue(forKey: "extensions")
      } else {
        node["extensions"] = exts
      }
    }
  }

  // MARK: - Public Discovery & Resolution API

  private static func findPlaceholders(inGltf gltf: [String: Any]) -> [AssetPlaceholderRef] {
    guard let nodes = XRJSON.array(gltf["nodes"]) else { return [] }
    var out: [AssetPlaceholderRef] = []
    for (i, raw) in nodes.enumerated() {
      guard let node = XRJSON.object(raw),
        let extras = XRJSON.object(node["extras"]),
        let spec = parsePlaceholder(extras["asset"])
      else { continue }
      let rawName = XRJSON.string(node["name"])
      let trimmed = rawName?.trimmingCharacters(in: .whitespacesAndNewlines)
      out.append(
        AssetPlaceholderRef(
          nodeIndex: i,
          nodeName: (trimmed != nil && !trimmed!.isEmpty) ? rawName! : "node_\(i)",
          spec: spec
        ))
    }
    return out
  }

  /// Finds all nodes carrying `extras.asset` in a compiled GLB scene.
  public static func findPlaceholders(inGlb sceneGlb: Data) -> [AssetPlaceholderRef] {
    guard let parsed = parseGlbChunks(sceneGlb) else { return [] }
    return findPlaceholders(inGltf: parsed.gltf)
  }

  /// Resolves `extras.asset` placeholders in `sceneGlb` via `resolver`, deduplicating
  /// repeated IDs, honoring per-instance `fit`/`anchor` alignment (compensating for accumulated
  /// ancestor world scale), baking `KHR_materials_variants`, applying PBR `materialOverrides`,
  /// and losslessly splicing full multi-node GLB subtrees (preserving hierarchy, skins, lights,
  /// cameras, textures, `extras`, `urdfJoint`, copper layers, pins, nets, `interactivity`, and
  /// `asset.extras`).
  public static func resolve(
    sceneGlb: Data,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> Data?
  ) -> AssetResolveResult {
    guard let parsedBase = parseGlbChunks(sceneGlb) else {
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: [])
    }

    let maxGlbBytes = Swift.min(Int64(UInt32.max), Int64(Int.max))
    let rawMaxBytes = Swift.min(maxGlbBytes, Swift.max(Int64(1024), Int64(limits.maxAssetBytes)))
    let defaultTotalBytes = Swift.min(
      maxGlbBytes, Swift.max(satMul64(rawMaxBytes, 8), Int64(defaultMaxTotalBytes)))
    let maxTotalBytes = Swift.min(
      maxGlbBytes,
      limits.maxTotalBytes.map { Swift.max(Int64(1024), Int64($0)) } ?? defaultTotalBytes)
    let maxBytes = Swift.min(rawMaxBytes, maxTotalBytes)
    let maxTris = Swift.max(Int64(1), Int64(limits.maxTriangles))
    let defaultTotalTris = Swift.max(satMul64(maxTris, 16), Int64(4_000_000))
    let maxTotalTris =
      limits.maxTotalTriangles.map { Swift.max(Int64(1), Int64($0)) } ?? defaultTotalTris
    let maxRefs = Swift.max(0, limits.maxAssetRefs)

    var baseGltf = parsedBase.gltf
    var baseBin = parsedBase.bin
    var placeholders = findPlaceholders(inGltf: baseGltf)
    if placeholders.isEmpty {
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: [])
    }

    // Decode self-contained base buffers[0] data URI if present with empty BIN; fail closed if
    // decoding fails or an unsupported/external buffers[0].uri remains so we never corrupt base views.
    let baseBuf0Ok = decodeBuffer0DataUri(
      gltf: &baseGltf, bin: &baseBin, maxBytes: Int(Swift.min(maxTotalBytes, Int64(Int.max))))
    if !baseBuf0Ok || hasBuffer0Uri(baseGltf) {
      let firstPh = placeholders[0]
      return AssetResolveResult(
        glb: sceneGlb,
        resolved: [],
        diagnostics: [
          AssetResolveDiagnostic(
            code: "ASSET_INVALID_GLB",
            id: firstPh.spec.id,
            nodeName: firstPh.nodeName,
            message: "Base GLB buffers[0].uri could not be decoded safely."
          )
        ]
      )
    }

    // Immutable COW snapshots for computing unmodified placeholder bounds & world scale.
    let origBaseGltf = baseGltf
    let initialBin = baseBin
    let origNodes = XRJSON.array(origBaseGltf["nodes"]) ?? []

    // Build parentOf, live parentCounts (for O(N) detached cleanup), and pinnedNodes.
    var parentOf: [Int: Int] = [:]
    var parentCounts = [Int](repeating: 0, count: origNodes.count)
    var pinnedNodes: Set<Int> = []
    for (pi, raw) in origNodes.enumerated() {
      guard let node = XRJSON.object(raw) else { continue }
      if let ch = XRJSON.array(node["children"]) {
        for c in ch {
          if let ci = intValue(c), ci < origNodes.count {
            if parentOf[ci] == nil { parentOf[ci] = pi }
            parentCounts[ci] += 1
          }
        }
      }
      if let exts = XRJSON.object(node["extensions"]),
        let lod = XRJSON.object(exts["MSFT_lod"]),
        let ids = XRJSON.array(lod["ids"])
      {
        for li in ids {
          if let idx = intValue(li) { pinnedNodes.insert(idx) }
        }
      }
    }
    if let scenes = XRJSON.array(origBaseGltf["scenes"]) {
      for scRaw in scenes {
        if let sn = XRJSON.array(XRJSON.object(scRaw)?["nodes"]) {
          for r in sn {
            if let ri = intValue(r) { pinnedNodes.insert(ri) }
          }
        }
      }
    }
    if let skins = XRJSON.array(origBaseGltf["skins"]) {
      for skRaw in skins {
        guard let sk = XRJSON.object(skRaw) else { continue }
        if let s = intValue(sk["skeleton"]) { pinnedNodes.insert(s) }
        if let joints = XRJSON.array(sk["joints"]) {
          for j in joints {
            if let ji = intValue(j) { pinnedNodes.insert(ji) }
          }
        }
      }
    }

    // Sort placeholders ancestor-first so nested placeholders are cleared cleanly before resolution.
    let placeholderSet = Set(placeholders.map { $0.nodeIndex })
    var depthCache: [Int: Int] = [:]
    for ph in placeholders {
      var d = 0
      var steps = 0
      var cur = parentOf[ph.nodeIndex]
      var seen: Set<Int> = [ph.nodeIndex]
      while let p = cur, !seen.contains(p), steps < maxGraphDepth {
        seen.insert(p)
        steps += 1
        if placeholderSet.contains(p) { d += 1 }
        cur = parentOf[p]
      }
      depthCache[ph.nodeIndex] = d
    }
    placeholders.sort { a, b in
      let da = depthCache[a.nodeIndex] ?? 0
      let db = depthCache[b.nodeIndex] ?? 0
      return da != db ? da < db : a.nodeIndex < b.nodeIndex
    }

    var resolved: [AssetResolutionRecord] = []
    var diagnostics: [AssetResolveDiagnostic] = []
    var cache: [String: CacheEntry] = [:]
    var clearedNodes: Set<Int> = []
    var seenRefs = 0
    var cumulativeBytes = Int64(baseBin.count)
    var cumulativeTris: Int64 = 0
    var cloneBudget = maxClonedMeshes
    var splicedNodes = 0

    for ph in placeholders {
      if clearedNodes.contains(ph.nodeIndex) { continue }
      if seenRefs >= maxRefs {
        diagnostics.append(
          AssetResolveDiagnostic(
            code: "ASSET_LIMIT_EXCEEDED",
            id: ph.spec.id,
            nodeName: ph.nodeName,
            message: "Exceeded maxAssetRefs (\(maxRefs))."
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
          let rawLen64 = Int64(raw.count)
          if rawLen64 > maxBytes {
            entry = .fail(
              "ASSET_LIMIT_EXCEEDED",
              "Asset \"\(ph.spec.id)\" (\(raw.count) B) exceeds maxAssetBytes (\(maxBytes) B)."
            )
          } else if satAdd64(cumulativeBytes, rawLen64) > maxTotalBytes {
            entry = .fail(
              "ASSET_LIMIT_EXCEEDED",
              "Asset \"\(ph.spec.id)\" exceeds cumulative maxTotalBytes (\(maxTotalBytes) B)."
            )
          } else if var assetChunks = parseGlbChunks(raw) {
            let maxBytesInt = Int(Swift.min(maxBytes, Int64(Int.max)))
            if !decodeBuffer0DataUri(
              gltf: &assetChunks.gltf, bin: &assetChunks.bin, maxBytes: maxBytesInt)
            {
              entry = .fail(
                "ASSET_INVALID_GLB",
                "Asset \"\(ph.spec.id)\": invalid or oversized buffer[0].uri data URI."
              )
            } else if let safetyErr = validateAssetGltfSafety(
              assetChunks.gltf, binLen: assetChunks.bin.count)
            {
              entry = .fail("ASSET_INVALID_GLB", "Asset \"\(ph.spec.id)\": \(safetyErr)")
            } else {
              let tris = countTriangles(assetChunks.gltf)
              let assetNodeCount = XRJSON.array(assetChunks.gltf["nodes"])?.count ?? 0
              let pad = Int64((4 - (baseBin.count % 4)) % 4)
              if Int64(tris) > maxTris {
                entry = .fail(
                  "ASSET_LIMIT_EXCEEDED",
                  "Asset \"\(ph.spec.id)\" (\(tris) tris) exceeds maxTriangles (\(maxTris))."
                )
              } else if satAdd64(cumulativeTris, Int64(tris)) > maxTotalTris {
                entry = .fail(
                  "ASSET_LIMIT_EXCEEDED",
                  "Asset \"\(ph.spec.id)\" exceeds cumulative maxTotalTriangles (\(maxTotalTris))."
                )
              } else if splicedNodes + assetNodeCount > maxTotalSplicedNodes {
                entry = .fail(
                  "ASSET_LIMIT_EXCEEDED",
                  "Exceeded max total spliced nodes (\(maxTotalSplicedNodes))."
                )
              } else if satAdd64(satAdd64(Int64(baseBin.count), pad), Int64(assetChunks.bin.count))
                > maxTotalBytes
              {
                entry = .fail(
                  "ASSET_LIMIT_EXCEEDED",
                  "Asset \"\(ph.spec.id)\" exceeds cumulative maxTotalBytes (\(maxTotalBytes) B)."
                )
              } else if let merged = mergeAssetResources(
                baseGltf: &baseGltf,
                baseBin: &baseBin,
                assetGltf: assetChunks.gltf,
                assetBin: assetChunks.bin,
                bytes: raw.count,
                triangles: tris
              ) {
                cumulativeBytes = satAdd64(cumulativeBytes, rawLen64)
                entry = .ok(merged)
              } else {
                entry = .fail(
                  "ASSET_SPLICE_FAILED",
                  "Failed to merge resources for asset \"\(ph.spec.id)\"."
                )
              }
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
          AssetResolveDiagnostic(code: code, id: ph.spec.id, nodeName: ph.nodeName, message: msg))
      case .ok(let subtree):
        if satAdd64(cumulativeTris, Int64(subtree.triangles)) > maxTotalTris {
          diagnostics.append(
            AssetResolveDiagnostic(
              code: "ASSET_LIMIT_EXCEEDED",
              id: ph.spec.id,
              nodeName: ph.nodeName,
              message:
                "Asset \"\(ph.spec.id)\" exceeds cumulative maxTotalTriangles (\(maxTotalTris))."
            ))
          continue
        }

        // Compute fit/anchor wrapper transform from unmodified placeholder & asset bounds.
        let pBounds = computeSubtreeBounds(
          gltf: origBaseGltf, bin: initialBin, startIndices: [ph.nodeIndex],
          includeStartTransform: false)
        let pScaleMag = worldScaleMagnitudes(
          nodes: origNodes, parentOf: parentOf, nodeIndex: ph.nodeIndex)
        let fitTx = computeFitTransform(
          pBounds: pBounds, aBounds: subtree.bounds, pScaleMag: pScaleMag,
          fit: ph.spec.fit, anchor: ph.spec.anchor)

        let addedNodes = subtree.templateNodes.count + (fitTx != nil ? 1 : 0)
        if splicedNodes + addedNodes > maxTotalSplicedNodes {
          diagnostics.append(
            AssetResolveDiagnostic(
              code: "ASSET_LIMIT_EXCEEDED",
              id: ph.spec.id,
              nodeName: ph.nodeName,
              message: "Exceeded max total spliced nodes (\(maxTotalSplicedNodes))."
            ))
          continue
        }

        // Verify placeholder node exists before cloning materials/meshes into baseGltf.
        guard let preNodes = XRJSON.array(baseGltf["nodes"]),
          ph.nodeIndex < preNodes.count,
          XRJSON.object(preNodes[ph.nodeIndex]) != nil
        else {
          diagnostics.append(
            AssetResolveDiagnostic(
              code: "ASSET_SPLICE_FAILED",
              id: ph.spec.id,
              nodeName: ph.nodeName,
              message: "Placeholder node \"\(ph.nodeName)\" is missing or invalid."
            ))
          continue
        }

        var variantIdx: Int? = nil
        var appliedVariant: String? = nil
        if let requested = trimmedShortString(ph.spec.variant, max: 128) {
          if let found = subtree.variantIndexByName[requested] {
            variantIdx = found
            appliedVariant = requested
          } else {
            diagnostics.append(
              AssetResolveDiagnostic(
                code: "ASSET_VARIANT_NOT_FOUND",
                id: ph.spec.id,
                nodeName: ph.nodeName,
                message: "Variant \"\(requested)\" not found on asset \"\(ph.spec.id)\"."
              ))
          }
        }

        let meshRemap: [Int: Int]
        if variantIdx != nil || !(ph.spec.materialOverrides?.isEmpty ?? true) {
          guard
            let remapped = getOrCloneInstanceMeshes(
              baseGltf: &baseGltf,
              subtree: subtree,
              variantIdx: variantIdx,
              rawOverrides: ph.spec.materialOverrides,
              cloneBudget: &cloneBudget
            )
          else {
            diagnostics.append(
              AssetResolveDiagnostic(
                code: "ASSET_LIMIT_EXCEEDED",
                id: ph.spec.id,
                nodeName: ph.nodeName,
                message: "Exceeded max cloned override/variant meshes (\(maxClonedMeshes))."
              ))
            continue
          }
          meshRemap = remapped
        } else {
          meshRemap = [:]
        }

        var baseNodes = preNodes
        guard var phNode = XRJSON.object(baseNodes[ph.nodeIndex]) else { continue }

        func shiftNodeIndexArray(_ arr: [Any], by delta: Int) -> [Any] {
          arr.map { elem -> Any in
            if let i = intValue(elem) { return i + delta }
            return elem
          }
        }

        let nodeBase = baseNodes.count
        var skinBase = 0
        if !subtree.templateSkins.isEmpty {
          var baseSkins = XRJSON.array(baseGltf["skins"]) ?? []
          skinBase = baseSkins.count
          for sk in subtree.templateSkins {
            var s = sk
            shiftIntField(&s, "skeleton", by: nodeBase)
            if let joints = XRJSON.array(s["joints"]) {
              s["joints"] = shiftNodeIndexArray(joints, by: nodeBase)
            }
            baseSkins.append(s)
          }
          baseGltf["skins"] = baseSkins
        }

        for tmpl in subtree.templateNodes {
          var n = tmpl
          if !subtree.templateSkins.isEmpty {
            shiftIntField(&n, "skin", by: skinBase)
          } else {
            n.removeValue(forKey: "skin")
          }
          if let children = XRJSON.array(n["children"]) {
            n["children"] = shiftNodeIndexArray(children, by: nodeBase)
          }
          if var exts = XRJSON.object(n["extensions"]),
            var lod = XRJSON.object(exts["MSFT_lod"]),
            let ids = XRJSON.array(lod["ids"])
          {
            lod["ids"] = shiftNodeIndexArray(ids, by: nodeBase)
            exts["MSFT_lod"] = lod
            n["extensions"] = exts
          }
          if !meshRemap.isEmpty, let mi = intValue(n["mesh"]), let remapped = meshRemap[mi] {
            n["mesh"] = remapped
          }
          // Strip embedded extras.asset to block second-pass recursion.
          if var extras = XRJSON.object(n["extras"]), extras["asset"] != nil {
            extras.removeValue(forKey: "asset")
            if extras.isEmpty {
              n.removeValue(forKey: "extras")
            } else {
              n["extras"] = extras
            }
          }
          baseNodes.append(n)
        }

        var attachedChildren = subtree.rootLocalIndices.map { nodeBase + $0 }
        if let fitTx = fitTx {
          var wrapper: [String: Any] = [
            "name": "\(ph.nodeName)__fit",
            "children": attachedChildren,
          ]
          if let t = fitTx.translation { wrapper["translation"] = t }
          if let s = fitTx.scale { wrapper["scale"] = s }
          let wrapperIdx = baseNodes.count
          baseNodes.append(wrapper)
          attachedChildren = [wrapperIdx]
        }

        let oldChildren: [Int] =
          (XRJSON.array(phNode["children"]) ?? []).compactMap { c in
            guard let ci = intValue(c), ci < parentCounts.count, ci != ph.nodeIndex else {
              return nil
            }
            return ci
          }
        clearMeshAttachments(&phNode, isDetachedDescendant: false)
        phNode["children"] = attachedChildren
        if var extras = XRJSON.object(phNode["extras"]) {
          extras.removeValue(forKey: "asset")
          if extras.isEmpty {
            phNode.removeValue(forKey: "extras")
          } else {
            phNode["extras"] = extras
          }
        }
        baseNodes[ph.nodeIndex] = phNode

        // O(N) refcount-based cleanup of detached stand-in descendants, preserving pinned & shared nodes.
        var staleStack: [Int] = []
        for ci in oldChildren {
          if parentCounts[ci] > 0 { parentCounts[ci] -= 1 }
          if parentCounts[ci] == 0 && !pinnedNodes.contains(ci) && !clearedNodes.contains(ci) {
            staleStack.append(ci)
          }
        }
        while let descIdx = staleStack.popLast() {
          if clearedNodes.contains(descIdx) || pinnedNodes.contains(descIdx)
            || descIdx >= baseNodes.count
          {
            continue
          }
          clearedNodes.insert(descIdx)
          guard var dNode = XRJSON.object(baseNodes[descIdx]) else { continue }
          if let ch = XRJSON.array(dNode.removeValue(forKey: "children")) {
            for c in ch {
              if let ci = intValue(c), ci < parentCounts.count, ci != ph.nodeIndex {
                if parentCounts[ci] > 0 { parentCounts[ci] -= 1 }
                if parentCounts[ci] == 0 && !pinnedNodes.contains(ci) && !clearedNodes.contains(ci) {
                  staleStack.append(ci)
                }
              }
            }
          }
          clearMeshAttachments(&dNode, isDetachedDescendant: true)
          baseNodes[descIdx] = dNode
        }

        baseGltf["nodes"] = baseNodes
        splicedNodes += addedNodes
        cumulativeTris = satAdd64(cumulativeTris, Int64(subtree.triangles))
        resolved.append(
          AssetResolutionRecord(
            id: ph.spec.id,
            nodeName: ph.nodeName,
            bytes: subtree.bytes,
            triangles: subtree.triangles,
            deduped: deduped,
            provenance: ph.spec.provenance,
            license: ph.spec.license,
            variant: appliedVariant
          ))
      }
    }

    if resolved.isEmpty {
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: diagnostics)
    }

    if !baseBin.isEmpty {
      let finalPad = (4 - (baseBin.count % 4)) % 4
      if finalPad > 0 { baseBin.append(contentsOf: repeatElement(UInt8(0), count: finalPad)) }
      if var bufs = XRJSON.array(baseGltf["buffers"]), bufs.count > 1 {
        bufs[0] = ["byteLength": baseBin.count]
        baseGltf["buffers"] = bufs
      } else {
        baseGltf["buffers"] = [["byteLength": baseBin.count]]
      }
    } else if let bufs = XRJSON.array(baseGltf["buffers"]) {
      let b0 = bufs.first.flatMap { XRJSON.object($0) }
      let keep = bufs.count > 1 || XRJSON.string(b0?["uri"]) != nil || isMeshoptFallbackBuffer(b0)
      if !keep { baseGltf.removeValue(forKey: "buffers") }
    }

    guard let outGlb = packGlbChunks(gltf: baseGltf, bin: baseBin) else {
      let first = resolved[0]
      diagnostics.append(
        AssetResolveDiagnostic(
          code: "ASSET_SPLICE_FAILED",
          id: first.id,
          nodeName: first.nodeName,
          message: "Failed to pack resolved GLB output."
        ))
      return AssetResolveResult(glb: sceneGlb, resolved: [], diagnostics: diagnostics)
    }
    return AssetResolveResult(glb: outGlb, resolved: resolved, diagnostics: diagnostics)
  }
}
