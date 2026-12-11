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
import simd
@testable import ThreeLiveRuntime

final class AdaptiveExposureControllerTests: XCTestCase {
  func testTrimmedLuminanceIgnoresOutliersAndTransparentPixels() {
    var pixels = [UInt8](repeating: 0, count: 100 * 4)
    for i in 0..<100 {
      let v: UInt8 = i < 3 ? 255 : (i < 6 ? 0 : 118)
      pixels[i * 4] = v
      pixels[i * 4 + 1] = v
      pixels[i * 4 + 2] = v
      pixels[i * 4 + 3] = 255
    }
    let lum = AdaptiveExposureController.computeTrimmedMeanLogLuminance(rgba: pixels) ?? -1
    XCTAssertGreaterThan(lum, 0.16)
    XCTAssertLessThan(lum, 0.21)
    XCTAssertNil(
      AdaptiveExposureController.computeTrimmedMeanLogLuminance(
        rgba: [UInt8](repeating: 0, count: 16 * 4)))
  }

  func testAsymmetricAdaptationAndIdleSettle() {
    let dark = AdaptiveExposureController()
    dark.setExposureAttribute("auto")
    dark.updateFromLuminance(0.05)
    let darkExp = dark.step(dtSec: 0.1)

    let bright = AdaptiveExposureController()
    bright.setExposureAttribute("auto")
    bright.updateFromLuminance(1.0)
    let brightExp = bright.step(dtSec: 0.1)

    let darkFrac = (darkExp - 1.0) / (dark.targetExposure - 1.0)
    let brightFrac = (1.0 - brightExp) / (1.0 - bright.targetExposure)
    XCTAssertGreaterThan(brightFrac, darkFrac * 1.5)

    for _ in 0..<60 { bright.step(dtSec: 0.1) }
    XCTAssertTrue(bright.isSettled)
    XCTAssertEqual(bright.currentExposure, bright.targetExposure, accuracy: 1e-4)

    bright.setExposureAttribute("1.25")
    XCTAssertFalse(bright.enabled)
    XCTAssertEqual(bright.currentExposure, 1.25, accuracy: 1e-6)
  }

  func testAnalyticExposureLiftsIndoorsAndAtDusk() {
    let noonOut = AdaptiveExposureController.computeAnalyticTargetExposure(
      ambientIntensity: 1.0, skyVisibility: 1.0)
    let indoor = AdaptiveExposureController.computeAnalyticTargetExposure(
      ambientIntensity: 1.0, skyVisibility: 0.2)
    let dusk = AdaptiveExposureController.computeAnalyticTargetExposure(
      ambientIntensity: 0.25, skyVisibility: 1.0)
    XCTAssertGreaterThan(indoor, noonOut)
    XCTAssertGreaterThan(dusk, noonOut)
  }

  func testFiveRaySkyVisibilityProbeDetectsRoofAndOpenSky() {
    XCTAssertEqual(AdaptiveExposureController.skyProbeDirections.count, 5)
    XCTAssertEqual(
      AdaptiveExposureController.computeSkyVisibility(hits: [false, false, false, false, false]),
      1.0, accuracy: 1e-6)
    XCTAssertEqual(
      AdaptiveExposureController.computeSkyVisibility(hits: [true, true, true, true, true]),
      0.0, accuracy: 1e-6)
    XCTAssertEqual(
      AdaptiveExposureController.computeSkyVisibility(hits: [true, true, false, false, false]),
      0.6, accuracy: 1e-6)

    let origin = SIMD3<Float>(0, 1.5, 0)
    XCTAssertEqual(
      AdaptiveExposureController.estimateSkyVisibility(origin: origin, boxes: []),
      1.0, accuracy: 1e-6)
    let roof = [(SIMD3<Float>(-20, 3.0, -20), SIMD3<Float>(20, 3.5, 20))]
    XCTAssertEqual(
      AdaptiveExposureController.estimateSkyVisibility(origin: origin, boxes: roof),
      0.0, accuracy: 1e-6)
    let canopy = [(SIMD3<Float>(-0.4, 3.0, -0.4), SIMD3<Float>(0.4, 3.2, 0.4))]
    XCTAssertEqual(
      AdaptiveExposureController.estimateSkyVisibility(origin: origin, boxes: canopy),
      0.8, accuracy: 1e-6)
  }
}
