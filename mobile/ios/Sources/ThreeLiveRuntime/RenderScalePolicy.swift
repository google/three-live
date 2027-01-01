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
import simd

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

  /// Tight light-space orthographic bounds for a directional shadow frustum
  /// (parity with Web `computeTightDirectionalShadowBounds` and Android).
  public struct TightDirectionalShadowBounds: Equatable, Sendable {
    public let left: Float
    public let right: Float
    public let bottom: Float
    public let top: Float
    public let near: Float
    public let far: Float
    public let halfExtent: Float
    public let depthSpan: Float
    public let maximumDistance: Float

    public init(
      left: Float,
      right: Float,
      bottom: Float,
      top: Float,
      near: Float,
      far: Float,
      halfExtent: Float,
      depthSpan: Float,
      maximumDistance: Float
    ) {
      self.left = left
      self.right = right
      self.bottom = bottom
      self.top = top
      self.near = near
      self.far = far
      self.halfExtent = halfExtent
      self.depthSpan = depthSpan
      self.maximumDistance = maximumDistance
    }
  }

  /// Projects a world-space scene AABB (`boundsMin`, `boundsMax`) into the directional
  /// light's orthonormal basis to build tight asymmetric shadow bounds and RealityKit
  /// `maximumDistance` (eliminating loose `±1.6 * radius` shadow-map waste).
  public static func computeTightDirectionalShadowBounds(
    boundsMin: SIMD3<Float>,
    boundsMax: SIMD3<Float>,
    lightDirection: SIMD3<Float>,
    marginFraction: Float = 0.02,
    minMargin: Float = 0.1,
    minHalfExtent: Float = 0.25
  ) -> TightDirectionalShadowBounds {
    let zLen = simd_length(lightDirection)
    let z: SIMD3<Float> =
      (zLen.isFinite && zLen > 1e-6) ? (lightDirection / zLen) : SIMD3<Float>(0, 1, 0)
    let up: SIMD3<Float> = abs(z.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
    let rawX = simd_cross(up, z)
    let xLen = simd_length(rawX)
    let x: SIMD3<Float> = (xLen.isFinite && xLen > 1e-6) ? (rawX / xLen) : SIMD3<Float>(1, 0, 0)
    let y = simd_cross(z, x)

    let center = (boundsMin + boundsMax) * 0.5
    var minX = Float.greatestFiniteMagnitude
    var maxX = -Float.greatestFiniteMagnitude
    var minY = Float.greatestFiniteMagnitude
    var maxY = -Float.greatestFiniteMagnitude
    var minZ = Float.greatestFiniteMagnitude
    var maxZ = -Float.greatestFiniteMagnitude
    for c in 0..<8 {
      let p = SIMD3<Float>(
        (c & 1) != 0 ? boundsMax.x : boundsMin.x,
        (c & 2) != 0 ? boundsMax.y : boundsMin.y,
        (c & 4) != 0 ? boundsMax.z : boundsMin.z
      ) - center
      let lx = simd_dot(p, x)
      let ly = simd_dot(p, y)
      let lz = simd_dot(p, z)
      if lx < minX { minX = lx }
      if lx > maxX { maxX = lx }
      if ly < minY { minY = ly }
      if ly > maxY { maxY = ly }
      if lz < minZ { minZ = lz }
      if lz > maxZ { maxZ = lz }
    }
    if !minX.isFinite {
      minX = -1; maxX = 1; minY = -1; maxY = 1; minZ = -1; maxZ = 1
    }
    let padX = max(minMargin, (maxX - minX) * marginFraction)
    let padY = max(minMargin, (maxY - minY) * marginFraction)
    let padZ = max(minMargin, (maxZ - minZ) * marginFraction)
    var left = minX - padX
    var right = maxX + padX
    var bottom = minY - padY
    var top = maxY + padY
    if right - left < minHalfExtent * 2 {
      let mid = (left + right) * 0.5
      left = mid - minHalfExtent
      right = mid + minHalfExtent
    }
    if top - bottom < minHalfExtent * 2 {
      let mid = (bottom + top) * 0.5
      bottom = mid - minHalfExtent
      top = mid + minHalfExtent
    }
    let nearZ = maxZ + padZ
    let farZ = minZ - padZ
    let depthSpan = max(0.5, nearZ - farZ)
    let distance = max(nearZ + max(1.0, depthSpan * 0.25), 2.0)
    let near = max(0.1, distance - nearZ)
    let far = max(near + 0.5, distance - farZ)
    let halfExtent = max(right - left, top - bottom) * 0.5
    let maximumDistance = max(8.0, min(250.0, depthSpan * 1.5 + halfExtent))
    return TightDirectionalShadowBounds(
      left: left,
      right: right,
      bottom: bottom,
      top: top,
      near: near,
      far: far,
      halfExtent: halfExtent,
      depthSpan: depthSpan,
      maximumDistance: maximumDistance
    )
  }

  /// Computes hardware slope-scaled shadow depth bias (`polygonOffsetFactor`) matching Web & Android.
  public static func computeDirectionalShadowSlopeBias(
    filterRadius: Float,
    normalBiasMeters: Float,
    texelSizeMeters: Float
  ) -> Float {
    let r: Float = (filterRadius.isFinite && filterRadius > 0) ? filterRadius : 2.0
    let nbTexels: Float =
      (texelSizeMeters.isFinite && texelSizeMeters > 1e-6 && normalBiasMeters.isFinite)
      ? max(0.0, normalBiasMeters / texelSizeMeters)
      : 0.85
    return max(1.0, min(3.5, r + 0.75 - nbTexels))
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

  /// Default declarative quality preset (parity with `<three-live quality="auto">`).
  public static let defaultQualityPreset: XRQualityPreset = .auto
  /// Default cap on simultaneous active non-shadow local punctual lights (`auto` / `medium`).
  public static let defaultMaxActiveLocalLights: Int = 16
  /// Hard upper clamp for numeric `max-active-local-lights` overrides (`nil` = unlimited).
  public static let maxActiveLocalLightsLimit: Int = 128
  /// Punctual lights at or below this intensity are culled without consuming an active slot.
  public static let localLightMinIntensity: Double = 1e-3
  /// Score multiplier keeping currently active local lights sticky across midpoints.
  public static let localLightHysteresisFactor: Double = 1.25
  /// Minimum camera-cone view weight applied to lights directly behind the camera.
  public static let localLightRearWeight: Double = 0.15

  /// Parses a declarative `quality` preset string (trimmed, lowercased; unknown → `.auto`).
  public static func parseQualityPreset(_ raw: String?) -> XRQualityPreset {
    let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return XRQualityPreset(rawValue: trimmed) ?? defaultQualityPreset
  }

  /// Resolves the canonical `XRQualityPresetConfig` table (exact parity with Web, Rust, Android).
  public static func resolveQualityPresetConfig(_ preset: XRQualityPreset) -> XRQualityPresetConfig {
    switch preset {
    case .auto:
      return XRQualityPresetConfig(
        preset: .auto,
        adaptive: true,
        maxDpr: nil,
        shadowMapSize: nil,
        aoQuality: nil,
        bloom: nil,
        mirrorResolutionScale: 1.0,
        mirrorMaxSamples: nil,
        mirrorMaxBounces: nil,
        textureAnisotropy: nil,
        maxActiveLocalLights: 16,
        maxLocalShadowLights: nil,
        transmissionScale: 1.0
      )
    case .low:
      return XRQualityPresetConfig(
        preset: .low,
        adaptive: false,
        maxDpr: 1.0,
        shadowMapSize: 1024,
        aoQuality: .off,
        bloom: false,
        mirrorResolutionScale: 0.5,
        mirrorMaxSamples: 0,
        mirrorMaxBounces: 1,
        textureAnisotropy: 2,
        maxActiveLocalLights: 8,
        maxLocalShadowLights: 1,
        transmissionScale: 0.5
      )
    case .medium:
      return XRQualityPresetConfig(
        preset: .medium,
        adaptive: true,
        maxDpr: 1.5,
        shadowMapSize: 2048,
        aoQuality: .low,
        bloom: true,
        mirrorResolutionScale: 0.75,
        mirrorMaxSamples: 2,
        mirrorMaxBounces: 1,
        textureAnisotropy: 4,
        maxActiveLocalLights: 16,
        maxLocalShadowLights: 2,
        transmissionScale: 0.75
      )
    case .high:
      return XRQualityPresetConfig(
        preset: .high,
        adaptive: false,
        maxDpr: 2.0,
        shadowMapSize: 2048,
        aoQuality: .medium,
        bloom: true,
        mirrorResolutionScale: 1.0,
        mirrorMaxSamples: 4,
        mirrorMaxBounces: 2,
        textureAnisotropy: 8,
        maxActiveLocalLights: 24,
        maxLocalShadowLights: 4,
        transmissionScale: 1.0
      )
    case .ultra:
      return XRQualityPresetConfig(
        preset: .ultra,
        adaptive: false,
        maxDpr: nil,
        shadowMapSize: 4096,
        aoQuality: .high,
        bloom: true,
        mirrorResolutionScale: 1.0,
        mirrorMaxSamples: 4,
        mirrorMaxBounces: 2,
        textureAnisotropy: 8,
        maxActiveLocalLights: nil,
        maxLocalShadowLights: 8,
        transmissionScale: 1.0
      )
    }
  }

  /// Clamps an integer `max-active-local-lights` override (`nil` or `< 0` → `nil` unlimited, else `0...128`).
  public static func clampMaxActiveLocalLights(_ raw: Int?) -> Int? {
    guard let v = raw, v >= 0 else { return nil }
    return min(maxActiveLocalLightsLimit, v)
  }

  /// Clamps a floating-point `max-active-local-lights` override (`NaN` → `16`, `< 0` or infinite → `nil`, else `0...128`).
  public static func clampMaxActiveLocalLights(double raw: Double) -> Int? {
    if raw.isNaN { return defaultMaxActiveLocalLights }
    if raw < 0.0 || !raw.isFinite { return nil }
    if raw >= Double(maxActiveLocalLightsLimit) { return maxActiveLocalLightsLimit }
    return min(maxActiveLocalLightsLimit, Int(raw.rounded()))
  }

  /// Selects up to `maxCount` active local punctual lights by perceptual (`sqrt(intensity)`)
  /// lit-volume-aware proximity (`dEdge^2 + 0.25*d^2 + 0.5` when bounded, `d^2 + 1` when
  /// unbounded) with `<= 1e-3` intensity culling, optional 6-plane normalized frustum sphere /
  /// tight spotlight-cone culling, optional forward camera-cone alignment weighting
  /// (`0.15 + 0.85 * (0.5 + 0.5 * dot)^2`), sticky hysteresis (`1.25x` default), and
  /// deterministic ascending `id` tie-breaking.
  public static func selectActiveLocalLights(
    candidates: [XRLocalShadowLightCandidate],
    cameraPos: SIMD3<Double>,
    maxCount: Int,
    frustumPlanes: [SIMD4<Double>]? = nil,
    hysteresis: Double = localLightHysteresisFactor,
    cameraForward: SIMD3<Double>? = nil
  ) -> [Int] {
    guard maxCount > 0, !candidates.isEmpty else { return [] }
    let hyst = (hysteresis.isFinite && hysteresis >= 1.0) ? hysteresis : 1.0
    let cx = cameraPos.x.isFinite ? cameraPos.x : 0.0
    let cy = cameraPos.y.isFinite ? cameraPos.y : 0.0
    let cz = cameraPos.z.isFinite ? cameraPos.z : 0.0
    var fwdUnit: SIMD3<Double>? = nil
    if let f = cameraForward, f.x.isFinite, f.y.isFinite, f.z.isFinite {
      let fl = sqrt(f.x * f.x + f.y * f.y + f.z * f.z)
      if fl.isFinite, fl > 1e-6 {
        fwdUnit = SIMD3<Double>(f.x / fl, f.y / fl, f.z / fl)
      }
    }
    let halfPi = Double.pi * 0.5
    let quarterPi = Double.pi * 0.25
    let scored: [(id: Int, score: Double)] = candidates.compactMap { c in
      guard c.intensity.isFinite, c.intensity > localLightMinIntensity else { return nil }
      let px = c.position.x
      let py = c.position.y
      let pz = c.position.z
      guard px.isFinite, py.isFinite, pz.isFinite else { return nil }
      let range = (c.range.isFinite && c.range > 0.0) ? c.range : 0.0
      var sx = px
      var sy = py
      var sz = pz
      var rad = range
      var hasCone = false
      if range > 0.0,
        let dir = c.direction,
        let angle = c.coneAngleRad,
        dir.x.isFinite, dir.y.isFinite, dir.z.isFinite,
        angle.isFinite, angle > 0.0, angle < halfPi
      {
        let dl = sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z)
        if dl.isFinite, dl > 1e-9 {
          let a = max(0.01, angle)
          let ca = cos(a)
          let h = a < quarterPi ? (range / (2.0 * ca)) : (range * ca)
          rad = a < quarterPi ? h : (range * sin(a))
          let inv = h / dl
          sx = px + dir.x * inv
          sy = py + dir.y * inv
          sz = pz + dir.z * inv
          hasCone = true
        }
      }
      if let planes = frustumPlanes, planes.count >= 6, rad > 0.0 {
        for p in planes.prefix(6) {
          if p.x * sx + p.y * sy + p.z * sz + p.w < -rad {
            return nil
          }
        }
      }
      let vx = px - cx
      let vy = py - cy
      let vz = pz - cz
      let rawDist = sqrt(vx * vx + vy * vy + vz * vz)
      let dist = max(0.1, rawDist)
      let svx = sx - cx
      let svy = sy - cy
      let svz = sz - cz
      let dCenter = hasCone ? sqrt(svx * svx + svy * svy + svz * svz) : rawDist
      var viewWeight = 1.0
      if let f = fwdUnit {
        var fDot: Double =
          rawDist <= 1e-4
          ? 1.0
          : max(-1.0, min(1.0, (f.x * vx + f.y * vy + f.z * vz) / rawDist))
        if hasCone {
          let cDot: Double =
            dCenter <= 1e-4
            ? 1.0
            : max(-1.0, min(1.0, (f.x * svx + f.y * svy + f.z * svz) / dCenter))
          if cDot > fDot { fDot = cDot }
        }
        let align = 0.5 + 0.5 * fDot
        viewWeight = localLightRearWeight + (1.0 - localLightRearWeight) * align * align
      }
      let denom: Double
      if rad > 0.0 {
        let dEdge = max(0.0, dCenter - rad)
        denom = dEdge * dEdge + 0.25 * dist * dist + 0.5
      } else {
        denom = dist * dist + 1.0
      }
      let base = (sqrt(c.intensity) / denom) * viewWeight
      return (id: c.id, score: c.isCurrentlyActive ? base * hyst : base)
    }
    let ordered = scored.sorted { a, b in
      if a.score != b.score { return a.score > b.score }
      return a.id < b.id
    }
    return ordered.prefix(maxCount).map(\.id)
  }
}

/// Declarative rendering quality preset (parity with `<three-live quality="auto|low|medium|high|ultra">`).
public enum XRQualityPreset: String, Sendable, Equatable, CaseIterable {
  case auto
  case low
  case medium
  case high
  case ultra
}

/// Screen-space AO quality specified by `XRQualityPresetConfig`.
public enum XRQualityPresetAoQuality: String, Sendable, Equatable {
  case off
  case low
  case medium
  case high
}

/// Resolved declarative quality preset table (exact parity with Web, Rust, and Android).
public struct XRQualityPresetConfig: Sendable, Equatable {
  public let preset: XRQualityPreset
  public let adaptive: Bool
  public let maxDpr: Double?
  public let shadowMapSize: Int?
  public let aoQuality: XRQualityPresetAoQuality?
  public let bloom: Bool?
  public let mirrorResolutionScale: Double
  public let mirrorMaxSamples: Int?
  public let mirrorMaxBounces: Int?
  public let textureAnisotropy: Int?
  public let maxActiveLocalLights: Int?
  public let maxLocalShadowLights: Int?
  public let transmissionScale: Double

  public init(
    preset: XRQualityPreset,
    adaptive: Bool,
    maxDpr: Double?,
    shadowMapSize: Int?,
    aoQuality: XRQualityPresetAoQuality?,
    bloom: Bool?,
    mirrorResolutionScale: Double,
    mirrorMaxSamples: Int?,
    mirrorMaxBounces: Int?,
    textureAnisotropy: Int?,
    maxActiveLocalLights: Int?,
    maxLocalShadowLights: Int?,
    transmissionScale: Double
  ) {
    self.preset = preset
    self.adaptive = adaptive
    self.maxDpr = maxDpr
    self.shadowMapSize = shadowMapSize
    self.aoQuality = aoQuality
    self.bloom = bloom
    self.mirrorResolutionScale = mirrorResolutionScale
    self.mirrorMaxSamples = mirrorMaxSamples
    self.mirrorMaxBounces = mirrorMaxBounces
    self.textureAnisotropy = textureAnisotropy
    self.maxActiveLocalLights = maxActiveLocalLights
    self.maxLocalShadowLights = maxLocalShadowLights
    self.transmissionScale = transmissionScale
  }
}

/// Input descriptor for deterministic nearest-N local shadow & active local light selection.
public struct XRLocalShadowLightCandidate: Sendable, Equatable {
  public var id: Int
  public var position: SIMD3<Double>
  public var intensity: Double
  public var range: Double
  public var isCurrentlyActive: Bool
  public var direction: SIMD3<Double>?
  public var coneAngleRad: Double?

  public init(
    id: Int,
    position: SIMD3<Double>,
    intensity: Double,
    range: Double = 0.0,
    isCurrentlyActive: Bool = false,
    direction: SIMD3<Double>? = nil,
    coneAngleRad: Double? = nil
  ) {
    self.id = id
    self.position = position
    self.intensity = intensity
    self.range = range
    self.isCurrentlyActive = isCurrentlyActive
    self.direction = direction
    self.coneAngleRad = coneAngleRad
  }
}

/// Screen-space AO execution mode for the adaptive quality ladder (Web `AdaptiveAoMode` parity).
public enum AdaptiveAoMode: String, Sendable, Equatable {
  case full
  case half
  case quarter
  case skip
}

/// Planar mirror execution mode for the adaptive quality ladder (Web `AdaptiveMirrorMode` parity).
public enum AdaptiveMirrorMode: String, Sendable, Equatable {
  case full
  case throttle
  case skip
}

/// Cheap per-frame hints indicating whether Tier 1 / Tier 2 have active work.
public struct AdaptiveEffectHints: Sendable, Equatable {
  public var hasThrottleable: Bool
  public var hasSkippable: Bool

  public init(hasThrottleable: Bool = false, hasSkippable: Bool = false) {
    self.hasThrottleable = hasThrottleable
    self.hasSkippable = hasSkippable
  }
}

/// Resolved rendering knobs for a given adaptive quality tier (`0..4`).
public struct AdaptiveQualityState: Sendable, Equatable {
  public let tier: Int
  public let dprScale: Double
  public let aoMode: AdaptiveAoMode
  public let mirrorMode: AdaptiveMirrorMode
  public let skipBloom: Bool
  public let pauseExposureMeter: Bool
  public let transmissionScale: Double

  public init(
    tier: Int,
    dprScale: Double,
    aoMode: AdaptiveAoMode,
    mirrorMode: AdaptiveMirrorMode,
    skipBloom: Bool,
    pauseExposureMeter: Bool,
    transmissionScale: Double
  ) {
    self.tier = tier
    self.dprScale = dprScale
    self.aoMode = aoMode
    self.mirrorMode = mirrorMode
    self.skipBloom = skipBloom
    self.pauseExposureMeter = pauseExposureMeter
    self.transmissionScale = transmissionScale
  }

  public static let full = AdaptiveQualityState(
    tier: 0,
    dprScale: 1.0,
    aoMode: .full,
    mirrorMode: .full,
    skipBloom: false,
    pauseExposureMeter: false,
    transmissionScale: 1.0
  )
}

/// Result returned from `AdaptiveQualityController` transitions (mirrors Web `quality-change`).
public struct AdaptiveQualityStepResult: Sendable, Equatable {
  public let changed: Bool
  public let dprChanged: Bool
  public let previousTier: Int
  public let state: AdaptiveQualityState
  public let emaMs: Double
  public let settled: Bool
  public let reason: String

  public init(
    changed: Bool,
    dprChanged: Bool,
    previousTier: Int,
    state: AdaptiveQualityState,
    emaMs: Double,
    settled: Bool,
    reason: String
  ) {
    self.changed = changed
    self.dprChanged = dprChanged
    self.previousTier = previousTier
    self.state = state
    self.emaMs = emaMs
    self.settled = settled
    self.reason = reason
  }
}

/// Deterministic GPU-paced adaptive quality ladder (tiers 0–4, parity with Web `AdaptiveQualityController`).
/// Applies zero-realloc cuts (Tier 1 throttle, Tier 2 skip heavy post/mirrors) before scaling DPR
/// (Tier 3 → Tier 4), skips empty no-op tiers, fast-tracks severe stalls (`> 55 ms`) from 0 → 2,
/// grants a 1-frame grace period after DPR resize, and debounces crisp Tier 0 idle settle (`0.25 s`).
public struct AdaptiveQualityController: Sendable, Equatable {
  public static let stepDownMs: Double = 28.0
  public static let fastTrackMs: Double = 55.0
  public static let stepUpMs: Double = 18.0
  public static let slowStreakRequired: Int = 4
  public static let fastStreakRequired: Int = 24
  public static let maxFastStreakRequired: Int = 96
  public static let oscillationWindowSec: Double = 2.0
  public static let settleDebounceSec: Double = 0.25
  public static let maxSampleMs: Double = 2000.0
  public static let emaAlpha: Double = 0.25

  public private(set) var tier: Int = 0
  public private(set) var dprScale: Double = 1.0
  public private(set) var enabled: Bool = true
  public private(set) var emaMs: Double = 0.0
  public private(set) var fastStreakThreshold: Int = AdaptiveQualityController.fastStreakRequired

  private var slowStreak: Int = 0
  private var fastStreak: Int = 0
  private var lastStepUpSec: Double? = nil
  private var graceFrames: Int = 0
  private var lastInteractiveSec: Double? = nil
  private var baseDpr: Double = 1.0
  private var minRenderScale: Double = 0.5

  public init() {}

  public var state: AdaptiveQualityState {
    Self.stateForTier(tier, baseDpr: baseDpr, minRenderScale: minRenderScale)
  }

  /// Returns Tier 0 while `capturing` is `true`, otherwise the live adaptive state.
  public func effectiveState(capturing: Bool) -> AdaptiveQualityState {
    capturing ? .full : state
  }

  private static func clampMinScale(_ raw: Double) -> Double {
    raw.isFinite ? Swift.max(0.5, Swift.min(1.0, raw)) : 0.5
  }

  private static func clampBaseDpr(_ raw: Double) -> Double {
    (raw.isFinite && raw > 0.0) ? raw : 1.0
  }

  public static func resolveTierDprScale(
    tier: Int,
    baseDpr: Double,
    minRenderScale: Double
  ) -> Double {
    if tier <= 2 { return 1.0 }
    let minS = clampMinScale(minRenderScale)
    if tier == 3 {
      let b = clampBaseDpr(baseDpr)
      return Swift.max(minS, b > 1.5 ? Swift.min(0.75, 1.5 / b) : 0.75)
    }
    return Swift.max(minS, 0.5)
  }

  public static func stateForTier(
    _ tier: Int,
    baseDpr: Double = 1.0,
    minRenderScale: Double = 0.5
  ) -> AdaptiveQualityState {
    let clamped = Swift.max(0, Swift.min(4, tier))
    if clamped == 0 { return .full }
    if clamped == 1 {
      return AdaptiveQualityState(
        tier: 1,
        dprScale: 1.0,
        aoMode: .half,
        mirrorMode: .throttle,
        skipBloom: false,
        pauseExposureMeter: true,
        transmissionScale: 0.5
      )
    }
    return AdaptiveQualityState(
      tier: clamped,
      dprScale: resolveTierDprScale(tier: clamped, baseDpr: baseDpr, minRenderScale: minRenderScale),
      aoMode: clamped >= 4 ? .skip : .quarter,
      mirrorMode: .skip,
      skipBloom: true,
      pauseExposureMeter: true,
      transmissionScale: 0.5
    )
  }

  private static func nextDownTier(
    cur: Int,
    baseDpr: Double,
    minS: Double,
    hints: AdaptiveEffectHints,
    fastTrack: Bool
  ) -> Int {
    if cur == 0 && fastTrack && hints.hasSkippable { return 2 }
    guard cur < 4 else { return cur }
    let curDpr = resolveTierDprScale(tier: cur, baseDpr: baseDpr, minRenderScale: minS)
    for cand in (cur + 1)...4 {
      if cand == 1 && hints.hasThrottleable { return 1 }
      if cand == 2 && hints.hasSkippable { return 2 }
      if cand >= 3 && resolveTierDprScale(tier: cand, baseDpr: baseDpr, minRenderScale: minS) < curDpr - 1e-4 {
        return cand
      }
    }
    return cur
  }

  private static func nextUpTier(
    cur: Int,
    baseDpr: Double,
    minS: Double,
    hints: AdaptiveEffectHints
  ) -> Int {
    guard cur > 1 else { return 0 }
    let curDpr = resolveTierDprScale(tier: cur, baseDpr: baseDpr, minRenderScale: minS)
    for cand in stride(from: cur - 1, through: 1, by: -1) {
      if cand == 3 {
        let s3 = resolveTierDprScale(tier: 3, baseDpr: baseDpr, minRenderScale: minS)
        if s3 > curDpr + 1e-4 && s3 < 1.0 - 1e-4 { return 3 }
      } else if cand == 2 && hints.hasSkippable {
        return 2
      } else if cand == 1 && hints.hasThrottleable {
        return 1
      }
    }
    return 0
  }

  @discardableResult
  public mutating func setEnabled(_ enabled: Bool) -> AdaptiveQualityStepResult {
    self.enabled = enabled
    if !enabled {
      return resetToFull(settled: false, reason: "disabled")
    }
    return AdaptiveQualityStepResult(
      changed: false,
      dprChanged: false,
      previousTier: tier,
      state: state,
      emaMs: emaMs,
      settled: false,
      reason: ""
    )
  }

  @discardableResult
  public mutating func setTier(
    _ newTier: Int,
    baseDpr: Double? = nil,
    minRenderScale: Double? = nil
  ) -> AdaptiveQualityStepResult {
    if let b = baseDpr { self.baseDpr = Self.clampBaseDpr(b) }
    if let m = minRenderScale { self.minRenderScale = Self.clampMinScale(m) }
    if !enabled {
      return resetToFull(settled: false, reason: "disabled")
    }
    let clamped = Swift.max(0, Swift.min(4, newTier))
    let prevTier = tier
    let prevDpr = dprScale
    let reportEma = emaMs
    let next = Self.stateForTier(clamped, baseDpr: self.baseDpr, minRenderScale: self.minRenderScale)
    let changed = clamped != prevTier
    tier = clamped
    dprScale = next.dprScale
    slowStreak = 0
    fastStreak = 0
    if changed { emaMs = 0.0 }
    let dprChanged = Swift.abs(next.dprScale - prevDpr) > 1e-4
    if dprChanged { graceFrames = 1 }
    let reason =
      changed
      ? (clamped > prevTier ? "gpu-throttling" : "gpu-recovery")
      : (dprChanged ? (next.dprScale < prevDpr ? "gpu-throttling" : "gpu-recovery") : "")
    return AdaptiveQualityStepResult(
      changed: changed,
      dprChanged: dprChanged,
      previousTier: prevTier,
      state: next,
      emaMs: reportEma,
      settled: false,
      reason: reason
    )
  }

  @discardableResult
  public mutating func resetToFull(
    settled: Bool = false,
    reason: String? = nil
  ) -> AdaptiveQualityStepResult {
    let prevTier = tier
    let prevDpr = dprScale
    tier = 0
    dprScale = 1.0
    emaMs = 0.0
    slowStreak = 0
    fastStreak = 0
    fastStreakThreshold = Self.fastStreakRequired
    lastStepUpSec = nil
    lastInteractiveSec = nil
    graceFrames = 0
    let changed = prevTier != 0
    let dprChanged = Swift.abs(1.0 - prevDpr) > 1e-4
    let isSettled = settled && changed
    return AdaptiveQualityStepResult(
      changed: changed,
      dprChanged: dprChanged,
      previousTier: prevTier,
      state: .full,
      emaMs: 0.0,
      settled: isSettled,
      reason: reason ?? (isSettled ? "idle-settle" : (changed ? "reset" : ""))
    )
  }

  @discardableResult
  public mutating func recordFrame(
    sampleMs: Double,
    interactive: Bool,
    nowSec: Double,
    baseDpr: Double = 2.0,
    minRenderScale: Double = 0.5,
    hints: AdaptiveEffectHints = AdaptiveEffectHints()
  ) -> AdaptiveQualityStepResult {
    let b = Self.clampBaseDpr(baseDpr)
    let minS = Self.clampMinScale(minRenderScale)
    self.baseDpr = b
    self.minRenderScale = minS
    if interactive && nowSec.isFinite {
      lastInteractiveSec = nowSec
    }
    if !enabled {
      return resetToFull(settled: false, reason: "disabled")
    }
    let prevTier = tier
    let prevDpr = dprScale
    if !sampleMs.isFinite || sampleMs < 0.0 || sampleMs > Self.maxSampleMs {
      let cur = Self.stateForTier(tier, baseDpr: b, minRenderScale: minS)
      dprScale = cur.dprScale
      return AdaptiveQualityStepResult(
        changed: false,
        dprChanged: Swift.abs(cur.dprScale - prevDpr) > 1e-4,
        previousTier: prevTier,
        state: cur,
        emaMs: emaMs,
        settled: false,
        reason: ""
      )
    }
    if graceFrames > 0 {
      graceFrames -= 1
      let cur = Self.stateForTier(tier, baseDpr: b, minRenderScale: minS)
      dprScale = cur.dprScale
      return AdaptiveQualityStepResult(
        changed: false,
        dprChanged: Swift.abs(cur.dprScale - prevDpr) > 1e-4,
        previousTier: prevTier,
        state: cur,
        emaMs: emaMs,
        settled: false,
        reason: ""
      )
    }

    emaMs = emaMs == 0.0 ? sampleMs : (emaMs * (1.0 - Self.emaAlpha) + sampleMs * Self.emaAlpha)
    var nextTier = tier
    if interactive && emaMs > Self.stepDownMs {
      slowStreak += 1
      fastStreak = 0
      if slowStreak >= Self.slowStreakRequired {
        slowStreak = 0
        let cand = Self.nextDownTier(
          cur: tier,
          baseDpr: b,
          minS: minS,
          hints: hints,
          fastTrack: emaMs > Self.fastTrackMs
        )
        if cand != tier {
          if let lastUp = lastStepUpSec, nowSec.isFinite, nowSec >= lastUp, nowSec - lastUp <= Self.oscillationWindowSec {
            fastStreakThreshold = Swift.min(Self.maxFastStreakRequired, fastStreakThreshold * 2)
          }
          nextTier = cand
        }
      }
    } else if emaMs < Self.stepUpMs && tier > 0 {
      fastStreak += 1
      slowStreak = 0
      if fastStreak >= fastStreakThreshold {
        fastStreak = 0
        let cand = Self.nextUpTier(cur: tier, baseDpr: b, minS: minS, hints: hints)
        if cand != tier {
          if nowSec.isFinite { lastStepUpSec = nowSec }
          nextTier = cand
        }
      }
    } else {
      slowStreak = 0
      fastStreak = 0
    }

    let nextState = Self.stateForTier(nextTier, baseDpr: b, minRenderScale: minS)
    let changed = nextTier != prevTier
    let dprChanged = Swift.abs(nextState.dprScale - prevDpr) > 1e-4
    let reportEma = emaMs
    tier = nextTier
    dprScale = nextState.dprScale
    if changed { emaMs = 0.0 }
    if dprChanged { graceFrames = 1 }
    let reason =
      changed
      ? (nextTier > prevTier ? "gpu-throttling" : "gpu-recovery")
      : (dprChanged ? (nextState.dprScale < prevDpr ? "gpu-throttling" : "gpu-recovery") : "")
    return AdaptiveQualityStepResult(
      changed: changed,
      dprChanged: dprChanged,
      previousTier: prevTier,
      state: nextState,
      emaMs: reportEma,
      settled: false,
      reason: reason
    )
  }

  @discardableResult
  public mutating func settleIfDue(
    nowSec: Double,
    interactive: Bool = false,
    debounceSec: Double = AdaptiveQualityController.settleDebounceSec
  ) -> AdaptiveQualityStepResult {
    if interactive {
      if nowSec.isFinite { lastInteractiveSec = nowSec }
    } else if tier > 0 && nowSec.isFinite {
      if let last = lastInteractiveSec {
        if nowSec - last >= debounceSec {
          return resetToFull(settled: true)
        }
      } else {
        return resetToFull(settled: true)
      }
    }
    return AdaptiveQualityStepResult(
      changed: false,
      dprChanged: false,
      previousTier: tier,
      state: state,
      emaMs: emaMs,
      settled: false,
      reason: ""
    )
  }
}
