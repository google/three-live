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
    XCTAssertLessThan(night.sunIntensity, 0.2)
    XCTAssertGreaterThan(night.sunColor.z, night.sunColor.x)
    XCTAssertGreaterThan(night.lightDirection.y, 0.3)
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
}
