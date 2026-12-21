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

import XCTest
import simd
@testable import ThreeLiveRuntime

final class SpatialMeasureN6Tests: XCTestCase {
  func testSubMillimeterUnitsAndSourceScale() {
    XCTAssertEqual(SpatialMeasure.formatDimension(0.6, unit: "mm"), "600 mm")
    XCTAssertEqual(SpatialMeasure.formatDimension(0.02, unit: "mm"), "20 mm")
    XCTAssertEqual(SpatialMeasure.formatDimension(12.5e-6, unit: "um"), "12.5 µm")
    XCTAssertEqual(SpatialMeasure.formatDimension(45e-9, unit: "nm"), "45.0 nm")
    XCTAssertEqual(SpatialMeasure.formatDimension(1.54e-10, unit: "angstrom"), "1.54 Å")
    XCTAssertEqual(
      SpatialMeasure.formatDimension(1.54, unit: "angstrom", scale: 1e-10),
      "1.54 Å"
    )
    XCTAssertEqual(SpatialMeasure.formatDimension(1.54e-10, unit: "auto"), "1.54 Å")
  }

  func testParseDimensionsWithScaleAndAuthoredPoints() {
    let raw: [String: Any] = [
      "unit": "angstrom",
      "sourceScale": 1e-10,
      "points": [
        ["from": [0.0, 0.0, 0.0], "to": [1.54, 0.0, 0.0]],
        ["from": [0.0, 0.0, 0.0], "to": [0.0, 1.0, 0.0], "label": "90°", "offset": 0.08],
      ],
    ]
    let dims = XRLiveTraitParser.parseDimensions(raw)
    XCTAssertNotNil(dims)
    XCTAssertEqual(dims?.unit, "angstrom")
    XCTAssertEqual(dims?.scale ?? 0, 1e-10, accuracy: 1e-18)
    XCTAssertEqual(dims?.axes, [String]())
    XCTAssertEqual(dims?.points.count, 2)
    XCTAssertEqual(dims?.points[1].label, "90°")
  }

  func testPointToPointCalloutAndVectorGlyphs() {
    let callout = SpatialMeasure.buildPointToPointCallout(
      from: SIMD3<Float>(0, 0, 0),
      to: SIMD3<Float>(1.54, 0, 0),
      offset: 0.1,
      unit: "angstrom",
      scale: 1e-10
    )
    XCTAssertEqual(callout.lengthMeters, 1.54, accuracy: 1e-4)
    XCTAssertEqual(callout.formattedLabel, "1.54 Å")
    XCTAssertGreaterThan(callout.extStartB.y, callout.start.y)
    XCTAssertGreaterThan(callout.extEndB.y, callout.end.y)

    let angle = SpatialMeasure.buildPointToPointCallout(
      from: SIMD3<Float>(0, 0, 0),
      to: SIMD3<Float>(0.2, 0.2, 0),
      label: "90°"
    )
    XCTAssertEqual(angle.formattedLabel, "90°")

    for text in ["600 mm", "1.54 Å", "12.5 µm", "45.0 nm", "90°"] {
      let geo = SpatialMeasure.buildVectorLabelGeometry(text)
      XCTAssertGreaterThan(geo.positions.count, 0, "Expected glyph positions for \(text)")
      XCTAssertGreaterThan(geo.indices.count, 0, "Expected glyph indices for \(text)")
    }

    let smallScale = SpatialMeasure.computeVisualScale(spanMeters: 0.4)
    let largeScale = SpatialMeasure.computeVisualScale(spanMeters: 30.0)
    XCTAssertGreaterThan(largeScale.barHalfThickness, smallScale.barHalfThickness * 10)
    XCTAssertGreaterThan(largeScale.labelCharHeight, smallScale.labelCharHeight * 10)
  }
}
