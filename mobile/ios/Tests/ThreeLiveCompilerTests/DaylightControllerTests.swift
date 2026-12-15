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
}
