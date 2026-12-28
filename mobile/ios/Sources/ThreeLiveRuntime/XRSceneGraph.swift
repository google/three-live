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

/// Material texture slot matching `<model-viewer>` / glTF 2.0 `TextureInfo` slots.
public enum XRTextureSlot: String, Sendable, CaseIterable, Hashable {
  case baseColor
  case metallicRoughness
  case normal
  case occlusion
  case emissive
  case clearcoat
  case clearcoatRoughness
  case clearcoatNormal
  case sheenColor
  case sheenRoughness
  case transmission
  case thickness
  case specular
  case specularColor
  case iridescence
  case iridescenceThickness
  case anisotropy
  case lightMap
}

/// Semantic role for a baked `MOZ_lightmap` during continuous solar scrubbing.
/// Mirrors `LightMapRole` in `constants.ts`, `compiler/src/scene.rs`, and `SceneGraphState.kt`.
public enum XRLightMapRole: String, Sendable, Equatable {
  case combined = "combined"
  case skyAmbient = "sky-ambient"
  case electric = "electric"

  /// Strictly parses `extras.xr.lightMapRole` (`"sky-ambient" | "electric" | "combined"`).
  public static func tryParse(_ raw: String?) -> XRLightMapRole? {
    guard let raw = raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    var norm = ""
    var prevDash = false
    for ch in trimmed {
      if ch.isWhitespace || ch == "_" || ch == "-" {
        if !prevDash && !norm.isEmpty {
          norm.append("-")
          prevDash = true
        }
      } else {
        norm.append(ch)
        prevDash = false
      }
    }
    if norm.hasSuffix("-") { norm.removeLast() }
    switch norm {
    case "sky-ambient", "skyambient": return .skyAmbient
    case "electric": return .electric
    case "combined": return .combined
    default: return nil
    }
  }

  /// Parses `extras.xr.lightMapRole`, defaulting to `.combined`.
  public static func parse(_ raw: String?) -> XRLightMapRole {
    tryParse(raw) ?? .combined
  }
}

/// Resolved `MOZ_lightmap` or `extras.xr.lightMapMoods[mood]` texture binding.
public struct XRLightMapBinding: Sendable, Equatable {
  public var texture: XRTextureState
  public var texCoord: Int
  public var intensity: Double
  public var role: XRLightMapRole

  public init(
    texture: XRTextureState,
    texCoord: Int = 1,
    intensity: Double = 1.0,
    role: XRLightMapRole = .combined
  ) {
    self.texture = texture
    self.texCoord = max(0, texCoord)
    self.intensity = intensity.isFinite ? max(0.0, intensity) : 1.0
    self.role = role
  }
}

/// glTF 2.0 sampler + `KHR_texture_transform` state (`<model-viewer>` `Sampler` parity).
public struct XRSamplerState: Sendable, Equatable {
  public static let validMinFilters: Set<Int> = [9728, 9729, 9984, 9985, 9986, 9987]
  public static let validMagFilters: Set<Int> = [9728, 9729]
  public static let validWrapModes: Set<Int> = [33071, 33648, 10497]

  public var name: String
  public private(set) var minFilter: Int
  public private(set) var magFilter: Int
  public private(set) var wrapS: Int
  public private(set) var wrapT: Int
  public private(set) var maxAnisotropy: Int
  public private(set) var rotation: Double
  public private(set) var scaleU: Double
  public private(set) var scaleV: Double
  public private(set) var offsetU: Double
  public private(set) var offsetV: Double

  public init(
    name: String = "",
    minFilter: Int = 9987,
    magFilter: Int = 9729,
    wrapS: Int = 10497,
    wrapT: Int = 10497,
    rotation: Double = 0.0,
    scaleU: Double = 1.0,
    scaleV: Double = 1.0,
    offsetU: Double = 0.0,
    offsetV: Double = 0.0,
    maxAnisotropy: Int = RenderScalePolicy.defaultTextureAnisotropy
  ) {
    self.name = name
    self.minFilter = Self.validMinFilters.contains(minFilter) ? minFilter : 9987
    self.magFilter = Self.validMagFilters.contains(magFilter) ? magFilter : 9729
    self.wrapS = Self.validWrapModes.contains(wrapS) ? wrapS : 10497
    self.wrapT = Self.validWrapModes.contains(wrapT) ? wrapT : 10497
    self.maxAnisotropy = RenderScalePolicy.clampTextureAnisotropy(maxAnisotropy)
    self.rotation = rotation.isFinite ? rotation : 0.0
    self.scaleU = scaleU.isFinite ? scaleU : 1.0
    self.scaleV = scaleV.isFinite ? scaleV : 1.0
    self.offsetU = offsetU.isFinite ? offsetU : 0.0
    self.offsetV = offsetV.isFinite ? offsetV : 0.0
  }

  /// Effective sampler anisotropy (`1` for nearest / non-mipmapped filters, else clamped to `[1, deviceMax]`).
  public func effectiveMaxAnisotropy(deviceMax: Int = RenderScalePolicy.maxTextureAnisotropy) -> Int {
    guard RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: minFilter, magFilter: magFilter)
    else { return 1 }
    return RenderScalePolicy.effectiveTextureAnisotropy(requested: maxAnisotropy, deviceMax: deviceMax)
  }

  @discardableResult
  public mutating func setMaxAnisotropy(_ value: Int) -> Bool {
    guard value > 0 else { return false }
    maxAnisotropy = RenderScalePolicy.clampTextureAnisotropy(value)
    return true
  }

  /// True when any `KHR_texture_transform` field differs from glTF identity.
  public var hasTextureTransform: Bool {
    rotation != 0.0 || scaleU != 1.0 || scaleV != 1.0 || offsetU != 0.0 || offsetV != 0.0
  }

  @discardableResult
  public mutating func setMinFilter(_ filter: Int) -> Bool {
    guard Self.validMinFilters.contains(filter) else { return false }
    minFilter = filter
    return true
  }

  @discardableResult
  public mutating func setMagFilter(_ filter: Int) -> Bool {
    guard Self.validMagFilters.contains(filter) else { return false }
    magFilter = filter
    return true
  }

  @discardableResult
  public mutating func setWrapS(_ mode: Int) -> Bool {
    guard Self.validWrapModes.contains(mode) else { return false }
    wrapS = mode
    return true
  }

  @discardableResult
  public mutating func setWrapT(_ mode: Int) -> Bool {
    guard Self.validWrapModes.contains(mode) else { return false }
    wrapT = mode
    return true
  }

  public mutating func setRotation(_ radians: Double?) {
    if let r = radians, r.isFinite {
      rotation = r
    } else {
      rotation = 0.0
    }
  }

  public mutating func setScale(u: Double, v: Double) {
    scaleU = u.isFinite ? u : 1.0
    scaleV = v.isFinite ? v : 1.0
  }

  public mutating func resetScale() {
    scaleU = 1.0
    scaleV = 1.0
  }

  public mutating func setOffset(u: Double, v: Double) {
    offsetU = u.isFinite ? u : 0.0
    offsetV = v.isFinite ? v : 0.0
  }

  public mutating func resetOffset() {
    offsetU = 0.0
    offsetV = 0.0
  }
}

/// glTF 2.0 image metadata (`<model-viewer>` `Image` parity).
public struct XRImageState: Sendable, Equatable {
  public var name: String
  public var uri: String?
  public var bufferView: Int?
  public var mimeType: String?

  public init(
    name: String = "",
    uri: String? = nil,
    bufferView: Int? = nil,
    mimeType: String? = nil
  ) {
    self.name = name
    self.uri = uri
    self.bufferView = bufferView
    self.mimeType = mimeType
  }

  /// `"external"` when backed by a URI (without `bufferView`), otherwise `"embedded"`.
  public var type: String {
    (uri != nil && bufferView == nil) ? "external" : "embedded"
  }
}

/// Texture binding pairing a `XRSamplerState`, `XRImageState`, and glTF UV set (`texCoord`).
public struct XRTextureState: Sendable, Equatable {
  public var name: String
  public var sampler: XRSamplerState
  public var source: XRImageState
  public var texCoord: Int

  public init(
    name: String = "",
    sampler: XRSamplerState = XRSamplerState(),
    source: XRImageState = XRImageState(),
    texCoord: Int = 0
  ) {
    self.name = name
    self.sampler = sampler
    self.source = source
    self.texCoord = max(0, texCoord)
  }
}

/// Per-material texture slot bindings (`TextureInfo` + `MOZ_lightmap` parity).
public struct XRMaterialTextureSlots: Sendable, Equatable {
  public var slots: [XRTextureSlot: XRTextureState]
  public var lightMapIntensity: Double
  public var lightMapTexCoord: Int
  public var lightMapRole: XRLightMapRole
  public var lightMapMoods: [String: XRTextureState]
  public var lightMapMoodBindings: [String: XRLightMapBinding]
  /// Optional additive electric lightmap (`extras.xr.lightMapElectric`), modulated with `.electric`.
  public var lightMapElectric: XRLightMapBinding?
  /// Validated deferred procedural preset recipe (`extras.xr.material` with `deferred: true`), if any.
  public var deferredProceduralRecipe: XRDeferredProceduralRecipe?

  public init(
    slots: [XRTextureSlot: XRTextureState] = [:],
    lightMapIntensity: Double = 1.0,
    lightMapTexCoord: Int = 1,
    lightMapMoods: [String: XRTextureState] = [:],
    lightMapMoodBindings: [String: XRLightMapBinding] = [:],
    deferredProceduralRecipe: XRDeferredProceduralRecipe? = nil,
    lightMapRole: XRLightMapRole = .combined,
    lightMapElectric: XRLightMapBinding? = nil
  ) {
    self.slots = slots
    self.lightMapIntensity = lightMapIntensity.isFinite ? max(0.0, lightMapIntensity) : 1.0
    self.lightMapTexCoord = max(0, lightMapTexCoord)
    self.lightMapRole = lightMapRole
    self.lightMapMoods = lightMapMoods
    self.lightMapMoodBindings = lightMapMoodBindings
    self.lightMapElectric = lightMapElectric
    self.deferredProceduralRecipe = deferredProceduralRecipe
  }

  private func lookupLightMapMood(_ key: String) -> XRLightMapBinding? {
    func withRole(_ b: XRLightMapBinding) -> XRLightMapBinding {
      XRLightMapBinding(
        texture: b.texture,
        texCoord: b.texCoord,
        intensity: b.intensity,
        role: b.role != .combined ? b.role : lightMapRole
      )
    }
    if let exact = lightMapMoodBindings[key] {
      return withRole(exact)
    }
    let lower = key.lowercased()
    if let ciKey = lightMapMoodBindings.keys.sorted().first(where: { $0.lowercased() == lower }),
      let ci = lightMapMoodBindings[ciKey]
    {
      return withRole(ci)
    }
    if let tex = lightMapMoods[key]
      ?? lightMapMoods.keys.sorted().first(where: { $0.lowercased() == lower }).flatMap({
        lightMapMoods[$0]
      })
    {
      return XRLightMapBinding(
        texture: tex,
        texCoord: lightMapTexCoord,
        intensity: lightMapIntensity,
        role: lightMapRole
      )
    }
    return nil
  }

  /// Resolves the active lightmap binding for `mood`, falling back to base `MOZ_lightmap`
  /// when `mood` is `nil`, empty, `"off"`, `"none"`, `"false"`, or unlisted.
  public func activeLightMap(forMood mood: String?) -> XRLightMapBinding? {
    if let raw = mood {
      let key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      let lower = key.lowercased()
      if !key.isEmpty && lower != "off" && lower != "none" && lower != "false",
        let hit = lookupLightMapMood(key)
      {
        return hit
      }
    }
    guard let base = slots[.lightMap] else { return nil }
    return XRLightMapBinding(
      texture: base,
      texCoord: lightMapTexCoord,
      intensity: lightMapIntensity,
      role: lightMapRole
    )
  }

  /// Resolves the active lightmap binding modulated by a continuous `DaylightState`
  /// (`sky-ambient` / `electric` / `combined` + `lightMapIntensityScale`).
  /// When `daylight` is present and `mood` is `nil`, empty, or a numeric hour (not `"off"`/
  /// `"none"`/`"false"` or an explicit named mood), selects the first matching solar phase
  /// candidate from `DaylightController.inferSolarLightMapMoods`.
  /// Returns the unscaled active binding when `daylight` is `nil`.
  public func effectiveLightMap(
    forMood mood: String?,
    daylight: DaylightState?,
    lampsMode: DaylightLampsMode = .auto
  ) -> XRLightMapBinding? {
    let key = mood?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let lower = key.lowercased()
    let isExplicitOff = lower == "off" || lower == "none" || lower == "false"
    let isNumeric = !key.isEmpty && (Double(key)?.isFinite == true)
    var inferred: XRLightMapBinding? = nil
    if let state = daylight, !isExplicitOff, key.isEmpty || isNumeric {
      for candidate in DaylightController.inferSolarLightMapMoods(
        elevationDeg: state.elevationDeg, hour: state.hour)
      {
        if let hit = lookupLightMapMood(candidate) {
          inferred = hit
          break
        }
      }
    }
    guard var binding = inferred ?? activeLightMap(forMood: mood) else { return nil }
    guard let state = daylight else { return binding }
    binding.intensity = DaylightController.computeEffectiveLightmapIntensity(
      baseIntensity: binding.intensity,
      role: binding.role,
      skyAmbientFactor: Double(state.skyAmbientFactor),
      autoLampFactor: Double(state.autoLampFactor),
      daylightLampsMode: lampsMode,
      moodScale: Double(state.lightMapIntensityScale)
    )
    return binding
  }

  /// Resolves the optional additive `extras.xr.lightMapElectric` binding modulated with
  /// `.electric` under a continuous `DaylightState`.
  /// Returns the unscaled binding (sanitized, role = `.electric`) when `daylight` is `nil`.
  public func effectiveElectricLightMap(
    daylight: DaylightState?,
    lampsMode: DaylightLampsMode = .auto
  ) -> XRLightMapBinding? {
    guard let raw = lightMapElectric else { return nil }
    var binding = XRLightMapBinding(
      texture: raw.texture,
      texCoord: max(0, raw.texCoord),
      intensity: raw.intensity.isFinite ? max(0.0, raw.intensity) : 1.0,
      role: .electric
    )
    guard let state = daylight else { return binding }
    binding.intensity = DaylightController.computeEffectiveLightmapIntensity(
      baseIntensity: binding.intensity,
      role: .electric,
      skyAmbientFactor: Double(state.skyAmbientFactor),
      autoLampFactor: Double(state.autoLampFactor),
      daylightLampsMode: lampsMode,
      moodScale: Double(state.lightMapIntensityScale)
    )
    return binding
  }

  public func texture(for slot: XRTextureSlot) -> XRTextureState? {
    slots[slot]
  }

  public mutating func setTexture(_ texture: XRTextureState?, for slot: XRTextureSlot) {
    slots[slot] = texture
  }

  /// Parses per-material texture, sampler, image, and `KHR_texture_transform` state from glTF JSON.
  public static func parseFromGLTF(
    _ root: [String: Any],
    maxMaterials: Int? = nil
  ) -> [XRMaterialTextureSlots] {
    let rawMats = XRJSON.array(root["materials"]) ?? []
    let rawTexs = XRJSON.array(root["textures"]) ?? []
    let rawSmps = XRJSON.array(root["samplers"]) ?? []
    let rawImgs = XRJSON.array(root["images"]) ?? []

    func parseSlot(_ obj: [String: Any]?, defaultTexCoord: Int = 0) -> XRTextureState? {
      guard let obj = obj,
        let texIdx = XRJSON.number(obj["index"]).flatMap({ Int(exactly: $0) }),
        texIdx >= 0, texIdx < rawTexs.count,
        let texObj = XRJSON.object(rawTexs[texIdx])
      else { return nil }

      var sampler = XRSamplerState()
      if let smpIdx = XRJSON.number(texObj["sampler"]).flatMap({ Int(exactly: $0) }),
        smpIdx >= 0, smpIdx < rawSmps.count,
        let smpObj = XRJSON.object(rawSmps[smpIdx])
      {
        sampler.name = XRJSON.string(smpObj["name"]) ?? ""
        if let v = XRJSON.number(smpObj["minFilter"]).flatMap({ Int(exactly: $0) }) {
          sampler.setMinFilter(v)
        }
        if let v = XRJSON.number(smpObj["magFilter"]).flatMap({ Int(exactly: $0) }) {
          sampler.setMagFilter(v)
        }
        if let v = XRJSON.number(smpObj["wrapS"]).flatMap({ Int(exactly: $0) }) {
          sampler.setWrapS(v)
        }
        if let v = XRJSON.number(smpObj["wrapT"]).flatMap({ Int(exactly: $0) }) {
          sampler.setWrapT(v)
        }
      }

      var slotTexCoord = defaultTexCoord
      if let rawTc = XRJSON.number(obj["texCoord"]).flatMap({ Int(exactly: $0) }), rawTc >= 0 {
        slotTexCoord = rawTc
      }
      if let exts = XRJSON.object(obj["extensions"]),
        let tf = XRJSON.object(exts["KHR_texture_transform"])
      {
        if let xtTc = XRJSON.number(tf["texCoord"]).flatMap({ Int(exactly: $0) }), xtTc >= 0 {
          slotTexCoord = xtTc
        }
        if let rot = XRJSON.number(tf["rotation"]) {
          sampler.setRotation(rot)
        }
        if let sc = XRJSON.array(tf["scale"]), sc.count >= 2,
          let su = XRJSON.number(sc[0]), let sv = XRJSON.number(sc[1])
        {
          sampler.setScale(u: su, v: sv)
        }
        if let off = XRJSON.array(tf["offset"]), off.count >= 2,
          let ou = XRJSON.number(off[0]), let ov = XRJSON.number(off[1])
        {
          sampler.setOffset(u: ou, v: ov)
        }
      }

      var image = XRImageState()
      let texExts = XRJSON.object(texObj["extensions"])
      let extImgIdx =
        XRJSON.object(texExts?["EXT_texture_webp"])
          .flatMap { XRJSON.number($0["source"]) }
          .flatMap { Int(exactly: $0) }
        ?? XRJSON.object(texExts?["KHR_texture_basisu"])
          .flatMap { XRJSON.number($0["source"]) }
          .flatMap { Int(exactly: $0) }
      let resolvedImgIdx =
        (extImgIdx.flatMap { ($0 >= 0 && $0 < rawImgs.count) ? $0 : nil })
        ?? XRJSON.number(texObj["source"]).flatMap { Int(exactly: $0) }
      if let imgIdx = resolvedImgIdx,
        imgIdx >= 0, imgIdx < rawImgs.count,
        let imgObj = XRJSON.object(rawImgs[imgIdx])
      {
        image = XRImageState(
          name: XRJSON.string(imgObj["name"]) ?? "",
          uri: XRJSON.string(imgObj["uri"]),
          bufferView: XRJSON.number(imgObj["bufferView"]).flatMap { Int(exactly: $0) },
          mimeType: XRJSON.string(imgObj["mimeType"])
        )
      }

      return XRTextureState(
        name: XRJSON.string(texObj["name"]) ?? "",
        sampler: sampler,
        source: image,
        texCoord: slotTexCoord
      )
    }

    var matsWithTexCoord1: Set<Int> = []
    if let rawMeshes = XRJSON.array(root["meshes"]) {
      for rawMesh in rawMeshes {
        guard let meshObj = XRJSON.object(rawMesh),
          let prims = XRJSON.array(meshObj["primitives"])
        else { continue }
        for rawPrim in prims {
          guard let primObj = XRJSON.object(rawPrim),
            let attrs = XRJSON.object(primObj["attributes"]),
            attrs["TEXCOORD_1"] != nil,
            let mi = XRJSON.number(primObj["material"]).flatMap({ Int(exactly: $0) }),
            mi >= 0
          else { continue }
          matsWithTexCoord1.insert(mi)
        }
      }
    }

    let limit = max(0, min(rawMats.count, maxMaterials ?? rawMats.count))
    var result: [XRMaterialTextureSlots] = []
    result.reserveCapacity(limit)
    for (matIdx, raw) in rawMats.prefix(limit).enumerated() {
      var matSlots = XRMaterialTextureSlots()
      let defaultLmTc = matsWithTexCoord1.contains(matIdx) ? 1 : 0
      matSlots.lightMapTexCoord = defaultLmTc
      if let m = XRJSON.object(raw) {
        if let pbr = XRJSON.object(m["pbrMetallicRoughness"]) {
          matSlots.setTexture(parseSlot(XRJSON.object(pbr["baseColorTexture"])), for: .baseColor)
          matSlots.setTexture(
            parseSlot(XRJSON.object(pbr["metallicRoughnessTexture"])),
            for: .metallicRoughness
          )
        }
        matSlots.setTexture(parseSlot(XRJSON.object(m["normalTexture"])), for: .normal)
        matSlots.setTexture(parseSlot(XRJSON.object(m["occlusionTexture"])), for: .occlusion)
        matSlots.setTexture(parseSlot(XRJSON.object(m["emissiveTexture"])), for: .emissive)
        if let exts = XRJSON.object(m["extensions"]) {
          if let cc = XRJSON.object(exts["KHR_materials_clearcoat"]) {
            matSlots.setTexture(parseSlot(XRJSON.object(cc["clearcoatTexture"])), for: .clearcoat)
            matSlots.setTexture(
              parseSlot(XRJSON.object(cc["clearcoatRoughnessTexture"])),
              for: .clearcoatRoughness
            )
            matSlots.setTexture(
              parseSlot(XRJSON.object(cc["clearcoatNormalTexture"])),
              for: .clearcoatNormal
            )
          }
          if let sh = XRJSON.object(exts["KHR_materials_sheen"]) {
            matSlots.setTexture(parseSlot(XRJSON.object(sh["sheenColorTexture"])), for: .sheenColor)
            matSlots.setTexture(
              parseSlot(XRJSON.object(sh["sheenRoughnessTexture"])),
              for: .sheenRoughness
            )
          }
          if let tr = XRJSON.object(exts["KHR_materials_transmission"]) {
            matSlots.setTexture(
              parseSlot(XRJSON.object(tr["transmissionTexture"])),
              for: .transmission
            )
          }
          if let vol = XRJSON.object(exts["KHR_materials_volume"]) {
            matSlots.setTexture(parseSlot(XRJSON.object(vol["thicknessTexture"])), for: .thickness)
          }
          if let sp = XRJSON.object(exts["KHR_materials_specular"]) {
            matSlots.setTexture(parseSlot(XRJSON.object(sp["specularTexture"])), for: .specular)
            matSlots.setTexture(
              parseSlot(XRJSON.object(sp["specularColorTexture"])),
              for: .specularColor
            )
          }
          if let ir = XRJSON.object(exts["KHR_materials_iridescence"]) {
            matSlots.setTexture(
              parseSlot(XRJSON.object(ir["iridescenceTexture"])),
              for: .iridescence
            )
            matSlots.setTexture(
              parseSlot(XRJSON.object(ir["iridescenceThicknessTexture"])),
              for: .iridescenceThickness
            )
          }
          if let an = XRJSON.object(exts["KHR_materials_anisotropy"]) {
            matSlots.setTexture(parseSlot(XRJSON.object(an["anisotropyTexture"])), for: .anisotropy)
          }
          if let lm = XRJSON.object(exts["MOZ_lightmap"]) {
            if let lmTex = parseSlot(lm, defaultTexCoord: defaultLmTc) {
              matSlots.setTexture(lmTex, for: .lightMap)
              matSlots.lightMapTexCoord = lmTex.texCoord
              if let intensity = XRJSON.number(lm["intensity"]), intensity.isFinite {
                matSlots.lightMapIntensity = max(0.0, intensity)
              } else {
                matSlots.lightMapIntensity = 1.0
              }
            }
          }
        }
        if let extras = XRJSON.object(m["extras"]),
          let xr = XRJSON.object(extras["xr"])
        {
          matSlots.lightMapRole = XRLightMapRole.parse(
            XRJSON.string(xr["lightMapRole"]) ?? XRJSON.string(xr["light_map_role"])
          )
          if let moodsObj = XRJSON.object(xr["lightMapMoods"]) {
            var count = 0
            for moodName in moodsObj.keys.sorted() {
              if count >= 16 || moodName.isEmpty || moodName == "__proto__"
                || moodName == "constructor" || moodName == "prototype"
              {
                continue
              }
              guard let mDef = XRJSON.object(moodsObj[moodName]),
                let mTex = parseSlot(mDef, defaultTexCoord: defaultLmTc)
              else { continue }
              let tc = mTex.texCoord
              let intensity: Double
              if let rawInt = XRJSON.number(mDef["intensity"]), rawInt.isFinite {
                intensity = max(0.0, rawInt)
              } else {
                intensity = matSlots.lightMapIntensity
              }
              matSlots.lightMapMoods[moodName] = mTex
              matSlots.lightMapMoodBindings[moodName] = XRLightMapBinding(
                texture: mTex,
                texCoord: tc,
                intensity: intensity,
                role: matSlots.lightMapRole
              )
              count += 1
            }
          }
          if let elDef = XRJSON.object(xr["lightMapElectric"]),
            let elTex = parseSlot(elDef, defaultTexCoord: defaultLmTc)
          {
            let intensity: Double
            if let rawInt = XRJSON.number(elDef["intensity"]), rawInt.isFinite {
              intensity = max(0.0, rawInt)
            } else {
              intensity = 1.0
            }
            matSlots.lightMapElectric = XRLightMapBinding(
              texture: elTex,
              texCoord: elTex.texCoord,
              intensity: intensity,
              role: .electric
            )
          }
        }
        matSlots.deferredProceduralRecipe = XRDeferredProceduralRecipe.parse(
          fromMaterialExtras: XRJSON.object(m["extras"])
        )
      }
      result.append(matSlots)
    }
    return result
  }
}

/// Khronos PBR Next material extension scalar and color properties (`<model-viewer>` `Material` parity).
public struct XRMaterialExtensionsState: Sendable, Equatable {
  public var emissiveStrength: Float
  public var clearcoatFactor: Float
  public var clearcoatRoughnessFactor: Float
  public var clearcoatNormalScale: Float
  public var ior: Float
  public var sheenColorFactor: SIMD3<Float>
  public var sheenRoughnessFactor: Float
  public var transmissionFactor: Float
  public var thicknessFactor: Float
  public var attenuationDistance: Float
  public var attenuationColor: SIMD3<Float>
  public var specularFactor: Float
  public var specularColorFactor: SIMD3<Float>
  public var iridescenceFactor: Float
  public var iridescenceIor: Float
  public var iridescenceThicknessMinimum: Float
  public var iridescenceThicknessMaximum: Float
  public var anisotropyStrength: Float
  public var anisotropyRotation: Float

  public init(
    emissiveStrength: Float = 1.0,
    clearcoatFactor: Float = 0.0,
    clearcoatRoughnessFactor: Float = 0.0,
    clearcoatNormalScale: Float = 1.0,
    ior: Float = 1.5,
    sheenColorFactor: SIMD3<Float> = SIMD3<Float>(0, 0, 0),
    sheenRoughnessFactor: Float = 0.0,
    transmissionFactor: Float = 0.0,
    thicknessFactor: Float = 0.0,
    attenuationDistance: Float = .infinity,
    attenuationColor: SIMD3<Float> = SIMD3<Float>(1, 1, 1),
    specularFactor: Float = 1.0,
    specularColorFactor: SIMD3<Float> = SIMD3<Float>(1, 1, 1),
    iridescenceFactor: Float = 0.0,
    iridescenceIor: Float = 1.3,
    iridescenceThicknessMinimum: Float = 100.0,
    iridescenceThicknessMaximum: Float = 400.0,
    anisotropyStrength: Float = 0.0,
    anisotropyRotation: Float = 0.0
  ) {
    self.emissiveStrength = emissiveStrength
    self.clearcoatFactor = clearcoatFactor
    self.clearcoatRoughnessFactor = clearcoatRoughnessFactor
    self.clearcoatNormalScale = clearcoatNormalScale
    self.ior = ior
    self.sheenColorFactor = sheenColorFactor
    self.sheenRoughnessFactor = sheenRoughnessFactor
    self.transmissionFactor = transmissionFactor
    self.thicknessFactor = thicknessFactor
    self.attenuationDistance = attenuationDistance
    self.attenuationColor = attenuationColor
    self.specularFactor = specularFactor
    self.specularColorFactor = specularColorFactor
    self.iridescenceFactor = iridescenceFactor
    self.iridescenceIor = iridescenceIor
    self.iridescenceThicknessMinimum = iridescenceThicknessMinimum
    self.iridescenceThicknessMaximum = iridescenceThicknessMaximum
    self.anisotropyStrength = anisotropyStrength
    self.anisotropyRotation = anisotropyRotation
  }

  private static func isFiniteVec3(_ v: SIMD3<Float>) -> Bool {
    v.x.isFinite && v.y.isFinite && v.z.isFinite
  }

  private static func clampUnit(_ v: Float) -> Float {
    min(1.0, max(0.0, v))
  }

  public mutating func setEmissiveStrength(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    emissiveStrength = value
  }

  public mutating func setClearcoatFactor(_ value: Float) {
    guard value.isFinite else { return }
    clearcoatFactor = Self.clampUnit(value)
  }

  public mutating func setClearcoatRoughnessFactor(_ value: Float) {
    guard value.isFinite else { return }
    clearcoatRoughnessFactor = Self.clampUnit(value)
  }

  public mutating func setClearcoatNormalScale(_ value: Float) {
    guard value.isFinite else { return }
    clearcoatNormalScale = value
  }

  public mutating func setIor(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    ior = value
  }

  public mutating func setSheenColorFactor(_ rgb: SIMD3<Float>) {
    guard Self.isFiniteVec3(rgb) else { return }
    sheenColorFactor = rgb
  }

  public mutating func setSheenRoughnessFactor(_ value: Float) {
    guard value.isFinite else { return }
    sheenRoughnessFactor = Self.clampUnit(value)
  }

  public mutating func setTransmissionFactor(_ value: Float) {
    guard value.isFinite else { return }
    transmissionFactor = Self.clampUnit(value)
  }

  public mutating func setThicknessFactor(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    thicknessFactor = value
  }

  public mutating func setAttenuationDistance(_ value: Float) {
    guard !value.isNaN, value > 0 else { return }
    attenuationDistance = value
  }

  public mutating func setAttenuationColor(_ rgb: SIMD3<Float>) {
    guard Self.isFiniteVec3(rgb) else { return }
    attenuationColor = rgb
  }

  public mutating func setSpecularFactor(_ value: Float) {
    guard value.isFinite else { return }
    specularFactor = Self.clampUnit(value)
  }

  public mutating func setSpecularColorFactor(_ rgb: SIMD3<Float>) {
    guard Self.isFiniteVec3(rgb) else { return }
    specularColorFactor = rgb
  }

  public mutating func setIridescenceFactor(_ value: Float) {
    guard value.isFinite else { return }
    iridescenceFactor = Self.clampUnit(value)
  }

  public mutating func setIridescenceIor(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    iridescenceIor = value
  }

  public mutating func setIridescenceThicknessMinimum(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    iridescenceThicknessMinimum = value
  }

  public mutating func setIridescenceThicknessMaximum(_ value: Float) {
    guard value.isFinite, value >= 0 else { return }
    iridescenceThicknessMaximum = value
  }

  public mutating func setAnisotropyStrength(_ value: Float) {
    guard value.isFinite else { return }
    anisotropyStrength = Self.clampUnit(value)
  }

  public mutating func setAnisotropyRotation(_ value: Float) {
    guard value.isFinite else { return }
    anisotropyRotation = value
  }

  private static func parseRGB(_ raw: Any?, fallback: SIMD3<Float>) -> SIMD3<Float> {
    guard let arr = XRJSON.array(raw), arr.count >= 3,
      let r = XRJSON.number(arr[0]), r.isFinite,
      let g = XRJSON.number(arr[1]), g.isFinite,
      let b = XRJSON.number(arr[2]), b.isFinite
    else { return fallback }
    return SIMD3<Float>(Float(r), Float(g), Float(b))
  }

  /// Parses all 9 Khronos PBR Next material extensions from a single glTF material dictionary.
  public static func parseMaterial(_ materialObject: [String: Any]) -> XRMaterialExtensionsState {
    var state = XRMaterialExtensionsState()
    guard let exts = XRJSON.object(materialObject["extensions"]) else { return state }

    if let es = XRJSON.object(exts["KHR_materials_emissive_strength"]),
      let v = XRJSON.number(es["emissiveStrength"])
    {
      state.setEmissiveStrength(Float(v))
    }
    if let cc = XRJSON.object(exts["KHR_materials_clearcoat"]) {
      if let v = XRJSON.number(cc["clearcoatFactor"]) { state.setClearcoatFactor(Float(v)) }
      if let v = XRJSON.number(cc["clearcoatRoughnessFactor"]) {
        state.setClearcoatRoughnessFactor(Float(v))
      }
      if let nTex = XRJSON.object(cc["clearcoatNormalTexture"]),
        let sc = XRJSON.number(nTex["scale"])
      {
        state.setClearcoatNormalScale(Float(sc))
      }
    }
    if let iorExt = XRJSON.object(exts["KHR_materials_ior"]),
      let v = XRJSON.number(iorExt["ior"])
    {
      state.setIor(Float(v))
    }
    if let sh = XRJSON.object(exts["KHR_materials_sheen"]) {
      state.setSheenColorFactor(parseRGB(sh["sheenColorFactor"], fallback: state.sheenColorFactor))
      if let v = XRJSON.number(sh["sheenRoughnessFactor"]) {
        state.setSheenRoughnessFactor(Float(v))
      }
    }
    if let tr = XRJSON.object(exts["KHR_materials_transmission"]),
      let v = XRJSON.number(tr["transmissionFactor"])
    {
      state.setTransmissionFactor(Float(v))
    }
    if let vol = XRJSON.object(exts["KHR_materials_volume"]) {
      if let v = XRJSON.number(vol["thicknessFactor"]) { state.setThicknessFactor(Float(v)) }
      if let v = XRJSON.number(vol["attenuationDistance"]) {
        state.setAttenuationDistance(Float(v))
      }
      state.setAttenuationColor(parseRGB(vol["attenuationColor"], fallback: state.attenuationColor))
    }
    if let sp = XRJSON.object(exts["KHR_materials_specular"]) {
      if let v = XRJSON.number(sp["specularFactor"]) { state.setSpecularFactor(Float(v)) }
      state.setSpecularColorFactor(
        parseRGB(sp["specularColorFactor"], fallback: state.specularColorFactor)
      )
    }
    if let ir = XRJSON.object(exts["KHR_materials_iridescence"]) {
      if let v = XRJSON.number(ir["iridescenceFactor"]) { state.setIridescenceFactor(Float(v)) }
      if let v = XRJSON.number(ir["iridescenceIor"]) { state.setIridescenceIor(Float(v)) }
      if let v = XRJSON.number(ir["iridescenceThicknessMinimum"]) {
        state.setIridescenceThicknessMinimum(Float(v))
      }
      if let v = XRJSON.number(ir["iridescenceThicknessMaximum"]) {
        state.setIridescenceThicknessMaximum(Float(v))
      }
    }
    if let an = XRJSON.object(exts["KHR_materials_anisotropy"]) {
      if let v = XRJSON.number(an["anisotropyStrength"]) { state.setAnisotropyStrength(Float(v)) }
      if let v = XRJSON.number(an["anisotropyRotation"]) { state.setAnisotropyRotation(Float(v)) }
    }
    return state
  }

  /// Parses all 9 Khronos PBR Next material extensions across the glTF `materials` array.
  public static func parseFromGLTF(
    _ root: [String: Any],
    maxMaterials: Int? = nil
  ) -> [XRMaterialExtensionsState] {
    let rawMats = XRJSON.array(root["materials"]) ?? []
    let limit = max(0, min(rawMats.count, maxMaterials ?? rawMats.count))
    var out: [XRMaterialExtensionsState] = []
    out.reserveCapacity(limit)
    for raw in rawMats.prefix(limit) {
      if let m = XRJSON.object(raw) {
        out.append(parseMaterial(m))
      } else {
        out.append(XRMaterialExtensionsState())
      }
    }
    return out
  }
}

/// Scene-level atmosphere metadata (`fog`, `sky`, `solar`) parsed from `scenes[scene].extras.xr`
/// (with fallback to `asset.extras.xr`).
public struct XRSceneEnvironmentState: Equatable, Sendable {
  public var fog: XRFogOptions?
  public var sky: XRSkyOptions?
  public var solar: XRSolarOptions?

  public init(fog: XRFogOptions? = nil, sky: XRSkyOptions? = nil, solar: XRSolarOptions? = nil) {
    self.fog = fog
    self.sky = sky
    self.solar = solar
  }

  public static func parseFromGLTF(_ root: [String: Any]) -> XRSceneEnvironmentState {
    var sceneXr: [String: Any]?
    if let scenes = XRJSON.array(root["scenes"]), !scenes.isEmpty {
      let rawIdx = XRJSON.number(root["scene"]).flatMap { $0.isFinite ? $0 : nil } ?? 0.0
      let clamped = Int(max(0.0, min(Double(scenes.count - 1), rawIdx.rounded(.towardZero))))
      let sObj = XRJSON.object(scenes[clamped])
      sceneXr = XRJSON.object(XRJSON.object(sObj?["extras"])?["xr"])
    }
    let assetXr = XRJSON.object(XRJSON.object(XRJSON.object(root["asset"])?["extras"])?["xr"])
    return XRSceneEnvironmentState(
      fog: DaylightController.parseFog(fromXR: sceneXr)
        ?? DaylightController.parseFog(fromXR: assetXr),
      sky: DaylightController.parseSky(fromXR: sceneXr)
        ?? DaylightController.parseSky(fromXR: assetXr),
      solar: DaylightController.parseSolar(fromXR: sceneXr)
        ?? DaylightController.parseSolar(fromXR: assetXr)
    )
  }
}
