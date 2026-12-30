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

package com.google.threelive.filament

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FilamentArLightTest {
  /** Even light from everywhere, whose irradiance over pi is [level]. */
  private fun evenRoom(level: Float) =
    FloatArray(27).also { for (c in 0 until 3) it[c] = level / 0.282095f }

  private val up = floatArrayOf(0f, 2f, 0f)

  @Test
  fun lightTravelsAwayFromTheSourceWithItsColor() {
    val light = FilamentArLight()
    assertTrue(light.update(up, floatArrayOf(2f, 1f, 0.5f), evenRoom(0.2f), 0.25f))
    assertArrayEquals(floatArrayOf(0f, -1f, 0f), light.direction, 1e-5f)
    assertEquals(2f, light.intensity, 1e-5f)
    assertArrayEquals(floatArrayOf(1f, 0.5f, 0.25f), light.color, 1e-5f)
  }

  @Test
  fun irradianceTimesScaleIsTheRoomsBrightness() {
    for (level in floatArrayOf(0.05f, 0.2f, 0.6f)) {
      val light = FilamentArLight()
      light.update(up, floatArrayOf(1f, 1f, 1f), evenRoom(level), 1f)
      assertEquals(level, light.irradiance[0] * light.ambientScale, 1e-4f)
    }
  }

  @Test
  fun reflectionsDimWithTheRoom() {
    val dark = FilamentArLight()
    dark.update(up, floatArrayOf(0f, 0f, 0f), evenRoom(0.05f), 1f)
    val bright = FilamentArLight()
    bright.update(up, floatArrayOf(1f, 1f, 1f), evenRoom(0.5f), 1f)
    assertTrue(dark.ambientScale < 0.3f)
    assertTrue(bright.ambientScale > 2f)
    assertArrayEquals("no light keeps a neutral color", floatArrayOf(1f, 1f, 1f), dark.color, 0f)
  }

  @Test
  fun laterEstimatesBlendIn() {
    val light = FilamentArLight()
    light.update(up, floatArrayOf(1f, 1f, 1f), evenRoom(0.2f), 0.25f)
    light.update(up, floatArrayOf(3f, 3f, 3f), evenRoom(0.2f), 0.25f)
    assertEquals(1.5f, light.intensity, 1e-5f)
  }

  @Test
  fun unusableEstimatesAreIgnored() {
    val light = FilamentArLight()
    light.update(up, floatArrayOf(1f, 1f, 1f), evenRoom(0.2f), 1f)
    assertFalse(light.update(up, floatArrayOf(Float.NaN, 1f, 1f), evenRoom(0.2f), 1f))
    assertFalse(light.update(up, floatArrayOf(9f, 9f, 9f), FloatArray(9), 1f))
    assertEquals(1f, light.intensity, 1e-5f)
  }

  @Test
  fun totalDarknessStaysFinite() {
    val light = FilamentArLight()
    assertTrue(light.update(FloatArray(3), FloatArray(3), FloatArray(27), 1f))
    assertTrue(light.irradiance.all { it.isFinite() })
    assertTrue(light.direction.all { it.isFinite() })
  }
}
