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

/// Synthesized RGBA8 maps produced for an `XRDeferredProceduralRecipe`.
/// `orm` packs cavity AO in R (`hasAo == true`), roughness in G, and metalness in B.
public struct XRDeferredProceduralMaps: Equatable, Sendable {
  public let size: Int
  public let albedo: Data
  public let normal: Data
  public let orm: Data
  public let hasAo: Bool

  public init(size: Int, albedo: Data, normal: Data, orm: Data, hasAo: Bool) {
    self.size = size
    self.albedo = albedo
    self.normal = normal
    self.orm = orm
    self.hasAo = hasAo
  }

  /// True when all three RGBA8 buffers contain exactly `size * size * 4` bytes.
  public var isValid: Bool {
    guard size >= XRDeferredProceduralRecipe.minTextureSize,
      size <= XRDeferredProceduralRecipe.maxTextureSize
    else { return false }
    let expected = size * size * 4
    return albedo.count == expected && normal.count == expected && orm.count == expected
  }
}

/// Injectable synthesizer invoked lazily per unique deferred recipe `memoKey`
/// (e.g. wrapping `ThreeLiveKernels.generateMaterialPreset` from `ThreeLiveKernels`).
public typealias XRProceduralPresetSynthesizer = (XRDeferredProceduralRecipe) ->
  XRDeferredProceduralMaps?

/// Canonical validated deferred procedural PBR recipe parsed from glTF
/// `material.extras.xr.material` (P1a parity with Web `procedural.ts` and Rust `material_preset.rs`).
public struct XRDeferredProceduralRecipe: Equatable, Sendable {
  /// All 24 canonical preset names in `ThreeLiveKernels` kernel-index order.
  public static let presetNames: [String] = [
    "checkerboard",
    "grid",
    "wood",
    "marble",
    "brushedMetal",
    "carbonFiber",
    "concrete",
    "brick",
    "fabric",
    "leather",
    "rust",
    "clapboard",
    "shiplap",
    "stucco",
    "shingle",
    "subwayTile",
    "stackedTile",
    "herringbone",
    "hexTile",
    "terrazzo",
    "bark",
    "asphalt",
    "soil",
    "turf",
  ]

  /// Bitmask of preset indices packing cavity AO into `orm.R` (shared with JS & Rust).
  public static let aoPresetMask: UInt32 = 0x00F7_FDC4

  /// Maximum unique deferred procedural recipes materialized per GLB (DoS guard).
  public static let maxDeferredRecipes: Int = 128

  /// Maximum cumulative synthesized RGBA8 bytes across unique deferred recipes per GLB (128 MiB).
  public static let maxDeferredSynthBytes: Int = 128 * 1024 * 1024

  /// Allowed texture side-length bounds (pixels).
  public static let minTextureSize: Int = 16
  public static let maxTextureSize: Int = 1024

  /// Default sampler anisotropy for deferred procedural and loaded PBR textures (parity with Web & Android).
  public static let defaultTextureAnisotropy: Int = RenderScalePolicy.defaultTextureAnisotropy

  /// Effective sampler anisotropy capped by device support (`[1, 16]`, default `8`).
  public static func effectiveTextureAnisotropy(
    requested: Int = defaultTextureAnisotropy,
    deviceMax: Int = RenderScalePolicy.maxTextureAnisotropy
  ) -> Int {
    RenderScalePolicy.effectiveTextureAnisotropy(requested: requested, deviceMax: deviceMax)
  }

  /// Default `(scale, colorHex, color2HexOr0, roughness)` per preset in kernel-index order.
  private static let presetDefaults: [(Int, UInt32, UInt32, Double)] = [
    (8, 0x334155, 0xE2E8F0, 0.6),
    (8, 0xF8FAFC, 0x64748B, 0.7),
    (10, 0x8B5A2B, 0, 0.6),
    (3, 0xF1F5F9, 0x475569, 0.25),
    (1, 0xB8BCC2, 0, 0.32),
    (8, 0x1F2328, 0, 0.35),
    (4, 0x9CA3AF, 0, 0.9),
    (8, 0x9A3B2E, 0xC8C2B8, 0.85),
    (32, 0x3B5B8C, 0, 0.9),
    (12, 0x5A3A28, 0, 0.6),
    (4, 0x8B3A1A, 0x8A9099, 0.9),
    (8, 0xE8E4DA, 0, 0.7),
    (8, 0xA47148, 0x3B2A1E, 0.6),
    (4, 0xE9DCC4, 0, 0.92),
    (8, 0x4B5563, 0x1F2937, 0.85),
    (8, 0xF4F5F7, 0xD2D6DC, 0.22),
    (8, 0xF2F0EB, 0xC9C6BE, 0.35),
    (8, 0xC2A378, 0x7D654B, 0.52),
    (8, 0xF3F4F6, 0x9AA1AB, 0.28),
    (6, 0xEAE5DC, 0x6B7280, 0.24),
    (12, 0x73695F, 0x2D2722, 0.92),
    (32, 0x3B3E43, 0x767A80, 0.9),
    (14, 0x6B523E, 0x2E2218, 0.95),
    (20, 0x648246, 0x525230, 0.88),
  ]

  /// Default normal-map strength per preset (`concrete`: `0.5`, `stucco`: `0.45`, others: `1.0`).
  public static func defaultNormalStrength(kind: UInt32) -> Double {
    switch kind {
    case 6: return 0.5
    case 13: return 0.45
    default: return 1.0
    }
  }

  /// Default cavity AO intensity per preset (`concrete`: `0.6`, `stucco`: `0.55`, others: `1.0`).
  public static func defaultAoStrength(kind: UInt32) -> Double {
    switch kind {
    case 6: return 0.6
    case 13: return 0.55
    default: return 1.0
    }
  }

  /// Default grout width per tile preset (`stackedTile`: `0.022`, others: `0.024`).
  public static func defaultGroutWidth(kind: UInt32) -> Double {
    kind == 16 ? 0.022 : 0.024
  }

  /// Default wood grain waviness (`"straight"`: `0.12`, `"cathedral"`: `0.45`).
  public static func defaultWoodWaviness(grain: String) -> Double {
    grain == "straight" ? 0.12 : 0.45
  }

  private static let validSlots: Set<String> = [
    "map", "normalMap", "roughnessMap", "metalnessMap", "aoMap",
  ]
  private static let posixLocale = Locale(identifier: "en_US_POSIX")
  private static let kindByName: [String: UInt32] = {
    var map: [String: UInt32] = [:]
    for (idx, name) in presetNames.enumerated() {
      map[name] = UInt32(idx)
    }
    return map
  }()

  public let preset: String
  public let kind: UInt32
  public let size: Int
  public let scale: Int
  public let color: String
  public let color2: String
  public let colorRgb: SIMD3<Double>
  public let color2Rgb: SIMD3<Double>
  public let roughness: Double
  public let normalStrength: Double
  public let seed: UInt32
  public let repeatScale: SIMD2<Double>
  public let offset: SIMD2<Double>
  public let rotation: Double
  public let buttJoints: Int
  public let boardAspect: Double
  public let grain: String
  public let waviness: Double
  public let groutWidth: Double
  public let bevel: Double
  public let variation: Double
  public let weave: String
  public let aoStrength: Double
  public let includeAo: Bool
  public let slots: [String]
  public let baseTint: SIMD3<Double>
  public let baseRoughness: Double
  public let baseMetalness: Double
  public let normalScale: Double
  public let deferred: Bool
  public let memoKey: String

  /// True when this preset packs cavity AO into `orm.R`.
  public var hasAo: Bool { Self.presetHasAo(kind: kind) }

  /// True when hydration should wire the shared ORM texture to `.occlusion`.
  public var expectsOcclusionSlot: Bool {
    hasAo && includeAo && slots.contains("aoMap")
  }

  /// Resolves a canonical preset name to its `ThreeLiveKernels` `kind` index (`0..<24`).
  public static func presetKind(named name: String) -> UInt32? {
    kindByName[name]
  }

  /// Returns `true` when `kind` packs cavity AO into `orm.R`.
  public static func presetHasAo(kind: UInt32) -> Bool {
    kind < 32 && ((aoPresetMask >> kind) & 1) != 0
  }

  private static func canonicalScale(kind: UInt32, raw: Double) -> Int? {
    guard raw.isFinite else { return nil }
    let clamped = min(256.0, max(1.0, raw.rounded()))
    guard clamped.isFinite else { return nil }
    var s = Int(clamped)
    if (kind == 0 || kind == 7 || kind == 8 || kind == 14 || kind == 15 || kind == 18) && s % 2 == 1 {
      s = min(256, s + 1)
    }
    if kind == 17 {
      s = min(256, max(4, ((s + 3) / 4) * 4))
    }
    return s
  }

  private static func hexToRgb(_ hex: UInt32) -> SIMD3<Double> {
    SIMD3<Double>(
      Double((hex >> 16) & 255) / 255.0,
      Double((hex >> 8) & 255) / 255.0,
      Double(hex & 255) / 255.0
    )
  }

  private static func parseOptHex(_ obj: [String: Any], _ key: String, _ fallback: UInt32) -> (
    String, UInt32, SIMD3<Double>
  )? {
    guard let raw = obj[key], !(raw is NSNull) else {
      let h = fallback & 0x00FF_FFFF
      return (String(format: "#%06x", locale: posixLocale, h), h, hexToRgb(h))
    }
    guard let s = XRJSON.string(raw) else { return nil }
    let bytes = Array(s.utf8)
    guard bytes.count == 7, bytes[0] == 0x23 else { return nil }
    for b in bytes.dropFirst() {
      let isHex = (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
      if !isHex { return nil }
    }
    guard let h = UInt32(s.dropFirst(), radix: 16) else { return nil }
    return (String(format: "#%06x", locale: posixLocale, h), h, hexToRgb(h))
  }

  private static func parseOptFinite(_ obj: [String: Any], _ key: String, _ fallback: Double) -> Double? {
    guard let raw = obj[key], !(raw is NSNull) else { return fallback }
    guard let n = XRJSON.number(raw), n.isFinite else { return nil }
    return n
  }

  private static func parseOptVec(_ obj: [String: Any], _ key: String, _ count: Int, _ fallback: [Double])
    -> [Double]?
  {
    guard let raw = obj[key], !(raw is NSNull) else { return fallback }
    guard let arr = XRJSON.array(raw), arr.count >= count else { return nil }
    var out: [Double] = []
    out.reserveCapacity(count)
    for i in 0..<count {
      guard let n = XRJSON.number(arr[i]), n.isFinite else { return nil }
      out.append(n)
    }
    return out
  }

  private static func formatNumber(_ v: Double) -> String {
    guard v.isFinite else { return "0" }
    let x = v == 0.0 ? 0.0 : v
    if x.rounded(.towardZero) == x && abs(x) < 1e15 {
      return String(Int64(x))
    }
    return String(x)
  }

  /// Parses a deferred procedural recipe from a glTF material's `extras` dictionary
  /// (`extras.xr.material` with `deferred == true`). Returns `nil` when absent, non-deferred, or invalid.
  public static func parse(fromMaterialExtras extras: [String: Any]?) -> XRDeferredProceduralRecipe? {
    guard let extras,
      let xr = XRJSON.object(extras["xr"]),
      let raw = XRJSON.object(xr["material"])
    else { return nil }
    return parse(fromRecipeObject: raw)
  }

  /// Parses a deferred procedural recipe from a raw `xr.material` dictionary.
  public static func parse(fromRecipeObject raw: [String: Any]) -> XRDeferredProceduralRecipe? {
    guard XRJSON.bool(raw["deferred"]) == true,
      let preset = XRJSON.string(raw["preset"]),
      let kind = presetKind(named: preset)
    else { return nil }

    let defs = presetDefaults[Int(kind)]
    let isWood = kind == 2
    let isTile = kind == 15 || kind == 16
    let isFab = kind == 8
    let hasVar = isTile || isFab || kind == 21
    var grain = "cathedral"
    if isWood, let rawGrain = raw["grain"], !(rawGrain is NSNull) {
      guard let gStr = XRJSON.string(rawGrain), gStr == "cathedral" || gStr == "straight" else {
        return nil
      }
      grain = gStr
    }
    var weave = "plain"
    if isFab, let rawWeave = raw["weave"], !(rawWeave is NSNull) {
      guard let wStr = XRJSON.string(rawWeave),
        wStr == "plain" || wStr == "twill" || wStr == "linen"
      else {
        return nil
      }
      weave = wStr
    }
    let defNs = defaultNormalStrength(kind: kind)
    let defAo = defaultAoStrength(kind: kind)
    let defGw = defaultGroutWidth(kind: kind)
    let defWav = defaultWoodWaviness(grain: grain)
    let rawC2Key: String
    if raw["color2"] != nil && !(raw["color2"] is NSNull) {
      rawC2Key = "color2"
    } else if raw["groutColor"] != nil && !(raw["groutColor"] is NSNull) {
      rawC2Key = "groutColor"
    } else {
      rawC2Key = "mortarColor"
    }
    guard let rawSize = parseOptFinite(raw, "size", 256.0),
      let rawScale = parseOptFinite(raw, "scale", Double(defs.0)),
      let scale = canonicalScale(kind: kind, raw: rawScale),
      let (color, colorHex, colorRgb) = parseOptHex(raw, "color", defs.1),
      let (color2, _, color2Rgb) = parseOptHex(
        raw,
        rawC2Key,
        defs.2 != 0 ? defs.2 : colorHex
      ),
      let rawRough = parseOptFinite(raw, "roughness", defs.3),
      let rawNs = parseOptFinite(raw, "normalStrength", defNs),
      let rawSeed = parseOptFinite(raw, "seed", 1.0),
      let rawBj = kind == 12 ? parseOptFinite(raw, "buttJoints", 2.0) : 2.0,
      let rawBa = kind == 12 ? parseOptFinite(raw, "boardAspect", 1.0) : 1.0,
      let rawWav = isWood ? parseOptFinite(raw, "waviness", defWav) : 0.45,
      let rawGw = isTile ? parseOptFinite(raw, "groutWidth", defGw) : defGw,
      let rawBevel = isTile ? parseOptFinite(raw, "bevel", 0.5) : 0.5,
      let rawVar = hasVar ? parseOptFinite(raw, "variation", 0.5) : 0.5,
      let rawAo = (raw["aoMapIntensity"] != nil && !(raw["aoMapIntensity"] is NSNull))
        ? parseOptFinite(raw, "aoMapIntensity", defAo)
        : parseOptFinite(raw, "aoStrength", defAo),
      let rawNormalScale = parseOptFinite(raw, "normalScale", 1.0),
      let rawBaseRough = parseOptFinite(raw, "baseRoughness", 1.0),
      let rawBaseMetal = parseOptFinite(raw, "baseMetalness", 1.0),
      let rawTint = parseOptVec(raw, "baseTint", 3, [1.0, 1.0, 1.0]),
      let rawRepeat = parseOptVec(raw, "repeat", 2, [1.0, 1.0]),
      let rawOffset = parseOptVec(raw, "offset", 2, [0.0, 0.0]),
      let rawRot = parseOptFinite(raw, "rotation", 0.0)
    else { return nil }

    if kind == 12, let baRaw = raw["boardAspect"], !(baRaw is NSNull), rawBa <= 0.0 {
      return nil
    }
    if isTile, let gwRaw = raw["groutWidth"], !(gwRaw is NSNull), rawGw <= 0.0 {
      return nil
    }
    if rawTint[0] < 0.0 || rawTint[1] < 0.0 || rawTint[2] < 0.0 {
      return nil
    }

    let sizeClamped = min(Double(maxTextureSize), max(Double(minTextureSize), rawSize.rounded()))
    guard sizeClamped.isFinite else { return nil }
    let size = Int(sizeClamped)

    let seedMag = abs(rawSeed).rounded()
    guard seedMag.isFinite else { return nil }
    let seedMod = seedMag.truncatingRemainder(dividingBy: 4_294_967_296.0)
    guard seedMod.isFinite, seedMod >= 0.0, seedMod < 4_294_967_296.0 else { return nil }
    let seed = UInt32(seedMod)

    let bjClamped = min(16.0, max(0.0, rawBj.rounded()))
    guard bjClamped.isFinite else { return nil }
    let buttJoints = kind == 12 ? Int(bjClamped) : 2
    let boardAspect = kind == 12 ? min(16.0, max(0.125, rawBa)) : 1.0
    let waviness = isWood ? min(1.0, max(0.0, rawWav)) : 0.45
    let groutWidth = isTile ? min(0.25, max(0.005, rawGw)) : defGw
    let bevel = isTile ? min(1.0, max(0.0, rawBevel)) : 0.5
    let variation = hasVar ? min(1.0, max(0.0, rawVar)) : 0.5

    let roughness = min(1.0, max(0.0, rawRough))
    let normalStrength = min(8.0, max(0.0, rawNs))
    let hasAo = presetHasAo(kind: kind)
    let includeAo = XRJSON.bool(raw["includeAo"]) != false
    let aoStrength = min(1.0, max(0.0, rawAo))
    let normalScale = max(0.0, rawNormalScale)
    let baseRoughness = min(1.0, max(0.0, rawBaseRough))
    let baseMetalness = min(1.0, max(0.0, rawBaseMetal))
    let baseTint = SIMD3<Double>(rawTint[0], rawTint[1], rawTint[2])
    let repeatScale = SIMD2<Double>(
      min(1e4, max(1e-3, rawRepeat[0])),
      min(1e4, max(1e-3, rawRepeat[1]))
    )
    let offset = SIMD2<Double>(rawOffset[0], rawOffset[1])

    var slots: [String] = []
    if let rawSlotsVal = raw["slots"], !(rawSlotsVal is NSNull) {
      guard let rawSlots = XRJSON.array(rawSlotsVal) else { return nil }
      var seen = Set<String>()
      for item in rawSlots {
        guard let s = XRJSON.string(item), validSlots.contains(s), !seen.contains(s) else {
          continue
        }
        if s == "aoMap" && !(hasAo && includeAo) { continue }
        seen.insert(s)
        slots.append(s)
      }
    } else {
      slots.append("map")
      if normalStrength > 0.0 { slots.append("normalMap") }
      slots.append("roughnessMap")
      slots.append("metalnessMap")
      if hasAo && includeAo { slots.append("aoMap") }
    }
    guard !slots.isEmpty else { return nil }

    let memoTail: String
    if isWood && (grain != "cathedral" || waviness != 0.45) {
      memoTail = "|g=\(grain)|w=\(formatNumber(waviness))"
    } else if isTile && (groutWidth != defGw || bevel != 0.5 || variation != 0.5) {
      memoTail =
        "|gw=\(formatNumber(groutWidth))|bv=\(formatNumber(bevel))|vr=\(formatNumber(variation))"
    } else if isFab && (weave != "plain" || variation != 0.5) {
      memoTail = "|wv=\(weave)|vr=\(formatNumber(variation))"
    } else if kind == 21 && variation != 0.5 {
      memoTail = "|vr=\(formatNumber(variation))"
    } else {
      memoTail = ""
    }
    let memoKey =
      [
        preset,
        String(size),
        String(scale),
        color,
        color2,
        formatNumber(roughness),
        formatNumber(normalStrength),
        String(seed),
        String(buttJoints),
        formatNumber(boardAspect),
      ].joined(separator: "|") + memoTail

    return XRDeferredProceduralRecipe(
      preset: preset,
      kind: kind,
      size: size,
      scale: scale,
      color: color,
      color2: color2,
      colorRgb: colorRgb,
      color2Rgb: color2Rgb,
      roughness: roughness,
      normalStrength: normalStrength,
      seed: seed,
      repeatScale: repeatScale,
      offset: offset,
      rotation: rawRot,
      buttJoints: buttJoints,
      boardAspect: boardAspect,
      grain: grain,
      waviness: waviness,
      groutWidth: groutWidth,
      bevel: bevel,
      variation: variation,
      weave: weave,
      aoStrength: aoStrength,
      includeAo: includeAo,
      slots: slots,
      baseTint: baseTint,
      baseRoughness: baseRoughness,
      baseMetalness: baseMetalness,
      normalScale: normalScale,
      deferred: true,
      memoKey: memoKey
    )
  }

  /// Parses deferred procedural recipes for every material entry in glTF JSON.
  public static func parseFromGLTF(
    _ root: [String: Any],
    maxMaterials: Int? = nil
  ) -> [XRDeferredProceduralRecipe?] {
    let rawMats = XRJSON.array(root["materials"]) ?? []
    let limit = max(0, min(rawMats.count, maxMaterials ?? rawMats.count))
    return rawMats.prefix(limit).map { raw in
      guard let m = XRJSON.object(raw) else { return nil }
      return parse(fromMaterialExtras: XRJSON.object(m["extras"]))
    }
  }
}
