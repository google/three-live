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

/// Cross-platform `max-dpr` render-scale cap policy (parity with `<three-live max-dpr>`).
public enum RenderScalePolicy {
  public static let defaultMaxDpr: Double = 2.0
  public static let minMaxDpr: Double = 0.5
  public static let maxMaxDpr: Double = 4.0

  /// Clamps a requested `max-dpr` value to `[0.5, 4.0]`, falling back to `2.0` for non-finite input.
  public static func clampMaxDpr(_ raw: Double) -> Double {
    guard raw.isFinite, raw > 0 else { return defaultMaxDpr }
    return max(minMaxDpr, min(maxMaxDpr, raw))
  }

  /// Effective device pixel ratio given the screen's native scale factor and `maxDpr`.
  public static func effectiveDpr(deviceDpr: Double, maxDpr: Double = defaultMaxDpr) -> Double {
    let native = (deviceDpr.isFinite && deviceDpr > 0) ? deviceDpr : 1.0
    return min(native, clampMaxDpr(maxDpr))
  }

  /// Normalized `[0.25, 1.0]` resolution scale ratio relative to native display scale.
  public static func renderScaleFactor(deviceDpr: Double, maxDpr: Double = defaultMaxDpr) -> Double {
    let native = (deviceDpr.isFinite && deviceDpr > 0) ? deviceDpr : 1.0
    let ratio = effectiveDpr(deviceDpr: native, maxDpr: maxDpr) / native
    return max(0.25, min(1.0, ratio))
  }

  /// Minimum automatic directional shadow normal bias (meters).
  public static let minAutoShadowNormalBias: Float = 0.001
  /// Maximum automatic directional shadow normal bias (meters). Capped at 20 mm so
  /// large architectural/outdoor lots stay below standard 44 mm exterior doors.
  public static let maxAutoShadowNormalBias: Float = 0.02
  /// Maximum explicit authored `extras.shadow.normalBias` (meters).
  public static let maxExplicitShadowNormalBias: Float = 0.2

  /// Computes a texel-scaled, bounded directional shadow `normalBias` in meters
  /// (parity with Web `computeDirectionalShadowNormalBias`, Rust, and Android).
  public static func computeDirectionalShadowNormalBias(
    frustumHalfExtent: Float,
    mapSize: Int,
    explicitNormalBias: Float? = nil
  ) -> Float {
    if let explicit = explicitNormalBias, explicit.isFinite {
      return max(0.0, min(maxExplicitShadowNormalBias, explicit))
    }
    let half: Float =
      (frustumHalfExtent.isFinite && frustumHalfExtent > 0) ? frustumHalfExtent : 1.0
    let size = Float(mapSize > 0 ? max(256, min(4096, mapSize)) : 1024)
    let texelSize = (2.0 * half) / size
    return max(minAutoShadowNormalBias, min(maxAutoShadowNormalBias, texelSize * 0.85))
  }

  /// Converts a world-space shadow normal bias (meters) to RealityKit `depthBias`,
  /// capped at `1.5` for automatic directional lights and `10.0` for explicit authored overrides.
  public static func computeRealityKitDepthBias(
    normalBiasMeters: Float,
    isExplicit: Bool = false
  ) -> Float {
    let bias: Float =
      normalBiasMeters.isFinite
      ? max(0.0, min(isExplicit ? maxExplicitShadowNormalBias : maxAutoShadowNormalBias, normalBiasMeters))
      : 0.015
    let upper: Float = isExplicit ? 10.0 : 1.5
    return max(0.05, min(upper, bias * 60.0))
  }

  /// Default anisotropic texture filtering cap (parity with `<three-live texture-anisotropy="8">`).
  public static let defaultTextureAnisotropy: Int = 8
  /// Minimum anisotropic texture filtering cap (`1` disables anisotropic filtering).
  public static let minTextureAnisotropy: Int = 1
  /// Maximum anisotropic texture filtering cap across platforms.
  public static let maxTextureAnisotropy: Int = 16

  /// Clamps a requested `texture-anisotropy` value to `[1, 16]`, falling back to `8` for non-positive input.
  public static func clampTextureAnisotropy(_ raw: Int) -> Int {
    guard raw > 0 else { return defaultTextureAnisotropy }
    return max(minTextureAnisotropy, min(maxTextureAnisotropy, raw))
  }

  /// Clamps a floating-point `texture-anisotropy` value to `[1, 16]`, defaulting to `8` for non-finite/non-positive input.
  public static func clampTextureAnisotropy(_ raw: Double) -> Int {
    guard raw.isFinite, raw > 0 else { return defaultTextureAnisotropy }
    return Int(max(Double(minTextureAnisotropy), min(Double(maxTextureAnisotropy), raw)).rounded())
  }

  /// Effective sampler anisotropy capped by `deviceMax` (clamped to `[1, 16]`).
  public static func effectiveTextureAnisotropy(
    requested: Int = defaultTextureAnisotropy,
    deviceMax: Int = maxTextureAnisotropy
  ) -> Int {
    let cap = max(minTextureAnisotropy, min(maxTextureAnisotropy, deviceMax))
    return min(clampTextureAnisotropy(requested), cap)
  }

  /// True when glTF 2.0 sampler filters are mipmapped linear (safe for anisotropic filtering).
  public static func isAnisotropyEligibleSampler(minFilter: Int, magFilter: Int) -> Bool {
    return magFilter == 9729 && (minFilter == 9985 || minFilter == 9986 || minFilter == 9987)
  }

  /// Default maximum simultaneous shadow-casting local punctual lights (`point` / `spot`).
  public static let defaultMaxLocalShadowLights: Int = 4
  /// Hard upper cap for `max-local-shadow-lights`.
  public static let maxLocalShadowLightsLimit: Int = 16
  /// Score multiplier keeping currently active local shadow lights sticky across midpoints.
  public static let localShadowHysteresisFactor: Double = 1.25

  /// Clamps an integer `max-local-shadow-lights` count into `0...16`.
  public static func clampMaxLocalShadowLights(_ raw: Int) -> Int {
    max(0, min(maxLocalShadowLightsLimit, raw))
  }

  /// Clamps a floating-point `max-local-shadow-lights` count into `0...16` (non-finite -> `4`).
  public static func clampMaxLocalShadowLights(double raw: Double) -> Int {
    guard raw.isFinite else { return defaultMaxLocalShadowLights }
    if raw <= 0.0 { return 0 }
    let capped = min(Double(maxLocalShadowLightsLimit), raw.rounded())
    return max(0, min(maxLocalShadowLightsLimit, Int(capped)))
  }

  /// Selects up to `maxCount` local punctual lights (`point` / `spot`) to cast shadows using
  /// inverse-distance intensity weighting with hysteresis (`1.25x` default) and deterministic
  /// ascending `id` tie-breaking (parity with Web, Rust, and Android).
  public static func selectNearestLocalShadowLights(
    candidates: [XRLocalShadowLightCandidate],
    cameraPosition: SIMD3<Double>,
    maxCount: Int = defaultMaxLocalShadowLights,
    hysteresis: Double = localShadowHysteresisFactor
  ) -> [Int] {
    let cap = clampMaxLocalShadowLights(maxCount)
    if cap == 0 || candidates.isEmpty { return [] }
    if candidates.count <= cap {
      return candidates.map(\.id).sorted()
    }
    let hyst = (hysteresis.isFinite && hysteresis >= 1.0) ? hysteresis : 1.0
    let cx = cameraPosition.x.isFinite ? cameraPosition.x : 0.0
    let cy = cameraPosition.y.isFinite ? cameraPosition.y : 0.0
    let cz = cameraPosition.z.isFinite ? cameraPosition.z : 0.0
    let scored: [(id: Int, inRange: Bool, score: Double)] = candidates.map { c in
      let px = c.position.x
      let py = c.position.y
      let pz = c.position.z
      let validPos = px.isFinite && py.isFinite && pz.isFinite
      let rawDist: Double
      if validPos {
        let dx = px - cx
        let dy = py - cy
        let dz = pz - cz
        rawDist = (dx * dx + dy * dy + dz * dz).squareRoot()
      } else {
        rawDist = .infinity
      }
      let dist = max(0.1, rawDist)
      let effRange = (c.range.isFinite && c.range > 0.0) ? c.range : 0.0
      let inRange = validPos && !(effRange > 0.0 && rawDist > effRange * 2.5)
      let effInt = max(1e-3, c.intensity.isFinite ? c.intensity : 0.0)
      let base = validPos ? effInt / (dist * dist + 1.0) : 0.0
      let score = c.isCurrentlyActive ? base * hyst : base
      return (id: c.id, inRange: inRange, score: score)
    }
    let ordered = scored.sorted { a, b in
      if a.inRange != b.inRange { return a.inRange }
      if a.score != b.score { return a.score > b.score }
      return a.id < b.id
    }
    return ordered.prefix(cap).map(\.id)
  }
}

/// Input descriptor for deterministic nearest-N local shadow light selection.
public struct XRLocalShadowLightCandidate: Sendable, Equatable {
  public var id: Int
  public var position: SIMD3<Double>
  public var intensity: Double
  public var range: Double
  public var isCurrentlyActive: Bool

  public init(
    id: Int,
    position: SIMD3<Double>,
    intensity: Double,
    range: Double = 0.0,
    isCurrentlyActive: Bool = false
  ) {
    self.id = id
    self.position = position
    self.intensity = intensity
    self.range = range
    self.isCurrentlyActive = isCurrentlyActive
  }
}
