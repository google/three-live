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

package com.google.threelive

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpatialMeasureN6Test {
  @Test
  fun subMillimeterUnitsAndSourceScale() {
    assertEquals("600 mm", SpatialMeasure.formatDimension(0.6, "mm"))
    assertEquals("20 mm", SpatialMeasure.formatDimension(0.02, "mm"))
    assertEquals("12.5 µm", SpatialMeasure.formatDimension(12.5e-6, "um"))
    assertEquals("45.0 nm", SpatialMeasure.formatDimension(45e-9, "nm"))
    assertEquals("1.54 Å", SpatialMeasure.formatDimension(1.54e-10, "angstrom"))
    assertEquals("1.54 Å", SpatialMeasure.formatDimension(1.54, "angstrom", 1e-10))
    assertEquals("1.54 Å", SpatialMeasure.formatDimension(1.54e-10, "auto"))
  }

  @Test
  fun parseDimensionsWithScaleAndAuthoredPoints() {
    val raw =
      mapOf(
        "unit" to "angstrom",
        "sourceScale" to 1e-10,
        "points" to
          listOf(
            mapOf("from" to listOf(0.0, 0.0, 0.0), "to" to listOf(1.54, 0.0, 0.0)),
            mapOf(
              "from" to listOf(0.0, 0.0, 0.0),
              "to" to listOf(0.0, 1.0, 0.0),
              "label" to "90°",
              "offset" to 0.08,
            ),
          ),
      )
    val dims = XRLiveSceneCoreHelper.parseDimensions(raw)
    assertNotNull(dims)
    assertEquals("angstrom", dims!!.unit)
    assertEquals(1e-10, dims.scale, 1e-18)
    assertTrue(dims.axes.isEmpty())
    assertEquals(2, dims.points.size)
    assertEquals("90°", dims.points[1].label)
  }

  @Test
  fun pointToPointCalloutAndVectorGlyphs() {
    val callout =
      SpatialMeasure.buildPointToPointCallout(
        from = doubleArrayOf(0.0, 0.0, 0.0),
        to = doubleArrayOf(1.54, 0.0, 0.0),
        offset = 0.1,
        unit = "angstrom",
        scale = 1e-10,
      )
    assertEquals(1.54, callout.lengthMeters, 1e-6)
    assertEquals("1.54 Å", callout.formattedLabel)
    assertTrue(callout.extStartB[1] > callout.start[1])
    assertTrue(callout.extEndB[1] > callout.end[1])

    val angle =
      SpatialMeasure.buildPointToPointCallout(
        from = doubleArrayOf(0.0, 0.0, 0.0),
        to = doubleArrayOf(0.2, 0.2, 0.0),
        label = "90°",
      )
    assertEquals("90°", angle.formattedLabel)

    for (text in listOf("600 mm", "1.54 Å", "12.5 µm", "45.0 nm", "90°")) {
      val geo = SpatialMeasure.buildVectorLabelGeometry(text)
      assertTrue("Expected glyph positions for $text", geo.positions.isNotEmpty())
      assertTrue("Expected glyph indices for $text", geo.indices.isNotEmpty())
    }
  }
}
