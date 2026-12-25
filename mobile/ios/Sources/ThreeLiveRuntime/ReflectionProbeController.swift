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

/// Update cadence for a scene-authored per-room reflection probe.
public enum ReflectionProbeUpdate: String, Sendable, Equatable {
  case once
  case mood
}

/// Normalized world-space AABB for a per-room reflection probe.
public struct ReflectionProbeBounds: Sendable, Equatable {
  public var min: SIMD3<Double>
  public var max: SIMD3<Double>

  public init(min: SIMD3<Double>, max: SIMD3<Double>) {
    self.min = SIMD3<Double>(
      Swift.min(min.x, max.x), Swift.min(min.y, max.y), Swift.min(min.z, max.z))
    self.max = SIMD3<Double>(
      Swift.max(min.x, max.x), Swift.max(min.y, max.y), Swift.max(min.z, max.z))
  }

  public func contains(_ p: SIMD3<Double>) -> Bool {
    p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y && p.z >= min.z && p.z <= max.z
  }
}

/// Parsed per-room reflection probe descriptor (`extras.xr.reflectionProbes`).
public struct ReflectionProbe: Sendable, Equatable {
  public var id: String
  public var position: SIMD3<Double>
  public var bounds: ReflectionProbeBounds?
  public var radius: Double?
  public var resolution: Int
  public var update: ReflectionProbeUpdate
  public var priority: Double

  public init(
    id: String,
    position: SIMD3<Double>,
    bounds: ReflectionProbeBounds? = nil,
    radius: Double? = nil,
    resolution: Int = ReflectionProbeController.defaultResolution,
    update: ReflectionProbeUpdate = .mood,
    priority: Double = 0.0
  ) {
    self.id = id
    self.position = position
    self.bounds = bounds
    self.radius = radius
    self.resolution = resolution
    self.update = update
    self.priority = priority
  }
}

/// Cross-platform per-room reflection probe parser and deterministic resolver.
/// Mirrors `three-live/src/reflection-probes.ts`, `compiler/src/reflection_probe.rs`,
/// and `ReflectionProbeController.kt`.
public enum ReflectionProbeController {
  public static let maxProbes = 32
  public static let defaultResolution = 128
  public static let autoResolution = 64
  public static let defaultRadius = 6.0
  public static let autoRadius = 5.0
  public static let defaultBookmarkEyeHeight = 1.65

  /// Clamps a requested cubemap size into `{32, 64, 128, 256}` deterministically.
  public static func clampResolution(_ raw: Double?, fallback: Int = defaultResolution) -> Int {
    let n = (raw?.isFinite == true) ? raw! : Double(fallback)
    if n < 48.0 { return 32 }
    if n < 96.0 { return 64 }
    if n < 192.0 { return 128 }
    return 256
  }

  private static func readVec3(_ raw: Any?) -> SIMD3<Double>? {
    guard let arr = XRJSON.array(raw), arr.count >= 3,
      let x = XRJSON.number(arr[0]), x.isFinite,
      let y = XRJSON.number(arr[1]), y.isFinite,
      let z = XRJSON.number(arr[2]), z.isFinite
    else { return nil }
    return SIMD3<Double>(x, y, z)
  }

  private static func parseBounds(_ raw: Any?) -> ReflectionProbeBounds? {
    guard let obj = XRJSON.object(raw),
      let a = readVec3(obj["min"]),
      let b = readVec3(obj["max"])
    else { return nil }
    return ReflectionProbeBounds(min: a, max: b)
  }

  /// Parses an explicit `reflectionProbes` JSON array (capped at 32 valid entries).
  public static func parse(_ raw: Any?) -> [ReflectionProbe] {
    guard let arr = XRJSON.array(raw) else { return [] }
    var out: [ReflectionProbe] = []
    for item in arr {
      guard out.count < maxProbes else { break }
      guard let obj = XRJSON.object(item), let pos = readVec3(obj["position"]) else { continue }
      let bounds = parseBounds(obj["bounds"])
      let rawRad = XRJSON.number(obj["radius"])
      let radius: Double?
      if let r = rawRad, r.isFinite, r > 0.0 {
        radius = r
      } else if bounds != nil {
        radius = nil
      } else {
        radius = defaultRadius
      }
      let trimmedId = XRJSON.string(obj["id"])?.trimmingCharacters(in: .whitespacesAndNewlines)
      let id = (trimmedId?.isEmpty == false) ? trimmedId! : "probe_\(out.count)"
      let rawUpd =
        XRJSON.string(obj["update"])?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let update: ReflectionProbeUpdate = rawUpd == "once" ? .once : .mood
      let rawPrio = XRJSON.number(obj["priority"])
      let priority = (rawPrio?.isFinite == true) ? rawPrio! : 0.0
      let res = clampResolution(XRJSON.number(obj["resolution"]))
      out.append(
        ReflectionProbe(
          id: id, position: pos, bounds: bounds, radius: radius,
          resolution: res, update: update, priority: priority))
    }
    return out
  }

  /// Parses `extras.xr.reflectionProbes` from the active glTF scene (falling back to
  /// `asset.extras.xr.reflectionProbes`), supporting `"auto"` bookmark derivation.
  public static func parseFromGLTF(_ root: [String: Any]) -> [ReflectionProbe] {
    let scenes = XRJSON.array(root["scenes"])
    let rawIdx = XRJSON.number(root["scene"]).flatMap { Int(exactly: $0) } ?? 0
    let si = (scenes != nil && rawIdx >= 0 && rawIdx < scenes!.count) ? rawIdx : 0
    let sx = XRJSON.object(XRJSON.object(scenes?[safe: si])?["extras"])
    let ax = XRJSON.object(XRJSON.object(root["asset"])?["extras"])
    let sxr = XRJSON.object(sx?["xr"])
    let axr = XRJSON.object(ax?["xr"])
    let raw: Any?
    if let sxr = sxr, sxr.keys.contains("reflectionProbes") {
      raw = sxr["reflectionProbes"]
    } else {
      raw = axr?["reflectionProbes"]
    }
    if XRJSON.string(raw)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "auto" {
      var out: [ReflectionProbe] = []
      let lists: [Any?] = [sx?["bookmarks"], sxr?["bookmarks"], ax?["bookmarks"], axr?["bookmarks"]]
      for l in lists {
        guard let arr = XRJSON.array(l) else { continue }
        for bm in arr {
          guard out.count < maxProbes else { break }
          guard let b = XRJSON.object(bm) else { continue }
          let pos: SIMD3<Double>
          if let eye = readVec3(b["eyePosition"]) {
            pos = eye
          } else if let foot = readVec3(b["position"]) {
            pos = SIMD3<Double>(foot.x, foot.y + defaultBookmarkEyeHeight, foot.z)
          } else {
            continue
          }
          let name = XRJSON.string(b["name"])?.trimmingCharacters(in: .whitespacesAndNewlines)
          let id = (name?.isEmpty == false) ? name! : "bookmark_\(out.count)"
          out.append(
            ReflectionProbe(
              id: id, position: pos, bounds: nil, radius: autoRadius,
              resolution: autoResolution, update: .mood, priority: 0.0))
        }
      }
      return out
    }
    return parse(raw)
  }

  /// Returns the winning probe index for `cameraPosition`, or `nil` outside all probes.
  public static func resolveActiveIndex(
    probes: [ReflectionProbe],
    cameraPosition: SIMD3<Float>
  ) -> Int? {
    let cx = Double(cameraPosition.x)
    let cy = Double(cameraPosition.y)
    let cz = Double(cameraPosition.z)
    guard !probes.isEmpty, cx.isFinite, cy.isFinite, cz.isFinite else { return nil }
    let cp = SIMD3<Double>(cx, cy, cz)
    var bestIdx: Int? = nil
    var bestBounded = false
    var bestPrio = -Double.infinity
    var bestD2 = Double.infinity
    for (i, p) in probes.enumerated() {
      let dx = cx - p.position.x
      let dy = cy - p.position.y
      let dz = cz - p.position.z
      let d2 = dx * dx + dy * dy + dz * dz
      let bounded: Bool
      if let b = p.bounds {
        guard b.contains(cp) else { continue }
        bounded = true
      } else if let r = p.radius, r > 0.0 {
        guard d2 <= r * r else { continue }
        bounded = false
      } else {
        continue
      }
      let better =
        bestIdx == nil
        || (bounded && !bestBounded)
        || (bounded == bestBounded
          && (p.priority > bestPrio || (p.priority == bestPrio && d2 < bestD2)))
      if better {
        bestIdx = i
        bestBounded = bounded
        bestPrio = p.priority
        bestD2 = d2
      }
    }
    return bestIdx
  }
}

private extension Array {
  subscript(safe index: Int) -> Element? {
    indices.contains(index) ? self[index] : nil
  }
}
