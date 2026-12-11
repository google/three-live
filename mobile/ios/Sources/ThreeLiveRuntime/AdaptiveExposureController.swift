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

/// Cross-platform adaptive exposure (eye adaptation) controller mirroring
/// `three-live/src/adaptive-exposure.ts` and `AdaptiveExposureController.kt`.
public final class AdaptiveExposureController {
  public static let defaultMin: Double = 0.35
  public static let defaultMax: Double = 2.5
  public static let defaultSpeed: Double = 1.5
  public static let targetKey: Double = 0.18
  public static let settleEps: Double = 0.002

  /// Five-ray upward sky-visibility probe directions: straight up plus four 45° diagonals
  /// matching `AdaptiveExposureController.SKY_PROBE_DIRECTIONS` on Android.
  public static let skyProbeDirections: [SIMD3<Float>] = [
    SIMD3<Float>(0, 1, 0),
    SIMD3<Float>(0.5, 0.70710677, 0.5),
    SIMD3<Float>(-0.5, 0.70710677, 0.5),
    SIMD3<Float>(0.5, 0.70710677, -0.5),
    SIMD3<Float>(-0.5, 0.70710677, -0.5),
  ]

  /// Converts a boolean ray-hit array into a sky visibility factor in `[0.0, 1.0]`.
  public static func computeSkyVisibility(hits: [Bool]) -> Double {
    guard !hits.isEmpty else { return 1.0 }
    let occluded = hits.reduce(0) { $0 + ($1 ? 1 : 0) }
    return clamp(1.0 - Double(occluded) / Double(hits.count), 0.0, 1.0)
  }

  /// Evaluates the 5-ray sky-visibility probe from `origin` against axis-aligned bounding
  /// boxes (`(min, max)` pairs). Rays escaping all boxes within `[0.05, maxDistance]` count as sky.
  public static func estimateSkyVisibility(
    origin: SIMD3<Float>,
    boxes: [(SIMD3<Float>, SIMD3<Float>)],
    maxDistance: Float = 50.0
  ) -> Double {
    guard !boxes.isEmpty else { return 1.0 }
    let hits = skyProbeDirections.map { dir in
      boxes.contains { box in
        rayIntersectsAabb(
          origin: origin, direction: dir, minBounds: box.0, maxBounds: box.1,
          tMinInit: 0.05, tMaxInit: maxDistance)
      }
    }
    return computeSkyVisibility(hits: hits)
  }

  private static func rayIntersectsAabb(
    origin: SIMD3<Float>,
    direction: SIMD3<Float>,
    minBounds: SIMD3<Float>,
    maxBounds: SIMD3<Float>,
    tMinInit: Float,
    tMaxInit: Float
  ) -> Bool {
    var tMin = tMinInit
    var tMax = tMaxInit
    for axis in 0..<3 {
      let d = direction[axis]
      let o = origin[axis]
      let bMin = minBounds[axis]
      let bMax = maxBounds[axis]
      if abs(d) < 1e-6 {
        if o < bMin || o > bMax { return false }
      } else {
        let inv = 1.0 / d
        var t1 = (bMin - o) * inv
        var t2 = (bMax - o) * inv
        if t1 > t2 { swap(&t1, &t2) }
        if t1 > tMin { tMin = t1 }
        if t2 < tMax { tMax = t2 }
        if tMax < tMin { return false }
      }
    }
    return tMax >= tMinInit
  }

  public private(set) var enabled: Bool = false
  public private(set) var minExposure: Double = AdaptiveExposureController.defaultMin
  public private(set) var maxExposure: Double = AdaptiveExposureController.defaultMax
  public private(set) var speed: Double = AdaptiveExposureController.defaultSpeed
  public private(set) var currentExposure: Double = 1.0
  public private(set) var targetExposure: Double = 1.0
  public private(set) var isSettled: Bool = true

  public init() {}

  public func configure(min: Double? = nil, max: Double? = nil, speed: Double? = nil) {
    if let lo = min, lo.isFinite {
      minExposure = Self.clamp(lo, 0.05, 10.0)
    }
    if let hi = max, hi.isFinite {
      maxExposure = Self.clamp(hi, 0.05, 10.0)
    }
    if maxExposure < minExposure {
      maxExposure = minExposure
    }
    if let sp = speed, sp.isFinite {
      self.speed = Self.clamp(sp, 0.1, 10.0)
    }
    if enabled {
      targetExposure = Self.clamp(targetExposure, minExposure, maxExposure)
      isSettled = abs(targetExposure - currentExposure) < Self.settleEps
    }
  }

  public func setAuto(_ auto: Bool) {
    enabled = auto
    if auto {
      targetExposure = Self.clamp(targetExposure, minExposure, maxExposure)
      isSettled = false
    } else {
      targetExposure = currentExposure
      isSettled = true
    }
  }

  public func setFixedExposure(_ exposure: Double) {
    let fixed = exposure.isFinite ? max(0.0, exposure) : 1.0
    enabled = false
    currentExposure = fixed
    targetExposure = fixed
    isSettled = true
  }

  public func setExposureAttribute(_ raw: String?) {
    let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s == "auto" {
      setAuto(true)
      return
    }
    if let n = Double(s), n.isFinite {
      setFixedExposure(n)
    }
  }

  @discardableResult
  public func updateFromLuminance(_ keyLuminance: Double) -> Double {
    targetExposure = Self.computeTargetExposure(
      keyLuminance: keyLuminance, minExposure: minExposure, maxExposure: maxExposure)
    if abs(targetExposure - currentExposure) >= Self.settleEps {
      isSettled = false
    }
    return targetExposure
  }

  @discardableResult
  public func updateFromRgbaBytes(_ rgba: [UInt8]) -> Double? {
    guard let lum = Self.computeTrimmedMeanLogLuminance(rgba: rgba) else { return nil }
    return updateFromLuminance(lum)
  }

  @discardableResult
  public func updateAnalytic(ambientIntensity: Double, skyVisibility: Double = 1.0) -> Double {
    targetExposure = Self.computeAnalyticTargetExposure(
      ambientIntensity: ambientIntensity,
      skyVisibility: skyVisibility,
      minExposure: minExposure,
      maxExposure: maxExposure)
    if abs(targetExposure - currentExposure) >= Self.settleEps {
      isSettled = false
    }
    return targetExposure
  }

  @discardableResult
  public func step(dtSec: Double) -> Double {
    if !enabled {
      isSettled = true
      return currentExposure
    }
    let diff = targetExposure - currentExposure
    if abs(diff) < Self.settleEps {
      currentExposure = targetExposure
      isSettled = true
      return currentExposure
    }
    let dt = dtSec.isFinite ? max(0.0, min(dtSec, 0.5)) : 0.0
    let rate = diff < 0.0 ? speed * 2.0 : speed
    let alpha = 1.0 - exp(-rate * dt)
    currentExposure += diff * alpha
    if abs(targetExposure - currentExposure) < Self.settleEps {
      currentExposure = targetExposure
      isSettled = true
    } else {
      isSettled = false
    }
    return currentExposure
  }

  public static func computeTrimmedMeanLogLuminance(rgba: [UInt8]) -> Double? {
    let pixelCount = rgba.count / 4
    guard pixelCount > 0 else { return nil }
    var lums: [Double] = []
    lums.reserveCapacity(pixelCount)
    for i in 0..<pixelCount {
      let base = i * 4
      let a = Double(rgba[base + 3]) / 255.0
      if a < 0.05 { continue }
      let r = srgbToLinear(Double(rgba[base]) / 255.0)
      let g = srgbToLinear(Double(rgba[base + 1]) / 255.0)
      let b = srgbToLinear(Double(rgba[base + 2]) / 255.0)
      let y = max(1e-4, 0.2126 * r + 0.7152 * g + 0.0722 * b)
      lums.append(y)
    }
    guard !lums.isEmpty else { return nil }
    lums.sort()
    let trim = Int(Double(lums.count) * 0.05)
    let start = trim
    let end = max(start + 1, lums.count - trim)
    var logSum = 0.0
    for i in start..<end {
      logSum += log(lums[i])
    }
    return exp(logSum / Double(end - start))
  }

  public static func computeTargetExposure(
    keyLuminance: Double,
    minExposure: Double = defaultMin,
    maxExposure: Double = defaultMax
  ) -> Double {
    let lo = clamp(minExposure, 0.05, 10.0)
    let hi = max(lo, clamp(maxExposure, 0.05, 10.0))
    let safeLum = keyLuminance.isFinite ? max(1e-4, keyLuminance) : targetKey
    return clamp(targetKey / safeLum, lo, hi)
  }

  public static func computeAnalyticTargetExposure(
    ambientIntensity: Double,
    skyVisibility: Double = 1.0,
    minExposure: Double = defaultMin,
    maxExposure: Double = defaultMax
  ) -> Double {
    let amb = clamp(ambientIntensity, 0.05, 4.0)
    let sky = clamp(skyVisibility, 0.1, 1.0)
    let estimatedLum = targetKey * amb * (0.35 + 0.65 * sky)
    return computeTargetExposure(
      keyLuminance: estimatedLum, minExposure: minExposure, maxExposure: maxExposure)
  }

  private static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
    v.isFinite ? max(lo, min(hi, v)) : lo
  }

  private static func srgbToLinear(_ c: Double) -> Double {
    c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
  }
}
