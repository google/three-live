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

/// Runtime evaluator for glTF 2.0 `KHR_animation_pointer` channels (visibility, PBR material
/// factors, emissive strength, baseColorTexture UV offset, punctual light intensity/color) and
/// morph target `weights` channels.
///
/// Matches Web (`khr-animation-pointer.ts`), Android (`KhrAnimationPointerPlayer.kt`), and Rust
/// (`glb.rs`/`sim.rs`) interpolation semantics (`STEP`, `LINEAR`, `CUBICSPLINE`).
public final class KhrAnimationPointerPlayer {
  public enum Interpolation: String, Sendable, Equatable {
    case step = "STEP"
    case linear = "LINEAR"
    case cubicspline = "CUBICSPLINE"
  }

  public enum ChannelKind: Sendable, Equatable {
    case nodeVisibility
    case matBaseColor
    case matRoughness
    case matMetallic
    case matEmissive
    case matEmissiveStrength
    case matBaseTexOffset
    case lightIntensity
    case lightColor
    case nodeMorphWeights
  }

  public struct Channel: Sendable {
    public let pointer: String
    public let kind: ChannelKind
    public let targetIndex: Int
    public let components: Int
    public let interpolation: Interpolation
    public let times: [Float]
    public let values: [Float]

    public init(
      pointer: String,
      kind: ChannelKind,
      targetIndex: Int,
      components: Int,
      interpolation: Interpolation,
      times: [Float],
      values: [Float]
    ) {
      self.pointer = pointer
      self.kind = kind
      self.targetIndex = targetIndex
      self.components = components
      self.interpolation = interpolation
      self.times = times
      self.values = values
    }
  }

  /// A pointer clip. `duration` spans ALL channels of the source glTF animation (TRS / weights
  /// included) so pointer tracks hold their last value until the whole clip ends. `animIndex` is
  /// the source index in `gltf.animations` (`-1` when unknown).
  public struct Clip: Sendable {
    public let name: String
    public let duration: Double
    public let channels: [Channel]
    public let animIndex: Int

    public init(name: String, duration: Double, channels: [Channel], animIndex: Int = -1) {
      self.name = name
      self.duration = duration
      self.channels = channels
      self.animIndex = animIndex
    }
  }

  public struct Sink {
    public var setNodeVisibility: ((Int, Bool) -> Void)?
    public var setMaterialBaseColor: ((Int, [Float]) -> Void)?
    public var setMaterialRoughness: ((Int, Float) -> Void)?
    public var setMaterialMetallic: ((Int, Float) -> Void)?
    public var setMaterialEmissive: ((Int, [Float]) -> Void)?
    public var setMaterialEmissiveStrength: ((Int, Float) -> Void)?
    public var setMaterialTextureOffset: ((Int, Float, Float) -> Void)?
    public var setLightIntensity: ((Int, Float) -> Void)?
    public var setLightColor: ((Int, [Float]) -> Void)?
    public var setNodeMorphWeights: ((Int, [Float]) -> Void)?

    public init() {}
  }

  public let clips: [Clip]
  public let maxDuration: Double
  /// Lossy-parse diagnostics (e.g. TL114 morph weight truncation beyond
  /// `maxMorphWeights` targets) so hosts can surface them.
  public let warnings: [String]
  private var scratch: [Float] = [Float](repeating: 0, count: 16)

  private static let glbMagic: UInt32 = 0x4654_6C67
  private static let chunkJSON: UInt32 = 0x4E4F_534A
  private static let chunkBIN: UInt32 = 0x004E_4942
  private static let maxChannels = 512
  private static let maxKeyframes = 16384
  public static let maxMorphWeights = 16
  private static let maxRawMorphTargets = 256

  public init(clips: [Clip], warnings: [String] = []) {
    self.clips = clips
    self.maxDuration = clips.map(\.duration).max() ?? 0.0
    self.warnings = warnings
  }

  /// glTF animation index applied when no clip name / index is given (the clip the host
  /// autoplays). `nil` falls back to the first parsed pointer clip.
  public var defaultAnimIndex: Int? = nil

  private func clip(forAnimIndex ai: Int) -> Clip? {
    for (i, c) in clips.enumerated() where (c.animIndex >= 0 ? c.animIndex : i) == ai {
      return c
    }
    return nil
  }

  /// Resolves the pointer clip for a glTF animation `index` or `name`. Returns `nil` (apply
  /// nothing) when that animation has no pointer channels instead of falling back to another
  /// animation's tracks.
  public func clip(named name: String? = nil, index: Int? = nil) -> Clip? {
    guard !clips.isEmpty else { return nil }
    if let i = index { return clip(forAnimIndex: i) }
    if let n = name, !n.isEmpty {
      if let found = clips.first(where: { $0.name == n }) { return found }
      if let i = Int(n), i >= 0 { return clip(forAnimIndex: i) }
      return nil
    }
    if let d = defaultAnimIndex { return clip(forAnimIndex: d) }
    return clips.first
  }

  /// Evaluates the active clip at `timeSec` and delivers updates to `sink`.
  /// When `loop` is `true` (default playback), `timeSec` wraps modulo clip duration; when `false`
  /// (scrubbing), `timeSec` clamps to `0...clip.duration` so `duration` evaluates the end frame.
  @discardableResult
  public func apply(
    at timeSec: Double,
    sink: Sink,
    name: String? = nil,
    index: Int? = nil,
    loop: Bool = true
  ) -> Bool {
    guard let clip = clip(named: name, index: index) else { return false }
    let t: Float
    if clip.duration > 1e-6 && timeSec.isFinite {
      if loop {
        let rem = timeSec.truncatingRemainder(dividingBy: clip.duration)
        t = Float(rem < 0 ? rem + clip.duration : rem)
      } else {
        t = Float(min(clip.duration, max(0.0, timeSec)))
      }
    } else {
      t = 0
    }
    var changed = false
    for ch in clip.channels {
      if scratch.count < ch.components {
        scratch = [Float](repeating: 0, count: ch.components)
      }
      Self.evaluateChannel(ch, at: t, into: &scratch)
      switch ch.kind {
      case .nodeVisibility:
        sink.setNodeVisibility?(ch.targetIndex, scratch[0] >= 0.5)
        changed = true
      case .matBaseColor:
        sink.setMaterialBaseColor?(
          ch.targetIndex,
          [scratch[0], scratch[1], scratch[2], min(1, max(0, scratch[3]))]
        )
        changed = true
      case .matRoughness:
        sink.setMaterialRoughness?(ch.targetIndex, min(1, max(0, scratch[0])))
        changed = true
      case .matMetallic:
        sink.setMaterialMetallic?(ch.targetIndex, min(1, max(0, scratch[0])))
        changed = true
      case .matEmissive:
        sink.setMaterialEmissive?(
          ch.targetIndex,
          [max(0, scratch[0]), max(0, scratch[1]), max(0, scratch[2])]
        )
        changed = true
      case .matEmissiveStrength:
        sink.setMaterialEmissiveStrength?(ch.targetIndex, max(0, scratch[0]))
        changed = true
      case .matBaseTexOffset:
        sink.setMaterialTextureOffset?(ch.targetIndex, scratch[0], scratch[1])
        changed = true
      case .lightIntensity:
        sink.setLightIntensity?(ch.targetIndex, max(0, scratch[0]))
        changed = true
      case .lightColor:
        sink.setLightColor?(
          ch.targetIndex,
          [min(1, max(0, scratch[0])), min(1, max(0, scratch[1])), min(1, max(0, scratch[2]))]
        )
        changed = true
      case .nodeMorphWeights:
        sink.setNodeMorphWeights?(ch.targetIndex, Array(scratch[0..<ch.components]))
        changed = true
      }
    }
    return changed
  }

  /// Evaluates a single channel at `timeSec` into `out` (`out.count >= ch.components`).
  public static func evaluateChannel(_ ch: Channel, at timeSec: Float, into out: inout [Float]) {
    let n = ch.times.count
    let c = ch.components
    let isCubic = ch.interpolation == .cubicspline
    func valAt(_ k: Int, _ comp: Int) -> Float {
      ch.values[(isCubic ? k * 3 + 1 : k) * c + comp]
    }
    let safeT = timeSec.isFinite ? timeSec : 0
    if n <= 1 || safeT <= ch.times[0] {
      for j in 0..<c { out[j] = valAt(0, j) }
      return
    }
    if safeT >= ch.times[n - 1] {
      for j in 0..<c { out[j] = valAt(n - 1, j) }
      return
    }
    var lo = 0
    var hi = n - 1
    while lo + 1 < hi {
      let mid = (lo + hi) >> 1
      if ch.times[mid] <= safeT { lo = mid } else { hi = mid }
    }
    if ch.interpolation == .step {
      for j in 0..<c { out[j] = valAt(lo, j) }
      return
    }
    let dt = ch.times[hi] - ch.times[lo]
    let s = dt > 1e-7 ? min(1, max(0, (safeT - ch.times[lo]) / dt)) : 0
    if !isCubic {
      for j in 0..<c {
        let v0 = valAt(lo, j)
        out[j] = v0 + (valAt(hi, j) - v0) * s
      }
      return
    }
    let s2 = s * s
    let s3 = s2 * s
    let h00 = 2 * s3 - 3 * s2 + 1
    let h10 = s3 - 2 * s2 + s
    let h01 = -2 * s3 + 3 * s2
    let h11 = s3 - s2
    for j in 0..<c {
      let v0 = ch.values[(lo * 3 + 1) * c + j]
      let outTan = ch.values[(lo * 3 + 2) * c + j]
      let inTan = ch.values[(hi * 3) * c + j]
      let v1 = ch.values[(hi * 3 + 1) * c + j]
      let v = h00 * v0 + h10 * dt * outTan + h01 * v1 + h11 * dt * inTan
      out[j] = v.isFinite ? v : v0
    }
  }

  /// Parses `KHR_animation_pointer` and morph `weights` channels from a binary `.glb` buffer.
  /// When `skipSuperseded` is `true`, clips marked `extras.supersededByInteractivity` are dropped
  /// if the file carries a (loadable) `event/onTick` graph; pass the live session state.
  public static func fromGLB(_ glb: Data, skipSuperseded: Bool = true) -> KhrAnimationPointerPlayer? {
    guard glb.count >= 20 else { return nil }
    guard readU32LE(glb, at: 0) == glbMagic, readU32LE(glb, at: 4) == 2 else { return nil }
    let totalLen = Int(readU32LE(glb, at: 8))
    guard totalLen >= 20 else { return nil }

    var offset = 12
    var jsonData: Data?
    var binData: Data?
    while offset <= glb.count - 8 {
      let chunkLen = Int(readU32LE(glb, at: offset))
      let chunkType = readU32LE(glb, at: offset + 4)
      offset += 8
      guard chunkLen >= 0, chunkLen <= glb.count - offset else { break }
      if chunkType == chunkJSON {
        jsonData = glb.subdata(in: (glb.startIndex + offset)..<(glb.startIndex + offset + chunkLen))
      } else if chunkType == chunkBIN {
        binData = glb.subdata(in: (glb.startIndex + offset)..<(glb.startIndex + offset + chunkLen))
      }
      offset += chunkLen
    }
    guard let jd = jsonData,
      let bd = binData,
      let root = (try? JSONSerialization.jsonObject(with: jd)) as? [String: Any]
    else { return nil }
    return fromGLTF(root: root, bin: bd, skipSuperseded: skipSuperseded)
  }

  private static func hasOnTickInteractivity(root: [String: Any]) -> Bool {
    guard let exts = root["extensions"] as? [String: Any],
      let inter = exts["KHR_interactivity"] as? [String: Any]
    else { return false }
    let graph: [String: Any]?
    if let graphs = inter["graphs"] as? [Any] {
      let rawGi = inter["graph"]
      let gi = (rawGi == nil || rawGi is NSNull) ? 0 : (intVal(rawGi) ?? -1)
      graph = (gi >= 0 && gi < graphs.count) ? (graphs[gi] as? [String: Any]) : nil
    } else {
      graph = inter
    }
    guard let g = graph, let nodes = g["nodes"] as? [Any] else { return false }
    // A graph the session rejects never runs, so it cannot supersede fallback clips.
    if nodes.count > XRLiveRuntimeSession.maxGraphNodes { return false }
    if ((g["variables"] as? [Any])?.count ?? 0) > XRLiveRuntimeSession.maxVariables { return false }
    let decls = (g["declarations"] as? [Any]) ?? []
    for rawNode in nodes {
      guard let n = rawNode as? [String: Any] else { continue }
      let op: String?
      if let direct = n["op"] as? String {
        op = direct
      } else if let di = intVal(n["declaration"]), di >= 0, di < decls.count,
        let d = decls[di] as? [String: Any]
      {
        op = d["op"] as? String
      } else {
        op = nil
      }
      if op == "event/onTick" { return true }
    }
    return false
  }

  /// Parses `KHR_animation_pointer` and morph `weights` channels from a parsed glTF JSON root + BIN data.
  public static func fromGLTF(
    root: [String: Any], bin: Data, skipSuperseded: Bool = true
  ) -> KhrAnimationPointerPlayer? {
    guard let anims = root["animations"] as? [Any], !anims.isEmpty,
      let accessors = root["accessors"] as? [Any],
      let bufferViews = root["bufferViews"] as? [Any]
    else { return nil }
    let hasOnTick = skipSuperseded && hasOnTickInteractivity(root: root)
    let nodes = (root["nodes"] as? [Any]) ?? []
    let meshes = (root["meshes"] as? [Any]) ?? []

    var clips: [Clip] = []
    var warnings: [String] = []
    var totalChannels = 0
    for (ai, rawAnim) in anims.enumerated() {
      guard let anim = rawAnim as? [String: Any],
        let rawChannels = anim["channels"] as? [Any],
        let rawSamplers = anim["samplers"] as? [Any]
      else { continue }
      if hasOnTick, let extras = anim["extras"] as? [String: Any],
        XRJSON.bool(extras["supersededByInteractivity"]) == true
      {
        continue
      }
      var channels: [Channel] = []
      var duration = 0.0
      for rawCh in rawChannels {
        guard let ch = rawCh as? [String: Any],
          let sampIdx = intVal(ch["sampler"]), sampIdx >= 0, sampIdx < rawSamplers.count,
          let samp = rawSamplers[sampIdx] as? [String: Any],
          let inIdx = intVal(samp["input"]),
          let outIdx = intVal(samp["output"]),
          let target = ch["target"] as? [String: Any],
          let path = target["path"] as? String
        else { continue }
        // Every channel (TRS included) extends the clip so pointer tracks don't wrap early.
        let endT = samplerEndTime(accessors, bufferViews, bin, inIdx)
        if endT > duration { duration = endT }
        if totalChannels >= maxChannels { continue }

        let kind: ChannelKind
        let targetIndex: Int
        let comps: Int
        let rawWeightsStride: Int
        let expectedOutComps: Int
        let pointerStr: String

        if path == "pointer" {
          guard let exts = target["extensions"] as? [String: Any],
            let ptrExt = exts["KHR_animation_pointer"] as? [String: Any],
            let ptr = ptrExt["pointer"] as? String,
            let parsed = parsePointer(ptr)
          else { continue }
          kind = parsed.0
          targetIndex = parsed.1
          comps = parsed.2
          rawWeightsStride = comps
          expectedOutComps = comps
          pointerStr = ptr
        } else if path == "weights" {
          guard let nIdx = intVal(target["node"]), nIdx >= 0, nIdx < nodes.count,
            let nodeMap = nodes[nIdx] as? [String: Any],
            let mIdx = intVal(nodeMap["mesh"]), mIdx >= 0, mIdx < meshes.count,
            let meshMap = meshes[mIdx] as? [String: Any],
            let prims = meshMap["primitives"] as? [Any],
            let p0 = prims.first as? [String: Any],
            let targets = p0["targets"] as? [Any],
            !targets.isEmpty, targets.count <= maxRawMorphTargets
          else { continue }
          kind = .nodeMorphWeights
          targetIndex = nIdx
          if targets.count > maxMorphWeights {
            let msg =
              "TL114: node \(nIdx) has \(targets.count) morph targets; only the first "
              + "\(maxMorphWeights) animated weights are applied"
            if !warnings.contains(msg) { warnings.append(msg) }
          }
          comps = min(targets.count, maxMorphWeights)
          rawWeightsStride = targets.count
          expectedOutComps = 1
          pointerStr = "/nodes/\(nIdx)/weights"
        } else {
          continue
        }

        guard let times = readFloatAccessor(
            accessors, bufferViews, bin, inIdx, expectedComps: 1, maxElements: maxKeyframes),
          !times.isEmpty,
          isMonotonic(times)
        else { continue }
        let interp: Interpolation
        switch samp["interpolation"] as? String {
        case "STEP": interp = .step
        case "CUBICSPLINE": interp = .cubicspline
        default: interp = .linear
        }
        let cubicMul = interp == .cubicspline ? 3 : 1
        let (p1, ov1) = times.count.multipliedReportingOverflow(by: rawWeightsStride)
        let (minVals, ov2) = p1.multipliedReportingOverflow(by: cubicMul)
        guard !ov1, !ov2, minVals > 0, minVals <= maxKeyframes * maxRawMorphTargets * 3 else {
          continue
        }
        guard let rawValues = readFloatAccessor(
            accessors, bufferViews, bin, outIdx,
            expectedComps: expectedOutComps,
            maxElements: max(minVals, maxKeyframes * 4)),
          rawValues.count >= minVals
        else { continue }

        let values: [Float]
        if kind == .nodeMorphWeights && rawWeightsStride > comps {
          let frames = times.count * cubicMul
          var packed = [Float](repeating: 0, count: frames * comps)
          for f in 0..<frames {
            let srcBase = f * rawWeightsStride
            let dstBase = f * comps
            for k in 0..<comps { packed[dstBase + k] = rawValues[srcBase + k] }
          }
          values = packed
        } else {
          values = rawValues
        }
        let lastT = Double(times[times.count - 1])
        if lastT.isFinite && lastT > duration { duration = lastT }
        channels.append(
          Channel(
            pointer: pointerStr,
            kind: kind,
            targetIndex: targetIndex,
            components: comps,
            interpolation: interp,
            times: times,
            values: values
          )
        )
        totalChannels += 1
      }
      if !channels.isEmpty {
        // Matches session / GLTFLoader default clip naming (`animation_<index>`).
        let name = (anim["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "animation_\(ai)"
        clips.append(Clip(name: name, duration: duration, channels: channels, animIndex: ai))
      }
    }
    return clips.isEmpty ? nil : KhrAnimationPointerPlayer(clips: clips, warnings: warnings)
  }

  /// End time of a sampler input accessor (`max[0]`, else its last keyframe).
  private static func samplerEndTime(
    _ accessors: [Any], _ bufferViews: [Any], _ bin: Data, _ inIdx: Int
  ) -> Double {
    guard inIdx >= 0, inIdx < accessors.count, let acc = accessors[inIdx] as? [String: Any]
    else { return 0 }
    if let mx = (acc["max"] as? [Any])?.first.flatMap({ XRJSON.number($0) }), mx.isFinite {
      return max(0, mx)
    }
    guard
      let times = readFloatAccessor(
        accessors, bufferViews, bin, inIdx, expectedComps: 1, maxElements: maxKeyframes),
      let last = times.last, last.isFinite
    else { return 0 }
    return max(0, Double(last))
  }

  private static func isMonotonic(_ times: [Float]) -> Bool {
    var prev = -Float.infinity
    for t in times {
      if !t.isFinite || t < prev { return false }
      prev = t
    }
    return true
  }

  private static func parsePointer(_ ptr: String) -> (ChannelKind, Int, Int)? {
    guard let segs = XRLiveRuntimeSession.parseSafePointer(ptr) else { return nil }
    if segs.count == 5 && segs[0] == "nodes" && segs[2] == "extensions"
      && segs[3] == "KHR_node_visibility" && segs[4] == "visible"
    {
      guard let idx = Int(segs[1]), idx >= 0 else { return nil }
      return (.nodeVisibility, idx, 1)
    }
    if segs.count >= 3 && segs[0] == "materials" {
      guard let idx = Int(segs[1]), idx >= 0 else { return nil }
      let rest = segs.dropFirst(2).joined(separator: "/")
      switch rest {
      case "pbrMetallicRoughness/baseColorFactor": return (.matBaseColor, idx, 4)
      case "pbrMetallicRoughness/roughnessFactor": return (.matRoughness, idx, 1)
      case "pbrMetallicRoughness/metallicFactor": return (.matMetallic, idx, 1)
      case "emissiveFactor": return (.matEmissive, idx, 3)
      case "extensions/KHR_materials_emissive_strength/emissiveStrength":
        return (.matEmissiveStrength, idx, 1)
      case "pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset":
        return (.matBaseTexOffset, idx, 2)
      default: return nil
      }
    }
    if segs.count == 5 && segs[0] == "extensions" && segs[1] == "KHR_lights_punctual"
      && segs[2] == "lights"
    {
      guard let idx = Int(segs[3]), idx >= 0 else { return nil }
      switch segs[4] {
      case "intensity": return (.lightIntensity, idx, 1)
      case "color": return (.lightColor, idx, 3)
      default: return nil
      }
    }
    return nil
  }

  private static func intVal(_ raw: Any?) -> Int? {
    guard let d = XRJSON.number(raw),
      d.isFinite,
      d == d.rounded(.towardZero),
      d >= -9_007_199_254_740_992.0,
      d <= 9_007_199_254_740_992.0
    else { return nil }
    return Int(d)
  }

  private static func readU32LE(_ data: Data, at offset: Int) -> UInt32 {
    let base = data.startIndex + offset
    let b0 = UInt32(data[base])
    let b1 = UInt32(data[base + 1]) << 8
    let b2 = UInt32(data[base + 2]) << 16
    let b3 = UInt32(data[base + 3]) << 24
    return b0 | b1 | b2 | b3
  }

  private static func readU16LE(_ data: Data, at offset: Int) -> UInt16 {
    let base = data.startIndex + offset
    return UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
  }

  private static func readFloatAccessor(
    _ accessors: [Any],
    _ bufferViews: [Any],
    _ bin: Data,
    _ accIdx: Int,
    expectedComps: Int,
    maxElements: Int
  ) -> [Float]? {
    guard accIdx >= 0, accIdx < accessors.count,
      let acc = accessors[accIdx] as? [String: Any],
      let bvIdx = intVal(acc["bufferView"]), bvIdx >= 0, bvIdx < bufferViews.count,
      let bv = bufferViews[bvIdx] as? [String: Any],
      let count = intVal(acc["count"]), count > 0,
      let typeStr = acc["type"] as? String,
      let ct = intVal(acc["componentType"])
    else { return nil }
    if let bufIdx = intVal(bv["buffer"]), bufIdx != 0 { return nil }
    let comps: Int
    switch typeStr {
    case "SCALAR": comps = 1
    case "VEC2": comps = 2
    case "VEC3": comps = 3
    case "VEC4": comps = 4
    default: return nil
    }
    guard comps == expectedComps else { return nil }
    let (totalFloats, ovTotal) = count.multipliedReportingOverflow(by: comps)
    guard !ovTotal, totalFloats > 0, totalFloats <= maxElements else { return nil }
    let bpe: Int
    switch ct {
    case 5126: bpe = 4
    case 5122, 5123: bpe = 2
    case 5120, 5121: bpe = 1
    default: return nil
    }
    let elemBytes = comps * bpe
    let bvOff = intVal(bv["byteOffset"]) ?? 0
    guard let bvLen = intVal(bv["byteLength"]), bvOff >= 0, bvLen > 0 else { return nil }
    let accOff = intVal(acc["byteOffset"]) ?? 0
    guard accOff >= 0 else { return nil }
    let stride: Int
    if bv["byteStride"] != nil {
      guard let s = intVal(bv["byteStride"]), s >= elemBytes else { return nil }
      stride = s
    } else {
      stride = elemBytes
    }
    let (bvEnd, ovBvEnd) = bvOff.addingReportingOverflow(bvLen)
    guard !ovBvEnd, bvEnd <= bin.count else { return nil }
    let (span, ovSpan) = (count - 1).multipliedReportingOverflow(by: stride)
    let (spanPlusElem, ovSpan2) = span.addingReportingOverflow(elemBytes)
    let (relEnd, ovRel) = accOff.addingReportingOverflow(spanPlusElem)
    guard !ovSpan, !ovSpan2, !ovRel, relEnd <= bvLen else { return nil }
    let (base, ovBase) = bvOff.addingReportingOverflow(accOff)
    let (absEnd, ovAbs) = base.addingReportingOverflow(spanPlusElem)
    guard !ovBase, !ovAbs, absEnd <= bin.count else { return nil }

    let norm = (acc["normalized"] as? Bool) == true
    var out = [Float](repeating: 0, count: totalFloats)
    for i in 0..<count {
      let row = base + i * stride
      for c in 0..<comps {
        let off = row + c * bpe
        let v: Float
        switch ct {
        case 5126:
          v = Float(bitPattern: readU32LE(bin, at: off))
        case 5121:
          let u = Float(bin[bin.startIndex + off])
          v = norm ? u / 255.0 : u
        case 5120:
          let s = Float(Int8(bitPattern: bin[bin.startIndex + off]))
          v = norm ? max(-1.0, s / 127.0) : s
        case 5123:
          let u = Float(readU16LE(bin, at: off))
          v = norm ? u / 65535.0 : u
        case 5122:
          let s = Float(Int16(bitPattern: readU16LE(bin, at: off)))
          v = norm ? max(-1.0, s / 32767.0) : s
        default:
          v = 0
        }
        out[i * comps + c] = v.isFinite ? v : 0
      }
    }
    return out
  }
}
