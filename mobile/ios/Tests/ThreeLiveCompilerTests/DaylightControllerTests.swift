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
import XCTest
@testable import ThreeLiveRuntime

final class DaylightControllerTests: XCTestCase {
  func testParseTimeOfDayAndPresets() {
    XCTAssertNil(DaylightController.parseTimeOfDay("off"))
    XCTAssertNil(DaylightController.parseTimeOfDay(""))
    XCTAssertNil(DaylightController.parseTimeOfDay(nil))
    XCTAssertEqual(DaylightController.parseTimeOfDay("dawn") ?? -1, 6.0, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("noon") ?? -1, 12.0, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("golden-hour") ?? -1, 17.5, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("dusk") ?? -1, 18.25, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("night") ?? -1, 22.5, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("19.25") ?? -1, 19.25, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("25") ?? -1, 1.0, accuracy: 1e-6)
    XCTAssertEqual(DaylightController.parseTimeOfDay("-1") ?? -1, 23.0, accuracy: 1e-6)
  }

  func testSolarStateAcrossDayAndNight() {
    let noon = DaylightController.evaluateDaylightState(hour: 12.0, sunAzimuthDeg: 145.0)
    XCTAssertEqual(noon.elevationDeg, 75.0, accuracy: 1e-2)
    XCTAssertFalse(noon.isNight)
    XCTAssertGreaterThan(noon.sunIntensity, 2.5)
    XCTAssertEqual(noon.ambientIntensity, 1.0, accuracy: 1e-2)

    let golden = DaylightController.evaluateDaylightState(hour: 17.5, sunAzimuthDeg: 145.0)
    XCTAssertGreaterThan(golden.sunColor.x, golden.sunColor.z + 0.25)

    let night = DaylightController.evaluateDaylightState(hour: 22.5, sunAzimuthDeg: 145.0)
    XCTAssertTrue(night.isNight)
    XCTAssertEqual(night.sunIntensity, 0.0, accuracy: 1e-6)
    XCTAssertGreaterThan(night.sunColor.z, night.sunColor.x)
    XCTAssertEqual(night.lightDirection.y, 0.0, accuracy: 1e-6)
    let nightLen =
      (night.lightDirection.x * night.lightDirection.x
        + night.lightDirection.y * night.lightDirection.y
        + night.lightDirection.z * night.lightDirection.z).squareRoot()
    XCTAssertEqual(nightLen, 1.0, accuracy: 1e-5)
    let nightHDot = night.lightDirection.x * night.sunDirection.x
      + night.lightDirection.z * night.sunDirection.z
    XCTAssertGreaterThan(nightHDot, 0.0)
  }

  func testNoSyntheticMoonlightOrDirectionalShadowsBelowHorizon() {
    func vecLen(_ v: SIMD3<Float>) -> Float {
      (v.x * v.x + v.y * v.y + v.z * v.z).squareRoot()
    }
    let sfSolar = XRSolarOptions(latitude: 37.7749, date: "2026-06-21")
    for ev in ["blue-hour", "dusk", "night"] {
      let h = DaylightController.resolveSolarEventTime(ev, solar: sfSolar)!
      let st = DaylightController.evaluateDaylightState(
        hour: h, sunAzimuthDeg: 145.0, preset: nil, solar: sfSolar)
      XCTAssertEqual(st.sunIntensity, 0.0, accuracy: 1e-6, "\(ev) sunIntensity must be 0")
      XCTAssertEqual(st.lightDirection.y, 0.0, accuracy: 1e-6, "\(ev) lightDirection.y must be 0")
      XCTAssertEqual(vecLen(st.lightDirection), 1.0, accuracy: 1e-5, "\(ev) unit length")
      let hDot = st.lightDirection.x * st.sunDirection.x + st.lightDirection.z * st.sunDirection.z
      XCTAssertGreaterThan(hDot, 0.0, "\(ev) preserves true solar azimuth")
      XCTAssertFalse(DaylightController.isDirectionalSunActive(sunIntensity: st.sunIntensity))
      XCTAssertFalse(
        DaylightController.shouldCastDirectionalShadow(
          sunIntensity: st.sunIntensity, shadowsDisabled: false))
    }

    // Near-nadir (-90°): equinox equator midnight produces safe unit horizon vector.
    let eqSolar = XRSolarOptions(latitude: 0.0, date: "2026-03-20")
    let nadir = DaylightController.evaluateDaylightState(
      hour: 0.0, sunAzimuthDeg: 145.0, preset: nil, solar: eqSolar)
    XCTAssertLessThan(nadir.elevationDeg, -85.0)
    XCTAssertTrue(nadir.lightDirection.x.isFinite && nadir.lightDirection.y.isFinite && nadir.lightDirection.z.isFinite)
    XCTAssertEqual(nadir.lightDirection.y, 0.0, accuracy: 1e-6)
    XCTAssertEqual(vecLen(nadir.lightDirection), 1.0, accuracy: 1e-5)

    // Midday & sunset (above -1.5°): directional sun and shadows active unless shadowsDisabled.
    for ev in ["midday", "sunset"] {
      let h = DaylightController.resolveSolarEventTime(ev, solar: sfSolar)!
      let st = DaylightController.evaluateDaylightState(
        hour: h, sunAzimuthDeg: 145.0, preset: nil, solar: sfSolar)
      XCTAssertGreaterThan(st.sunIntensity, 0.0)
      XCTAssertTrue(DaylightController.isDirectionalSunActive(sunIntensity: st.sunIntensity))
      XCTAssertTrue(
        DaylightController.shouldCastDirectionalShadow(
          sunIntensity: st.sunIntensity, shadowsDisabled: false))
      XCTAssertFalse(
        DaylightController.shouldCastDirectionalShadow(
          sunIntensity: st.sunIntensity, shadowsDisabled: true))
    }

    // Explicit MoodPreset(sunIntensity: 0.2) at night activates sun + shadow with cool tint & true azimuth.
    let nightPreset = MoodPreset(sunIntensity: 0.2)
    let ov = DaylightController.evaluateDaylightState(
      hour: 22.5, sunAzimuthDeg: 145.0, preset: nightPreset, solar: sfSolar)
    XCTAssertEqual(ov.sunIntensity, 0.2, accuracy: 1e-6)
    XCTAssertGreaterThan(ov.sunColor.z, ov.sunColor.x)
    XCTAssertEqual(ov.lightDirection.y, 0.0, accuracy: 1e-6)
    XCTAssertGreaterThan(
      ov.lightDirection.x * ov.sunDirection.x + ov.lightDirection.z * ov.sunDirection.z, 0.0)
    XCTAssertTrue(DaylightController.isDirectionalSunActive(sunIntensity: ov.sunIntensity))
    XCTAssertTrue(
      DaylightController.shouldCastDirectionalShadow(
        sunIntensity: ov.sunIntensity, shadowsDisabled: false))
    XCTAssertFalse(
      DaylightController.shouldCastDirectionalShadow(
        sunIntensity: ov.sunIntensity, shadowsDisabled: true))
    XCTAssertFalse(DaylightController.isDirectionalSunActive(sunIntensity: Float.nan))
    XCTAssertFalse(DaylightController.isDirectionalSunActive(sunIntensity: DaylightController.sunActiveEps))
  }

  func testLampFactorRespectsAutoAndAllPunctual() {
    let interior = XRLiveLighting(
      role: "interior-lamp", duskThreshold: 10.0, fadeWidth: 12.0, emissivePeak: 3.0,
      targetMesh: "PendantBulb")
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 75.0, mode: .auto, trait: interior),
      0.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 10.0, mode: .auto, trait: interior),
      0.5, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: -10.0, mode: .auto, trait: interior),
      1.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 75.0, mode: .auto, trait: nil),
      1.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 75.0, mode: .allPunctual, trait: nil),
      0.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: -10.0, mode: .allPunctual, trait: nil),
      1.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 75.0, mode: .on, trait: interior),
      1.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: -10.0, mode: .off, trait: interior),
      0.0, accuracy: 1e-4)
  }

  func testParseLightingTraitAndEmissives() {
    let normalized = XRLiveTraitParser.normalize([
      "lighting": [
        "role": "interior-lamp",
        "duskThreshold": 8,
        "fadeWidth": 10,
        "emissivePeak": 3.5,
        "targetMesh": "PendantBulb",
      ]
    ])
    XCTAssertNotNil(normalized?.lighting)
    XCTAssertEqual(normalized?.lighting?.role, "interior-lamp")
    XCTAssertEqual(normalized?.lighting?.duskThreshold ?? -1, 8.0, accuracy: 1e-6)
    XCTAssertEqual(normalized?.lighting?.targetMesh, "PendantBulb")

    let ctrl = DaylightController()
    ctrl.setTimeOfDay("night")
    let emissives = ctrl.computeTargetMeshEmissives(
      fixtures: [("KitchenPendant", normalized!.lighting!)])
    XCTAssertEqual(emissives["PendantBulb"] ?? 0, 3.5, accuracy: 1e-4)
  }

  func testEvaluateSkyDomeColorGradientAndSunDisc() {
    let noon = DaylightController.evaluateDaylightState(hour: 12.0, sunAzimuthDeg: 145.0)
    let zenith = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(0, 1, 0), state: noon)
    let horizon = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(1, 0, 0), state: noon)
    let ground = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(0, -1, 0), state: noon)
    let sunDisc = DaylightController.evaluateSkyDomeColor(
      direction: noon.lightDirection, state: noon)
    XCTAssertGreaterThan(zenith.z, zenith.x)
    XCTAssertGreaterThan(horizon.x, zenith.x)
    XCTAssertGreaterThan(sunDisc.x, 3.0)
    XCTAssertEqual(ground.x, noon.groundColor.x, accuracy: 1e-4)

    let golden = DaylightController.evaluateDaylightState(hour: 17.5, sunAzimuthDeg: 145.0)
    let goldenHorizon = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(1, 0, 0), state: golden)
    XCTAssertGreaterThan(goldenHorizon.x, goldenHorizon.z)
  }

  func testGlassIblAndPerMaterialEnvMapIntensityParity() {
    XCTAssertTrue(
      DaylightController.isReflectiveClearcoatGlass(transparent: true, clearcoat: 1.0, roughness: 0.03)
    )
    XCTAssertFalse(
      DaylightController.isReflectiveClearcoatGlass(transparent: true, clearcoat: 1.0, roughness: 0.45)
    )
    XCTAssertFalse(
      DaylightController.isReflectiveClearcoatGlass(transparent: false, clearcoat: 1.0, roughness: 0.03)
    )

    // Explicit envMapIntensity works even when scene.environmentIntensity disables auto-balance.
    let explicitDay = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0.0, roughness: 0.03, clearcoat: 1.0,
      explicitEnvMapIntensity: 1.45, dielecEnv: nil, daylightAmbientIntensity: nil)
    XCTAssertEqual(explicitDay ?? -1, 1.45, accuracy: 1e-4)

    // Night daylight scales explicit glass reflection down sharply.
    let night = DaylightController.evaluateDaylightState(hour: 22.5, sunAzimuthDeg: 145.0)
    let explicitNight = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0.0, roughness: 0.03, clearcoat: 1.0,
      explicitEnvMapIntensity: 1.45, dielecEnv: nil, daylightAmbientIntensity: night.ambientIntensity)
    XCTAssertLessThan(explicitNight ?? 1.0, 0.25)

    // Default auto-balance boosts glossy clearcoat glass, excludes frosted glass.
    let autoGlass = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0.0, roughness: 0.03, clearcoat: 1.0,
      dielecEnv: 0.32)
    XCTAssertGreaterThanOrEqual(autoGlass ?? 0, 1.34)
    let autoFrosted = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0.0, roughness: 0.45, clearcoat: 0.8,
      dielecEnv: 0.32)
    XCTAssertNil(autoFrosted)

    // Glass reflection factor mapping stays crisp in day and dims at night.
    let dayFactors = DaylightController.evaluateGlassReflectionFactors(
      clearcoat: 1.0, targetEnvIntensity: 1.45, sceneEnvIntensity: 0.20, daylightAmbientIntensity: nil)
    let nightFactors = DaylightController.evaluateGlassReflectionFactors(
      clearcoat: 1.0, targetEnvIntensity: explicitNight ?? 0.17,
      sceneEnvIntensity: night.ambientIntensity, daylightAmbientIntensity: night.ambientIntensity)
    XCTAssertEqual(dayFactors.clearcoat, 1.0, accuracy: 1e-4)
    XCTAssertEqual(dayFactors.specular, 1.0, accuracy: 1e-4)
    XCTAssertLessThan(nightFactors.clearcoat, 0.25)
    XCTAssertLessThan(nightFactors.specular, 0.15)

    // Runtime session parses asset.extras.environmentIntensity, clearcoat, alphaMode, and extras.envMapIntensity.
    let gltf: [String: Any] = [
      "asset": ["version": "2.0", "extras": ["environmentIntensity": 0.20]],
      "materials": [
        [
          "name": "Cardinal_365_Glass",
          "alphaMode": "BLEND",
          "pbrMetallicRoughness": ["metallicFactor": 0.0, "roughnessFactor": 0.03],
          "extensions": [
            "KHR_materials_clearcoat": ["clearcoatFactor": 1.0, "clearcoatRoughnessFactor": 0.02]
          ],
          "extras": ["envMapIntensity": 1.45],
        ],
        [
          "name": "MatteDrywall",
          "pbrMetallicRoughness": ["metallicFactor": 0.0, "roughnessFactor": 0.94],
        ],
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertEqual(session.sceneEnvironmentIntensity ?? -1, 0.20, accuracy: 1e-4)
    let glassMat = session.material(at: 0)
    XCTAssertEqual(glassMat?.alphaBlend, true)
    XCTAssertEqual(glassMat?.clearcoatFactor ?? -1, 1.0, accuracy: 1e-4)
    XCTAssertEqual(glassMat?.clearcoatRoughnessFactor ?? -1, 0.02, accuracy: 1e-4)
    XCTAssertEqual(glassMat?.envMapIntensity ?? -1, 1.45, accuracy: 1e-4)
    XCTAssertNil(session.material(at: 1)?.envMapIntensity)
  }

  func testPhase3DeclarativeLightAndEmissiveRoles() {
    let interior = XRLiveTraitParser.normalize(
      ["lightRole": "interior", "duskThreshold": 12] as [String: Any])
    XCTAssertEqual(interior?.lighting?.role, "interior-lamp")
    XCTAssertEqual(interior?.lighting?.duskThreshold ?? -1, 12.0, accuracy: 1e-6)

    let exterior = XRLiveTraitParser.normalize([
      "emissiveRole": "exterior-night",
      "emissivePeak": 2.8,
    ] as [String: Any])
    XCTAssertEqual(exterior?.lighting?.role, "exterior-lamp")
    XCTAssertEqual(exterior?.lighting?.emissivePeak ?? -1, 2.8, accuracy: 1e-6)

    let task = XRLiveTraitParser.normalize(["lightRole": "task"] as [String: Any])
    XCTAssertEqual(task?.lighting?.role, "task")
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 75.0, mode: .auto, trait: task?.lighting),
      0.0, accuracy: 1e-4)
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: -10.0, mode: .auto, trait: task?.lighting),
      1.0, accuracy: 1e-4)
  }

  func testDeclarativeMoodPresetsParity() {
    let gltf: [String: Any] = [
      "asset": [
        "version": "2.0",
        "extras": [
          "xr": [
            "moods": [
              "dusk": [
                "timeOfDay": 18.4,
                "skyHorizonColor": "#c46438",
                "bounceOff": true,
                "lightDecay": 1.5,
                "lampIntensityScale": 1.8,
                "emissiveScale": 1.5,
                "glassEnvAttenuation": 0.25,
                "exposure": 1.15,
              ] as [String: Any],
            ] as [String: Any],
          ] as [String: Any],
        ] as [String: Any],
      ] as [String: Any],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertNotNil(session.sceneMoods["dusk"])

    let ctrl = DaylightController()
    ctrl.setSceneMoods(session.sceneMoods)
    ctrl.setMood("dusk")
    let state = ctrl.evaluate()!
    XCTAssertEqual(state.hour, 18.4, accuracy: 1e-6)
    XCTAssertTrue(state.bounceOff)
    XCTAssertEqual(state.hemisphereIntensity, 0.0, accuracy: 1e-6)
    XCTAssertEqual(state.groundColor, SIMD3<Float>(0, 0, 0))
    XCTAssertEqual(state.lightDecay ?? -1, 1.5, accuracy: 1e-5)
    XCTAssertEqual(state.lampIntensityScale, 1.8, accuracy: 1e-5)
    XCTAssertEqual(state.emissiveScale, 1.5, accuracy: 1e-5)
    XCTAssertEqual(state.glassEnvAttenuation, 0.25, accuracy: 1e-5)
    XCTAssertEqual(state.exposure ?? -1, 1.15, accuracy: 1e-5)
    XCTAssertGreaterThan(state.skyHorizonColor.x, 0.5)

    let fullGlass = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0, roughness: 0.03, clearcoat: 1.0,
      explicitEnvMapIntensity: 1.45, daylightAmbientIntensity: 0.6, glassEnvAttenuation: 1.0)!
    let attenGlass = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true, metallic: 0, roughness: 0.03, clearcoat: 1.0,
      explicitEnvMapIntensity: 1.45, daylightAmbientIntensity: 0.6, glassEnvAttenuation: 0.25)!
    XCTAssertEqual(attenGlass, fullGlass * 0.25, accuracy: 1e-5)

    // Inline JSON mood override & built-in "day" alias & "off"
    ctrl.setMood("{\"timeOfDay\":\"day\",\"bounceOff\":true,\"glassEnvAttenuation\":0.4}")
    let jsonState = ctrl.evaluate()!
    XCTAssertEqual(jsonState.hour, 12.0, accuracy: 1e-6)
    XCTAssertTrue(jsonState.bounceOff)
    XCTAssertEqual(jsonState.glassEnvAttenuation, 0.4, accuracy: 1e-5)

    ctrl.setMood("off")
    XCTAssertNil(ctrl.evaluate())
  }

  func testP3SolarPositionNeutralIBLAndFogParity() {
    // Day-of-year (incl. leap year)
    XCTAssertEqual(DaylightController.dayOfYear(nil), 172)
    XCTAssertEqual(DaylightController.dayOfYear("2026-06-21"), 172)
    XCTAssertEqual(DaylightController.dayOfYear("2026-12-21"), 355)
    XCTAssertEqual(DaylightController.dayOfYear("2024-03-01"), 61)
    XCTAssertEqual(DaylightController.dayOfYear("2026-03-01"), 60)

    // Golden NOAA/Spencer solar ephemeris (matches TS/Rust/Kotlin within < 0.01°)
    let sf = XRSolarOptions(
      latitude: 37.7749, longitude: -122.4194, date: "2026-06-21",
      timeOfDay: 12.0, tzOffsetHours: -7.0, northYawDeg: 0.0)
    let p1 = DaylightController.computeSolarPosition(sf, timeOfDay: 12.0)
    XCTAssertEqual(p1.elevationDeg, 69.130188, accuracy: 1e-4)
    XCTAssertEqual(p1.azimuthDeg, 128.266373, accuracy: 1e-4)
    XCTAssertEqual(p1.declinationDeg, 23.452046, accuracy: 1e-4)
    XCTAssertEqual(p1.eqTimeMinutes, -1.328237, accuracy: 1e-4)

    let p2 = DaylightController.computeSolarPosition(sf, timeOfDay: 19.5)
    XCTAssertEqual(p2.elevationDeg, 10.602515, accuracy: 1e-4)
    XCTAssertEqual(p2.azimuthDeg, 291.544214, accuracy: 1e-4)
    XCTAssertEqual(p2.unitDir.x, -0.914255, accuracy: 1e-4)
    XCTAssertEqual(p2.unitDir.y, 0.183994, accuracy: 1e-4)
    XCTAssertEqual(p2.unitDir.z, -0.360950, accuracy: 1e-4)

    let p2b = DaylightController.computeSolarPosition(sf, timeOfDay: 20.0)
    XCTAssertEqual(p2b.elevationDeg, 5.174933, accuracy: 1e-4)
    XCTAssertEqual(p2b.azimuthDeg, 295.811867, accuracy: 1e-4)

    let syd = XRSolarOptions(
      latitude: -33.8688, longitude: 151.2093, date: "2026-12-21",
      timeOfDay: 12.0, tzOffsetHours: 10.0, northYawDeg: 0.0)
    let p3 = DaylightController.computeSolarPosition(syd, timeOfDay: 12.0)
    XCTAssertEqual(p3.elevationDeg, 79.439167, accuracy: 1e-4)
    XCTAssertEqual(p3.azimuthDeg, 351.195438, accuracy: 1e-4)
    XCTAssertLessThan(p3.unitDir.z, 0.0)

    var sfYaw = sf
    sfYaw.northYawDeg = 90.0
    let p4 = DaylightController.computeSolarPosition(sfYaw, timeOfDay: 19.5)
    XCTAssertEqual(p4.unitDir.x, 0.360950, accuracy: 1e-4)
    XCTAssertEqual(p4.unitDir.z, -0.914255, accuracy: 1e-4)

    // Neutral IBL desaturation (>= 70% |R-B| reduction at 0.8) & ground lift
    let nRgb = DaylightController.neutralizeSkyRGB(r: 0.32, g: 0.58, b: 0.92, neutrality: 0.8)
    let reduction = 1.0 - abs(nRgb.x - nRgb.z) / abs(0.32 - 0.92)
    XCTAssertEqual(reduction, 0.8, accuracy: 1e-6)
    let lifted = DaylightController.neutralizeSkyRGB(
      r: 0.1, g: 0.1, b: 0.12, neutrality: 0.5, groundLift: 0.4, isGround: true, groundFactor: 1.0)
    XCTAssertGreaterThan(lifted.x, 0.25)
    let gKeep = DaylightController.neutralizeSkyRGB(
      r: 0.33, g: 0.31, b: 0.29, neutrality: 0.85, groundLift: 0.0, isGround: true, groundFactor: 1.0)
    XCTAssertEqual(gKeep.x, 0.33, accuracy: 1e-6)
    XCTAssertEqual(gKeep.y, 0.31, accuracy: 1e-6)
    XCTAssertEqual(gKeep.z, 0.29, accuracy: 1e-6)
    let gLiftOut = DaylightController.neutralizeSkyRGB(
      r: 0.33, g: 0.31, b: 0.29, neutrality: 0.85, groundLift: 0.35, isGround: true, groundFactor: 1.0)
    XCTAssertGreaterThan(gLiftOut.y, 0.31)
    XCTAssertEqual(gLiftOut.x / gLiftOut.z, 0.33 / 0.29, accuracy: 1e-6)
    let gMid = DaylightController.neutralizeSkyRGB(
      r: 0.32, g: 0.58, b: 0.92, neutrality: 0.8, groundLift: 0.0, isGround: true, groundFactor: 0.5)
    XCTAssertEqual(1.0 - abs(gMid.x - gMid.z) / abs(0.32 - 0.92), 0.4, accuracy: 1e-6)
    let gBlack = DaylightController.neutralizeSkyRGB(
      r: 0.0, g: 0.0, b: 0.0, neutrality: 0.8, groundLift: 0.4, isGround: true, groundFactor: 1.0)
    XCTAssertEqual(gBlack.x, 0.22, accuracy: 1e-6)

    // Distance fog parsing & factor
    XCTAssertNil(DaylightController.parseFog("none"))
    XCTAssertNil(DaylightController.parseFog("off"))
    let lin = DaylightController.parseFog("linear #DBE8F2 65 240 auto")!
    XCTAssertEqual(lin.type, .linear)
    XCTAssertEqual(lin.color, "#dbe8f2")
    XCTAssertEqual(lin.near ?? 0, 65, accuracy: 1e-4)
    XCTAssertEqual(lin.far ?? 0, 240, accuracy: 1e-4)
    XCTAssertTrue(lin.autoMatchHorizon)
    XCTAssertEqual(DaylightController.fogFactor(lin, distance: 152.5), 0.5, accuracy: 1e-4)

    let exp2 = DaylightController.parseFog("exp2 #abc 0.008")!
    XCTAssertEqual(exp2.type, .exp2)
    XCTAssertEqual(exp2.color, "#aabbcc")
    XCTAssertEqual(exp2.density ?? 0, 0.008, accuracy: 1e-5)

    let jsonFog = DaylightController.parseFog(
      "{\"type\":\"linear\",\"color\":\"#dbe8f2\",\"near\":10,\"far\":50}")!
    XCTAssertEqual(jsonFog.near ?? 0, 10, accuracy: 1e-4)
    XCTAssertEqual(jsonFog.far ?? 0, 50, accuracy: 1e-4)

    // XRSceneEnvironmentState parsing from glTF root JSON
    let gltfRoot: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [[
        "extras": [
          "xr": [
            "fog": ["type": "linear", "color": "#dbe8f2", "near": 20.0, "far": 120.0],
            "sky": ["mode": "atmospheric", "clouds": 0.4, "iblNeutrality": 0.8, "iblGroundLift": 0.2],
            "solar": [
              "latitude": 37.7749, "longitude": -122.4194,
              "date": "2026-06-21", "timeOfDay": 19.5, "tzOffsetHours": -7.0, "northYawDeg": 15.0,
            ],
          ]
        ]
      ]],
    ]
    let env = XRSceneEnvironmentState.parseFromGLTF(gltfRoot)
    XCTAssertEqual(env.fog?.far ?? 0, 120, accuracy: 1e-4)
    XCTAssertEqual(env.sky?.mode, .atmospheric)
    XCTAssertEqual(env.sky?.clouds ?? 0, 0.4, accuracy: 1e-4)
    XCTAssertEqual(env.sky?.iblNeutrality ?? 0, 0.8, accuracy: 1e-4)
    XCTAssertEqual(env.solar?.latitude ?? 0, 37.7749, accuracy: 1e-4)
    XCTAssertEqual(env.solar?.northYawDeg ?? 0, 15.0, accuracy: 1e-4)

    let ctrl = DaylightController()
    XCTAssertFalse(ctrl.isActive)
    ctrl.setSkyOptions(env.sky)
    XCTAssertTrue(ctrl.isActive)
    ctrl.setSolarOptions(env.solar)
    ctrl.setFogOptions(env.fog)
    let eval = ctrl.evaluate()!
    XCTAssertEqual(eval.elevationDeg, 10.602515, accuracy: 1e-4)
    XCTAssertEqual(eval.sunAzimuthDeg, 291.544214, accuracy: 1e-4)
    ctrl.setSkyOptions(nil)
    XCTAssertTrue(ctrl.isActive)
    ctrl.setSolarOptions(nil)
    XCTAssertFalse(ctrl.isActive)

    // Strict ASCII digit dayOfYear, finite fogFactor at large near, and seamless atmospheric/twilight sky
    XCTAssertEqual(DaylightController.dayOfYear("+202-06-21"), 172)
    XCTAssertEqual(DaylightController.dayOfYear("2026-+6-21"), 172)
    let hugeFog = XRFogOptions(type: .linear, color: "#ffffff", near: 300_000, far: 300_000)
    let ff = DaylightController.fogFactor(hugeFog, distance: 300_000)
    XCTAssertTrue(ff.isFinite && ff >= 0 && ff <= 1)
    let twiSky = XRSkyOptions(mode: .twilight, clouds: 0.6)
    let belowH = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(1, -0.001, 0), state: eval, sky: twiSky)
    let aboveH = DaylightController.evaluateSkyDomeColor(
      direction: SIMD3<Float>(1, 0.001, 0), state: eval, sky: twiSky)
    XCTAssertEqual(belowH.x, aboveH.x, accuracy: 0.05)
    XCTAssertEqual(belowH.y, aboveH.y, accuracy: 0.05)
    XCTAssertEqual(belowH.z, aboveH.z, accuracy: 0.05)
    let customPos = XRSolarPosition(
      elevationDeg: 10, azimuthDeg: 180, declinationDeg: 0, eqTimeMinutes: 0,
      dayOfYear: 80, unitDir: SIMD3<Double>(0, 0.17, 0.98))
    XCTAssertEqual(customPos.dayOfYear, 80)
  }

  func testP7bRicherMoodsGoldenParityAndZeroDrift() {
    let gltf: [String: Any] = [
      "asset": [
        "version": "2.0",
        "extras": [
          "xr": [
            "moods": [
              "day": ["timeOfDay": 12.0] as [String: Any],
              "dusk": [
                "time_of_day": 18.4,
                "lamp_intensity_scale": 0.0,
                "light_decay": 1.6,
                "role_overrides": [
                  "  Pendant ": ["intensity_scale": 2.0, "color": "#ffd0a0", "decay": 1.4],
                  "Sconce": ["intensity": 1.75, "intensity_scale": 9.0, "decay": 1.2],
                  "interior-lamp": ["intensityScale": 0.5],
                ],
                "bloom": ["strength": 0.9, "threshold": 0.6],
                "sky": [
                  "mode": "twilight", "clouds": 0.6, "ibl_neutrality": 0.4, "ibl_ground_lift": 0.15,
                ],
                "fog": ["color": "#222038", "far": 1800.0],
              ] as [String: Any],
              "clean": [
                "timeOfDay": 14.0,
                "bloom": NSNull(),
                "fog": NSNull(),
              ] as [String: Any],
              "fog_none": [
                "timeOfDay": 14.0,
                "bloom": false,
                "fog": ["type": "none"],
              ] as [String: Any],
            ] as [String: Any]
          ]
        ],
      ],
      "scene": 0,
      "scenes": [[
        "nodes": [0],
        "extras": [
          "xr": [
            "bloom": ["strength": 0.4, "threshold": 0.85, "radius": 0.4],
            "sky": [
              "mode": "atmospheric", "clouds": 0.1, "iblNeutrality": 0.8, "iblGroundLift": 0.05,
            ],
            "fog": [
              "type": "linear", "color": "#dbe8f2", "near": 25.0, "far": 200.0,
              "autoMatchHorizon": true,
            ],
          ]
        ],
      ]],
      "extensions": [
        "KHR_lights_punctual": [
          "lights": [[
            "name": "PendantB",
            "type": "point",
            "color": [0.8, 0.85, 0.9],
            "intensity": 1.5,
            "extras": [
              "decay": 2.0,
              "xr": [
                "role": "pendant",
                "moods": [
                  "DAY": ["intensity": 0.0],
                  "Dusk": ["intensity": 2.4, "color": "#ffca8a", "decay": 1.3],
                ],
              ],
            ],
          ]]
        ]
      ],
      "nodes": [[
        "name": "PendantB",
        "extensions": ["KHR_lights_punctual": ["light": 0]],
      ]],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertEqual(session.punctualLights.count, 1)
    let pl = session.punctualLights[0]
    XCTAssertEqual(pl.role, "pendant")
    XCTAssertEqual(pl.decay ?? -1, 2.0, accuracy: 1e-5)
    XCTAssertEqual(pl.moodOverrides["day"]?.intensity ?? -1, 0.0, accuracy: 1e-5)
    XCTAssertEqual(pl.moodOverrides["dusk"]?.intensity ?? -1, 2.4, accuracy: 1e-5)

    let ctrl = DaylightController()
    ctrl.setSceneMoods(session.sceneMoods)
    ctrl.setSkyOptions(session.sceneSky)
    ctrl.setFogOptions(session.fog)

    let baseBloom = session.sceneBloom
    let baseLight = XRLightBaseline(intensity: pl.intensity, color: pl.color, decay: pl.decay)
    let warmRole = DaylightController.parseMoodColor("#ffd0a0")!
    let warmLight = DaylightController.parseMoodColor("#ffca8a")!

    // -> dusk: precedence check (per-light > roleOverrides > global)
    ctrl.setMood("dusk")
    let rRole = ctrl.resolveLight(baseline: baseLight, role: "PENDANT", perLightMoods: nil)
    XCTAssertEqual(rRole.intensity, 3.0, accuracy: 1e-4)
    XCTAssertEqual(rRole.color.x, warmRole.x, accuracy: 1e-4)
    XCTAssertEqual(rRole.decay ?? -1, 1.4, accuracy: 1e-4)

    let rAbs = ctrl.resolveLight(baseline: baseLight, role: "sconce", perLightMoods: nil)
    XCTAssertEqual(rAbs.intensity, 1.75, accuracy: 1e-4)
    XCTAssertEqual(rAbs.decay ?? -1, 1.2, accuracy: 1e-4)

    let rPer = ctrl.resolveLight(
      baseline: baseLight, role: pl.role, perLightMoods: pl.moodOverrides)
    XCTAssertEqual(rPer.intensity, 2.4, accuracy: 1e-4)
    XCTAssertEqual(rPer.color.x, warmLight.x, accuracy: 1e-4)
    XCTAssertEqual(rPer.decay ?? -1, 1.3, accuracy: 1e-4)

    let duskFog = ctrl.effectiveFogOptions()
    XCTAssertEqual(duskFog?.color, "#222038")
    XCTAssertEqual(duskFog?.near ?? -1, 25.0, accuracy: 1e-4)
    XCTAssertEqual(duskFog?.far ?? -1, 1800.0, accuracy: 1e-4)
    XCTAssertEqual(duskFog?.autoMatchHorizon, false)
    XCTAssertEqual(ctrl.effectiveSkyOptions()?.mode, .twilight)
    XCTAssertEqual(ctrl.effectiveSkyOptions()?.clouds ?? -1, 0.6, accuracy: 1e-4)
    let duskBloom = ctrl.effectiveBloomOptions(baseline: baseBloom)
    XCTAssertEqual(duskBloom?.strength ?? -1, 0.9, accuracy: 1e-4)
    XCTAssertEqual(duskBloom?.threshold ?? -1, 0.6, accuracy: 1e-4)
    XCTAssertEqual(duskBloom?.radius ?? -1, 0.4, accuracy: 1e-4)

    // -> clean / fogNone: explicit null suppression
    ctrl.setMood("clean")
    XCTAssertNil(ctrl.effectiveFogOptions())
    XCTAssertNil(ctrl.effectiveBloomOptions(baseline: baseBloom))
    ctrl.setMood("fog-none")
    XCTAssertNil(ctrl.effectiveFogOptions())
    XCTAssertNil(ctrl.effectiveBloomOptions(baseline: baseBloom))

    // -> day -> nil: exact zero-drift baseline restoration
    ctrl.setMood("day")
    let rDay = ctrl.resolveLight(
      baseline: baseLight, role: pl.role, perLightMoods: pl.moodOverrides)
    XCTAssertEqual(rDay.intensity, 0.0)
    XCTAssertEqual(rDay.color, baseLight.color)
    XCTAssertEqual(rDay.decay, baseLight.decay)
    XCTAssertEqual(ctrl.effectiveFogOptions()?.far ?? -1, 200.0, accuracy: 1e-4)
    XCTAssertEqual(ctrl.effectiveSkyOptions()?.mode, .atmospheric)
    XCTAssertEqual(ctrl.effectiveBloomOptions(baseline: baseBloom)?.strength ?? -1, 0.4, accuracy: 1e-4)

    ctrl.setMood(nil as String?)
    let rOff = ctrl.resolveLight(
      baseline: baseLight, role: pl.role, perLightMoods: pl.moodOverrides)
    XCTAssertEqual(rOff.intensity, baseLight.intensity)
    XCTAssertEqual(rOff.color, baseLight.color)
    XCTAssertEqual(rOff.decay, baseLight.decay)
    XCTAssertEqual(ctrl.effectiveFogOptions(), session.fog)
    XCTAssertEqual(ctrl.effectiveSkyOptions(), session.sceneSky)
    XCTAssertEqual(ctrl.effectiveBloomOptions(baseline: baseBloom)?.strength ?? -1, 0.4, accuracy: 1e-4)

    // Audit regressions: P1-2 catalog key vs custom display name, P2 disabled baseline bloom & fog type:null
    let namedCatalog = DaylightController.parseMoodCatalog([
      "dusk": ["name": "Warm Evening", "timeOfDay": 18.4, "lampIntensityScale": 0.0, "lightDecay": 1.1]
    ])
    ctrl.setSceneMoods(namedCatalog)
    ctrl.setMood("dusk")
    let rCat = ctrl.resolveLight(
      baseline: baseLight, role: nil,
      perLightMoods: DaylightController.parseLightMoodOverrides([
        "dusk": ["intensity": 2.2], "warm-evening": ["intensity": 4.4],
      ]))
    XCTAssertEqual(rCat.intensity, 2.2, accuracy: 1e-4)
    let rDisp = ctrl.resolveLight(
      baseline: baseLight, role: nil,
      perLightMoods: DaylightController.parseLightMoodOverrides(["warm-evening": ["intensity": 3.3]]))
    XCTAssertEqual(rDisp.intensity, 3.3, accuracy: 1e-4)
    let rSun = ctrl.resolveLight(baseline: baseLight, role: "sun", perLightMoods: nil)
    XCTAssertEqual(rSun.decay ?? -1, 2.0, accuracy: 1e-4)
    let disBloom = DaylightController.resolveMoodBloom(
      XRLiveBloom(enabled: false, strength: 2.5, threshold: 0.2, radius: 1.5),
      hasOverride: true, override: XRMoodBloomOverride(enabled: true))
    XCTAssertEqual(disBloom?.strength ?? -1, 0.35, accuracy: 1e-4)
    XCTAssertFalse(DaylightController.parseMoodFogOverride(["type": NSNull(), "far": 100.0]).hasOverride)
  }

  func testF3ContinuousSolarCurvesAndGoldenParity() throws {
    // 1. Kelvin Planckian curve golden parity (< 1e-4 vs Web/Rust/Android)
    let kelvinGoldens: [(Double, SIMD3<Double>)] = [
      (1850.0, SIMD3(1.0, 0.219944, 0.0)),
      (2800.0, SIMD3(1.0, 0.403749, 0.115251)),
      (3600.0, SIMD3(1.0, 0.547832, 0.288560)),
      (4800.0, SIMD3(1.0, 0.745043, 0.570002)),
      (5750.0, SIMD3(1.0, 0.887214, 0.789235)),
      (6200.0, SIMD3(1.0, 0.950853, 0.890193)),
      (6600.0, SIMD3(1.0, 0.985168, 0.989052)),
      (10000.0, SIMD3(0.588681, 0.701615, 1.0)),
    ]
    for (k, exp) in kelvinGoldens {
      let c = DaylightController.kelvinToLinearRgb(k)
      XCTAssertEqual(c.x, exp.x, accuracy: 1e-4, "K=\(k) R")
      XCTAssertEqual(c.y, exp.y, accuracy: 1e-4, "K=\(k) G")
      XCTAssertEqual(c.z, exp.z, accuracy: 1e-4, "K=\(k) B")
    }

    // 2. Solar elevation curve golden parity
    let elevGoldens: [(Double, Double, Double, Double, Double, Double, Double)] = [
      (-18.0, 1850.0, 0.0, 0.0, 0.10, 0.06, 1.0),
      (-6.0, 1850.0, 0.0, 0.670005, 0.24, 0.146748, 1.0),
      (-1.5, 1850.0, 0.0, 0.995676, 0.374062, 0.297202, 0.915725),
      (0.0, 1850.0, 0.18, 1.0, 0.45, 0.357422, 0.801749),
      (3.0, 2800.0, 0.78, 1.0, 0.58, 0.485995, 0.5),
      (6.0, 3600.0, 1.38, 0.965706, 0.70, 0.617666, 0.198251),
      (15.0, 4800.0, 2.25, 0.336077, 0.90, 0.938324, 0.0),
      (45.0, 5753.703704, 2.740741, 0.0, 0.992593, 1.0, 0.0),
      (90.0, 6200.0, 2.82, 0.0, 1.0, 1.0, 0.0),
    ]
    for (e, k, sun, glow, amb, skyF, lamp) in elevGoldens {
      let s = DaylightController.evaluateSolarElevationLighting(e)
      XCTAssertEqual(s.sunColorTempK, k, accuracy: 1e-3, "e=\(e) K")
      XCTAssertEqual(s.sunIntensity, sun, accuracy: 1e-4, "e=\(e) sun")
      XCTAssertEqual(s.sunsetGlow, glow, accuracy: 1e-4, "e=\(e) glow")
      XCTAssertEqual(s.ambientIntensity, amb, accuracy: 1e-4, "e=\(e) amb")
      XCTAssertEqual(s.skyAmbientFactor, skyF, accuracy: 1e-4, "e=\(e) skyF")
      XCTAssertEqual(s.autoLampFactor, lamp, accuracy: 1e-4, "e=\(e) lamp")
    }

    // 3. Continuity sweep across [-90, +90] in 0.25 deg steps + non-finite guard
    var prev = DaylightController.evaluateSolarElevationLighting(-90.0)
    var step = 1
    while step <= 720 {
      let e = -90.0 + Double(step) * 0.25
      let cur = DaylightController.evaluateSolarElevationLighting(e)
      XCTAssertTrue(cur.sunIntensity.isFinite && cur.sunsetGlow.isFinite)
      XCTAssertLessThan(abs(cur.sunIntensity - prev.sunIntensity), 0.08)
      XCTAssertLessThan(abs(cur.sunsetGlow - prev.sunsetGlow), 0.05)
      XCTAssertLessThan(abs(cur.autoLampFactor - prev.autoLampFactor), 0.03)
      XCTAssertLessThan(abs(cur.skyAmbientFactor - prev.skyAmbientFactor), 0.02)
      prev = cur
      step += 1
    }
    XCTAssertEqual(DaylightController.evaluateSolarElevationLighting(.nan).elevationDeg, 45.0, accuracy: 1e-6)

    // 4. Analytical solar event solver: seasonal drift, timezone, southern hemisphere, polar
    let sfJun = DaylightController.solveSolarEvents(latitudeDeg: 37.7749, date: "2026-06-21")
    let sfDec = DaylightController.solveSolarEvents(latitudeDeg: 37.7749, date: "2026-12-21")
    XCTAssertEqual(sfJun.polarState, .normal)
    XCTAssertEqual(sfJun.dayLengthHours, 14.782661, accuracy: 1e-4)
    XCTAssertEqual(sfJun.solarNoonHours, 12.022141, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sfJun.sunrise), 4.629849, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sfJun.goldenHour), 18.761419, accuracy: 1e-4)
    let junSunset = try XCTUnwrap(sfJun.sunset)
    let decSunset = try XCTUnwrap(sfDec.sunset)
    XCTAssertEqual(junSunset, 19.414717, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sfJun.blueHour), 19.782453, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sfJun.dusk), 19.937376, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sfJun.night), 21.335282, accuracy: 1e-4)
    XCTAssertEqual(decSunset, 16.738614, accuracy: 1e-4)
    XCTAssertGreaterThan(junSunset - decSunset, 2.5)

    let sfPdt = DaylightController.solveSolarEvents(
      latitudeDeg: 37.7749, date: "2026-06-21", northYawDeg: 0.0,
      longitudeDeg: -122.4194, tzOffsetHours: -7.0)
    XCTAssertEqual(try XCTUnwrap(sfPdt.sunset), 20.576202, accuracy: 1e-4)

    let sydDec = DaylightController.solveSolarEvents(
      latitudeDeg: -33.8688, date: "2026-12-21", northYawDeg: 0.0,
      longitudeDeg: 151.2093, tzOffsetHours: 10.0)
    XCTAssertEqual(sydDec.dayLengthHours, 14.406318, accuracy: 1e-4)
    XCTAssertEqual(try XCTUnwrap(sydDec.sunset), 19.088804, accuracy: 1e-4)

    let trJun = DaylightController.solveSolarEvents(latitudeDeg: 71.0, date: "2026-06-21")
    XCTAssertEqual(trJun.polarState, .polarDay)
    XCTAssertEqual(trJun.dayLengthHours, 24.0, accuracy: 1e-6)
    XCTAssertNil(trJun.sunrise)
    XCTAssertNil(trJun.sunset)

    let trDec = DaylightController.solveSolarEvents(latitudeDeg: 71.0, date: "2026-12-21")
    XCTAssertEqual(trDec.polarState, .polarNight)
    XCTAssertEqual(trDec.dayLengthHours, 0.0, accuracy: 1e-6)
    XCTAssertNil(trDec.sunrise)
    XCTAssertEqual(try XCTUnwrap(trDec.blueHour), 12.332748, accuracy: 1e-4)

    let osloOpts = XRSolarOptions(latitude: 60.0, date: "2026-06-21")
    let oslo = DaylightController.solveSolarEvents(latitudeDeg: 60.0, date: "2026-06-21")
    XCTAssertNil(oslo.night)
    XCTAssertEqual(
      try XCTUnwrap(DaylightController.resolveSolarEventTime("night", solar: osloOpts)),
      oslo.solarMidnightHours, accuracy: 1e-4)

    // 5. Symbolic event retention & dynamic re-resolution on setSolarOptions
    let ctrl = DaylightController()
    ctrl.setSolarOptions(XRSolarOptions(latitude: 37.7749, date: "2026-06-21"))
    ctrl.setTimeOfDayEvent("sunset")
    let junState = try XCTUnwrap(ctrl.evaluate())
    XCTAssertEqual(junState.hour, 19.414717, accuracy: 1e-4)
    ctrl.setSolarOptions(XRSolarOptions(latitude: 37.7749, date: "2026-12-21"))
    let decState = try XCTUnwrap(ctrl.evaluate())
    XCTAssertEqual(decState.hour, 16.738614, accuracy: 1e-4)

    // 6. Azimuth-aligned twilight sunsetGlow at -4.5 deg (blue hour)
    let sfSolar = XRSolarOptions(latitude: 37.7749, date: "2026-06-21")
    let blueHr = try XCTUnwrap(DaylightController.resolveSolarEventTime("blue-hour", solar: sfSolar))
    let blueState = DaylightController.evaluateDaylightState(hour: blueHr, solar: sfSolar)
    let sd = blueState.sunDirection
    let toward = DaylightController.evaluateSkyDomeColor(direction: SIMD3(sd.x, 0.05, sd.z), state: blueState)
    let away = DaylightController.evaluateSkyDomeColor(direction: SIMD3(-sd.x, 0.05, -sd.z), state: blueState)
    XCTAssertGreaterThan(toward.x, away.x + 0.05)

    // 7. Decoupled MOZ_lightmap roles + computeEffectiveLightmapIntensity
    XCTAssertEqual(
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity: 1.2, role: .skyAmbient, skyAmbientFactor: 0.5,
        autoLampFactor: 0.8, daylightLampsMode: .auto),
      0.6, accuracy: 1e-6)
    XCTAssertEqual(
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity: 1.2, role: .electric, skyAmbientFactor: 0.5,
        autoLampFactor: 0.8, daylightLampsMode: .auto),
      0.96, accuracy: 1e-6)
    XCTAssertEqual(
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity: 1.2, role: .electric, skyAmbientFactor: 0.5,
        autoLampFactor: 0.8, daylightLampsMode: .off),
      0.0, accuracy: 1e-6)
    XCTAssertEqual(
      DaylightController.computeEffectiveLightmapIntensity(
        baseIntensity: 1.2, role: .combined, skyAmbientFactor: 0.06,
        autoLampFactor: 1.0, daylightLampsMode: .auto, moodScale: 0.5),
      0.6, accuracy: 1e-6)

    let gltf: [String: Any] = [
      "images": [["uri": "data:image/png;base64,AA=="]],
      "textures": [["source": 0]],
      "materials": [
        [
          "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 1.5]],
          "extras": ["xr": ["lightMapRole": "sky-ambient"]],
        ],
        [
          "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 1.2]],
          "extras": ["xr": ["light_map_role": "electric"]],
        ],
      ],
    ]
    let mats = XRMaterialTextureSlots.parseFromGLTF(gltf)
    XCTAssertEqual(mats[0].lightMapRole, .skyAmbient)
    XCTAssertEqual(mats[1].lightMapRole, .electric)
    let nightState = DaylightController.evaluateDaylightState(hour: 22.5)
    let skyNight = try XCTUnwrap(mats[0].effectiveLightMap(forMood: nil, daylight: nightState, lampsMode: .auto))
    let elecNight = try XCTUnwrap(mats[1].effectiveLightMap(forMood: nil, daylight: nightState, lampsMode: .auto))
    XCTAssertEqual(skyNight.intensity, 1.5 * 0.06, accuracy: 1e-4)
    XCTAssertEqual(elecNight.intensity, 1.2, accuracy: 1e-4)

    // 7b. Solar lightMapMoods inference on numeric/nil mood with active DaylightState
    XCTAssertEqual(DaylightController.inferSolarLightMapMoods(elevationDeg: .nan, hour: 23.0), [])
    XCTAssertEqual(DaylightController.inferSolarLightMapMoods(elevationDeg: 8.01, hour: 18.0), [])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: 8.0, hour: 7.0),
      ["golden-hour-morning", "golden-hour", "sunrise"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: 8.0, hour: 17.0),
      ["golden-hour-evening", "golden-hour", "sunset"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: 1.0, hour: 25.0),
      ["sunrise", "dawn", "dusk"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: 1.0, hour: -1.0),
      ["sunset", "dusk"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: -4.0, hour: 6.0),
      ["dawn", "blue-hour-morning", "blue-hour", "dusk", "night"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: -4.0, hour: 18.0),
      ["dusk", "blue-hour-evening", "blue-hour", "twilight", "night"])
    XCTAssertEqual(
      DaylightController.inferSolarLightMapMoods(elevationDeg: -10.0, hour: 23.0),
      ["night", "midnight", "dusk", "blue-hour"])
    let moodGltf: [String: Any] = [
      "images": [["uri": "data:image/png;base64,AA=="]],
      "textures": [
        ["name": "dayLm", "source": 0],
        ["name": "duskLm", "source": 0],
        ["name": "nightLm", "source": 0],
      ],
      "materials": [
        [
          "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 3.88]],
          "extras": [
            "xr": [
              "lightMapRole": "combined",
              "lightMapMoods": [
                "dusk": ["index": 1, "texCoord": 1, "intensity": 3.76],
                "night": ["index": 2, "texCoord": 1, "intensity": 3.57],
              ],
            ]
          ],
        ],
        [
          "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 1.0]],
          "extras": [
            "xr": [
              "lightMapRole": "combined",
              "lightMapMoods": [
                "Dusk": ["index": 1, "texCoord": 1, "intensity": 2.5],
              ],
            ]
          ],
        ],
      ],
    ]
    let moodMats = XRMaterialTextureSlots.parseFromGLTF(moodGltf)
    let noonState = DaylightController.evaluateDaylightState(hour: 12.0)
    let nightHit = try XCTUnwrap(moodMats[0].effectiveLightMap(forMood: "23", daylight: nightState))
    XCTAssertEqual(nightHit.texture.name, "nightLm")
    XCTAssertEqual(nightHit.intensity, 3.57, accuracy: 1e-4)
    XCTAssertEqual(moodMats[0].effectiveLightMap(forMood: nil, daylight: nightState)?.texture.name, "nightLm")
    XCTAssertEqual(moodMats[1].effectiveLightMap(forMood: "23", daylight: nightState)?.texture.name, "duskLm")
    XCTAssertEqual(moodMats[0].effectiveLightMap(forMood: "12", daylight: noonState)?.texture.name, "dayLm")
    XCTAssertEqual(moodMats[0].effectiveLightMap(forMood: "off", daylight: nightState)?.texture.name, "dayLm")
    XCTAssertEqual(moodMats[0].effectiveLightMap(forMood: "unlisted", daylight: nightState)?.texture.name, "dayLm")
    XCTAssertEqual(moodMats[0].effectiveLightMap(forMood: "dusk", daylight: noonState)?.texture.name, "duskLm")

    // Explicit mood="off" / timeOfDay="off" survives pre-load, setSceneMoods, and scene reloads.
    let offCtrl = DaylightController()
    let embeddedNightSolar = XRSolarOptions(
      latitude: 37.846,
      longitude: -122.248,
      date: "2026-12-28",
      timeOfDay: 23.0,
      tzOffsetHours: -8.0
    )
    offCtrl.setMood("off")
    offCtrl.setSceneMoods(DaylightController.parseMoodCatalog(["dusk": ["timeOfDay": 18.25]]))
    offCtrl.setSolarOptions(embeddedNightSolar)
    XCTAssertEqual(offCtrl.effectiveLightMapMood(), "off")
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "dayLm")
    // Scene reload (new setSceneMoods + setSolarOptions) keeps mood="off".
    offCtrl.setSceneMoods([:])
    offCtrl.setSolarOptions(embeddedNightSolar)
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "dayLm")
    // Clearing mood with nil re-enables embedded solar inference.
    offCtrl.setMood(nil as String?)
    XCTAssertNil(offCtrl.effectiveLightMapMood())
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "nightLm")
    // setTimeOfDay("off") also suppresses inference; setTimeOfDay("23") then setTimeOfDay(nil) re-enables it.
    offCtrl.setTimeOfDay("off")
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "dayLm")
    offCtrl.setMood("off")
    offCtrl.setTimeOfDay("23")
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "nightLm")
    offCtrl.setTimeOfDay(nil as String?)
    XCTAssertNil(offCtrl.effectiveLightMapMood())
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "nightLm")
    // Named mood and subsequent numeric time-of-day override match Web parity.
    offCtrl.setMood("dusk")
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "duskLm")
    offCtrl.setTimeOfDay("12")
    XCTAssertEqual(
      moodMats[0].effectiveLightMap(
        forMood: offCtrl.effectiveLightMapMood(), daylight: offCtrl.evaluate())?.texture.name,
      "dayLm")
    XCTAssertEqual(offCtrl.effectiveLightMapMood(override: "dusk"), "dusk")

    // 8. P1-6a: Equinox grazing-tangent phantom crossings return nil & converged rise is < 0.05 deg
    XCTAssertNil(DaylightController.solveSolarEvents(latitudeDeg: 72.4, date: "2026-03-20").night)
    XCTAssertNil(DaylightController.solveSolarEvents(latitudeDeg: 62.4, date: "2026-04-15").night)
    XCTAssertNil(DaylightController.solveSolarEvents(latitudeDeg: 84.4, date: "2026-03-20").dusk)
    let poleEq = DaylightController.solveSolarEvents(latitudeDeg: 89.6, date: "2026-03-20")
    XCTAssertNil(poleEq.sunset)
    if let rise = poleEq.sunrise {
      let pos = DaylightController.computeSolarPosition(
        XRSolarOptions(latitude: 89.6, date: "2026-03-20"),
        timeOfDay: rise)
      XCTAssertEqual(pos.elevationDeg, -0.833, accuracy: 0.05)
    }

    // 9. solar-longitude & solar-tz parity (Oakland Jun 21: PDT -7 vs PST -8 + clamping)
    let oakPdt = XRSolarOptions(
      latitude: 37.8044, longitude: -122.2711, date: "2026-06-21", tzOffsetHours: -7.0)
    let oakPst = XRSolarOptions(
      latitude: 37.8044, longitude: -122.2711, date: "2026-06-21", tzOffsetHours: -8.0)
    let evPdt = DaylightController.solveSolarEvents(
      latitudeDeg: 37.8044, date: "2026-06-21", longitudeDeg: -122.2711, tzOffsetHours: -7.0)
    let evPst = DaylightController.solveSolarEvents(
      latitudeDeg: 37.8044, date: "2026-06-21", longitudeDeg: -122.2711, tzOffsetHours: -8.0)
    XCTAssertEqual(evPdt.solarNoonHours, 13.173723, accuracy: 1e-4)
    XCTAssertEqual(evPst.solarNoonHours, 12.173570, accuracy: 1e-4)
    XCTAssertEqual(evPdt.solarNoonHours - evPst.solarNoonHours, 1.0, accuracy: 1e-3)
    let solarCtrl = DaylightController()
    solarCtrl.setSolarOptions(oakPdt)
    solarCtrl.setTimeOfDay("sunset")
    let sunsetPdt = try XCTUnwrap(solarCtrl.timeOfDay)
    solarCtrl.setSolarOptions(oakPst)
    let sunsetPst = try XCTUnwrap(solarCtrl.timeOfDay)
    XCTAssertEqual(sunsetPdt, 20.567810, accuracy: 1e-4)
    XCTAssertEqual(sunsetPst, 19.567644, accuracy: 1e-4)
    let clampedLo = DaylightController.computeSolarPosition(
      XRSolarOptions(latitude: 37.8044, longitude: -250.0, date: "2026-06-21", tzOffsetHours: -20.0),
      timeOfDay: 12.0)
    let edgeLo = DaylightController.computeSolarPosition(
      XRSolarOptions(latitude: 37.8044, longitude: -180.0, date: "2026-06-21", tzOffsetHours: -14.0),
      timeOfDay: 12.0)
    XCTAssertEqual(clampedLo.elevationDeg, edgeLo.elevationDeg, accuracy: 1e-6)
    XCTAssertEqual(clampedLo.azimuthDeg, edgeLo.azimuthDeg, accuracy: 1e-6)

    // 10. F3b: authored directional fallback sun muting & sky-fill neutralization parity
    let muteCtrl = DaylightController()
    let perLightOv = DaylightController.parseLightMoodOverrides([
      "per-ov": ["intensity": 2.25]
    ])
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: nil))
    muteCtrl.setSceneMoods(
      DaylightController.parseMoodCatalog([
        "sun-ov": ["timeOfDay": 15.0, "roleOverrides": ["sun": ["intensity": 1.5]]],
        "per-ov": ["timeOfDay": 15.0],
      ]))
    muteCtrl.setTimeOfDay("12")
    XCTAssertTrue(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: nil))
    XCTAssertTrue(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: "sun", perLightMoods: nil))
    XCTAssertTrue(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: perLightOv))
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: "interior-lamp", perLightMoods: nil))
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: "rim-light", perLightMoods: nil))
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "point", role: "sun", perLightMoods: nil))
    muteCtrl.setMood("sun-ov")
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: "sun", perLightMoods: nil))
    XCTAssertTrue(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: nil))
    muteCtrl.setMood("per-ov")
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: perLightOv))
    let sunTrait = XRLiveTraitParser.parseLightingFromXR(["role": "sun"])
    XCTAssertEqual(
      DaylightController.evaluateLampFactor(elevationDeg: 45, mode: .auto, trait: sunTrait),
      1.0,
      accuracy: 1e-6)
    // P1-2: unknown mood must NOT leave stale activeMoodRaw that unmutes fallback directional or leaks into resolveLight.
    let unknownOv = DaylightController.parseLightMoodOverrides([
      "unknown-mood": ["intensity": 3.5]
    ])
    muteCtrl.setMood("unknown-mood")
    muteCtrl.setTimeOfDay("12")
    XCTAssertTrue(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: nil, perLightMoods: unknownOv))
    let unknownResolved = muteCtrl.resolveLight(
      baseline: XRLightBaseline(intensity: 1.0, color: SIMD3<Float>(1, 1, 1), decay: nil),
      role: nil,
      perLightMoods: unknownOv,
      isLamp: false)
    XCTAssertEqual(unknownResolved.intensity, 1.0, accuracy: 1e-5)
    // P2-3: whitespace-only role falls back to trait.role (not treated as untagged sun).
    let lampTrait = XRLiveTraitParser.parseLightingFromXR(["role": "interior-lamp"])
    XCTAssertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType: "directional", role: "  ", perLightMoods: nil, trait: lampTrait))
    muteCtrl.setSkyOptions(XRSkyOptions(mode: .atmospheric, iblNeutrality: 1.0))
    let noonSky = DaylightController.evaluateDaylightState(hour: 12.0).skyZenithColor
    let neutSky = DaylightController.neutralizeSkyRGB(
      r: Double(noonSky.x),
      g: Double(noonSky.y),
      b: Double(noonSky.z),
      neutrality: Double(muteCtrl.effectiveSkyOptions()?.iblNeutrality ?? 0))
    XCTAssertEqual(neutSky.x, neutSky.y, accuracy: 1e-6)
    XCTAssertEqual(neutSky.y, neutSky.z, accuracy: 1e-6)
  }

  func testMidnightTwilightSkyFadeAndFogDensityInheritance() {
    let twiSky = XRSkyOptions(mode: .twilight, clouds: 0.0)
    let atmSky = XRSkyOptions(mode: .atmospheric, clouds: 0.0)

    // Midnight (timeOfDay = 0 -> elev <= -12°): twilight fades cleanly to dark atmospheric night sky.
    let midnight = DaylightController.evaluateDaylightState(hour: 0.0, sunAzimuthDeg: 145.0)
    XCTAssertLessThanOrEqual(midnight.elevationDeg, -12.0)
    let dirH = SIMD3<Float>(midnight.sunDirection.x, 0.05, midnight.sunDirection.z)
    let dirM = SIMD3<Float>(midnight.sunDirection.x, 0.24, midnight.sunDirection.z)
    let midTwiH = DaylightController.evaluateSkyDomeColor(direction: dirH, state: midnight, sky: twiSky)
    let midAtmH = DaylightController.evaluateSkyDomeColor(direction: dirH, state: midnight, sky: atmSky)
    let midTwiM = DaylightController.evaluateSkyDomeColor(direction: dirM, state: midnight, sky: twiSky)
    let midAtmM = DaylightController.evaluateSkyDomeColor(direction: dirM, state: midnight, sky: atmSky)
    XCTAssertEqual(midTwiH.x, midAtmH.x, accuracy: 1e-5)
    XCTAssertEqual(midTwiH.y, midAtmH.y, accuracy: 1e-5)
    XCTAssertEqual(midTwiH.z, midAtmH.z, accuracy: 1e-5)
    XCTAssertEqual(midTwiM.x, midAtmM.x, accuracy: 1e-5)
    XCTAssertEqual(midTwiM.y, midAtmM.y, accuracy: 1e-5)
    XCTAssertEqual(midTwiM.z, midAtmM.z, accuracy: 1e-5)
    XCTAssertLessThan(midTwiH.x, 0.12)
    XCTAssertLessThan(midTwiM.x, 0.12)

    // Real dusk (18.25h -> civil twilight around -4.25°): warm sunset horizon belt remains vivid.
    let realDusk = DaylightController.evaluateDaylightState(hour: 18.25, sunAzimuthDeg: 145.0)
    XCTAssertGreaterThan(realDusk.elevationDeg, -6.0)
    XCTAssertLessThan(realDusk.elevationDeg, 0.0)
    let realDuskDir = SIMD3<Float>(realDusk.sunDirection.x, 0.05, realDusk.sunDirection.z)
    let realDuskH = DaylightController.evaluateSkyDomeColor(
      direction: realDuskDir, state: realDusk, sky: twiSky)
    XCTAssertGreaterThan(realDuskH.x, 0.5)
    XCTAssertGreaterThan(realDuskH.x - realDuskH.z, 0.25)

    // Synthetic -4° and -9° elevation sweep isolating twilightFade = smoothstep(-12, -6, elev).
    let dusk = DaylightState(
      hour: 18.25,
      sunAzimuthDeg: midnight.sunAzimuthDeg,
      elevationDeg: -4.0,
      lightDirection: midnight.lightDirection,
      isNight: false,
      sunColor: midnight.sunColor,
      sunIntensity: midnight.sunIntensity,
      skyZenithColor: midnight.skyZenithColor,
      skyHorizonColor: midnight.skyHorizonColor,
      groundColor: midnight.groundColor,
      ambientIntensity: midnight.ambientIntensity,
      hemisphereIntensity: midnight.hemisphereIntensity,
      bounceOff: midnight.bounceOff,
      lightDecay: midnight.lightDecay,
      lampIntensityScale: midnight.lampIntensityScale,
      emissiveScale: midnight.emissiveScale,
      glassEnvAttenuation: midnight.glassEnvAttenuation,
      exposure: midnight.exposure,
      solarElevationDeg: -4.0,
      solarAzimuthDeg: midnight.solarAzimuthDeg,
      sunDirection: midnight.sunDirection,
      sunColorTempK: midnight.sunColorTempK,
      sunsetGlow: midnight.sunsetGlow,
      fogHorizonColor: midnight.fogHorizonColor
    )
    let duskH = DaylightController.evaluateSkyDomeColor(direction: dirH, state: dusk, sky: twiSky)
    XCTAssertGreaterThan(duskH.x, 0.35)
    XCTAssertGreaterThan(duskH.x - duskH.z, 0.10)
    XCTAssertGreaterThan(duskH.x, midTwiH.x + 0.25)

    let naut = DaylightState(
      hour: 18.75,
      sunAzimuthDeg: midnight.sunAzimuthDeg,
      elevationDeg: -9.0,
      lightDirection: midnight.lightDirection,
      isNight: true,
      sunColor: midnight.sunColor,
      sunIntensity: midnight.sunIntensity,
      skyZenithColor: midnight.skyZenithColor,
      skyHorizonColor: midnight.skyHorizonColor,
      groundColor: midnight.groundColor,
      ambientIntensity: midnight.ambientIntensity,
      hemisphereIntensity: midnight.hemisphereIntensity,
      bounceOff: midnight.bounceOff,
      lightDecay: midnight.lightDecay,
      lampIntensityScale: midnight.lampIntensityScale,
      emissiveScale: midnight.emissiveScale,
      glassEnvAttenuation: midnight.glassEnvAttenuation,
      exposure: midnight.exposure,
      solarElevationDeg: -9.0,
      solarAzimuthDeg: midnight.solarAzimuthDeg,
      sunDirection: midnight.sunDirection,
      sunColorTempK: midnight.sunColorTempK,
      sunsetGlow: midnight.sunsetGlow,
      fogHorizonColor: midnight.fogHorizonColor
    )
    let nautH = DaylightController.evaluateSkyDomeColor(direction: dirH, state: naut, sky: twiSky)
    XCTAssertGreaterThan(nautH.x, midTwiH.x + 0.08)
    XCTAssertLessThan(nautH.x, duskH.x - 0.08)

    // Fog density inheritance when <three-live fog="exp2"> omits numeric params.
    let ctrl = DaylightController()
    let sceneFog = XRFogOptions(
      type: .exp2, color: "#1a2b3c", density: 0.0025, autoMatchHorizon: true)
    ctrl.setFogOptions(sceneFog)
    ctrl.setFog("exp2")
    let fMode = ctrl.effectiveFogOptions()
    XCTAssertEqual(fMode?.type, .exp2)
    XCTAssertEqual(fMode?.color, "#1a2b3c")
    XCTAssertEqual(fMode?.density ?? -1, 0.0025, accuracy: 1e-6)
    XCTAssertEqual(fMode?.autoMatchHorizon, true)

    ctrl.setFog("{\"type\":\"exp2\"}")
    XCTAssertEqual(ctrl.effectiveFogOptions()?.density ?? -1, 0.0025, accuracy: 1e-6)
    XCTAssertEqual(ctrl.effectiveFogOptions()?.color, "#1a2b3c")

    ctrl.setFog("exp2 0.008")
    XCTAssertEqual(ctrl.effectiveFogOptions()?.density ?? -1, 0.008, accuracy: 1e-6)
    XCTAssertEqual(ctrl.effectiveFogOptions()?.color, "#1a2b3c")

    ctrl.setFog("off")
    XCTAssertNil(ctrl.effectiveFogOptions())

    ctrl.setFog(nil)
    XCTAssertEqual(ctrl.effectiveFogOptions()?.density ?? -1, 0.0025, accuracy: 1e-6)

    ctrl.setFog("linear")
    let fLin = ctrl.effectiveFogOptions()
    XCTAssertEqual(fLin?.type, .linear)
    XCTAssertEqual(fLin?.near ?? -1, 10.0, accuracy: 1e-4)
    XCTAssertEqual(fLin?.far ?? -1, 100.0, accuracy: 1e-4)
    XCTAssertEqual(fLin?.color, "#1a2b3c")

    // P2-2: JSON numeric strings and negative clamping in explicit fog override.
    ctrl.setFog("{\"type\":\"exp2\",\"density\":\"0.005\"}")
    XCTAssertEqual(ctrl.effectiveFogOptions()?.density ?? -1, 0.005, accuracy: 1e-6)
    ctrl.setFog("{\"type\":\"exp2\",\"density\":-0.5}")
    XCTAssertEqual(ctrl.effectiveFogOptions()?.density ?? -1, 0.0, accuracy: 1e-6)

    // P2-1: Explicit setFog("exp2") and setFog("off") persist across subsequent setFogOptions(sceneFog).
    let preLoad = DaylightController()
    preLoad.setFog("exp2")
    preLoad.setFogOptions(sceneFog)
    XCTAssertEqual(preLoad.effectiveFogOptions()?.type, .exp2)
    XCTAssertEqual(preLoad.effectiveFogOptions()?.density ?? -1, 0.0025, accuracy: 1e-6)
    XCTAssertEqual(preLoad.effectiveFogOptions()?.color, "#1a2b3c")

    let preOff = DaylightController()
    preOff.setFog("off")
    preOff.setFogOptions(sceneFog)
    XCTAssertNil(preOff.effectiveFogOptions())
  }

  func testClearSkyMiddayOutdoorContrastRatioParity() {
    func luma(_ c: SIMD3<Float>) -> Float {
      0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z
    }
    let noon = DaylightController.evaluateDaylightState(hour: 12.0, sunAzimuthDeg: 145.0)
    // Mirrors XRLiveRealityKitSession.applyDaylight: sun = 900 * sunIntensity,
    // hemiFill = 240 * (hemisphereIntensity / 0.9) from +Y, paired with dimmed IBL (-1 EV).
    let sunLux = max(Float(0), noon.sunIntensity * 900.0) * luma(noon.sunColor) * max(Float(0), noon.lightDirection.y)
    let hemiLux = 240.0 * (noon.hemisphereIntensity / 0.9) * luma(noon.skyZenithColor)
    let iblApproxLux: Float = 250.0 * noon.ambientIntensity * 0.5
    let groundShaded = hemiLux + iblApproxLux
    let groundContrast = (groundShaded + sunLux) / groundShaded
    XCTAssertGreaterThanOrEqual(groundContrast, 3.0)

    let aft = DaylightController.evaluateDaylightState(hour: 16.0, sunAzimuthDeg: 145.0)
    let horizCos = (aft.lightDirection.x * aft.lightDirection.x + aft.lightDirection.z * aft.lightDirection.z).squareRoot()
    let aftSunWall = max(Float(0), aft.sunIntensity * 900.0) * luma(aft.sunColor) * horizCos
    let aftIblWall: Float = 250.0 * aft.ambientIntensity * 0.5
    let wallContrast = (aftIblWall + aftSunWall) / aftIblWall
    XCTAssertGreaterThanOrEqual(wallContrast, 3.0)

    let bounceOffPreset = DaylightController.parseMoodPreset("{\"timeOfDay\":\"dusk\",\"bounceOff\":true}")
    let bounceOffState = DaylightController.evaluateDaylightState(hour: 12.0, sunAzimuthDeg: 145.0, preset: bounceOffPreset)
    XCTAssertEqual(bounceOffState.hemisphereIntensity, 0.0, accuracy: 1e-6)

    // During daylight, opaque metals (brushed stainless & bare metal) inherit calibrated scene
    // ambient IBL across all platforms (never decoupled even if a non-nil dielecEnv is passed).
    XCTAssertNil(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 0.85,
        roughness: 0.27,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: 0.45,
        daylightAmbientIntensity: noon.ambientIntensity,
        glassEnvAttenuation: 1.0
      )
    )
    XCTAssertNil(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 1.0,
        roughness: 0.15,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: 0.45,
        daylightAmbientIntensity: noon.ambientIntensity,
        glassEnvAttenuation: 1.0
      )
    )
    XCTAssertNil(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 0.0,
        roughness: 0.9,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: 0.45,
        daylightAmbientIntensity: noon.ambientIntensity,
        glassEnvAttenuation: 1.0
      )
    )
    XCTAssertNil(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 1.0,
        roughness: 0.15,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: nil,
        daylightAmbientIntensity: noon.ambientIntensity,
        glassEnvAttenuation: 1.0
      )
    )

    // Studio mode (daylightAmbientIntensity == nil) still boosts opaque metals.
    for de: Float in [0.32, 0.56] {
      let expectedStainless: Float = de + (1.05 - de) * Float(pow(Double(0.85), 0.65))
      let studioStainless = DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 0.85,
        roughness: 0.27,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: de,
        daylightAmbientIntensity: nil,
        glassEnvAttenuation: 1.0
      )
      XCTAssertEqual(studioStainless ?? -1, expectedStainless, accuracy: 1e-5)

      let studioBare = DaylightController.evaluateMaterialEnvIntensity(
        transparent: false,
        metallic: 1.0,
        roughness: 0.15,
        clearcoat: 0.0,
        origEnvMapIntensity: 1.0,
        explicitEnvMapIntensity: nil,
        dielecEnv: de,
        daylightAmbientIntensity: nil,
        glassEnvAttenuation: 1.0
      )
      XCTAssertEqual(studioBare ?? -1, Float(1.05), accuracy: 1e-5)
    }

    // Clearcoat glass and explicit envMapIntensity still decouple during daylight and scale by dl * glassAtten.
    let glassDay = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true,
      metallic: 0.0,
      roughness: 0.03,
      clearcoat: 1.0,
      origEnvMapIntensity: 1.0,
      explicitEnvMapIntensity: nil,
      dielecEnv: 0.45,
      daylightAmbientIntensity: noon.ambientIntensity,
      glassEnvAttenuation: 0.5
    )
    let expectedGlassDay: Float = 1.35 * noon.ambientIntensity * 0.5
    XCTAssertEqual(glassDay ?? -1, expectedGlassDay, accuracy: 1e-5)

    let explicitMetalDay = DaylightController.evaluateMaterialEnvIntensity(
      transparent: false,
      metallic: 0.85,
      roughness: 0.27,
      clearcoat: 0.0,
      origEnvMapIntensity: 1.0,
      explicitEnvMapIntensity: 1.45,
      dielecEnv: 0.45,
      daylightAmbientIntensity: noon.ambientIntensity,
      glassEnvAttenuation: 0.5
    )
    let expectedExplicitMetalDay: Float = 1.45 * noon.ambientIntensity
    XCTAssertEqual(explicitMetalDay ?? -1, expectedExplicitMetalDay, accuracy: 1e-5)

    let explicitGlassDay = DaylightController.evaluateMaterialEnvIntensity(
      transparent: true,
      metallic: 0.0,
      roughness: 0.03,
      clearcoat: 1.0,
      origEnvMapIntensity: 1.0,
      explicitEnvMapIntensity: 1.45,
      dielecEnv: 0.45,
      daylightAmbientIntensity: noon.ambientIntensity,
      glassEnvAttenuation: 0.5
    )
    let expectedExplicitGlassDay: Float = 1.45 * noon.ambientIntensity * 0.5
    XCTAssertEqual(explicitGlassDay ?? -1, expectedExplicitGlassDay, accuracy: 1e-5)
  }

  func testDaylightRigSignatureStabilityAndInvalidation() {
    let morning = DaylightController.evaluateDaylightState(hour: 9.0, sunAzimuthDeg: 145.0)
    let afternoon = DaylightController.evaluateDaylightState(hour: 15.0, sunAzimuthDeg: 145.0)
    let dusk = DaylightController.evaluateDaylightState(hour: 18.25, sunAzimuthDeg: 145.0)
    let night = DaylightController.evaluateDaylightState(hour: 22.5, sunAzimuthDeg: 145.0)

    let lampA = DaylightPunctualSlot(index: 0, type: "spot", castsShadow: true)
    let lampB = DaylightPunctualSlot(index: 1, type: "point", castsShadow: false)

    // Daytime scrubs with identical topology produce equal signatures (enabling in-place update).
    let sigMorning = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: morning.sunIntensity,
      hemisphereIntensity: morning.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampA, lampB]
    )
    let sigAfternoon = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: afternoon.sunIntensity,
      hemisphereIntensity: afternoon.hemisphereIntensity,
      activeLocalShadowIndices: [3, 0], // Set ordering normalized via sorted()
      punctuals: [lampA, lampB]
    )
    XCTAssertEqual(sigMorning, sigAfternoon)
    XCTAssertTrue(sigMorning.sunActive)
    XCTAssertTrue(sigMorning.hasHemi)
    XCTAssertEqual(sigMorning.activeLocalShadows, [0, 3])

    // Crossing the horizon (sun active -> inactive) invalidates the rig signature.
    let sigDusk = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: dusk.sunIntensity,
      hemisphereIntensity: dusk.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampA, lampB]
    )
    XCTAssertFalse(sigDusk.sunActive)
    XCTAssertNotEqual(sigMorning, sigDusk)

    // Night scrubs with identical topology remain stable (in-place update at night too).
    let sigNight = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: night.sunIntensity,
      hemisphereIntensity: night.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampA, lampB]
    )
    XCTAssertEqual(sigDusk, sigNight)

    // Shadow mode toggle invalidates signature.
    let sigNoShadows = DaylightController.daylightRigSignature(
      shadowsDisabled: true,
      sunIntensity: morning.sunIntensity,
      hemisphereIntensity: morning.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampA, lampB]
    )
    XCTAssertNotEqual(sigMorning, sigNoShadows)

    // Active local shadow set change invalidates signature.
    let sigDiffShadowSet = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: morning.sunIntensity,
      hemisphereIntensity: morning.hemisphereIntensity,
      activeLocalShadowIndices: [0, 4],
      punctuals: [lampA, lampB]
    )
    XCTAssertNotEqual(sigMorning, sigDiffShadowSet)

    // Lamp toggling on/off or shadow assignment change invalidates signature.
    let sigOneLamp = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: morning.sunIntensity,
      hemisphereIntensity: morning.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampA]
    )
    XCTAssertNotEqual(sigMorning, sigOneLamp)

    let lampANoShadow = DaylightPunctualSlot(index: 0, type: "spot", castsShadow: false)
    let sigLampShadowChanged = DaylightController.daylightRigSignature(
      shadowsDisabled: false,
      sunIntensity: morning.sunIntensity,
      hemisphereIntensity: morning.hemisphereIntensity,
      activeLocalShadowIndices: [0, 3],
      punctuals: [lampANoShadow, lampB]
    )
    XCTAssertNotEqual(sigMorning, sigLampShadowChanged)
  }

  func testParseMoodCatalogPreservesExplicitTimeOfDayEventWithNumericTimeOfDay() {
    let oaklandSolar = XRSolarOptions(
      latitude: 37.846,
      longitude: -122.248,
      date: "2026-06-21",
      tzOffsetHours: -7.0,
      northYawDeg: 116.15
    )
    let cat = DaylightController.parseMoodCatalog([
      "sunset": ["timeOfDay": 18.0, "timeOfDayEvent": "sunset"],
      "dusk": ["time_of_day": 18.3333, "time_of_day_event": "dusk"],
      "eventOnly": ["timeOfDayEvent": "dusk"],
      "invalidEvent": ["timeOfDay": 18.0, "timeOfDayEvent": "not-a-solar-event"],
      "pinnedNumeric": ["name": "dusk", "timeOfDay": 18.3333],
    ])

    let sunset = cat["sunset"]!
    XCTAssertEqual(sunset.timeOfDay ?? -1, 18.0, accuracy: 1e-6)
    XCTAssertEqual(sunset.timeOfDayEvent, "sunset")

    let dusk = cat["dusk"]!
    XCTAssertEqual(dusk.timeOfDay ?? -1, 18.3333, accuracy: 1e-4)
    XCTAssertEqual(dusk.timeOfDayEvent, "dusk")

    let eventOnly = cat["eventonly"]!
    XCTAssertEqual(eventOnly.timeOfDayEvent, "dusk")
    XCTAssertNotNil(eventOnly.timeOfDay)

    let invalid = cat["invalidevent"]!
    XCTAssertEqual(invalid.timeOfDay ?? -1, 18.0, accuracy: 1e-6)
    XCTAssertNil(invalid.timeOfDayEvent)

    let pinned = cat["pinnednumeric"]!
    XCTAssertEqual(pinned.timeOfDay ?? -1, 18.3333, accuracy: 1e-4)
    XCTAssertNil(pinned.timeOfDayEvent)

    let sunsetState = DaylightController.evaluateDaylightState(
      hour: 12.0, sunAzimuthDeg: 145.0, preset: sunset, solar: oaklandSolar)
    XCTAssertEqual(sunsetState.hour, 20.57, accuracy: 0.08)
    XCTAssertEqual(sunsetState.elevationDeg, -0.833, accuracy: 0.5)

    let duskState = DaylightController.evaluateDaylightState(
      hour: 12.0, sunAzimuthDeg: 145.0, preset: dusk, solar: oaklandSolar)
    XCTAssertEqual(duskState.hour, 21.09, accuracy: 0.08)
    XCTAssertEqual(duskState.elevationDeg, -6.0, accuracy: 0.5)

    let sunsetNoSolar = DaylightController.evaluateDaylightState(
      hour: 12.0, sunAzimuthDeg: 145.0, preset: sunset, solar: nil)
    XCTAssertEqual(sunsetNoSolar.hour, 18.0, accuracy: 1e-4)

    let pinnedState = DaylightController.evaluateDaylightState(
      hour: 12.0, sunAzimuthDeg: 145.0, preset: pinned, solar: oaklandSolar)
    XCTAssertEqual(pinnedState.hour, 18.3333, accuracy: 1e-4)
  }
}
