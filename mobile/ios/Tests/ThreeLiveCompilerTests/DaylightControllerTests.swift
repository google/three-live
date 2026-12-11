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
}
