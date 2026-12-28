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

/// Procedural equirectangular sky mode (`<three-live sky="...">`).
public enum XRSkyMode: String, Equatable, Sendable {
  case gradient = "gradient"
  case atmospheric = "atmospheric"
  case twilight = "twilight"
}

/// Scene-level procedural sky & neutral IBL configuration (`extras.xr.sky`).
public struct XRSkyOptions: Equatable, Sendable {
  public var mode: XRSkyMode
  public var clouds: Float?
  public var iblNeutrality: Float?
  public var iblGroundLift: Float?

  public init(
    mode: XRSkyMode = .atmospheric,
    clouds: Float? = nil,
    iblNeutrality: Float? = nil,
    iblGroundLift: Float? = nil
  ) {
    self.mode = mode
    self.clouds = clouds
    self.iblNeutrality = iblNeutrality
    self.iblGroundLift = iblGroundLift
  }
}

/// Distance fog falloff curve (`<three-live fog="...">`).
public enum XRFogType: String, Equatable, Sendable {
  case linear = "linear"
  case exp2 = "exp2"
}

/// Cross-platform distance fog specification (`extras.xr.fog`).
public struct XRFogOptions: Equatable, Sendable {
  public var type: XRFogType
  public var color: String
  public var near: Float?
  public var far: Float?
  public var density: Float?
  public var autoMatchHorizon: Bool

  public init(
    type: XRFogType = .linear,
    color: String = "#dbe8f2",
    near: Float? = nil,
    far: Float? = nil,
    density: Float? = nil,
    autoMatchHorizon: Bool = false
  ) {
    self.type = type
    self.color = color
    self.near = near
    self.far = far
    self.density = density
    self.autoMatchHorizon = autoMatchHorizon
  }
}

/// Geographic solar ephemeris inputs (`extras.xr.solar` / host attrs).
public struct XRSolarOptions: Equatable, Sendable {
  public var latitude: Double
  public var longitude: Double?
  public var date: String?
  public var timeOfDay: Double?
  public var tzOffsetHours: Double?
  public var northYawDeg: Double?
  public var timeOfDayEvent: String?

  public init(
    latitude: Double,
    longitude: Double? = nil,
    date: String? = nil,
    timeOfDay: Double? = nil,
    tzOffsetHours: Double? = nil,
    northYawDeg: Double? = nil,
    timeOfDayEvent: String? = nil
  ) {
    self.latitude = latitude
    self.longitude = longitude
    self.date = date
    self.timeOfDay = timeOfDay
    self.tzOffsetHours = tzOffsetHours
    self.northYawDeg = northYawDeg
    self.timeOfDayEvent = timeOfDayEvent
  }
}

/// Polar day/night classification for a latitude and date (against `-0.833°` horizon).
public enum XRPolarState: String, Equatable, Sendable {
  case normal = "normal"
  case polarDay = "polar-day"
  case polarNight = "polar-night"
}

/// Analytically solved daily solar event times in `[0, 24)` (`nil` when uncrossed).
/// Mirrors `SolarEvents` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.kt`.
public struct XRSolarEvents: Equatable, Sendable {
  public let polarState: XRPolarState
  public let dayLengthHours: Double
  public let minElevationDeg: Double
  public let maxElevationDeg: Double
  public let solarNoonHours: Double
  public let solarMidnightHours: Double
  public let declinationDeg: Double
  public let eqTimeMinutes: Double
  public let dayOfYear: Int
  public let northYawDeg: Double
  public let dawn: Double?
  public let blueHourMorning: Double?
  public let sunrise: Double?
  public let goldenHourMorning: Double?
  public let morning: Double?
  public let midday: Double
  public let afternoon: Double?
  public let goldenHour: Double?
  public let sunset: Double?
  public let blueHour: Double?
  public let dusk: Double?
  public let night: Double?

  public init(
    polarState: XRPolarState,
    dayLengthHours: Double,
    minElevationDeg: Double,
    maxElevationDeg: Double,
    solarNoonHours: Double,
    solarMidnightHours: Double,
    declinationDeg: Double,
    eqTimeMinutes: Double,
    dayOfYear: Int,
    northYawDeg: Double,
    dawn: Double?,
    blueHourMorning: Double?,
    sunrise: Double?,
    goldenHourMorning: Double?,
    morning: Double?,
    midday: Double,
    afternoon: Double?,
    goldenHour: Double?,
    sunset: Double?,
    blueHour: Double?,
    dusk: Double?,
    night: Double?
  ) {
    self.polarState = polarState
    self.dayLengthHours = dayLengthHours
    self.minElevationDeg = minElevationDeg
    self.maxElevationDeg = maxElevationDeg
    self.solarNoonHours = solarNoonHours
    self.solarMidnightHours = solarMidnightHours
    self.declinationDeg = declinationDeg
    self.eqTimeMinutes = eqTimeMinutes
    self.dayOfYear = dayOfYear
    self.northYawDeg = northYawDeg
    self.dawn = dawn
    self.blueHourMorning = blueHourMorning
    self.sunrise = sunrise
    self.goldenHourMorning = goldenHourMorning
    self.morning = morning
    self.midday = midday
    self.afternoon = afternoon
    self.goldenHour = goldenHour
    self.sunset = sunset
    self.blueHour = blueHour
    self.dusk = dusk
    self.night = night
  }
}

/// Continuous C1 elevation-driven physical solar lighting (all colors in linear RGB).
/// Mirrors `SolarElevationLighting` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.kt`.
public struct XRSolarElevationLighting: Equatable, Sendable {
  public let elevationDeg: Double
  public let skyZenith: SIMD3<Double>
  public let skyHorizon: SIMD3<Double>
  public let groundColor: SIMD3<Double>
  public let fogHorizonColor: SIMD3<Double>
  public let sunColorTempK: Double
  public let sunColor: SIMD3<Double>
  public let sunIntensity: Double
  public let sunsetGlow: Double
  public let ambientIntensity: Double
  public let hemisphereIntensity: Double
  public let skyAmbientFactor: Double
  public let autoLampFactor: Double

  public init(
    elevationDeg: Double,
    skyZenith: SIMD3<Double>,
    skyHorizon: SIMD3<Double>,
    groundColor: SIMD3<Double>,
    fogHorizonColor: SIMD3<Double>,
    sunColorTempK: Double,
    sunColor: SIMD3<Double>,
    sunIntensity: Double,
    sunsetGlow: Double,
    ambientIntensity: Double,
    hemisphereIntensity: Double,
    skyAmbientFactor: Double,
    autoLampFactor: Double
  ) {
    self.elevationDeg = elevationDeg
    self.skyZenith = skyZenith
    self.skyHorizon = skyHorizon
    self.groundColor = groundColor
    self.fogHorizonColor = fogHorizonColor
    self.sunColorTempK = sunColorTempK
    self.sunColor = sunColor
    self.sunIntensity = sunIntensity
    self.sunsetGlow = sunsetGlow
    self.ambientIntensity = ambientIntensity
    self.hemisphereIntensity = hemisphereIntensity
    self.skyAmbientFactor = skyAmbientFactor
    self.autoLampFactor = autoLampFactor
  }
}

/// Evaluated NOAA/Spencer (1971) geographic solar position.
/// Mirrors `SolarPosition` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.kt`.
public struct XRSolarPosition: Equatable, Sendable {
  public let elevationDeg: Double
  public let azimuthDeg: Double
  public let declinationDeg: Double
  public let eqTimeMinutes: Double
  public let dayOfYear: Int
  public let unitDir: SIMD3<Double>

  public init(
    elevationDeg: Double,
    azimuthDeg: Double,
    declinationDeg: Double,
    eqTimeMinutes: Double,
    dayOfYear: Int,
    unitDir: SIMD3<Double>
  ) {
    self.elevationDeg = elevationDeg
    self.azimuthDeg = azimuthDeg
    self.declinationDeg = declinationDeg
    self.eqTimeMinutes = eqTimeMinutes
    self.dayOfYear = dayOfYear
    self.unitDir = unitDir
  }
}

/// Per-role or per-light declarative mood override (`roleOverrides[role]` / `light.userData.xr.moods[mood]`).
public struct XRMoodLightOverride: Equatable, Sendable {
  public var intensity: Float?
  public var intensityScale: Float?
  public var color: SIMD3<Float>?
  public var decay: Float?

  public init(
    intensity: Float? = nil,
    intensityScale: Float? = nil,
    color: SIMD3<Float>? = nil,
    decay: Float? = nil
  ) {
    self.intensity = intensity
    self.intensityScale = intensityScale
    self.color = color
    self.decay = decay
  }
}

/// Per-mood post-processing bloom override (`mood.bloom`).
public struct XRMoodBloomOverride: Equatable, Sendable {
  public var enabled: Bool?
  public var strength: Float?
  public var threshold: Float?
  public var radius: Float?

  public init(
    enabled: Bool? = nil,
    strength: Float? = nil,
    threshold: Float? = nil,
    radius: Float? = nil
  ) {
    self.enabled = enabled
    self.strength = strength
    self.threshold = threshold
    self.radius = radius
  }
}

/// Partial procedural sky override layered onto baseline sky (`mood.sky`).
public struct XRSkyOverride: Equatable, Sendable {
  public var mode: XRSkyMode?
  public var clouds: Float?
  public var iblNeutrality: Float?
  public var iblGroundLift: Float?

  public init(
    mode: XRSkyMode? = nil,
    clouds: Float? = nil,
    iblNeutrality: Float? = nil,
    iblGroundLift: Float? = nil
  ) {
    self.mode = mode
    self.clouds = clouds
    self.iblNeutrality = iblNeutrality
    self.iblGroundLift = iblGroundLift
  }
}

/// Partial distance fog override layered onto baseline fog (`mood.fog`).
public struct XRFogOverride: Equatable, Sendable {
  public var type: XRFogType?
  public var color: String?
  public var near: Float?
  public var far: Float?
  public var density: Float?
  public var autoMatchHorizon: Bool?

  public init(
    type: XRFogType? = nil,
    color: String? = nil,
    near: Float? = nil,
    far: Float? = nil,
    density: Float? = nil,
    autoMatchHorizon: Bool? = nil
  ) {
    self.type = type
    self.color = color
    self.near = near
    self.far = far
    self.density = density
    self.autoMatchHorizon = autoMatchHorizon
  }
}

/// Immutable baseline snapshot captured once per punctual light prior to mood modulation.
public struct XRLightBaseline: Equatable, Sendable {
  public var intensity: Float
  public var color: SIMD3<Float>
  public var decay: Float?

  public init(intensity: Float, color: SIMD3<Float>, decay: Float? = nil) {
    self.intensity = intensity
    self.color = color
    self.decay = decay
  }
}

/// Resolved effective punctual light properties for an active mood (zero-drift over baseline).
public struct XRResolvedLightState: Equatable, Sendable {
  public var intensity: Float
  public var color: SIMD3<Float>
  public var decay: Float?

  public init(intensity: Float, color: SIMD3<Float>, decay: Float? = nil) {
    self.intensity = intensity
    self.color = color
    self.decay = decay
  }
}

/// Alias matching `XR*` type prefix across `ThreeLiveRuntime`.
public typealias XRMoodPreset = MoodPreset

/// Declarative lighting mood preset overriding physical time-of-day defaults
/// (custom dusk/twilight sky & sun colors, punctual light decay, ground bounce
/// toggle, glass reflection attenuation, lamp/emissive scaling, exposure,
/// per-role light overrides, and layered bloom/sky/fog overrides).
public struct MoodPreset: Equatable, Sendable {
  public var name: String?
  public var timeOfDay: Double?
  public var sunAzimuth: Double?
  public var daylightLamps: DaylightLampsMode?
  public var sunColor: SIMD3<Float>?
  public var skyZenithColor: SIMD3<Float>?
  public var skyHorizonColor: SIMD3<Float>?
  public var groundColor: SIMD3<Float>?
  public var sunIntensity: Float?
  public var sunIntensityScale: Float?
  public var ambientIntensity: Float?
  public var ambientScale: Float?
  public var hemisphereIntensity: Float?
  public var bounceOff: Bool?
  public var lightDecay: Float?
  public var lampIntensityScale: Float?
  public var emissiveScale: Float?
  public var glassEnvAttenuation: Float?
  public var exposure: Float?
  public var roleOverrides: [String: XRMoodLightOverride]
  /// When `true` and `bloom == nil`, explicitly disables bloom for this mood (`bloom: null`).
  public var hasBloomOverride: Bool
  public var bloom: XRMoodBloomOverride?
  public var sky: XRSkyOverride?
  /// When `true` and `fog == nil`, explicitly suppresses fog for this mood (`fog: null`).
  public var hasFogOverride: Bool
  public var fog: XRFogOverride?
  /// Optional symbolic solar event name (e.g. `"sunset"`) dynamically re-solved against `XRSolarOptions`.
  public var timeOfDayEvent: String?
  /// Optional per-mood `MOZ_lightmap` intensity scale (`0..10`, default `1`).
  public var lightMapIntensityScale: Float?

  public init(
    name: String? = nil,
    timeOfDay: Double? = nil,
    sunAzimuth: Double? = nil,
    daylightLamps: DaylightLampsMode? = nil,
    sunColor: SIMD3<Float>? = nil,
    skyZenithColor: SIMD3<Float>? = nil,
    skyHorizonColor: SIMD3<Float>? = nil,
    groundColor: SIMD3<Float>? = nil,
    sunIntensity: Float? = nil,
    sunIntensityScale: Float? = nil,
    ambientIntensity: Float? = nil,
    ambientScale: Float? = nil,
    hemisphereIntensity: Float? = nil,
    bounceOff: Bool? = nil,
    lightDecay: Float? = nil,
    lampIntensityScale: Float? = nil,
    emissiveScale: Float? = nil,
    glassEnvAttenuation: Float? = nil,
    exposure: Float? = nil,
    roleOverrides: [String: XRMoodLightOverride] = [:],
    hasBloomOverride: Bool = false,
    bloom: XRMoodBloomOverride? = nil,
    sky: XRSkyOverride? = nil,
    hasFogOverride: Bool = false,
    fog: XRFogOverride? = nil,
    timeOfDayEvent: String? = nil,
    lightMapIntensityScale: Float? = nil
  ) {
    self.name = name
    self.timeOfDay = timeOfDay
    self.sunAzimuth = sunAzimuth
    self.daylightLamps = daylightLamps
    self.sunColor = sunColor
    self.skyZenithColor = skyZenithColor
    self.skyHorizonColor = skyHorizonColor
    self.groundColor = groundColor
    self.sunIntensity = sunIntensity
    self.sunIntensityScale = sunIntensityScale
    self.ambientIntensity = ambientIntensity
    self.ambientScale = ambientScale
    self.hemisphereIntensity = hemisphereIntensity
    self.bounceOff = bounceOff
    self.lightDecay = lightDecay
    self.lampIntensityScale = lampIntensityScale
    self.emissiveScale = emissiveScale
    self.glassEnvAttenuation = glassEnvAttenuation
    self.exposure = exposure
    self.roleOverrides = roleOverrides
    self.hasBloomOverride = hasBloomOverride || bloom != nil
    self.bloom = bloom
    self.sky = sky
    self.hasFogOverride = hasFogOverride || fog != nil
    self.fog = fog
    self.timeOfDayEvent = timeOfDayEvent
    self.lightMapIntensityScale = lightMapIntensityScale
  }
}

/// Evaluated physical solar & sky lighting state for a given hour + azimuth + optional mood preset.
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
  public let hemisphereIntensity: Float
  public let bounceOff: Bool
  public let lightDecay: Float?
  public let lampIntensityScale: Float
  public let emissiveScale: Float
  public let glassEnvAttenuation: Float
  public let exposure: Float?
  public let solarElevationDeg: Double
  public let solarAzimuthDeg: Double
  public let sunDirection: SIMD3<Float>
  public let sunColorTempK: Double
  public let sunsetGlow: Float
  public let fogHorizonColor: SIMD3<Float>
  public let autoLampFactor: Float
  public let skyAmbientFactor: Float
  public let lightMapIntensityScale: Float

  public init(
    hour: Double,
    sunAzimuthDeg: Double,
    elevationDeg: Double,
    lightDirection: SIMD3<Float>,
    isNight: Bool,
    sunColor: SIMD3<Float>,
    sunIntensity: Float,
    skyZenithColor: SIMD3<Float>,
    skyHorizonColor: SIMD3<Float>,
    groundColor: SIMD3<Float>,
    ambientIntensity: Float,
    hemisphereIntensity: Float,
    bounceOff: Bool,
    lightDecay: Float?,
    lampIntensityScale: Float,
    emissiveScale: Float,
    glassEnvAttenuation: Float,
    exposure: Float?,
    solarElevationDeg: Double? = nil,
    solarAzimuthDeg: Double? = nil,
    sunDirection: SIMD3<Float>? = nil,
    sunColorTempK: Double = 5750.0,
    sunsetGlow: Float = 0.0,
    fogHorizonColor: SIMD3<Float>? = nil,
    autoLampFactor: Float = 0.0,
    skyAmbientFactor: Float = 1.0,
    lightMapIntensityScale: Float = 1.0
  ) {
    self.hour = hour
    self.sunAzimuthDeg = sunAzimuthDeg
    self.elevationDeg = elevationDeg
    self.lightDirection = lightDirection
    self.isNight = isNight
    self.sunColor = sunColor
    self.sunIntensity = sunIntensity
    self.skyZenithColor = skyZenithColor
    self.skyHorizonColor = skyHorizonColor
    self.groundColor = groundColor
    self.ambientIntensity = ambientIntensity
    self.hemisphereIntensity = hemisphereIntensity
    self.bounceOff = bounceOff
    self.lightDecay = lightDecay
    self.lampIntensityScale = lampIntensityScale
    self.emissiveScale = emissiveScale
    self.glassEnvAttenuation = glassEnvAttenuation
    self.exposure = exposure
    self.solarElevationDeg = solarElevationDeg ?? elevationDeg
    self.solarAzimuthDeg = solarAzimuthDeg ?? sunAzimuthDeg
    self.sunDirection = sunDirection ?? lightDirection
    self.sunColorTempK = sunColorTempK
    self.sunsetGlow = sunsetGlow
    self.fogHorizonColor = fogHorizonColor ?? skyHorizonColor
    self.autoLampFactor = autoLampFactor
    self.skyAmbientFactor = skyAmbientFactor
    self.lightMapIntensityScale = lightMapIntensityScale
  }
}

/// Cross-platform physical time-of-day solar model and daylight-dependent lamp
/// switching controller mirroring `three-live/src/daylight.ts` and
/// `DaylightController.kt`.
public final class DaylightController {
  public private(set) var timeOfDay: Double?
  /// Active symbolic solar event name (e.g. `"sunset"`), re-solved automatically when `solarOptions` changes.
  public private(set) var activeTimeOfDayEvent: String?
  public private(set) var sunAzimuthDeg: Double = 145.0
  public private(set) var daylightLamps: DaylightLampsMode = .auto
  public private(set) var sceneMoods: [String: MoodPreset] = [:]
  public private(set) var activeMood: MoodPreset?
  public private(set) var skyOptions: XRSkyOptions?
  public private(set) var solarOptions: XRSolarOptions?
  public private(set) var fogOptions: XRFogOptions?
  private var sceneFogOptions: XRFogOptions?
  private var hasExplicitFogOverride: Bool = false
  private var explicitFogOverride: XRFogOverride?
  private var activeMoodRaw: String?
  private var timeOfDayRaw: String?

  /// True whenever daylight is activated via `timeOfDay`, procedural `skyOptions`, or
  /// `solarOptions.timeOfDay`.
  public var isActive: Bool {
    timeOfDay != nil || skyOptions != nil || solarOptions?.timeOfDay != nil
      || solarOptions?.timeOfDayEvent != nil
  }

  public static let presets: [String: Double] = [
    "dawn": 6.0,
    "blue-hour-morning": 5.75,
    "sunrise": 6.0,
    "golden-hour-morning": 6.5,
    "morning": 9.0,
    "day": 12.0,
    "noon": 12.0,
    "midday": 12.0,
    "afternoon": 16.5,
    "golden-hour": 17.5,
    "golden_hour": 17.5,
    "goldenhour": 17.5,
    "golden-hour-evening": 17.5,
    "sunset": 18.0,
    "blue-hour": 18.2,
    "blue_hour": 18.2,
    "bluehour": 18.2,
    "blue-hour-evening": 18.2,
    "dusk": 18.25,
    "twilight": 18.25,
    "night": 22.5,
    "midnight": 0.0,
  ]

  public init() {}

  private static func isExplicitOff(_ value: String?) -> Bool {
    guard let lower = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
      return false
    }
    return lower == "off" || lower == "none" || lower == "false"
  }

  public func setTimeOfDay(_ value: String?) {
    let evKey = Self.isSolarEventName(value)
    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
    timeOfDayRaw = (trimmed?.isEmpty == false) ? trimmed : nil
    timeOfDay = Self.parseTimeOfDay(value, solar: solarOptions)
    if timeOfDay == nil {
      activeTimeOfDayEvent = nil
      activeMood = nil
      activeMoodRaw = nil
    } else {
      if Self.isExplicitOff(activeMoodRaw) { activeMoodRaw = nil }
      activeTimeOfDayEvent = evKey
      if var m = activeMood {
        m.timeOfDay = nil
        m.timeOfDayEvent = nil
        activeMood = m
      }
    }
  }

  /// Sets a symbolic solar event shortcut (e.g. `"sunset"`, `"golden-hour"`, `"blue-hour"`),
  /// dynamically re-solved whenever `setSolarOptions(_:)` updates latitude or date.
  public func setTimeOfDayEvent(_ event: String?) {
    setTimeOfDay(event)
  }

  public func setTimeOfDay(hour: Double?) {
    activeTimeOfDayEvent = nil
    guard let h = hour, h.isFinite else {
      timeOfDay = nil
      timeOfDayRaw = nil
      activeMood = nil
      activeMoodRaw = nil
      return
    }
    let wrapped = Self.wrap24(h)
    timeOfDay = wrapped
    timeOfDayRaw = String(wrapped)
    if Self.isExplicitOff(activeMoodRaw) { activeMoodRaw = nil }
    if var m = activeMood {
      m.timeOfDay = nil
      m.timeOfDayEvent = nil
      activeMood = m
    }
  }

  public func setSceneMoods(_ moods: [String: MoodPreset]) {
    var normalized: [String: MoodPreset] = [:]
    for k in moods.keys.sorted() {
      let key = Self.normalizeMoodKey(k)
      if key.isEmpty || key == "off" || key == "none" || key == "false" { continue }
      if normalized[key] == nil && normalized.count >= 32 { break }
      normalized[key] = moods[k]
    }
    sceneMoods = normalized
    if let raw = activeMoodRaw {
      setMood(raw)
    }
  }

  public func loadSceneMoods(fromGLTFJSON root: [String: Any]) {
    var merged: [String: MoodPreset] = [:]
    if let asset = root["asset"] as? [String: Any],
      let extras = asset["extras"] as? [String: Any],
      let xr = extras["xr"] as? [String: Any],
      let moodsRaw = xr["moods"] as? [String: Any]
    {
      merged = Self.parseMoodCatalog(moodsRaw)
    }
    if let scenes = root["scenes"] as? [[String: Any]], !scenes.isEmpty {
      let rawIdx = XRJSON.number(root["scene"]).flatMap { Int(exactly: $0) } ?? 0
      let sIdx = (rawIdx >= 0 && rawIdx < scenes.count) ? rawIdx : 0
      if let extras = scenes[sIdx]["extras"] as? [String: Any],
        let xr = extras["xr"] as? [String: Any],
        let moodsRaw = xr["moods"] as? [String: Any]
      {
        for (k, v) in Self.parseMoodCatalog(moodsRaw) {
          merged[k] = v
        }
      }
    }
    setSceneMoods(merged)
  }

  public func setMood(_ value: String?) {
    timeOfDayRaw = nil
    activeMoodRaw = value
    guard let raw = value else {
      activeMood = nil
      activeTimeOfDayEvent = nil
      timeOfDay = nil
      return
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if trimmed.isEmpty || trimmed == "off" || trimmed == "none" || trimmed == "false" {
      activeMoodRaw = trimmed.isEmpty ? nil : trimmed
      activeMood = nil
      activeTimeOfDayEvent = nil
      timeOfDay = nil
      return
    }
    guard let preset = Self.parseMoodPreset(raw, catalog: sceneMoods) else {
      // Retain activeMoodRaw for deferred replay when setSceneMoods() runs after setMood();
      // resolvedActiveMoodName() gates on activeMood != nil so unresolved names never take effect.
      activeMood = nil
      activeTimeOfDayEvent = nil
      timeOfDay = nil
      return
    }
    activeMood = preset
    activeTimeOfDayEvent = preset.timeOfDayEvent
    let resolvedHour =
      preset.timeOfDayEvent.flatMap { Self.resolveSolarEventTime($0, solar: solarOptions) }
      ?? preset.timeOfDay
    if let h = resolvedHour {
      timeOfDay = h
    } else if timeOfDay == nil {
      timeOfDay = 12.0
    }
  }

  public func setMood(_ preset: MoodPreset?) {
    timeOfDayRaw = nil
    activeMoodRaw = nil
    guard let preset = preset else {
      activeMood = nil
      activeTimeOfDayEvent = nil
      timeOfDay = nil
      return
    }
    activeMood = preset
    activeTimeOfDayEvent = preset.timeOfDayEvent
    let resolvedHour =
      preset.timeOfDayEvent.flatMap { Self.resolveSolarEventTime($0, solar: solarOptions) }
      ?? preset.timeOfDay
    if let h = resolvedHour {
      timeOfDay = h
    } else if timeOfDay == nil {
      timeOfDay = 12.0
    }
  }

  public var availableMoods: [String] {
    var out = [
      "dawn", "sunrise", "morning", "day", "noon", "midday", "afternoon",
      "golden-hour", "sunset", "blue-hour", "dusk", "night", "midnight",
    ]
    for k in sceneMoods.keys.sorted() where !out.contains(k) {
      out.append(k)
    }
    return out
  }

  public func setSunAzimuth(_ deg: Double) {
    sunAzimuthDeg = Self.parseSunAzimuth(deg, fallback: 145.0)
    if var m = activeMood {
      m.sunAzimuth = nil
      activeMood = m
    }
  }

  public func setDaylightLamps(_ mode: DaylightLampsMode) {
    daylightLamps = mode
    if var m = activeMood {
      m.daylightLamps = nil
      activeMood = m
    }
  }

  public func setDaylightLamps(_ raw: String?) {
    setDaylightLamps(Self.parseDaylightLampsMode(raw))
  }

  public func setSkyOptions(_ opts: XRSkyOptions?) {
    skyOptions = opts
  }

  public func setSolarOptions(_ opts: XRSolarOptions?) {
    solarOptions = opts
    if let ev = activeTimeOfDayEvent ?? activeMood?.timeOfDayEvent,
      let resolved = Self.resolveSolarEventTime(ev, solar: opts)
    {
      timeOfDay = resolved
    }
  }

  public func setFogOptions(_ opts: XRFogOptions?) {
    sceneFogOptions = opts
    if hasExplicitFogOverride {
      fogOptions = Self.mergeMoodFog(
        sceneFogOptions, hasOverride: true, override: explicitFogOverride)
    } else {
      fogOptions = opts
    }
  }

  public func setFog(_ raw: String?) {
    guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
      hasExplicitFogOverride = false
      explicitFogOverride = nil
      fogOptions = sceneFogOptions
      return
    }
    let parsed = Self.parseMoodFogOverride(s, lenient: true)
    if parsed.hasOverride {
      hasExplicitFogOverride = true
      explicitFogOverride = parsed.value
      fogOptions = Self.mergeMoodFog(
        sceneFogOptions, hasOverride: true, override: parsed.value)
    } else {
      hasExplicitFogOverride = false
      explicitFogOverride = nil
      fogOptions = sceneFogOptions
    }
  }

  /// Evaluates the current solar/sky state, or `nil` when `timeOfDay` (and sky/solar) are off.
  /// Supports live scrubbing and automatically re-solves any active symbolic solar event.
  public func evaluate() -> DaylightState? {
    let eventHour = (activeTimeOfDayEvent ?? activeMood?.timeOfDayEvent)
      .flatMap { Self.resolveSolarEventTime($0, solar: solarOptions) }
    let sceneSolarHour = solarOptions?.timeOfDayEvent
      .flatMap { Self.resolveSolarEventTime($0, solar: solarOptions) }
      ?? solarOptions?.timeOfDay
    let resolvedHour: Double? =
      eventHour ?? timeOfDay ?? ((skyOptions != nil || sceneSolarHour != nil)
        ? (sceneSolarHour ?? 12.0) : nil)
    guard let h = resolvedHour else { return nil }
    return Self.evaluateDaylightState(
      hour: h, sunAzimuthDeg: sunAzimuthDeg, preset: activeMood, solar: solarOptions)
  }

  /// Computes effective decoupled `MOZ_lightmap` intensity for the active daylight state
  /// (returns clamped unscaled `baseIntensity` when daylight is inactive).
  public func effectiveLightmapIntensity(
    baseIntensity: Double,
    role: XRLightMapRole
  ) -> Double {
    let base = baseIntensity.isFinite && baseIntensity > 0.0 ? baseIntensity : 0.0
    guard let state = evaluate() else { return base }
    let mode = activeMood?.daylightLamps ?? daylightLamps
    return Self.computeEffectiveLightmapIntensity(
      baseIntensity: base,
      role: role,
      skyAmbientFactor: Double(state.skyAmbientFactor),
      autoLampFactor: Double(state.autoLampFactor),
      daylightLampsMode: mode,
      moodScale: Double(state.lightMapIntensityScale)
    )
  }

  /// Returns the effective procedural sky options with active `mood.sky` layered on top of
  /// baseline `skyOptions` (never mutating `skyOptions`).
  public func effectiveSkyOptions() -> XRSkyOptions? {
    Self.mergeMoodSky(skyOptions, override: activeMood?.sky)
  }

  /// Returns the effective distance fog options with active `mood.fog` layered on top of
  /// baseline `fogOptions` (`hasFogOverride && fog == nil` suppresses fog; never mutates `fogOptions`).
  public func effectiveFogOptions() -> XRFogOptions? {
    guard let mood = activeMood else { return fogOptions }
    return Self.mergeMoodFog(fogOptions, hasOverride: mood.hasFogOverride, override: mood.fog)
  }

  /// Returns the effective bloom options with active `mood.bloom` layered on top of `baseline`
  /// (`hasBloomOverride && bloom == nil` disables bloom; never mutates `baseline`).
  public func effectiveBloomOptions(baseline: XRLiveBloom?) -> XRLiveBloom? {
    guard let mood = activeMood else {
      return Self.resolveMoodBloom(baseline, hasOverride: false, override: nil)
    }
    return Self.resolveMoodBloom(
      baseline, hasOverride: mood.hasBloomOverride, override: mood.bloom)
  }

  /// Effective mood selector for `MOZ_lightmap` (`lightMapMoods`) resolution when a caller omits
  /// an explicit `override`: preserves explicit `"off"`/`"none"`/`"false"` across `setSceneMoods`
  /// and scene reloads, returns the active mood/time selector when set, or `nil` to allow
  /// solar-phase lightmap inference.
  public func effectiveLightMapMood(override: String? = nil) -> String? {
    if let override = override { return override }
    let raw = timeOfDayRaw ?? activeMoodRaw?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let r = raw, !r.isEmpty, !r.hasPrefix("{") { return r }
    return activeMood?.name
  }

  private func resolvedActiveMoodName() -> String? {
    guard let mood = activeMood else { return nil }
    if let r = activeMoodRaw {
      let t = r.trimmingCharacters(in: .whitespacesAndNewlines)
      if !t.isEmpty && !t.hasPrefix("{") { return t }
    }
    return mood.name
  }

  private static func effectiveRole(_ role: String?, trait: XRLiveLighting?) -> String? {
    if let r = role?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty {
      return r
    }
    return trait?.role
  }

  /// Resolves a punctual light's effective `{intensity, color, decay}` from its immutable
  /// `baseline` snapshot for the currently active mood & daylight state.
  public func resolveLight(
    baseline: XRLightBaseline,
    role: String?,
    perLightMoods: [String: XRMoodLightOverride]?,
    trait: XRLiveLighting? = nil,
    isLamp: Bool = true
  ) -> XRResolvedLightState {
    guard let state = evaluate() else {
      return XRResolvedLightState(
        intensity: baseline.intensity, color: baseline.color, decay: baseline.decay)
    }
    let mode = activeMood?.daylightLamps ?? daylightLamps
    let effRole = Self.effectiveRole(role, trait: trait)
    let effTrait = trait ?? effRole.flatMap { XRLiveTraitParser.parseLightingFromXR(["role": $0]) }
    let factor = Self.evaluateLampFactor(
      elevationDeg: state.elevationDeg, mode: mode, trait: effTrait)
    let isSun = effRole.map(Self.normalizeRoleKey) == "sun"
    let globalFactor = (isLamp && !isSun) ? factor * state.lampIntensityScale : factor
    let globalDecay = isSun ? nil : state.lightDecay
    return Self.resolveLight(
      baseline: baseline,
      role: effRole,
      perLightMoods: perLightMoods,
      moodName: resolvedActiveMoodName(),
      preset: activeMood,
      globalLampFactor: globalFactor,
      globalDecay: globalDecay)
  }

  /// Returns `true` when an authored directional light acts as a fallback sun that should be muted
  /// while physical daylight is active (untagged or `role: "sun"` with no explicit mood override).
  public func shouldMuteAuthoredDirectional(
    lightType: String,
    role: String?,
    perLightMoods: [String: XRMoodLightOverride]?,
    trait: XRLiveLighting? = nil
  ) -> Bool {
    guard isActive else { return false }
    let effRole = Self.effectiveRole(role, trait: trait)
    return Self.shouldMuteAuthoredDirectional(
      lightType: lightType,
      role: effRole,
      perLightMoods: perLightMoods,
      moodName: resolvedActiveMoodName(),
      preset: activeMood)
  }

  /// Computes the lamp intensity multiplier (`0..10`) for a punctual light node.
  public func lampFactorFor(_ trait: XRLiveLighting?) -> Float {
    guard let state = evaluate() else { return 1.0 }
    let mode = activeMood?.daylightLamps ?? daylightLamps
    let factor = Self.evaluateLampFactor(
      elevationDeg: state.elevationDeg,
      mode: mode,
      trait: trait)
    return trait?.role == "sun" ? factor : factor * state.lampIntensityScale
  }

  /// Computes target `emissiveIntensity` per mesh name across tagged fixtures.
  public func computeTargetMeshEmissives(
    fixtures: [(nodeName: String, trait: XRLiveLighting)]
  ) -> [String: Float] {
    guard let state = evaluate() else { return [:] }
    let mode = activeMood?.daylightLamps ?? daylightLamps
    var out: [String: Float] = [:]
    for (nodeName, trait) in fixtures {
      if trait.role == "sun" { continue }
      let factor = Self.evaluateLampFactor(
        elevationDeg: state.elevationDeg,
        mode: mode,
        trait: trait)
      let emissive = factor * Float(trait.emissivePeak) * state.emissiveScale
      let target = trait.targetMesh ?? nodeName
      if emissive > (out[target] ?? 0) {
        out[target] = emissive
      }
    }
    return out
  }

  private static func wrap24(_ x: Double) -> Double {
    ((x.truncatingRemainder(dividingBy: 24.0)) + 24.0).truncatingRemainder(dividingBy: 24.0)
  }

  /// Returns the canonical solar event key if `raw` matches a supported solar event name.
  public static func isSolarEventName(_ raw: String?) -> String? {
    guard let raw = raw else { return nil }
    var key = normalizeMoodKey(raw)
    if key == "goldenhour" { key = "golden-hour" }
    else if key == "bluehour" { key = "blue-hour" }
    else if key == "goldenhour-morning" { key = "golden-hour-morning" }
    else if key == "goldenhour-evening" { key = "golden-hour-evening" }
    else if key == "bluehour-morning" { key = "blue-hour-morning" }
    else if key == "bluehour-evening" { key = "blue-hour-evening" }
    return presets[key] != nil ? key : nil
  }

  /// Continuous C1 Tanner/Planckian correlated color temperature (`1000..40000 K`)
  /// to linear sRGB `SIMD3<Double>` in `[0, 1]`. Mirrors `daylight.ts::kelvinToLinearRgb`.
  public static func kelvinToLinearRgb(_ kelvin: Double) -> SIMD3<Double> {
    let k = kelvin.isFinite ? max(1000.0, min(40000.0, kelvin)) : 5750.0
    let t = k / 100.0
    let rLo = 1.0
    let gLo = clamp01((99.4708025861 * log(t) - 161.1195681661) / 255.0)
    let bLo =
      t <= 19.0
      ? 0.0
      : clamp01((138.5177312231 * log(t - 10.0) - 305.0447927307) / 255.0)
        * smoothstep(19.0, 20.5, t)
    func lin(_ c: Double) -> Double {
      let x = clamp01(c)
      return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
    }
    if t <= 64.0 {
      return SIMD3<Double>(lin(rLo), lin(gLo), lin(bLo))
    }
    let rHi = clamp01((329.698727446 * pow(t - 60.0, -0.1332047592)) / 255.0)
    let gHi = clamp01((288.1221695283 * pow(t - 60.0, -0.0755148492)) / 255.0)
    let bHi = 1.0
    let w = smoothstep(64.0, 68.0, t)
    return SIMD3<Double>(
      lin(rLo + (rHi - rLo) * w),
      lin(gLo + (gHi - gLo) * w),
      lin(bLo + (bHi - bLo) * w)
    )
  }

  // Physical solar-elevation knots (strictly ascending deg):
  // [elev, zR,zG,zB, hR,hG,hB, gR,gG,gB, sunCCT_K, sunIntensity, ambientIntensity]
  private static let solarElevationKnots: [[Double]] = [
    [-18.0, 0.02, 0.03, 0.08, 0.04, 0.06, 0.12, 0.03, 0.03, 0.05, 1850.0, 0.00, 0.10],
    [-12.0, 0.04, 0.07, 0.17, 0.09, 0.12, 0.24, 0.05, 0.05, 0.08, 1850.0, 0.00, 0.14],
    [-6.0, 0.09, 0.16, 0.36, 0.34, 0.28, 0.42, 0.08, 0.08, 0.11, 1850.0, 0.00, 0.24],
    [-2.0, 0.16, 0.25, 0.48, 0.78, 0.42, 0.28, 0.12, 0.11, 0.12, 1850.0, 0.00, 0.36],
    [0.0, 0.20, 0.32, 0.56, 0.92, 0.49, 0.28, 0.15, 0.13, 0.13, 1850.0, 0.18, 0.45],
    [3.0, 0.24, 0.41, 0.69, 0.94, 0.60, 0.36, 0.20, 0.18, 0.16, 2800.0, 0.78, 0.58],
    [6.0, 0.27, 0.48, 0.78, 0.91, 0.70, 0.49, 0.24, 0.22, 0.20, 3600.0, 1.38, 0.70],
    [15.0, 0.31, 0.56, 0.89, 0.81, 0.83, 0.88, 0.30, 0.28, 0.26, 4800.0, 2.25, 0.90],
    [35.0, 0.32, 0.58, 0.92, 0.76, 0.86, 0.96, 0.32, 0.30, 0.28, 5650.0, 2.72, 0.99],
    [65.0, 0.30, 0.57, 0.94, 0.74, 0.86, 0.97, 0.33, 0.31, 0.29, 6050.0, 2.80, 1.00],
    [90.0, 0.28, 0.56, 0.95, 0.73, 0.86, 0.98, 0.33, 0.31, 0.29, 6200.0, 2.82, 1.00],
  ]

  /// Evaluates pure, deterministic, C1-continuous physical solar & sky lighting solely from
  /// solar elevation (`elevationDeg` clamped to `[-90, 90]`).
  /// Mirrors `daylight.ts::evaluateSolarElevationLighting` 1:1.
  public static func evaluateSolarElevationLighting(
    _ elevationDeg: Double
  ) -> XRSolarElevationLighting {
    let e = elevationDeg.isFinite ? max(-90.0, min(90.0, elevationDeg)) : 45.0
    let knots = solarElevationKnots
    let last = knots.count - 1
    var i = 0
    if e >= knots[last][0] {
      i = last - 1
    } else if e > knots[0][0] {
      while i < last - 1 && e > knots[i + 1][0] {
        i += 1
      }
    }
    let a = knots[i]
    let b = knots[i + 1]
    let u = smoothstep(a[0], b[0], e)
    func mixK(_ k: Int) -> Double { a[k] + (b[k] - a[k]) * u }
    let skyZenith = SIMD3<Double>(mixK(1), mixK(2), mixK(3))
    let skyHorizon = SIMD3<Double>(mixK(4), mixK(5), mixK(6))
    let groundColor = SIMD3<Double>(mixK(7), mixK(8), mixK(9))
    let sunColorTempK = mixK(10)
    let sunColor = kelvinToLinearRgb(sunColorTempK)
    let sunIntensity: Double =
      e <= -1.5 ? 0.0 : (e < 0.0 ? 0.18 * smoothstep(-1.5, 0.0, e) : mixK(11))
    let sunsetGlow = smoothstep(-14.0, -1.0, e) * (1.0 - smoothstep(4.0, 22.0, e))
    let ambientIntensity = mixK(12)
    let hemisphereIntensity = 0.9 * ambientIntensity
    let skyAmbientFactor = 0.06 + 0.94 * smoothstep(-12.0, 20.0, e)
    let autoLampFactor = smoothstep(10.0, -4.0, e)
    return XRSolarElevationLighting(
      elevationDeg: e,
      skyZenith: skyZenith,
      skyHorizon: skyHorizon,
      groundColor: groundColor,
      fogHorizonColor: skyHorizon,
      sunColorTempK: sunColorTempK,
      sunColor: sunColor,
      sunIntensity: sunIntensity,
      sunsetGlow: sunsetGlow,
      ambientIntensity: ambientIntensity,
      hemisphereIntensity: hemisphereIntensity,
      skyAmbientFactor: skyAmbientFactor,
      autoLampFactor: autoLampFactor
    )
  }

  private static func spencerDeclEq(doy: Int, hour: Double) -> (eq: Double, decl: Double) {
    let g = (2.0 * .pi / 365.0) * (Double(doy - 1) + (hour - 12.0) / 24.0)
    let eq =
      229.18
      * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g) - 0.014615 * cos(2.0 * g)
        - 0.040849 * sin(2.0 * g))
    let decl =
      0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2.0 * g)
      + 0.000907 * sin(2.0 * g) - 0.002697 * cos(3.0 * g) + 0.00148 * sin(3.0 * g)
    return (eq: eq, decl: decl)
  }

  /// Analytically solves daily solar event clock hours in `[0, 24)` matching
  /// `computeSolarPosition` (Spencer/NOAA ephemeris) with 1-step refinement and
  /// polar-day/polar-night classification. Mirrors `daylight.ts::solveSolarEvents`.
  public static func solveSolarEvents(
    latitudeDeg: Double,
    date: String? = nil,
    northYawDeg: Double = 0.0,
    longitudeDeg: Double = 0.0,
    tzOffsetHours: Double? = nil
  ) -> XRSolarEvents {
    let rad = Double.pi / 180.0
    let lat = latitudeDeg.isFinite ? max(-90.0, min(90.0, latitudeDeg)) : 0.0
    let lon = longitudeDeg.isFinite ? max(-180.0, min(180.0, longitudeDeg)) : 0.0
    let tz: Double
    if let rawTz = tzOffsetHours, rawTz.isFinite {
      tz = max(-14.0, min(14.0, rawTz))
    } else {
      tz = lon / 15.0
    }
    let ny = parseSunAzimuth(northYawDeg, fallback: 0.0)
    let doy = dayOfYear(date)
    let sinLat = sin(lat * rad)
    let cosLat = cos(lat * rad)

    let s0 = spencerDeclEq(doy: doy, hour: 12.0)
    let noon0 = wrap24((720.0 - 4.0 * lon - s0.eq + 60.0 * tz) / 60.0)
    let sn = spencerDeclEq(doy: doy, hour: noon0)
    let solarNoonHours = wrap24((720.0 - 4.0 * lon - sn.eq + 60.0 * tz) / 60.0)
    let solarMidnightHours = wrap24(solarNoonHours + 12.0)
    let sinD = sin(sn.decl)
    let cosD = cos(sn.decl)
    let maxElevationDeg = asin(max(-1.0, min(1.0, sinLat * sinD + cosLat * cosD))) / rad
    let minElevationDeg = asin(max(-1.0, min(1.0, sinLat * sinD - cosLat * cosD))) / rad

    let sinRise = sin(-0.833 * rad)
    let denom = cosLat * cosD
    let cosRise =
      abs(denom) < 1e-12
      ? (sinLat * sinD >= sinRise ? -2.0 : 2.0)
      : (sinRise - sinLat * sinD) / denom
    let polarState: XRPolarState =
      cosRise <= -1.0 ? .polarDay : (cosRise >= 1.0 ? .polarNight : .normal)
    let dayLengthHours: Double
    switch polarState {
    case .polarDay: dayLengthHours = 24.0
    case .polarNight: dayLengthHours = 0.0
    case .normal: dayLengthHours = (2.0 * acos(cosRise) / rad) / 15.0
    }

    func solveCrossing(_ targetDeg: Double, rising: Bool) -> Double? {
      let sinT = sin(targetDeg * rad)
      func at(eq: Double, decl: Double) -> Double? {
        let d = cosLat * cos(decl)
        if abs(d) < 1e-12 { return nil }
        let cosHa = (sinT - sinLat * sin(decl)) / d
        if cosHa > 1.0 || cosHa < -1.0 { return nil }
        let haDeg = (acos(cosHa) / rad) * (rising ? -1.0 : 1.0)
        return wrap24((720.0 + 4.0 * haDeg - 4.0 * lon - eq + 60.0 * tz) / 60.0)
      }
      guard var h = at(eq: sn.eq, decl: sn.decl) else { return nil }
      for _ in 0..<6 {
        let si = spencerDeclEq(doy: doy, hour: h)
        guard let next = at(eq: si.eq, decl: si.decl) else { return nil }
        let rawDiff = abs(next - h)
        let diff = rawDiff > 12.0 ? 24.0 - rawDiff : rawDiff
        h = next
        if diff <= 1e-5 { break }
      }
      let sv = spencerDeclEq(doy: doy, hour: h)
      let rawTst = (h * 60.0 + sv.eq + 4.0 * lon - 60.0 * tz).truncatingRemainder(dividingBy: 1440.0)
      let tst = rawTst < 0.0 ? rawTst + 1440.0 : rawTst
      let ha = (tst / 4.0 - 180.0) * rad
      let ev =
        asin(max(-1.0, min(1.0, sinLat * sin(sv.decl) + cosLat * cos(sv.decl) * cos(ha)))) / rad
      return abs(ev - targetDeg) <= 0.05 ? h : nil
    }

    return XRSolarEvents(
      polarState: polarState,
      dayLengthHours: dayLengthHours,
      minElevationDeg: minElevationDeg,
      maxElevationDeg: maxElevationDeg,
      solarNoonHours: solarNoonHours,
      solarMidnightHours: solarMidnightHours,
      declinationDeg: sn.decl / rad,
      eqTimeMinutes: sn.eq,
      dayOfYear: doy,
      northYawDeg: ny,
      dawn: solveCrossing(-6.0, rising: true),
      blueHourMorning: solveCrossing(-4.5, rising: true),
      sunrise: solveCrossing(-0.833, rising: true),
      goldenHourMorning: solveCrossing(6.0, rising: true),
      morning: solveCrossing(15.0, rising: true),
      midday: solarNoonHours,
      afternoon: solveCrossing(25.0, rising: false),
      goldenHour: solveCrossing(6.0, rising: false),
      sunset: solveCrossing(-0.833, rising: false),
      blueHour: solveCrossing(-4.5, rising: false),
      dusk: solveCrossing(-6.0, rising: false),
      night: solveCrossing(-18.0, rising: false)
    )
  }

  /// Resolves a symbolic solar event name into a clock hour in `[0, 24)`.
  /// Dynamically solves against `solar` when provided, clamping uncrossed polar/white-night
  /// targets to `solarMidnightHours` or `solarNoonHours` (never returns `NaN`).
  public static func resolveSolarEventTime(
    _ name: String,
    solar: XRSolarOptions? = nil
  ) -> Double? {
    guard let key = isSolarEventName(name) else { return nil }
    guard let sol = solar, sol.latitude.isFinite else { return presets[key] }
    let ev = solveSolarEvents(
      latitudeDeg: sol.latitude,
      date: sol.date,
      northYawDeg: sol.northYawDeg ?? 0.0,
      longitudeDeg: sol.longitude ?? 0.0,
      tzOffsetHours: sol.tzOffsetHours
    )
    func pick(_ val: Double?, _ targetDeg: Double) -> Double {
      if let v = val { return v }
      return ev.minElevationDeg >= targetDeg ? ev.solarMidnightHours : ev.solarNoonHours
    }
    switch key {
    case "dawn": return pick(ev.dawn, -6.0)
    case "blue-hour-morning": return pick(ev.blueHourMorning, -4.5)
    case "sunrise": return pick(ev.sunrise, -0.833)
    case "golden-hour-morning": return pick(ev.goldenHourMorning, 6.0)
    case "morning": return pick(ev.morning, 15.0)
    case "midday", "noon", "day": return ev.midday
    case "afternoon": return pick(ev.afternoon, 25.0)
    case "golden-hour", "golden-hour-evening": return pick(ev.goldenHour, 6.0)
    case "sunset": return pick(ev.sunset, -0.833)
    case "blue-hour", "blue-hour-evening": return pick(ev.blueHour, -4.5)
    case "dusk", "twilight": return pick(ev.dusk, -6.0)
    case "night": return pick(ev.night, -18.0)
    case "midnight": return ev.solarMidnightHours
    default: return presets[key]
    }
  }

  /// Computes effective decoupled `MOZ_lightmap` intensity for continuous solar scrubbing.
  /// Mirrors `daylight.ts::computeEffectiveLightmapIntensity`.
  public static func computeEffectiveLightmapIntensity(
    baseIntensity: Double,
    role: XRLightMapRole,
    skyAmbientFactor: Double,
    autoLampFactor: Double,
    daylightLampsMode: DaylightLampsMode = .auto,
    moodScale: Double? = nil
  ) -> Double {
    let base = baseIntensity.isFinite && baseIntensity > 0.0 ? baseIntensity : 0.0
    let ms: Double
    if let s = moodScale, s.isFinite, s >= 0.0 {
      ms = min(10.0, s)
    } else {
      ms = 1.0
    }
    switch role {
    case .skyAmbient:
      let sf = skyAmbientFactor.isFinite ? clamp01(skyAmbientFactor) : 1.0
      return base * sf * ms
    case .electric:
      let af = autoLampFactor.isFinite ? clamp01(autoLampFactor) : 0.0
      let ef: Double
      switch daylightLampsMode {
      case .off: ef = 0.0
      case .on: ef = 1.0
      case .auto, .allPunctual: ef = af
      }
      return base * ef * ms
    case .combined:
      return base * ms
    }
  }

  /// Returns prioritized `extras.xr.lightMapMoods` candidate keys for a continuous solar state
  /// (`elevationDeg`, `hour`), or `[]` during full daylight (`> 8°`) so the base `MOZ_lightmap`
  /// stays bound. Mirrors `daylight.ts::inferSolarLightMapMoods`.
  public static func inferSolarLightMapMoods(elevationDeg: Double, hour: Double) -> [String] {
    guard elevationDeg.isFinite, elevationDeg <= 8.0 else { return [] }
    let am = wrap24(hour.isFinite ? hour : 12.0) < 12.0
    if elevationDeg <= -10.0 {
      return ["night", "midnight", "dusk", "blue-hour"]
    }
    if elevationDeg <= -4.0 {
      return am
        ? ["dawn", "blue-hour-morning", "blue-hour", "dusk", "night"]
        : ["dusk", "blue-hour-evening", "blue-hour", "twilight", "night"]
    }
    if elevationDeg <= 1.0 {
      return am ? ["sunrise", "dawn", "dusk"] : ["sunset", "dusk"]
    }
    return am
      ? ["golden-hour-morning", "golden-hour", "sunrise"]
      : ["golden-hour-evening", "golden-hour", "sunset"]
  }

  public static func parseTimeOfDay(_ raw: String?, solar: XRSolarOptions? = nil) -> Double? {
    guard let raw = raw else { return nil }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty || s == "off" || s == "none" || s == "false" { return nil }
    if let evHour = resolveSolarEventTime(s, solar: solar) { return wrap24(evHour) }
    guard let n = Double(s), n.isFinite else { return nil }
    return wrap24(n)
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

  private static func srgbToLinear(_ c: Double) -> Float {
    let x = clamp01(c)
    let lin = x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
    return Float(lin)
  }

  private static func isForbiddenKey(_ k: String) -> Bool {
    k == "__proto__" || k == "constructor" || k == "prototype"
  }

  private static func normalizeMoodKey(_ raw: String) -> String {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if isForbiddenKey(lower) { return "" }
    var out = ""
    var prevDash = false
    for ch in lower {
      if ch.isWhitespace || ch == "_" || ch == "-" {
        if !prevDash && !out.isEmpty {
          out.append("-")
          prevDash = true
        }
      } else {
        out.append(ch)
        prevDash = false
      }
    }
    if out.hasSuffix("-") { out.removeLast() }
    let capped = String(out.prefix(64))
    return isForbiddenKey(capped) ? "" : capped
  }

  private static func normalizeRoleKey(_ raw: String) -> String {
    let k = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().prefix(64))
    return (k.isEmpty || isForbiddenKey(k)) ? "" : k
  }

  private static func normalizeLightingRoleAlias(_ raw: String) -> String? {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "interior", "interior-lamp", "interior_lamp": return "interior-lamp"
    case "exterior", "exterior-night", "exterior_night", "exterior-lamp", "exterior_lamp":
      return "exterior-lamp"
    case "task": return "task"
    case "accent": return "accent"
    case "sun": return "sun"
    default: return nil
    }
  }

  private static func nonNull(_ dict: [String: Any], _ keys: String...) -> Any? {
    for k in keys {
      if let v = dict[k], !(v is NSNull) { return v }
    }
    return nil
  }

  private static func nonNegFloat(_ raw: Any?, max hi: Double) -> Float? {
    guard let v = XRJSON.number(raw), v.isFinite, v >= 0.0 else { return nil }
    return Float(min(hi, v))
  }

  /// Parses a single `XRMoodLightOverride` (rejecting negative/non-finite numbers).
  public static func parseMoodLightOverride(_ raw: Any?) -> XRMoodLightOverride? {
    guard let dict = raw as? [String: Any] else { return nil }
    let intensity = nonNegFloat(dict["intensity"], max: 1e6)
    let intensityScale = nonNegFloat(nonNull(dict, "intensityScale", "intensity_scale"), max: 100.0)
    let color = parseMoodColor(dict["color"])
    let decay = nonNegFloat(dict["decay"], max: 4.0)
    if intensity == nil && intensityScale == nil && color == nil && decay == nil { return nil }
    return XRMoodLightOverride(
      intensity: intensity, intensityScale: intensityScale, color: color, decay: decay)
  }

  /// Parses `mood.roleOverrides` / `role_overrides` (capped at 64 lowercase safe keys).
  public static func parseRoleOverrides(_ raw: Any?) -> [String: XRMoodLightOverride] {
    guard let dict = raw as? [String: Any] else { return [:] }
    var out: [String: XRMoodLightOverride] = [:]
    for k in dict.keys.sorted() {
      if isForbiddenKey(k) { continue }
      let key = normalizeRoleKey(k)
      if key.isEmpty { continue }
      if out[key] == nil && out.count >= 64 { break }
      if let ov = parseMoodLightOverride(dict[k]) {
        out[key] = ov
      }
    }
    return out
  }

  /// Parses per-light `userData.xr.moods` (capped at 32 normalized mood keys).
  public static func parseLightMoodOverrides(_ raw: Any?) -> [String: XRMoodLightOverride] {
    guard let dict = raw as? [String: Any] else { return [:] }
    var out: [String: XRMoodLightOverride] = [:]
    for k in dict.keys.sorted() {
      if isForbiddenKey(k) { continue }
      let key = normalizeMoodKey(k)
      if key.isEmpty || key == "off" || key == "none" || key == "false" { continue }
      if out[key] == nil && out.count >= 32 { continue }
      if let ov = parseMoodLightOverride(dict[k]) {
        out[key] = ov
      }
    }
    return out
  }

  /// Extracts normalized per-light `moods` overrides from an `extras.xr` dictionary.
  public static func parseLightMoodOverrides(fromXR xr: [String: Any]?) -> [String: XRMoodLightOverride] {
    guard let xr = xr else { return [:] }
    return parseLightMoodOverrides(xr["moods"])
  }

  /// Extracts a light's role string (preserving custom roles like `"pendant"` or `"sconce"`).
  public static func parseLightRole(fromXR xr: [String: Any]?) -> String? {
    guard let xr = xr else { return nil }
    let lightingRole = (xr["lighting"] as? [String: Any])?["role"]
    let cands: [Any?] = [xr["role"], lightingRole, xr["lightRole"], xr["emissiveRole"]]
    for cand in cands {
      if let s = cand as? String {
        let k = normalizeRoleKey(s)
        if !k.isEmpty { return k }
      }
    }
    return nil
  }

  /// Parses `mood.bloom`, distinguishing absent/invalid `(false, nil)` from explicit disable `(true, nil)`.
  public static func parseMoodBloomOverride(_ raw: Any?) -> (hasOverride: Bool, value: XRMoodBloomOverride?) {
    guard let r = raw, !(r is NSNull) else { return (true, nil) }
    if let b = XRJSON.bool(r) {
      return b ? (true, XRMoodBloomOverride(enabled: true)) : (true, nil)
    }
    if let n = XRJSON.number(r) {
      guard n.isFinite, n >= 0.0 else { return (false, nil) }
      let s = Float(min(5.0, n))
      return (true, XRMoodBloomOverride(enabled: s > 0.0, strength: s))
    }
    guard let dict = r as? [String: Any] else { return (false, nil) }
    let enabled = XRJSON.bool(dict["enabled"])
    let strength = nonNegFloat(nonNull(dict, "strength", "intensity"), max: 5.0)
    let threshold = nonNegFloat(dict["threshold"], max: 4.0)
    let radius = nonNegFloat(dict["radius"], max: 2.0)
    if enabled == nil && strength == nil && threshold == nil && radius == nil {
      return (false, nil)
    }
    return (
      true,
      XRMoodBloomOverride(enabled: enabled, strength: strength, threshold: threshold, radius: radius)
    )
  }

  /// Parses partial `mood.sky` override without injecting a default `mode`.
  public static func parseMoodSkyOverride(_ raw: Any?) -> XRSkyOverride? {
    if let s = raw as? String {
      return parseSkyMode(s).map { XRSkyOverride(mode: $0) }
    }
    guard let dict = raw as? [String: Any] else { return nil }
    let mode = (dict["mode"] as? String).flatMap { parseSkyMode($0) }
    let clouds = nonNegFloat(nonNull(dict, "clouds", "skyClouds", "sky_clouds"), max: 1.0)
    let iblNeut = nonNegFloat(nonNull(dict, "iblNeutrality", "ibl_neutrality"), max: 1.0)
    let iblLift = nonNegFloat(nonNull(dict, "iblGroundLift", "ibl_ground_lift"), max: 0.5)
    if mode == nil && clouds == nil && iblNeut == nil && iblLift == nil { return nil }
    return XRSkyOverride(
      mode: mode, clouds: clouds, iblNeutrality: iblNeut, iblGroundLift: iblLift)
  }

  private static func parseFogNumber(_ raw: Any?, max hi: Double, lenient: Bool) -> Float? {
    if !lenient { return nonNegFloat(raw, max: hi) }
    if let v = XRJSON.number(raw), v.isFinite {
      return Float(max(0.0, min(hi, v)))
    }
    if let s = raw as? String {
      let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
      if !t.isEmpty, let v = Double(t), v.isFinite {
        return Float(max(0.0, min(hi, v)))
      }
    }
    return nil
  }

  private static func parseMoodFogDict(
    _ dict: [String: Any], lenient: Bool = false
  ) -> (hasOverride: Bool, value: XRFogOverride?) {
    var fogType: XRFogType? = nil
    if dict.keys.contains("type") {
      guard let s = dict["type"] as? String else { return (false, nil) }
      let low = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if low == "none" || low == "off" || low == "false" { return (true, nil) }
      if low == "linear" {
        fogType = .linear
      } else if low == "exp2" {
        fogType = .exp2
      } else {
        return (false, nil)
      }
    }
    let autoCol = (dict["color"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() == "auto"
    let color = autoCol ? nil : normalizeFogHex(dict["color"])
    let autoMatch: Bool? =
      autoCol ? true : XRJSON.bool(nonNull(dict, "autoMatchHorizon", "auto_match_horizon"))
    let near = parseFogNumber(dict["near"], max: 1e6, lenient: lenient)
    let far = parseFogNumber(dict["far"], max: 1e6, lenient: lenient)
    let density = parseFogNumber(dict["density"], max: 10.0, lenient: lenient)
    if fogType == nil && color == nil && autoMatch == nil && near == nil && far == nil
      && density == nil
    {
      return (false, nil)
    }
    return (
      true,
      XRFogOverride(
        type: fogType, color: color, near: near, far: far, density: density,
        autoMatchHorizon: autoMatch)
    )
  }

  private static func parseFogStringOverride(_ s: String) -> XRFogOverride? {
    let parts = s.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard let first = parts.first?.lowercased(), first == "linear" || first == "exp2" else {
      return nil
    }
    var color: String? = nil
    var autoMatch: Bool? = nil
    var nums: [Double] = []
    for tok in parts.dropFirst() {
      let tl = tok.lowercased()
      if tl == "auto" || tl == "auto-horizon" {
        autoMatch = true
        continue
      }
      if tok.hasPrefix("#") || tl.hasPrefix("0x"), let h = normalizeFogHex(tok) {
        color = h
        continue
      }
      if let n = Double(tok), n.isFinite {
        nums.append(n)
      } else if let h = normalizeFogHex(tok) {
        color = h
      }
    }
    if first == "exp2" {
      let d = nums.first.map { Float(max(0.0, min(10.0, $0))) }
      return XRFogOverride(
        type: .exp2, color: color, near: nil, far: nil, density: d,
        autoMatchHorizon: autoMatch)
    }
    let near = nums.first.map { Float(max(0.0, min(1e6, $0))) }
    let far = nums.count > 1 ? Float(max(0.0, min(1e6, nums[1]))) : nil
    return XRFogOverride(
      type: .linear, color: color, near: near, far: far, density: nil,
      autoMatchHorizon: autoMatch)
  }

  /// Parses partial `mood.fog`, distinguishing absent/invalid `(false, nil)` from explicit suppress `(true, nil)`.
  public static func parseMoodFogOverride(
    _ raw: Any?, lenient: Bool = false
  ) -> (hasOverride: Bool, value: XRFogOverride?) {
    guard let r = raw, !(r is NSNull) else { return (true, nil) }
    if let b = XRJSON.bool(r) {
      return b ? (false, nil) : (true, nil)
    }
    if let dict = r as? [String: Any] { return parseMoodFogDict(dict, lenient: lenient) }
    guard let s = (r as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty
    else { return (false, nil) }
    let low = s.lowercased()
    if low == "none" || low == "off" || low == "false" { return (true, nil) }
    if s.hasPrefix("{") && s.hasSuffix("}") {
      guard let data = s.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { return (false, nil) }
      return parseMoodFogDict(obj, lenient: lenient)
    }
    guard let ov = parseFogStringOverride(s) else { return (false, nil) }
    return (true, ov)
  }

  /// Resolves an explicit `<three-live fog="...">` override against baseline `base` fog,
  /// preserving omitted numeric/color fields from `base` while honoring explicit overrides and `"off"`.
  public static func resolveFogOverride(_ raw: Any?, base: XRFogOptions?) -> XRFogOptions? {
    guard let r = raw, !(r is NSNull) else { return base }
    if let s = r as? String, s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return base
    }
    let parsed = parseMoodFogOverride(r, lenient: true)
    if !parsed.hasOverride { return base }
    return mergeMoodFog(base, hasOverride: true, override: parsed.value)
  }

  /// Layers partial `mood.sky` override onto baseline sky options without mutating `base`.
  public static func mergeMoodSky(_ base: XRSkyOptions?, override ov: XRSkyOverride?) -> XRSkyOptions? {
    guard let ov = ov else { return base }
    return XRSkyOptions(
      mode: ov.mode ?? base?.mode ?? .atmospheric,
      clouds: ov.clouds ?? base?.clouds,
      iblNeutrality: ov.iblNeutrality ?? base?.iblNeutrality,
      iblGroundLift: ov.iblGroundLift ?? base?.iblGroundLift)
  }

  /// Layers partial `mood.fog` override onto baseline fog (`hasOverride && ov == nil` suppresses fog).
  public static func mergeMoodFog(
    _ base: XRFogOptions?,
    hasOverride: Bool,
    override ov: XRFogOverride?
  ) -> XRFogOptions? {
    if !hasOverride { return base }
    guard let ov = ov else { return nil }
    let fogType: XRFogType = {
      if let t = ov.type { return t }
      if ov.density != nil && ov.near == nil && ov.far == nil { return .exp2 }
      if (ov.near != nil || ov.far != nil) && ov.density == nil { return .linear }
      return base?.type ?? .linear
    }()
    let color = ov.color ?? base?.color ?? "#dbe8f2"
    let autoMatch = ov.autoMatchHorizon ?? (ov.color != nil ? false : (base?.autoMatchHorizon ?? false))
    if fogType == .exp2 {
      let rawD = (ov.density ?? base?.density).flatMap { $0.isFinite && $0 >= 0 ? Double($0) : nil } ?? 0.01
      return XRFogOptions(
        type: .exp2, color: color, density: Float(max(0.0, min(10.0, rawD))),
        autoMatchHorizon: autoMatch)
    }
    let near = (ov.near ?? base?.near).flatMap {
      $0.isFinite && $0 >= 0 ? max(0.0, min(1e6, Double($0))) : nil
    } ?? 10.0
    let far = (ov.far ?? base?.far).flatMap {
      $0.isFinite && $0 >= 0 ? max(near + 0.01, min(1e6, Double($0))) : nil
    } ?? max(near + 1.0, 100.0)
    return XRFogOptions(
      type: .linear, color: color, near: Float(near), far: Float(far),
      autoMatchHorizon: autoMatch)
  }

  /// Resolves effective bloom from immutable baseline and mood bloom override.
  public static func resolveMoodBloom(
    _ baseline: XRLiveBloom?,
    hasOverride: Bool,
    override ov: XRMoodBloomOverride?
  ) -> XRLiveBloom? {
    let normBase: XRLiveBloom? = {
      guard let b = baseline, b.enabled, b.strength.isFinite, b.strength > 0 else { return nil }
      let s = Float(min(5.0, Double(b.strength)))
      let thr = (b.threshold.isFinite && b.threshold >= 0) ? Float(min(4.0, Double(b.threshold))) : 0.8
      let rad = (b.radius.isFinite && b.radius >= 0) ? Float(min(2.0, Double(b.radius))) : 0.5
      return XRLiveBloom(enabled: true, strength: s, threshold: thr, radius: rad)
    }()
    if !hasOverride { return normBase }
    guard let ov = ov, ov.enabled != false else { return nil }
    let strength: Float = ov.strength.flatMap {
      $0.isFinite && $0 >= 0 ? Float(min(5.0, Double($0))) : nil
    } ?? normBase?.strength ?? 0.35
    if strength <= 0 { return nil }
    let threshold: Float = ov.threshold.flatMap {
      $0.isFinite && $0 >= 0 ? Float(min(4.0, Double($0))) : nil
    } ?? normBase?.threshold ?? 0.8
    let radius: Float = ov.radius.flatMap {
      $0.isFinite && $0 >= 0 ? Float(min(2.0, Double($0))) : nil
    } ?? normBase?.radius ?? 0.5
    return XRLiveBloom(enabled: true, strength: strength, threshold: threshold, radius: radius)
  }

  private static func lookupRoleOverride(
    _ map: [String: XRMoodLightOverride], role: String
  ) -> XRMoodLightOverride? {
    let key = normalizeRoleKey(role)
    if key.isEmpty { return nil }
    if let hit = map[key] { return hit }
    let sortedKeys = map.keys.sorted()
    for k in sortedKeys where normalizeRoleKey(k) == key {
      return map[k]
    }
    guard let canon = normalizeLightingRoleAlias(key) else { return nil }
    if let hit = map[canon] { return hit }
    for k in sortedKeys where normalizeLightingRoleAlias(normalizeRoleKey(k)) == canon {
      return map[k]
    }
    return nil
  }

  private static func lookupMoodLightOverride(
    _ map: [String: XRMoodLightOverride], moodKey: String
  ) -> XRMoodLightOverride? {
    if moodKey.isEmpty { return nil }
    if let hit = map[moodKey] { return hit }
    for k in map.keys.sorted() {
      if normalizeMoodKey(k) == moodKey { return map[k] }
    }
    return nil
  }

  /// Returns `true` when the active mood supplies an explicit override for this light via
  /// `preset.roleOverrides[role]` or `perLightMoods[mood]`.
  public static func hasExplicitLightMoodOverride(
    role: String?,
    perLightMoods: [String: XRMoodLightOverride]?,
    moodName: String?,
    preset: MoodPreset?
  ) -> Bool {
    if let p = preset, !p.roleOverrides.isEmpty, let r = role,
      lookupRoleOverride(p.roleOverrides, role: r) != nil
    {
      return true
    }
    if let plm = perLightMoods, !plm.isEmpty {
      let reqKey = moodName.map(normalizeMoodKey) ?? ""
      let presetKey = (preset?.name).map(normalizeMoodKey) ?? ""
      if !reqKey.isEmpty && lookupMoodLightOverride(plm, moodKey: reqKey) != nil {
        return true
      }
      if !presetKey.isEmpty && presetKey != reqKey
        && lookupMoodLightOverride(plm, moodKey: presetKey) != nil
      {
        return true
      }
    }
    return false
  }

  /// Returns `true` when an authored directional light acts as a fallback sun that should be muted
  /// while physical daylight is active (matches Web `shouldMuteAuthoredDirectionalLight`, Rust, and Android).
  public static func shouldMuteAuthoredDirectional(
    lightType: String,
    role: String?,
    perLightMoods: [String: XRMoodLightOverride]?,
    moodName: String?,
    preset: MoodPreset?
  ) -> Bool {
    guard lightType == "directional" else { return false }
    let norm = role.map(normalizeRoleKey) ?? ""
    if !norm.isEmpty && norm != "sun" && normalizeLightingRoleAlias(norm) != "sun" {
      return false
    }
    return !hasExplicitLightMoodOverride(
      role: role, perLightMoods: perLightMoods, moodName: moodName, preset: preset)
  }

  /// Resolves a punctual light's effective `{intensity, color, decay}` from its immutable baseline
  /// snapshot, mirroring `daylight.ts::resolveEffectiveLightForMood` 1:1.
  /// Precedence: `perLightMoods[mood]` > `preset.roleOverrides[role]` > global > `baseline`.
  /// `intensity` replaces; else `intensityScale` multiplies `baseline.intensity` directly.
  public static func resolveLight(
    baseline: XRLightBaseline,
    role: String?,
    perLightMoods: [String: XRMoodLightOverride]?,
    moodName: String?,
    preset: MoodPreset?,
    globalLampFactor: Float = 1.0,
    globalDecay: Float? = nil
  ) -> XRResolvedLightState {
    let baseInt: Float = (baseline.intensity.isFinite && baseline.intensity >= 0) ? baseline.intensity : 0
    let gFactor: Float = (globalLampFactor.isFinite && globalLampFactor >= 0) ? globalLampFactor : 1
    var intensity = baseInt * gFactor
    var color = baseline.color
    var decay: Float? = {
      if let gd = globalDecay, gd.isFinite, gd >= 0 { return Float(min(4.0, Double(gd))) }
      return baseline.decay
    }()

    func applyOv(_ ov: XRMoodLightOverride) {
      if let absI = ov.intensity, absI.isFinite, absI >= 0 {
        intensity = Float(min(1e6, Double(absI)))
      } else if let sc = ov.intensityScale, sc.isFinite, sc >= 0 {
        intensity = baseInt * Float(min(100.0, Double(sc)))
      }
      if let c = ov.color { color = c }
      if let d = ov.decay, d.isFinite, d >= 0 {
        decay = Float(min(4.0, Double(d)))
      }
    }

    if let p = preset, !p.roleOverrides.isEmpty, let r = role,
      let ov = lookupRoleOverride(p.roleOverrides, role: r)
    {
      applyOv(ov)
    }
    if let plm = perLightMoods {
      let reqKey = moodName.map(normalizeMoodKey) ?? ""
      let presetKey = (preset?.name).map(normalizeMoodKey) ?? ""
      let ov =
        (!reqKey.isEmpty ? lookupMoodLightOverride(plm, moodKey: reqKey) : nil)
        ?? (!presetKey.isEmpty && presetKey != reqKey
          ? lookupMoodLightOverride(plm, moodKey: presetKey) : nil)
      if let ov = ov { applyOv(ov) }
    }
    return XRResolvedLightState(intensity: intensity, color: color, decay: decay)
  }

  /// Parses `#rgb` / `#rrggbb` hex (sRGB -> linear) or 3-element linear RGB array.
  public static func parseMoodColor(_ raw: Any?) -> SIMD3<Float>? {
    if let s = raw as? String {
      var hex = s.trimmingCharacters(in: .whitespacesAndNewlines)
      if hex.hasPrefix("#") { hex.removeFirst() }
      let chars = Array(hex)
      guard chars.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
      if chars.count == 3 {
        guard let r = UInt8(String([chars[0], chars[0]]), radix: 16),
          let g = UInt8(String([chars[1], chars[1]]), radix: 16),
          let b = UInt8(String([chars[2], chars[2]]), radix: 16)
        else { return nil }
        return SIMD3<Float>(
          srgbToLinear(Double(r) / 255.0),
          srgbToLinear(Double(g) / 255.0),
          srgbToLinear(Double(b) / 255.0))
      }
      if chars.count == 6 {
        guard let r = UInt8(String(chars[0..<2]), radix: 16),
          let g = UInt8(String(chars[2..<4]), radix: 16),
          let b = UInt8(String(chars[4..<6]), radix: 16)
        else { return nil }
        return SIMD3<Float>(
          srgbToLinear(Double(r) / 255.0),
          srgbToLinear(Double(g) / 255.0),
          srgbToLinear(Double(b) / 255.0))
      }
      return nil
    }
    if let arr = raw as? [Any], arr.count >= 3 {
      guard let r = XRJSON.number(arr[0]),
        let g = XRJSON.number(arr[1]),
        let b = XRJSON.number(arr[2]),
        r.isFinite, g.isFinite, b.isFinite
      else { return nil }
      return SIMD3<Float>(
        Float(max(0.0, min(10.0, r))),
        Float(max(0.0, min(10.0, g))),
        Float(max(0.0, min(10.0, b))))
    }
    return nil
  }

  private static func parseMoodDict(_ dict: [String: Any], fallbackName: String? = nil) -> MoodPreset {
    func num(_ a: String, _ b: String) -> Double? {
      guard let d = XRJSON.number(nonNull(dict, a, b)), d.isFinite else { return nil }
      return d
    }
    func clampF(_ a: String, _ b: String, _ lo: Double, _ hi: Double) -> Float? {
      num(a, b).map { Float(max(lo, min(hi, $0))) }
    }
    let name: String? = {
      if let s = dict["name"] as? String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { return String(t.prefix(64)) }
      }
      return fallbackName.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64)) }
    }()
    let explicitEvent: String? =
      (nonNull(dict, "timeOfDayEvent", "time_of_day_event") as? String)
        .flatMap { isSolarEventName($0) }
    let (timeOfDay, timeOfDayEvent): (Double?, String?) = {
      if dict["timeOfDay"] != nil || dict["time_of_day"] != nil {
        let raw = nonNull(dict, "timeOfDay", "time_of_day")
        if let s = raw as? String {
          return (parseTimeOfDay(s), explicitEvent ?? isSolarEventName(s))
        }
        if let d = num("timeOfDay", "time_of_day") {
          return (wrap24(d), explicitEvent)
        }
        return (nil, explicitEvent)
      }
      if let evKey = explicitEvent {
        return (presets[evKey], evKey)
      }
      if let n = name, let evKey = isSolarEventName(normalizeMoodKey(n)) {
        return (presets[evKey], evKey)
      }
      return (nil, nil)
    }()
    let bounceOff: Bool? = XRJSON.bool(nonNull(dict, "bounceOff", "bounce_off"))
    let lamps: DaylightLampsMode? = (nonNull(dict, "daylightLamps", "daylight_lamps") as? String)
      .map { parseDaylightLampsMode($0) }
    let roleOverrides = parseRoleOverrides(nonNull(dict, "roleOverrides", "role_overrides"))
    let parsedBloom: (hasOverride: Bool, value: XRMoodBloomOverride?) =
      dict.keys.contains("bloom") ? parseMoodBloomOverride(dict["bloom"]) : (false, nil)
    let parsedSky = dict.keys.contains("sky") ? parseMoodSkyOverride(dict["sky"]) : nil
    let parsedFog: (hasOverride: Bool, value: XRFogOverride?) =
      dict.keys.contains("fog") ? parseMoodFogOverride(dict["fog"]) : (false, nil)
    return MoodPreset(
      name: name,
      timeOfDay: timeOfDay,
      sunAzimuth: num("sunAzimuth", "sun_azimuth").map { parseSunAzimuth($0) },
      daylightLamps: lamps,
      sunColor: parseMoodColor(nonNull(dict, "sunColor", "sun_color")),
      skyZenithColor: parseMoodColor(nonNull(dict, "skyZenithColor", "sky_zenith_color")),
      skyHorizonColor: parseMoodColor(nonNull(dict, "skyHorizonColor", "sky_horizon_color")),
      groundColor: parseMoodColor(nonNull(dict, "groundColor", "ground_color")),
      sunIntensity: clampF("sunIntensity", "sun_intensity", 0.0, 20.0),
      sunIntensityScale: clampF("sunIntensityScale", "sun_intensity_scale", 0.0, 5.0),
      ambientIntensity: clampF("ambientIntensity", "ambient_intensity", 0.0, 5.0),
      ambientScale: clampF("ambientScale", "ambient_scale", 0.0, 5.0),
      hemisphereIntensity: clampF("hemisphereIntensity", "hemisphere_intensity", 0.0, 5.0),
      bounceOff: bounceOff,
      lightDecay: clampF("lightDecay", "light_decay", 0.0, 4.0),
      lampIntensityScale: clampF("lampIntensityScale", "lamp_intensity_scale", 0.0, 10.0),
      emissiveScale: clampF("emissiveScale", "emissive_scale", 0.0, 10.0),
      glassEnvAttenuation: clampF("glassEnvAttenuation", "glass_env_attenuation", 0.0, 2.0),
      exposure: clampF("exposure", "exposure", 0.1, 4.0),
      roleOverrides: roleOverrides,
      hasBloomOverride: parsedBloom.hasOverride,
      bloom: parsedBloom.value,
      sky: parsedSky,
      hasFogOverride: parsedFog.hasOverride,
      fog: parsedFog.value,
      timeOfDayEvent: timeOfDayEvent,
      lightMapIntensityScale: nonNegFloat(
        nonNull(dict, "lightMapIntensityScale", "light_map_intensity_scale"), max: 10.0))
  }

  public static func parseMoodCatalog(_ raw: [String: Any]) -> [String: MoodPreset] {
    var out: [String: MoodPreset] = [:]
    for k in raw.keys.sorted() {
      let key = normalizeMoodKey(k)
      if key.isEmpty || key == "off" || key == "none" || key == "false" { continue }
      guard let dict = raw[k] as? [String: Any] else { continue }
      if out[key] == nil && out.count >= 32 { continue }
      out[key] = parseMoodDict(dict, fallbackName: k)
    }
    return out
  }

  public static func parseMoodPreset(
    _ raw: String?,
    catalog: [String: MoodPreset]? = nil
  ) -> MoodPreset? {
    guard let raw = raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    let lower = trimmed.lowercased()
    if lower == "off" || lower == "none" || lower == "false" { return nil }
    if trimmed.hasPrefix("{") && trimmed.hasSuffix("}") {
      guard let data = trimmed.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { return nil }
      if let todStr = (obj["timeOfDay"] ?? obj["time_of_day"]) as? String {
        let t = todStr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t == "off" || t == "none" || t == "false" { return nil }
      }
      return parseMoodDict(obj)
    }
    let key = normalizeMoodKey(trimmed)
    if let hit = catalog?[key] { return hit }
    guard let hour = parseTimeOfDay(trimmed) else { return nil }
    return MoodPreset(name: key, timeOfDay: hour, timeOfDayEvent: isSolarEventName(trimmed))
  }

  public static func evaluateDaylightState(
    hour rawHour: Double,
    sunAzimuthDeg rawAzimuthDeg: Double = 145.0,
    preset: MoodPreset? = nil,
    solar: XRSolarOptions? = nil
  ) -> DaylightState {
    let validSolar: XRSolarOptions? = (solar != nil && solar!.latitude.isFinite) ? solar : nil
    let effectiveHour: Double =
      (validSolar != nil
        ? preset?.timeOfDayEvent.flatMap { resolveSolarEventTime($0, solar: validSolar) }
        : nil)
      ?? preset?.timeOfDay
      ?? rawHour
    let hour = effectiveHour.isFinite ? wrap24(effectiveHour) : 12.0
    let sunAzimuthDeg: Double
    let elevationDeg: Double
    let sx: Double
    let sy: Double
    let sz: Double
    if let sol = validSolar {
      let pos = computeSolarPosition(sol, timeOfDay: hour)
      sunAzimuthDeg = pos.azimuthDeg
      elevationDeg = pos.elevationDeg
      sx = pos.unitDir.x
      sy = pos.unitDir.y
      sz = pos.unitDir.z
    } else {
      sunAzimuthDeg = parseSunAzimuth(preset?.sunAzimuth ?? rawAzimuthDeg)
      elevationDeg = 75.0 * sin(((hour - 6.0) / 12.0) * .pi)
      let elRad = elevationDeg * .pi / 180.0
      let azRad = sunAzimuthDeg * .pi / 180.0
      let cosEl = cos(elRad)
      sx = cosEl * sin(azRad)
      sy = sin(elRad)
      sz = cosEl * cos(azRad)
    }

    let sLen = sqrt(sx * sx + sy * sy + sz * sz)
    let sInv = sLen > 0 ? 1.0 / sLen : 1.0
    let sunDirection = SIMD3<Float>(Float(sx * sInv), Float(sy * sInv), Float(sz * sInv))
    let isNight = elevationDeg < -4.0
    let lightDirection: SIMD3<Float>
    if sunDirection.y >= 0 {
      lightDirection = sunDirection
    } else {
      // Project onto the horizon preserving true solar azimuth (no 180° flip, no underground
      // light, and no lookAt colinear-up singularity at nadir -90°).
      let hx = Double(sunDirection.x)
      let hz = Double(sunDirection.z)
      let hLen = sqrt(hx * hx + hz * hz)
      if hLen > 1e-6 {
        lightDirection = SIMD3<Float>(Float(hx / hLen), 0, Float(hz / hLen))
      } else {
        lightDirection = SIMD3<Float>(0, 0, 1)
      }
    }

    let solarL = evaluateSolarElevationLighting(elevationDeg)
    let nightTintColor = SIMD3<Float>(0.55, 0.68, 0.92)
    let solarSunCol = SIMD3<Float>(
      Float(solarL.sunColor.x), Float(solarL.sunColor.y), Float(solarL.sunColor.z))
    let baseSunColor = lerpRgb(nightTintColor, solarSunCol, smoothstep(-6.0, -1.0, elevationDeg))
    // No synthetic opposite-azimuth moonlight: solarL.sunIntensity smoothly reaches 0 at <= -1.5°.
    let baseSunIntensity = Float(solarL.sunIntensity)
    let baseSkyZenith = SIMD3<Float>(
      Float(solarL.skyZenith.x), Float(solarL.skyZenith.y), Float(solarL.skyZenith.z))
    let baseSkyHorizon = SIMD3<Float>(
      Float(solarL.skyHorizon.x), Float(solarL.skyHorizon.y), Float(solarL.skyHorizon.z))
    let baseGround = SIMD3<Float>(
      Float(solarL.groundColor.x), Float(solarL.groundColor.y), Float(solarL.groundColor.z))
    let baseAmbient = Float(solarL.ambientIntensity)

    let bounceOff = preset?.bounceOff ?? false
    let sunColor = preset?.sunColor ?? baseSunColor
    let rawSunScale = preset?.sunIntensityScale ?? 1.0
    let sunScale = rawSunScale.isFinite ? max(0.0, rawSunScale) : 0.0
    let rawSunIntensity = preset?.sunIntensity ?? baseSunIntensity
    let sunIntensity = (rawSunIntensity.isFinite ? max(0.0, rawSunIntensity) : 0.0) * sunScale
    let skyZenithColor = preset?.skyZenithColor ?? baseSkyZenith
    let skyHorizonColor = preset?.skyHorizonColor ?? baseSkyHorizon
    let groundColor = preset?.groundColor ?? (bounceOff ? SIMD3<Float>(0, 0, 0) : baseGround)
    let ambientIntensity = (preset?.ambientIntensity ?? baseAmbient) * (preset?.ambientScale ?? 1.0)
    let hemisphereIntensity =
      preset?.hemisphereIntensity ?? (bounceOff ? 0.0 : 0.9 * ambientIntensity)
    let lightDecay = preset?.lightDecay
    let lampIntensityScale = preset?.lampIntensityScale ?? 1.0
    let emissiveScale = preset?.emissiveScale ?? 1.0
    let glassEnvAttenuation = preset?.glassEnvAttenuation ?? 1.0
    let exposure = preset?.exposure
    let lightMapIntensityScale = preset?.lightMapIntensityScale ?? 1.0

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
      ambientIntensity: ambientIntensity,
      hemisphereIntensity: hemisphereIntensity,
      bounceOff: bounceOff,
      lightDecay: lightDecay,
      lampIntensityScale: lampIntensityScale,
      emissiveScale: emissiveScale,
      glassEnvAttenuation: glassEnvAttenuation,
      exposure: exposure,
      solarElevationDeg: elevationDeg,
      solarAzimuthDeg: sunAzimuthDeg,
      sunDirection: sunDirection,
      sunColorTempK: solarL.sunColorTempK,
      sunsetGlow: Float(solarL.sunsetGlow),
      fogHorizonColor: skyHorizonColor,
      autoLampFactor: Float(solarL.autoLampFactor),
      skyAmbientFactor: Float(solarL.skyAmbientFactor),
      lightMapIntensityScale: lightMapIntensityScale)
  }

  public static func evaluateLampFactor(
    elevationDeg: Double,
    mode: DaylightLampsMode,
    trait: XRLiveLighting? = nil
  ) -> Float {
    if trait?.role == "sun" { return 1.0 }
    if mode == .on { return 1.0 }
    if mode == .off { return trait != nil ? 0.0 : 1.0 }

    if let t = trait {
      let half = max(0.25, t.fadeWidth * 0.5)
      return Float(smoothstep(t.duskThreshold + half, t.duskThreshold - half, elevationDeg))
    }
    if mode == .allPunctual {
      return Float(smoothstep(10.0, -4.0, elevationDeg))
    }
    return 1.0
  }

  private static func skyHash3(_ ix: Int32, _ iy: Int32, _ iz: Int32) -> Double {
    let raw = (ix &* 374_761_393) &+ (iy &* 668_265_263) &+ (iz &* 2_147_483_647)
    var u = UInt32(bitPattern: raw)
    u = (u ^ (u >> 13)) &* 1_274_126_177
    u = u ^ (u >> 16)
    return Double(u) / 4_294_967_295.0
  }

  private static func skyNoise3(_ x: Double, _ y: Double, _ z: Double) -> Double {
    let cx = x.isFinite ? max(-1_000_000.0, min(1_000_000.0, floor(x))) : 0.0
    let cy = y.isFinite ? max(-1_000_000.0, min(1_000_000.0, floor(y))) : 0.0
    let cz = z.isFinite ? max(-1_000_000.0, min(1_000_000.0, floor(z))) : 0.0
    let ix = Int32(cx)
    let iy = Int32(cy)
    let iz = Int32(cz)
    let fx = x.isFinite ? x - cx : 0.0
    let fy = y.isFinite ? y - cy : 0.0
    let fz = z.isFinite ? z - cz : 0.0
    let ux = fx * fx * (3.0 - 2.0 * fx)
    let uy = fy * fy * (3.0 - 2.0 * fy)
    let uz = fz * fz * (3.0 - 2.0 * fz)
    func lx(_ dy: Int32, _ dz: Int32) -> Double {
      let a = skyHash3(ix, iy &+ dy, iz &+ dz)
      return a + (skyHash3(ix &+ 1, iy &+ dy, iz &+ dz) - a) * ux
    }
    let n0 = lx(0, 0) + (lx(1, 0) - lx(0, 0)) * uy
    let n1 = lx(0, 1) + (lx(1, 1) - lx(0, 1)) * uy
    return n0 + (n1 - n0) * uz
  }

  /// Evaluates linear RGB procedural sky dome radiance along `direction` for a
  /// given `DaylightState` and optional `XRSkyOptions` (`gradient`/`atmospheric`/`twilight`
  /// plus seamless 3D fBM `clouds`). Mirrors `renderEquirectangularSkyRGBA` in `daylight.ts`.
  public static func evaluateSkyDomeColor(
    direction: SIMD3<Float>,
    state: DaylightState,
    sky: XRSkyOptions? = nil
  ) -> SIMD3<Float> {
    let len = Double(simd_length(direction))
    let inv = len > 0.0 ? 1.0 / len : 1.0
    let nx = Double(direction.x) * inv
    let ny = Double(direction.y) * inv
    let nz = Double(direction.z) * inv

    let mode = sky?.mode ?? .gradient
    let clouds = sky?.clouds.flatMap { $0.isFinite ? max(0.0, min(1.0, Double($0))) : nil } ?? 0.0
    let elev = state.elevationDeg
    let glow = state.sunsetGlow.isFinite
      ? clamp01(Double(state.sunsetGlow))
      : smoothstep(-14.0, -1.0, elev) * (1.0 - smoothstep(4.0, 22.0, elev))
    let dayW = smoothstep(-6.0, -1.0, elev)
    let dirVis = smoothstep(-2.0, 0.5, elev)
    let sDir = state.sunDirection
    let sHLen = sqrt(Double(sDir.x) * Double(sDir.x) + Double(sDir.z) * Double(sDir.z))
    let hlx = sHLen > 1e-6 ? Double(sDir.x) / sHLen : 1.0
    let hlz = sHLen > 1e-6 ? Double(sDir.z) / sHLen : 0.0
    let nHLen = sqrt(nx * nx + nz * nz)
    let cpx = nHLen > 1e-6 ? nx / nHLen : 1.0
    let spz = nHLen > 1e-6 ? nz / nHLen : 0.0
    let azAlign = nHLen > 1e-6 ? max(0.0, cpx * hlx + spz * hlz) : 0.0

    if sky == nil || (mode == .gradient && clouds <= 0.0) {
      let ay = ny < 0.0 ? 0.0 : ny
      var base =
        ny < 0.0
        ? state.skyHorizonColor
        : lerpRgb(state.skyHorizonColor, state.skyZenithColor, pow(clamp01(ny), 0.55))
      if glow > 1e-4 {
        let gw = pow(1.0 - ay, 4.0) * glow * (0.15 + 0.85 * pow(azAlign, 1.5)) * 0.45
        base = lerpRgb(base, SIMD3<Float>(0.98, 0.48, 0.24), gw)
      }
      if ny < 0.0 {
        let g = smoothstep(0.0, 0.25, -ny)
        return lerpRgb(base, state.groundColor, g)
      }
      let ld = state.lightDirection
      let sunDot = nx * Double(ld.x) + ny * Double(ld.y) + nz * Double(ld.z)
      let clampedDot = max(0.0, sunDot)
      let halo = pow(clampedDot, 24.0 - 10.0 * dayW) * (0.25 + 0.20 * dayW)
      let disc = smoothstep(0.9992, 0.99985, sunDot) * (1.2 + 3.3 * dayW)
      let boost = Float((halo + disc) * dirVis)
      return base + state.sunColor * boost
    }

    let ss: (Double, Double, Double) -> Double = { e0, e1, v in
      let t = max(0.0, min(1.0, (v - e0) / (e1 - e0)))
      return t * t * (3.0 - 2.0 * t)
    }
    let mix: (Double, Double, Double) -> Double = { a, b, t in a + (b - a) * t }

    let ld = state.lightDirection
    let lLen = sqrt(Double(ld.x) * Double(ld.x) + Double(ld.y) * Double(ld.y) + Double(ld.z) * Double(ld.z))
    let lInv = lLen > 0.0 ? 1.0 / lLen : 1.0
    let ldx = Double(ld.x) * lInv
    let ldy = Double(ld.y) * lInv
    let ldz = Double(ld.z) * lInv
    let warmH = 1.0 - ss(0.0, 32.0, max(0.0, elev))
    let twilightFade = elev.isFinite ? ss(-12.0, -6.0, elev) : (state.isNight ? 0.0 : 1.0)
    let twi = mode == .twilight ? twilightFade : (mode == .atmospheric ? glow * 0.78 : glow)
    let gg = 0.78 - 0.06 * dayW

    let gnd = ny < 0.0
    let ay = gnd ? 0.0 : ny
    let gb = gnd ? ss(0.0, 0.25, -ny) : 0.0
    let zt = gnd ? 0.0 : pow(ay, mode == .gradient ? 0.55 : 0.48)
    let hc = state.skyHorizonColor
    let zc = state.skyZenithColor
    let gc = state.groundColor
    let sc = state.sunColor
    var r = gnd ? Double(hc.x) : mix(Double(hc.x), Double(zc.x), zt)
    var g = gnd ? Double(hc.y) : mix(Double(hc.y), Double(zc.y), zt)
    var b = gnd ? Double(hc.z) : mix(Double(hc.z), Double(zc.z), zt)
    let sd = nx * ldx + ny * ldy + nz * ldz
    let cd = max(0.0, sd)
    let belt = pow(1.0 - ay, 4.0) * twi
    if mode != .gradient {
      let mid = mode == .twilight ? exp(-pow((ay - 0.24) / 0.16, 2.0)) * 0.45 * twilightFade : 0.0
      if mid > 0.0 {
        r = mix(r, 0.36, mid)
        g = mix(g, 0.22, mid)
        b = mix(b, 0.48, mid)
      }
      if !gnd && (mode != .twilight || twilightFade < 1.0) {
        let haze = exp(-ny * 3.4) * 0.22 * (mode == .twilight ? (1.0 - twilightFade) : 1.0)
        r = mix(r, Double(hc.x), haze)
        g = mix(g, Double(hc.y), haze)
        b = mix(b, Double(hc.z), haze)
      }
      if belt > 1e-4 {
        let bw = belt * (0.35 + 0.65 * pow(azAlign, 1.5)) * 0.65
        r = mix(r, mode == .twilight ? 0.98 : 0.96, bw)
        g = mix(g, mode == .twilight ? 0.44 : 0.58, bw)
        b = mix(b, mode == .twilight ? 0.24 : 0.32, bw)
      }
    } else if belt > 1e-4 {
      let bw = belt * (0.15 + 0.85 * pow(azAlign, 1.5)) * 0.45
      r = mix(r, 0.98, bw)
      g = mix(g, 0.48, bw)
      b = mix(b, 0.24, bw)
    }
    if gnd {
      r = mix(r, Double(gc.x), gb)
      g = mix(g, Double(gc.y), gb)
      b = mix(b, Double(gc.z), gb)
    }
    let boostFade = ss(-0.08, 0.04, ny) * dirVis
    if boostFade > 0.0 {
      let boost: Double
      if mode == .gradient {
        boost =
          pow(cd, 24.0 - 10.0 * dayW) * (0.25 + 0.20 * dayW)
          + ss(0.9992, 0.99985, sd) * (1.2 + 3.3 * dayW)
      } else {
        let dn = max(1e-6, 1.0 + gg * gg - 2.0 * gg * sd)
        boost =
          ((1.0 - gg * gg) / (dn * sqrt(dn))) * (0.025 + (0.03 + 0.05 * warmH) * dayW)
          + pow(cd, 48.0 - 16.0 * dayW) * (0.18 + 0.20 * dayW)
          + ss(0.9985, 0.9996, sd) * (1.4 + 3.1 * dayW)
      }
      r += Double(sc.x) * boost * boostFade
      g += Double(sc.y) * boost * boostFade
      b += Double(sc.z) * boost * boostFade
    }
    if !gnd && clouds > 0.0 && ny > 0.01 {
      let cf = ss(0.03, 0.25, ny)
      if cf > 0.0 {
        let cProj = 1.85 / (ny + 0.28)
        let px = nx * cProj + 4.2
        let py = ny * 1.4 - 1.7
        let pz = nz * cProj + 8.5
        let fv =
          0.57 * skyNoise3(px, py, pz)
          + 0.29 * skyNoise3(px * 2.03 + 11.3, py * 2.03 - 5.7, pz * 2.03 + 3.1)
          + 0.14 * skyNoise3(px * 4.07 - 7.9, py * 4.07 + 13.4, pz * 4.07 - 9.2)
        let lo = 0.74 - clouds * 0.48
        let mk = ss(lo, lo + 0.26, fv) * cf * min(1.0, clouds * 1.15)
        if mk > 1e-4 {
          let sv = pow(cd, 6.0) * (0.12 + 0.30 * dayW)
          let lb = 0.16 + 0.70 * dayW
          r = mix(r, lb * (0.45 * Double(hc.x) + 0.55 * Double(sc.x)) + Double(sc.x) * sv, mk)
          g = mix(g, lb * (0.45 * Double(hc.y) + 0.55 * Double(sc.y)) + Double(sc.y) * sv, mk)
          b = mix(b, lb * (0.45 * Double(hc.z) + 0.55 * Double(sc.z)) + Double(sc.z) * sv, mk)
        }
      }
    }
    return SIMD3<Float>(Float(r), Float(g), Float(b))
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
    daylightAmbientIntensity: Float? = nil,
    glassEnvAttenuation: Float = 1.0
  ) -> Float? {
    let dlScale: Float? = daylightAmbientIntensity.flatMap {
      $0.isFinite ? Float(max(0.0, min(5.0, Double($0)))) : nil
    }
    let glassAtten: Float =
      glassEnvAttenuation.isFinite ? Float(max(0.0, min(2.0, Double(glassEnvAttenuation)))) : 1.0
    let metal = metallic.isFinite ? Float(clamp01(Double(metallic))) : 0.0
    if let explicit = explicitEnvMapIntensity, explicit.isFinite {
      let base = max(0.0, explicit)
      let atten: Float = (!transparent && metal > 0.1) ? 1.0 : glassAtten
      return dlScale.map { base * $0 * atten } ?? base
    }
    let orig = origEnvMapIntensity.isFinite ? max(0.0, origEnvMapIntensity) : 1.0
    let cc = clearcoat.isFinite ? Float(clamp01(Double(clearcoat))) : 0.0
    let isGlass = isReflectiveClearcoatGlass(
      transparent: transparent, clearcoat: cc, roughness: roughness)
    if let dl = dlScale {
      return isGlass ? orig * (1.0 + 0.35 * cc) * dl * glassAtten : nil
    }
    if let dEnv = dielecEnv, dEnv.isFinite {
      if isGlass {
        let factor = max(dEnv, 1.0 + 0.35 * cc)
        return orig * factor
      }
      if !transparent && metal > 0.1 {
        let factor = dEnv + (1.05 - dEnv) * Float(pow(Double(metal), 0.65))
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
      $0.isFinite ? Float(max(0.0, min(5.0, Double($0)))) : nil
    } ?? 1.0
    let effClearcoat = Float(clamp01(Double(cc * min(1.0, target))))
    let ratio = min(2.0, target / sceneEnv)
    let effSpecular = Float(clamp01(Double(0.5 * ratio * dlScale)))
    return (clearcoat: effClearcoat, specular: effSpecular)
  }

  /// Minimum directional `sunIntensity` considered active for lighting and shadow casting.
  public static let sunActiveEps: Float = 1e-4

  /// Returns true when a directional solar/mood light intensity is active (`> 1e-4`).
  public static func isDirectionalSunActive(sunIntensity: Float) -> Bool {
    sunIntensity.isFinite && sunIntensity > sunActiveEps
  }

  /// Returns true when the directional solar/mood light should cast shadows.
  public static func shouldCastDirectionalShadow(
    sunIntensity: Float,
    shadowsDisabled: Bool
  ) -> Bool {
    !shadowsDisabled && isDirectionalSunActive(sunIntensity: sunIntensity)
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

  // MARK: - Geographic Solar Position, Neutral IBL & Distance Fog (P3 Parity)

  /// Converts an ISO `"YYYY-MM-DD"` date string or numeric day-of-year (`1..366`) into a
  /// 1-based day of year. Defaults to `172` (June 21).
  public static func dayOfYear(_ date: String?) -> Int {
    guard let raw = date else { return 172 }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return 172 }
    let parts = s.split(separator: "-", omittingEmptySubsequences: false)
    if parts.count == 3 && parts[0].count == 4 && parts[1].count == 2 && parts[2].count == 2 {
      guard parts.allSatisfy({ $0.allSatisfy({ $0.isASCII && $0.isWholeNumber }) }),
        let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
        m >= 1 && m <= 12
      else { return 172 }
      let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
      let lens = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
      guard d >= 1 && d <= lens[m - 1] else { return 172 }
      var sum = d
      for i in 0..<(m - 1) { sum += lens[i] }
      return sum
    }
    if let n = Double(s), n.isFinite {
      return Int(max(1.0, min(366.0, n.rounded())))
    }
    return 172
  }

  /// Computes geographic solar position using Spencer (1971) / NOAA fractional-year ephemeris.
  /// Matches TS `computeSolarPosition`, Rust `compute_solar_position`, and Kotlin to < 0.01°.
  public static func computeSolarPosition(
    _ opts: XRSolarOptions,
    timeOfDay rawTimeOfDay: Double
  ) -> XRSolarPosition {
    let latDeg = opts.latitude.isFinite ? max(-90.0, min(90.0, opts.latitude)) : 0.0
    let lonDeg: Double = {
      guard let l = opts.longitude, l.isFinite else { return 0.0 }
      return max(-180.0, min(180.0, l))
    }()
    let doy = dayOfYear(opts.date)
    let hour =
      rawTimeOfDay.isFinite
      ? ((rawTimeOfDay.truncatingRemainder(dividingBy: 24.0)) + 24.0)
        .truncatingRemainder(dividingBy: 24.0)
      : 12.0
    let tz: Double = {
      if let t = opts.tzOffsetHours, t.isFinite { return max(-14.0, min(14.0, t)) }
      return lonDeg / 15.0
    }()
    let northYaw: Double = {
      guard let ny = opts.northYawDeg, ny.isFinite else { return 0.0 }
      return ((ny.truncatingRemainder(dividingBy: 360.0)) + 360.0)
        .truncatingRemainder(dividingBy: 360.0)
    }()

    let gamma = (2.0 * .pi / 365.0) * (Double(doy - 1) + (hour - 12.0) / 24.0)
    let cg = cos(gamma)
    let sg = sin(gamma)
    let c2 = cos(2.0 * gamma)
    let s2 = sin(2.0 * gamma)
    let c3 = cos(3.0 * gamma)
    let s3 = sin(3.0 * gamma)

    let eqTime =
      229.18 * (0.000075 + 0.001868 * cg - 0.032077 * sg - 0.014615 * c2 - 0.040849 * s2)
    let decl =
      0.006918 - 0.399912 * cg + 0.070257 * sg - 0.006758 * c2 + 0.000907 * s2
      - 0.002697 * c3 + 0.00148 * s3

    let tst = hour * 60.0 + eqTime + 4.0 * lonDeg - 60.0 * tz
    let ha = (tst / 4.0 - 180.0) * .pi / 180.0
    let latR = latDeg * .pi / 180.0
    let sinLat = sin(latR)
    let cosLat = cos(latR)
    let sinDecl = sin(decl)
    let cosDecl = cos(decl)

    let sinEl = max(-1.0, min(1.0, sinLat * sinDecl + cosLat * cosDecl * cos(ha)))
    let elR = asin(sinEl)
    let azR = atan2(-sin(ha) * cosDecl, cosLat * sinDecl - sinLat * cosDecl * cos(ha))
    let azDegRaw = azR * 180.0 / .pi
    let azimuthDeg = ((azDegRaw.truncatingRemainder(dividingBy: 360.0)) + 360.0)
      .truncatingRemainder(dividingBy: 360.0)
    let phi = (azimuthDeg + northYaw) * .pi / 180.0
    let cosEl = cos(elR)
    let ux = cosEl * sin(phi)
    let uy = sinEl
    let uz = -cosEl * cos(phi)
    let len = sqrt(ux * ux + uy * uy + uz * uz)
    let inv = len > 0.0 ? 1.0 / len : 1.0

    return XRSolarPosition(
      elevationDeg: elR * 180.0 / .pi,
      azimuthDeg: azimuthDeg,
      declinationDeg: decl * 180.0 / .pi,
      eqTimeMinutes: eqTime,
      dayOfYear: doy,
      unitDir: SIMD3<Double>(ux * inv, uy * inv, uz * inv)
    )
  }

  /// Desaturates linear RGB sky radiance toward Rec. 709 luminance by `neutrality` (`0..1`)
  /// while preserving ground-hemisphere hue (scaled by `1 - groundFactor` across the horizon
  /// blend when `isGround` is true), and lifts dark ground samples by `groundLift` (`0..0.5`)
  /// without stripping their hue.
  public static func neutralizeSkyRGB(
    r: Double,
    g: Double,
    b: Double,
    neutrality: Double,
    groundLift: Double = 0.0,
    isGround: Bool = false,
    groundFactor: Double = 1.0
  ) -> SIMD3<Double> {
    let n = neutrality.isFinite ? clamp01(neutrality) : 0.0
    let gl = groundLift.isFinite ? max(0.0, min(0.5, groundLift)) : 0.0
    let gf = (isGround && groundFactor.isFinite) ? clamp01(groundFactor) : 0.0
    let sn = n * (1.0 - gf)
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    var or = r + (luma - r) * sn
    var og = g + (luma - g) * sn
    var ob = b + (luma - b) * sn
    if gf > 0.0 && gl > 0.0 {
      let amt = gl * gf
      let baseL = max(0.55, luma)
      if luma > 1e-6 {
        let s = 1.0 + (baseL / luma - 1.0) * amt
        or *= s
        og *= s
        ob *= s
      } else {
        or += (baseL - or) * amt
        og += (baseL - og) * amt
        ob += (baseL - ob) * amt
      }
    }
    return SIMD3<Double>(or, og, ob)
  }

  /// Parses a `<three-live sky="...">` mode string.
  public static func parseSkyMode(_ raw: String?) -> XRSkyMode? {
    guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
      return nil
    }
    return XRSkyMode(rawValue: s)
  }

  private static func formatHexByte(_ v: Int) -> String {
    let digits = Array("0123456789abcdef")
    let c = max(0, min(255, v))
    return String([digits[(c >> 4) & 0xF], digits[c & 0xF]])
  }

  private static func normalizeFogHex(_ raw: Any?) -> String? {
    if let s = raw as? String {
      var h = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if h.hasPrefix("#") {
        h.removeFirst()
      } else if h.hasPrefix("0x") {
        h.removeFirst(2)
      }
      let chars = Array(h)
      guard chars.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
      if chars.count == 3 {
        return "#" + String([chars[0], chars[0], chars[1], chars[1], chars[2], chars[2]])
      }
      if chars.count == 6 { return "#" + h }
      return nil
    }
    if let n = XRJSON.number(raw), n.isFinite {
      let u = Int(max(0.0, min(16_777_215.0, n.rounded())))
      return "#" + formatHexByte((u >> 16) & 0xFF) + formatHexByte((u >> 8) & 0xFF)
        + formatHexByte(u & 0xFF)
    }
    if let arr = raw as? [Any], arr.count >= 3,
      let a = XRJSON.number(arr[0]), let b = XRJSON.number(arr[1]), let c = XRJSON.number(arr[2]),
      a.isFinite, b.isFinite, c.isFinite
    {
      let scale = (a > 1.0 || b > 1.0 || c > 1.0) ? 1.0 : 255.0
      let ri = Int(max(0.0, min(255.0, (a * scale).rounded())))
      let gi = Int(max(0.0, min(255.0, (b * scale).rounded())))
      let bi = Int(max(0.0, min(255.0, (c * scale).rounded())))
      return "#" + formatHexByte(ri) + formatHexByte(gi) + formatHexByte(bi)
    }
    return nil
  }

  private static func parseFogDict(_ dict: [String: Any]) -> XRFogOptions? {
    let rawType = (dict["type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() ?? ""
    if rawType == "none" || rawType == "off" || rawType == "false" { return nil }
    let fogType: XRFogType
    if rawType == "linear" {
      fogType = .linear
    } else if rawType == "exp2" {
      fogType = .exp2
    } else if rawType.isEmpty {
      fogType = (dict["density"] != nil && dict["near"] == nil && dict["far"] == nil)
        ? .exp2 : .linear
    } else {
      return nil
    }
    let autoCol = (dict["color"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() == "auto"
    let color = normalizeFogHex(dict["color"]) ?? "#dbe8f2"
    let autoMatch =
      autoCol || XRJSON.bool(dict["autoMatchHorizon"] ?? dict["auto_match_horizon"]) == true
    if fogType == .exp2 {
      let d = XRJSON.number(dict["density"]).flatMap { $0.isFinite ? $0 : nil } ?? 0.01
      return XRFogOptions(
        type: .exp2, color: color, density: Float(max(0.0, min(10.0, d))),
        autoMatchHorizon: autoMatch)
    }
    let near = XRJSON.number(dict["near"]).flatMap { $0.isFinite ? max(0.0, min(1e6, $0)) : nil }
      ?? 10.0
    let far = XRJSON.number(dict["far"]).flatMap {
      $0.isFinite ? max(near + 0.01, min(1e6, $0)) : nil
    } ?? max(near + 1.0, 100.0)
    return XRFogOptions(
      type: .linear, color: color, near: Float(near), far: Float(far),
      autoMatchHorizon: autoMatch)
  }

  /// Parses `<three-live fog="...">` strings (`"linear #dbe8f2 65 240"`, `"exp2 #dbe8f2 0.008"`,
  /// `"none"`, JSON object) or dictionary `extras.xr.fog`.
  public static func parseFog(_ raw: Any?) -> XRFogOptions? {
    if let dict = raw as? [String: Any] { return parseFogDict(dict) }
    guard let s = (raw as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty
    else { return nil }
    let low = s.lowercased()
    if low == "none" || low == "off" || low == "false" { return nil }
    if s.hasPrefix("{") && s.hasSuffix("}") {
      guard let data = s.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { return nil }
      return parseFogDict(obj)
    }
    let parts = s.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard let first = parts.first?.lowercased(), first == "linear" || first == "exp2" else {
      return nil
    }
    var color = "#dbe8f2"
    var autoMatch = false
    var nums: [Double] = []
    for tok in parts.dropFirst() {
      let tl = tok.lowercased()
      if tl == "auto" || tl == "auto-horizon" {
        autoMatch = true
        continue
      }
      if tok.hasPrefix("#") || tl.hasPrefix("0x"), let h = normalizeFogHex(tok) {
        color = h
        continue
      }
      if let n = Double(tok), n.isFinite {
        nums.append(n)
      } else if let h = normalizeFogHex(tok) {
        color = h
      }
    }
    if first == "exp2" {
      let d = nums.first ?? 0.01
      return XRFogOptions(
        type: .exp2, color: color, density: Float(max(0.0, min(10.0, d))),
        autoMatchHorizon: autoMatch)
    }
    let near = max(0.0, min(1e6, nums.first ?? 10.0))
    let far = nums.count > 1 ? max(near + 0.01, min(1e6, nums[1])) : max(near + 1.0, 100.0)
    return XRFogOptions(
      type: .linear, color: color, near: Float(near), far: Float(far),
      autoMatchHorizon: autoMatch)
  }

  /// Parses scene-level `extras.xr.fog`.
  public static func parseFog(fromXR xr: [String: Any]?) -> XRFogOptions? {
    guard let xr = xr else { return nil }
    return parseFog(xr["fog"])
  }

  /// Parses scene-level `extras.xr.sky`.
  public static func parseSky(fromXR xr: [String: Any]?) -> XRSkyOptions? {
    guard let raw = xr?["sky"] else { return nil }
    if let s = raw as? String {
      return parseSkyMode(s).map { XRSkyOptions(mode: $0) }
    }
    guard let dict = raw as? [String: Any] else { return nil }
    let mode: XRSkyMode
    if let ms = dict["mode"] as? String {
      guard let parsed = parseSkyMode(ms) else { return nil }
      mode = parsed
    } else if dict["mode"] != nil {
      return nil
    } else {
      mode = .atmospheric
    }
    func clampOpt(_ keys: [String], _ lo: Double, _ hi: Double) -> Float? {
      for k in keys {
        if let v = XRJSON.number(dict[k]), v.isFinite {
          return Float(max(lo, min(hi, v)))
        }
      }
      return nil
    }
    return XRSkyOptions(
      mode: mode,
      clouds: clampOpt(["clouds", "skyClouds", "sky_clouds"], 0.0, 1.0),
      iblNeutrality: clampOpt(["iblNeutrality", "ibl_neutrality"], 0.0, 1.0),
      iblGroundLift: clampOpt(["iblGroundLift", "ibl_ground_lift"], 0.0, 0.5)
    )
  }

  /// Parses scene-level `extras.xr.solar`.
  public static func parseSolar(fromXR xr: [String: Any]?) -> XRSolarOptions? {
    guard let dict = xr?["solar"] as? [String: Any],
      let lat = XRJSON.number(dict["latitude"]), lat.isFinite
    else { return nil }
    let lon = XRJSON.number(dict["longitude"]).flatMap {
      $0.isFinite ? max(-180.0, min(180.0, $0)) : nil
    }
    let date: String? = {
      if let s = dict["date"] as? String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
      }
      if let n = XRJSON.number(dict["date"]), n.isFinite {
        return String(Int(max(1.0, min(366.0, n.rounded()))))
      }
      return nil
    }()
    let tz = XRJSON.number(dict["tzOffsetHours"] ?? dict["tz_offset_hours"] ?? dict["tzOffset"])
      .flatMap { $0.isFinite ? max(-14.0, min(14.0, $0)) : nil }
    let ny = XRJSON.number(dict["northYawDeg"] ?? dict["north_yaw_deg"] ?? dict["northYaw"])
      .flatMap { $0.isFinite ? parseSunAzimuth($0, fallback: 0.0) : nil }
    var baseSolar = XRSolarOptions(
      latitude: max(-90.0, min(90.0, lat)),
      longitude: lon,
      date: date,
      timeOfDay: nil,
      tzOffsetHours: tz,
      northYawDeg: ny
    )
    let todRaw = nonNull(dict, "timeOfDay", "time_of_day")
    if let s = todRaw as? String {
      baseSolar.timeOfDayEvent = isSolarEventName(s)
      baseSolar.timeOfDay = parseTimeOfDay(s, solar: baseSolar)
    } else if let n = XRJSON.number(todRaw), n.isFinite {
      baseSolar.timeOfDay = wrap24(n)
    }
    return baseSolar
  }

  /// Computes analytic distance fog blend factor in `[0, 1]`.
  public static func fogFactor(_ fog: XRFogOptions, distance: Float) -> Float {
    guard distance.isFinite, distance > 0 else { return 0 }
    if fog.type == .exp2 {
      let rawD = fog.density.flatMap { $0.isFinite ? Double($0) : nil } ?? 0.01
      let d = max(0.0, min(10.0, rawD))
      let x = d * Double(distance)
      return Float(clamp01(1.0 - exp(-(x * x))))
    }
    let near = max(0.0, min(1e6, fog.near.flatMap { $0.isFinite ? Double($0) : nil } ?? 10.0))
    let rawFar = fog.far.flatMap { $0.isFinite ? Double($0) : nil } ?? max(near + 1.0, 100.0)
    let far = max(near + 0.01, min(1e6, rawFar))
    return Float(clamp01((Double(distance) - near) / max(0.01, far - near)))
  }

  /// Builds a canonical structural topology signature for a RealityKit daylight lighting rig.
  /// When consecutive evaluations match, host sessions mutate light intensities, colors,
  /// attenuation radii, and transforms in-place with zero entity teardown/recreation.
  public static func daylightRigSignature(
    shadowsDisabled: Bool,
    sunIntensity: Float,
    hemisphereIntensity: Float,
    activeLocalShadowIndices: Set<Int>,
    punctuals: [DaylightPunctualSlot]
  ) -> DaylightRigSignature {
    DaylightRigSignature(
      shadowsDisabled: shadowsDisabled,
      sunActive: isDirectionalSunActive(sunIntensity: sunIntensity),
      hasHemi: hemisphereIntensity > 0,
      activeLocalShadows: activeLocalShadowIndices.sorted(),
      punctuals: punctuals
    )
  }
}

/// Structural descriptor for an active punctual light slot inside a daylight lighting rig.
public struct DaylightPunctualSlot: Equatable, Hashable, Sendable {
  public let index: Int
  public let type: String
  public let castsShadow: Bool

  public init(index: Int, type: String, castsShadow: Bool) {
    self.index = index
    self.type = type
    self.castsShadow = castsShadow
  }
}

/// Canonical structural signature enabling in-place RealityKit daylight rig reuse across scrubs.
public struct DaylightRigSignature: Equatable, Hashable, Sendable {
  public let shadowsDisabled: Bool
  public let sunActive: Bool
  public let hasHemi: Bool
  public let activeLocalShadows: [Int]
  public let punctuals: [DaylightPunctualSlot]

  public init(
    shadowsDisabled: Bool,
    sunActive: Bool,
    hasHemi: Bool,
    activeLocalShadows: [Int],
    punctuals: [DaylightPunctualSlot]
  ) {
    self.shadowsDisabled = shadowsDisabled
    self.sunActive = sunActive
    self.hasHemi = hasHemi
    self.activeLocalShadows = activeLocalShadows
    self.punctuals = punctuals
  }
}
