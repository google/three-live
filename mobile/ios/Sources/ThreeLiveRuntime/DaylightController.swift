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

/// Host mode for automatic dusk/daylight lamp switching (`daylight-lamps`).
public enum DaylightLampsMode: String, Equatable, Sendable {
  case auto = "auto"
  case allPunctual = "all-punctual"
  case on = "on"
  case off = "off"
}

/// Evaluated physical solar & sky lighting state for a given hour + azimuth.
public struct DaylightState: Equatable, Sendable {
  public let hour: Double
  public let sunAzimuthDeg: Double
  public let elevationDeg: Double
  public let lightDirection: SIMD3<Float>
  public let isNight: Bool
  public let sunColor: SIMD3<Float>
  public let sunIntensity: Float
  public let skyZenithColor: SIMD3<Float>
  public let skyHorizonColor: SIMD3<Float>
  public let groundColor: SIMD3<Float>
  public let ambientIntensity: Float
}

/// Cross-platform physical time-of-day solar model and daylight-dependent lamp
/// switching controller mirroring `three-live/src/daylight.ts` and
/// `DaylightController.kt`.
public final class DaylightController {
  public private(set) var timeOfDay: Double?
  public private(set) var sunAzimuthDeg: Double = 145.0
  public private(set) var daylightLamps: DaylightLampsMode = .auto

  public static let presets: [String: Double] = [
    "dawn": 6.0,
    "morning": 9.0,
    "noon": 12.0,
    "golden-hour": 17.5,
    "golden_hour": 17.5,
    "goldenhour": 17.5,
    "dusk": 18.25,
    "night": 22.5,
  ]

  public init() {}

  public func setTimeOfDay(_ value: String?) {
    timeOfDay = Self.parseTimeOfDay(value)
  }

  public func setTimeOfDay(hour: Double?) {
    guard let h = hour, h.isFinite else {
      timeOfDay = nil
      return
    }
    timeOfDay = ((h.truncatingRemainder(dividingBy: 24.0)) + 24.0)
      .truncatingRemainder(dividingBy: 24.0)
  }

  public func setSunAzimuth(_ deg: Double) {
    sunAzimuthDeg = Self.parseSunAzimuth(deg, fallback: 145.0)
  }

  public func setDaylightLamps(_ mode: DaylightLampsMode) {
    daylightLamps = mode
  }

  public func setDaylightLamps(_ raw: String?) {
    daylightLamps = Self.parseDaylightLampsMode(raw)
  }

  /// Evaluates the current solar/sky state, or `nil` when `timeOfDay` is off.
  public func evaluate() -> DaylightState? {
    guard let h = timeOfDay else { return nil }
    return Self.evaluateDaylightState(hour: h, sunAzimuthDeg: sunAzimuthDeg)
  }

  /// Computes the lamp intensity multiplier (`0..1`) for a punctual light node.
  public func lampFactorFor(_ trait: XRLiveLighting?) -> Float {
    guard let state = evaluate() else { return 1.0 }
    return Self.evaluateLampFactor(
      elevationDeg: state.elevationDeg,
      mode: daylightLamps,
      trait: trait)
  }

  /// Computes target `emissiveIntensity` per mesh name across tagged fixtures.
  public func computeTargetMeshEmissives(
    fixtures: [(nodeName: String, trait: XRLiveLighting)]
  ) -> [String: Float] {
    guard let state = evaluate() else { return [:] }
    var out: [String: Float] = [:]
    for (nodeName, trait) in fixtures {
      if trait.role == "sun" { continue }
      let factor = Self.evaluateLampFactor(
        elevationDeg: state.elevationDeg,
        mode: daylightLamps,
        trait: trait)
      let emissive = factor * Float(trait.emissivePeak)
      let target = trait.targetMesh ?? nodeName
      if emissive > (out[target] ?? 0) {
        out[target] = emissive
      }
    }
    return out
  }

  public static func parseTimeOfDay(_ raw: String?) -> Double? {
    guard let raw = raw else { return nil }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "off" || s == "none" || s == "false" { return nil }
    if let preset = presets[s] { return preset }
    guard let n = Double(s), n.isFinite else { return nil }
    return ((n.truncatingRemainder(dividingBy: 24.0)) + 24.0)
      .truncatingRemainder(dividingBy: 24.0)
  }

  public static func parseSunAzimuth(_ raw: Double, fallback: Double = 145.0) -> Double {
    guard raw.isFinite else { return fallback }
    return ((raw.truncatingRemainder(dividingBy: 360.0)) + 360.0)
      .truncatingRemainder(dividingBy: 360.0)
  }

  public static func parseDaylightLampsMode(_ raw: String?) -> DaylightLampsMode {
    guard let raw = raw else { return .auto }
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "all-punctual": return .allPunctual
    case "on": return .on
    case "off": return .off
    default: return .auto
    }
  }

  public static func evaluateDaylightState(
    hour rawHour: Double,
    sunAzimuthDeg rawAzimuthDeg: Double = 145.0
  ) -> DaylightState {
    let hour =
      rawHour.isFinite
      ? ((rawHour.truncatingRemainder(dividingBy: 24.0)) + 24.0)
        .truncatingRemainder(dividingBy: 24.0)
      : 12.0
    let sunAzimuthDeg = parseSunAzimuth(rawAzimuthDeg)
    let elevationDeg = 75.0 * sin(((hour - 6.0) / 12.0) * .pi)
    let elRad = elevationDeg * .pi / 180.0
    let azRad = sunAzimuthDeg * .pi / 180.0

    let cosEl = cos(elRad)
    let sx = cosEl * sin(azRad)
    let sy = sin(elRad)
    let sz = cosEl * cos(azRad)

    let isNight = elevationDeg < -4.0
    let lightDirection: SIMD3<Float>
    if isNight {
      let mx = -sx
      let my = max(0.35, -sy)
      let mz = -sz
      let mLen = sqrt(mx * mx + my * my + mz * mz)
      let inv = mLen > 0 ? 1.0 / mLen : 1.0
      lightDirection = SIMD3<Float>(Float(mx * inv), Float(my * inv), Float(mz * inv))
    } else {
      let sLen = sqrt(sx * sx + sy * sy + sz * sz)
      let inv = sLen > 0 ? 1.0 / sLen : 1.0
      lightDirection = SIMD3<Float>(Float(sx * inv), Float(sy * inv), Float(sz * inv))
    }

    let dayT = smoothstep(-6.0, 15.0, elevationDeg)
    let horizonWarmth = 1.0 - smoothstep(0.0, 32.0, max(0.0, elevationDeg))
    let twilightPeak =
      smoothstep(-12.0, 0.0, elevationDeg) * (1.0 - smoothstep(4.0, 24.0, elevationDeg))

    let noonSun = SIMD3<Float>(1.0, 0.98, 0.94)
    let goldenSun = SIMD3<Float>(1.0, 0.62, 0.30)
    let moonColor = SIMD3<Float>(0.55, 0.68, 0.92)
    let daySunColor = lerpRgb(noonSun, goldenSun, horizonWarmth)
    let sunColor = lerpRgb(moonColor, daySunColor, smoothstep(-6.0, -1.0, elevationDeg))
    let sunIntensity = Float(dayT > 0.0 ? 0.12 + 2.68 * pow(dayT, 0.85) : 0.12)

    let nightZenith = SIMD3<Float>(0.04, 0.06, 0.14)
    let twilightZenith = SIMD3<Float>(0.22, 0.30, 0.52)
    let dayZenith = SIMD3<Float>(0.32, 0.58, 0.92)
    let skyZenithColor = lerpRgb(
      lerpRgb(nightZenith, dayZenith, smoothstep(-8.0, 22.0, elevationDeg)),
      twilightZenith,
      twilightPeak * 0.6)

    let nightHorizon = SIMD3<Float>(0.07, 0.09, 0.16)
    let twilightHorizon = SIMD3<Float>(0.92, 0.52, 0.32)
    let dayHorizon = SIMD3<Float>(0.76, 0.86, 0.96)
    let skyHorizonColor = lerpRgb(
      lerpRgb(nightHorizon, dayHorizon, smoothstep(-8.0, 22.0, elevationDeg)),
      twilightHorizon,
      twilightPeak * 0.85)

    let nightGround = SIMD3<Float>(0.05, 0.05, 0.07)
    let dayGround = SIMD3<Float>(0.32, 0.30, 0.28)
    let groundColor = lerpRgb(nightGround, dayGround, smoothstep(-8.0, 20.0, elevationDeg))

    let ambientIntensity = Float(0.12 + 0.88 * smoothstep(-10.0, 20.0, elevationDeg))

    return DaylightState(
      hour: hour,
      sunAzimuthDeg: sunAzimuthDeg,
      elevationDeg: elevationDeg,
      lightDirection: lightDirection,
      isNight: isNight,
      sunColor: sunColor,
      sunIntensity: sunIntensity,
      skyZenithColor: skyZenithColor,
      skyHorizonColor: skyHorizonColor,
      groundColor: groundColor,
      ambientIntensity: ambientIntensity)
  }

  public static func evaluateLampFactor(
    elevationDeg: Double,
    mode: DaylightLampsMode,
    trait: XRLiveLighting? = nil
  ) -> Float {
    if trait?.role == "sun" { return 1.0 }
    if mode == .on { return 1.0 }
    if mode == .off { return trait != nil ? 0.0 : 1.0 }

    let duskThreshold: Double
    let fadeWidth: Double
    if let t = trait {
      duskThreshold = t.duskThreshold
      fadeWidth = t.fadeWidth
    } else if mode == .allPunctual {
      duskThreshold = 10.0
      fadeWidth = 12.0
    } else {
      return 1.0
    }

    let half = max(0.25, fadeWidth * 0.5)
    let u = clamp01((duskThreshold + half - elevationDeg) / (2.0 * half))
    return Float(u * u * (3.0 - 2.0 * u))
  }

  /// Evaluates linear RGB procedural sky dome radiance along `direction` for a
  /// given `DaylightState`. Mirrors `evaluateSkyDomeColor` in TS and Kotlin.
  public static func evaluateSkyDomeColor(
    direction: SIMD3<Float>,
    state: DaylightState
  ) -> SIMD3<Float> {
    let len = Double(simd_length(direction))
    let inv = len > 0.0 ? 1.0 / len : 1.0
    let nx = Double(direction.x) * inv
    let ny = Double(direction.y) * inv
    let nz = Double(direction.z) * inv

    if ny < 0.0 {
      let g = smoothstep(0.0, 0.25, -ny)
      return lerpRgb(state.skyHorizonColor, state.groundColor, g)
    }

    let zenithT = pow(clamp01(ny), 0.55)
    let base = lerpRgb(state.skyHorizonColor, state.skyZenithColor, zenithT)
    let ld = state.lightDirection
    let sunDot = nx * Double(ld.x) + ny * Double(ld.y) + nz * Double(ld.z)
    let clampedDot = max(0.0, sunDot)
    let halo = pow(clampedDot, state.isNight ? 24.0 : 14.0) * (state.isNight ? 0.25 : 0.45)
    let disc = smoothstep(0.9992, 0.99985, sunDot) * (state.isNight ? 1.2 : 4.5)
    let boost = Float(halo + disc)
    return base + state.sunColor * boost
  }

  /// Returns true for glossy transparent architectural glazing (`transparent`,
  /// `clearcoat >= 0.5`, `roughness <= 0.15`), excluding matte/frosted glass.
  /// Mirrors `isReflectiveClearcoatGlass` in `daylight.ts` and `DaylightController.kt`.
  public static func isReflectiveClearcoatGlass(
    transparent: Bool,
    clearcoat: Float,
    roughness: Float
  ) -> Bool {
    transparent && clearcoat.isFinite && clearcoat >= 0.5 && roughness.isFinite && roughness <= 0.15
  }

  /// Evaluates whether a PBR material should receive an independent per-material
  /// PMREM `envMapIntensity` (decoupled from scene diffuse IBL), returning the
  /// target intensity or `nil` to inherit scene ambient IBL.
  /// Mirrors `evaluateMaterialEnvIntensity` in `daylight.ts` and `DaylightController.kt`.
  public static func evaluateMaterialEnvIntensity(
    transparent: Bool,
    metallic: Float,
    roughness: Float,
    clearcoat: Float,
    origEnvMapIntensity: Float = 1.0,
    explicitEnvMapIntensity: Float? = nil,
    dielecEnv: Float? = nil,
    daylightAmbientIntensity: Float? = nil
  ) -> Float? {
    let dlScale: Float? = daylightAmbientIntensity.flatMap {
      $0.isFinite ? Float(clamp01(Double($0))) : nil
    }
    if let explicit = explicitEnvMapIntensity, explicit.isFinite {
      let base = max(0.0, explicit)
      return dlScale.map { base * $0 } ?? base
    }
    let orig = origEnvMapIntensity.isFinite ? max(0.0, origEnvMapIntensity) : 1.0
    let cc = clearcoat.isFinite ? Float(clamp01(Double(clearcoat))) : 0.0
    let isGlass = isReflectiveClearcoatGlass(
      transparent: transparent, clearcoat: cc, roughness: roughness)
    if let dl = dlScale {
      return isGlass ? orig * (1.0 + 0.35 * cc) * dl : nil
    }
    if let dEnv = dielecEnv, dEnv.isFinite {
      let metal = metallic.isFinite ? Float(clamp01(Double(metallic))) : 0.0
      if !transparent && metal > 0.1 {
        let factor = dEnv + (1.05 - dEnv) * Float(pow(Double(metal), 0.65))
        return orig * factor
      }
      if isGlass {
        let factor = max(dEnv, 1.0 + 0.35 * cc)
        return orig * factor
      }
    }
    return nil
  }

  /// Maps a decoupled material `targetEnvIntensity` into calibrated RealityKit/Filament
  /// `(clearcoat, specular)` factors in `[0, 1]`, dimming smoothly with daylight sky
  /// luminance at dusk and night.
  public static func evaluateGlassReflectionFactors(
    clearcoat: Float,
    targetEnvIntensity: Float,
    sceneEnvIntensity: Float,
    daylightAmbientIntensity: Float? = nil
  ) -> (clearcoat: Float, specular: Float) {
    let cc = clearcoat.isFinite ? Float(clamp01(Double(clearcoat))) : 0.0
    let target = targetEnvIntensity.isFinite ? max(0.0, targetEnvIntensity) : 0.0
    let sceneEnv = sceneEnvIntensity.isFinite ? max(0.20, sceneEnvIntensity) : 0.56
    let dlScale = daylightAmbientIntensity.flatMap {
      $0.isFinite ? Float(clamp01(Double($0))) : nil
    } ?? 1.0
    let effClearcoat = Float(clamp01(Double(cc * min(1.0, target))))
    let ratio = min(2.0, target / sceneEnv)
    let effSpecular = Float(clamp01(Double(0.5 * ratio * dlScale)))
    return (clearcoat: effClearcoat, specular: effSpecular)
  }

  private static func clamp01(_ x: Double) -> Double {
    max(0.0, min(1.0, x))
  }

  private static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
    let denom = edge1 - edge0
    if abs(denom) < 1e-6 { return x >= edge1 ? 1.0 : 0.0 }
    let t = clamp01((x - edge0) / denom)
    return t * t * (3.0 - 2.0 * t)
  }

  private static func lerpRgb(
    _ a: SIMD3<Float>, _ b: SIMD3<Float>, _ t: Double
  ) -> SIMD3<Float> {
    let u = Float(clamp01(t))
    return a + (b - a) * u
  }

  // MARK: - UltraHDR Gain Map (Adobe XMP `hdrgm:` 1.0 parity with Web)

  /// Normalized UltraHDR gainmap parameters matching Web `rgbe-env.ts`.
  public struct UltraHDRGainMapMetadata: Equatable, Sendable {
    public let gainMapMin: SIMD3<Double>
    public let gainMapMax: SIMD3<Double>
    public let gamma: SIMD3<Double>
    public let offsetSDR: SIMD3<Double>
    public let offsetHDR: SIMD3<Double>
    public let hdrCapacityMin: Double
    public let hdrCapacityMax: Double
    public let baseRenditionIsHDR: Bool

    public init(
      gainMapMin: SIMD3<Double>, gainMapMax: SIMD3<Double>, gamma: SIMD3<Double>,
      offsetSDR: SIMD3<Double>, offsetHDR: SIMD3<Double>,
      hdrCapacityMin: Double, hdrCapacityMax: Double, baseRenditionIsHDR: Bool
    ) {
      self.gainMapMin = gainMapMin
      self.gainMapMax = gainMapMax
      self.gamma = gamma
      self.offsetSDR = offsetSDR
      self.offsetHDR = offsetHDR
      self.hdrCapacityMin = hdrCapacityMin
      self.hdrCapacityMax = hdrCapacityMax
      self.baseRenditionIsHDR = baseRenditionIsHDR
    }
  }

  /// Parses Adobe `hdrgm:` XMP metadata (attribute, scalar element, or RGB `<rdf:Seq>`).
  public static func parseUltraHDRGainMapXmp(_ xmp: String) -> UltraHDRGainMapMetadata? {
    guard xmp.contains("hdrgm:") else { return nil }
    let fullRange = NSRange(xmp.startIndex..., in: xmp)
    func toVec3(_ vals: [Double]) -> SIMD3<Double> {
      let a = vals[0]
      let b = vals.count > 1 ? vals[1] : a
      let c = vals.count > 2 ? vals[2] : b
      return SIMD3<Double>(a, b, c)
    }
    // Returns .none when absent, .some(nil) when malformed, .some([Double]) when valid.
    func field(_ name: String) -> [Double]?? {
      let attrPat = "(?:^|\\s)hdrgm:\(name)\\s*=\\s*([\"'])([^\"']*)\\1"
      if let re = try? NSRegularExpression(pattern: attrPat),
        let m = re.firstMatch(in: xmp, range: fullRange),
        let r = Range(m.range(at: 2), in: xmp)
      {
        let s = xmp[r].trimmingCharacters(in: .whitespacesAndNewlines)
        guard let v = Double(s), v.isFinite else { return .some(nil) }
        return .some([v])
      }
      guard xmp.contains("</hdrgm:\(name)>") else { return .none }
      let elPat = "<hdrgm:\(name)(?:\\s[^>]*[^/>])?>([\\s\\S]*?)</hdrgm:\(name)>"
      guard let elRe = try? NSRegularExpression(pattern: elPat),
        let em = elRe.firstMatch(in: xmp, range: fullRange),
        let br = Range(em.range(at: 1), in: xmp)
      else { return .none }
      let body = String(xmp[br])
      let liRe = try? NSRegularExpression(pattern: "<rdf:li\\b[^>]*>([^<]*)</rdf:li>")
      let liMatches = liRe?.matches(in: body, range: NSRange(body.startIndex..., in: body)) ?? []
      let rawTokens: [String] = liMatches.isEmpty
        ? [body]
        : liMatches.prefix(3).compactMap { Range($0.range(at: 1), in: body).map { String(body[$0]) } }
      var parsed: [Double] = []
      for tok in rawTokens {
        guard let v = Double(tok.trimmingCharacters(in: .whitespacesAndNewlines)), v.isFinite else {
          return .some(nil)
        }
        parsed.append(v)
      }
      return parsed.isEmpty ? .some(nil) : .some(parsed)
    }
    guard let rawMaxOpt = field("GainMapMax"), let rawMax = rawMaxOpt else { return nil }
    let rawGamOpt = field("Gamma")
    if case .some(nil) = rawGamOpt { return nil }
    let gMax = toVec3(rawMax)
    let gamma = (rawGamOpt ?? nil).map(toVec3) ?? SIMD3<Double>(repeating: 1.0)
    guard gamma.x > 0 && gamma.y > 0 && gamma.z > 0 else { return nil }
    let gMin = (field("GainMapMin") ?? nil).map(toVec3) ?? SIMD3<Double>(repeating: 0.0)
    let offSdr = (field("OffsetSDR") ?? nil).map(toVec3) ?? SIMD3<Double>(repeating: 1.0 / 64.0)
    let offHdr = (field("OffsetHDR") ?? nil).map(toVec3) ?? SIMD3<Double>(repeating: 1.0 / 64.0)
    let capMin = (field("HDRCapacityMin") ?? nil)?.first ?? 0.0
    let capMax = (field("HDRCapacityMax") ?? nil)?.first ?? max(gMax.x, max(gMax.y, gMax.z))
    let basePat = "(?:^|\\s)hdrgm:BaseRenditionIsHDR\\s*=\\s*([\"'])true\\1|<hdrgm:BaseRenditionIsHDR(?:\\s[^>]*[^/>])?>\\s*true\\s*</hdrgm:BaseRenditionIsHDR>"
    let baseHdr = xmp.range(of: basePat, options: [.regularExpression, .caseInsensitive]) != nil
    return UltraHDRGainMapMetadata(
      gainMapMin: gMin,
      gainMapMax: gMax,
      gamma: gamma,
      offsetSDR: offSdr,
      offsetHDR: offHdr,
      hdrCapacityMin: capMin,
      hdrCapacityMax: capMax,
      baseRenditionIsHDR: baseHdr
    )
  }

  /// Linear-space UltraHDR channel recovery matching Web `reconstructUltraHDR` / ISO 21496-1.
  public static func reconstructUltraHDRChannel(
    sdrSrgb: Double, gainSample: Double,
    gainMapMin: Double, gainMapMax: Double, gamma: Double,
    offsetSDR: Double, offsetHDR: Double, weight: Double = 1.0
  ) -> Double {
    let s = clamp01(sdrSrgb)
    let lin = s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4)
    if weight == 0.0 { return lin }
    let g = clamp01(gainSample)
    let logRec = gamma == 1.0 ? g : pow(g, 1.0 / max(gamma, 1e-6))
    let logBoost = min(24.0, max(-24.0, (gainMapMin * (1.0 - logRec) + gainMapMax * logRec) * weight))
    let hdr = (lin + offsetSDR) * pow(2.0, logBoost) - offsetHDR
    return min(65504.0, max(0.0, hdr.isFinite ? hdr : (hdr > 0 ? 65504.0 : 0.0)))
  }
}
