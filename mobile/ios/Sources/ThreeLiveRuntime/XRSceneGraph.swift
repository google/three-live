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

/// Material texture slot matching `<model-viewer>` / glTF 2.0 `TextureInfo` slots.
public enum XRTextureSlot: String, Sendable, CaseIterable, Hashable {
  case baseColor
  case metallicRoughness
  case normal
  case occlusion
  case emissive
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
    offsetV: Double = 0.0
  ) {
    self.name = name
    self.minFilter = Self.validMinFilters.contains(minFilter) ? minFilter : 9987
    self.magFilter = Self.validMagFilters.contains(magFilter) ? magFilter : 9729
    self.wrapS = Self.validWrapModes.contains(wrapS) ? wrapS : 10497
    self.wrapT = Self.validWrapModes.contains(wrapT) ? wrapT : 10497
    self.rotation = rotation.isFinite ? rotation : 0.0
    self.scaleU = scaleU.isFinite ? scaleU : 1.0
    self.scaleV = scaleV.isFinite ? scaleV : 1.0
    self.offsetU = offsetU.isFinite ? offsetU : 0.0
    self.offsetV = offsetV.isFinite ? offsetV : 0.0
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

/// Texture binding pairing a `XRSamplerState` and `XRImageState` (`<model-viewer>` `Texture` parity).
public struct XRTextureState: Sendable, Equatable {
  public var name: String
  public var sampler: XRSamplerState
  public var source: XRImageState

  public init(
    name: String = "",
    sampler: XRSamplerState = XRSamplerState(),
    source: XRImageState = XRImageState()
  ) {
    self.name = name
    self.sampler = sampler
    self.source = source
  }
}

/// Per-material texture slot bindings (`TextureInfo` parity).
public struct XRMaterialTextureSlots: Sendable, Equatable {
  public var slots: [XRTextureSlot: XRTextureState]

  public init(slots: [XRTextureSlot: XRTextureState] = [:]) {
    self.slots = slots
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

    func parseSlot(_ obj: [String: Any]?) -> XRTextureState? {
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

      if let exts = XRJSON.object(obj["extensions"]),
        let tf = XRJSON.object(exts["KHR_texture_transform"])
      {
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
      if let imgIdx = XRJSON.number(texObj["source"]).flatMap({ Int(exactly: $0) }),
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
        source: image
      )
    }

    let limit = max(0, min(rawMats.count, maxMaterials ?? rawMats.count))
    var result: [XRMaterialTextureSlots] = []
    result.reserveCapacity(limit)
    for raw in rawMats.prefix(limit) {
      var matSlots = XRMaterialTextureSlots()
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
      }
      result.append(matSlots)
    }
    return result
  }
}
