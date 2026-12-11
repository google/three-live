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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptiveExposureControllerTest {

  @Test
  fun trimmedLuminanceIgnoresOutliersAndTransparentPixels() {
    val pixels = ByteArray(100 * 4)
    for (i in 0 until 100) {
      val v = if (i < 3) 255 else if (i < 6) 0 else 118
      pixels[i * 4] = v.toByte()
      pixels[i * 4 + 1] = v.toByte()
      pixels[i * 4 + 2] = v.toByte()
      pixels[i * 4 + 3] = 255.toByte()
    }
    val lum = AdaptiveExposureController.computeTrimmedMeanLogLuminance(pixels)!!
    assertTrue("Expected ~0.18, got $lum", lum in 0.16..0.21)
    assertNull(AdaptiveExposureController.computeTrimmedMeanLogLuminance(ByteArray(16 * 4)))
  }

  @Test
  fun asymmetricAdaptationAndIdleSettle() {
    val dark = AdaptiveExposureController()
    dark.setExposureAttribute("auto")
    dark.updateFromLuminance(0.05)
    val darkExp = dark.step(0.1)

    val bright = AdaptiveExposureController()
    bright.setExposureAttribute("auto")
    bright.updateFromLuminance(1.0)
    val brightExp = bright.step(0.1)

    val darkFrac = (darkExp - 1.0) / (dark.targetExposure - 1.0)
    val brightFrac = (1.0 - brightExp) / (1.0 - bright.targetExposure)
    assertTrue(brightFrac > darkFrac * 1.5)

    repeat(60) { bright.step(0.1) }
    assertTrue(bright.isSettled)
    assertEquals(bright.targetExposure, bright.currentExposure, 1e-4)

    bright.setExposureAttribute("1.25")
    assertFalse(bright.enabled)
    assertEquals(1.25, bright.currentExposure, 1e-6)
  }

  @Test
  fun analyticExposureLiftsIndoorsAndAtDusk() {
    val noonOut = AdaptiveExposureController.computeAnalyticTargetExposure(1.0, 1.0)
    val indoor = AdaptiveExposureController.computeAnalyticTargetExposure(1.0, 0.2)
    val dusk = AdaptiveExposureController.computeAnalyticTargetExposure(0.25, 1.0)
    assertTrue(indoor > noonOut)
    assertTrue(dusk > noonOut)
  }

  @Test
  fun fiveRaySkyVisibilityProbeDetectsRoofAndOpenSky() {
    assertEquals(5, AdaptiveExposureController.SKY_PROBE_DIRECTIONS.size)
    assertEquals(1.0, AdaptiveExposureController.computeSkyVisibilityFromHits(booleanArrayOf(false, false, false, false, false)), 1e-6)
    assertEquals(0.0, AdaptiveExposureController.computeSkyVisibilityFromHits(booleanArrayOf(true, true, true, true, true)), 1e-6)
    assertEquals(0.6, AdaptiveExposureController.computeSkyVisibilityFromHits(booleanArrayOf(true, true, false, false, false)), 1e-6)

    val origin = floatArrayOf(0f, 1.5f, 0f)
    // Open sky (no boxes)
    assertEquals(1.0, AdaptiveExposureController.estimateSkyVisibilityAgainstBoxes(origin, emptyList()), 1e-6)
    // Large roof slab overhead blocks all 5 upward rays
    val roof = listOf(floatArrayOf(-20f, 3.0f, -20f, 20f, 3.5f, 20f))
    val visEnclosed = AdaptiveExposureController.estimateSkyVisibilityAgainstBoxes(origin, roof)
    assertEquals(0.0, visEnclosed, 1e-6)
    // Small canopy directly overhead blocks only straight-up ray (4/5 visible = 0.8)
    val canopy = listOf(floatArrayOf(-0.4f, 3.0f, -0.4f, 0.4f, 3.2f, 0.4f))
    val visPartial = AdaptiveExposureController.estimateSkyVisibilityAgainstBoxes(origin, canopy)
    assertEquals(0.8, visPartial, 1e-6)
  }
}
