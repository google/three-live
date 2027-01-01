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

package com.google.threelive.arcore

import kotlin.math.PI
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArPlacementTest {
  private val m = FloatArray(16)

  /** World position of model point (x, y, z). */
  private fun at(p: ArPlacement, x: Float, y: Float, z: Float): FloatArray {
    assertTrue(p.matrix(m))
    return FloatArray(3) { m[it] * x + m[4 + it] * y + m[8 + it] * z + m[12 + it] }
  }

  @Test
  fun hiddenUntilThereIsASurface() {
    val p = ArPlacement(floatArrayOf(0f, 0f, 0f, 1f, 1f, 1f))
    assertFalse(p.matrix(m))
    assertFalse("a tap with no surface places nothing", p.place())
    p.preview(floatArrayOf(0f, -1f, -2f), 0f, 0f)
    assertTrue(p.matrix(m))
    assertTrue(p.place())
    assertFalse("only the first tap places", p.place())
  }

  @Test
  fun bottomCenterOfTheModelRestsOnTheSurface() {
    val p = ArPlacement(floatArrayOf(2f, 3f, 4f, 1f, 0.5f, 1f))
    p.preview(floatArrayOf(0.5f, -1.2f, -2f), 1f, 1f)
    assertArrayEquals(floatArrayOf(0.5f, -1.2f, -2f), at(p, 2f, 2.5f, 4f), 1e-4f)
    p.pinch(2f, 0.7f)
    assertArrayEquals(floatArrayOf(0.5f, -1.2f, -2f), at(p, 2f, 2.5f, 4f), 1e-4f)
  }

  @Test
  fun wallPlacementCentersVerticallyOnTheSurface() {
    val p = ArPlacement(floatArrayOf(2f, 3f, 4f, 1f, 0.5f, 1f), wallPlacement = true)
    p.preview(floatArrayOf(0.5f, 1.4f, -2f), 0.5f, 0f)
    assertArrayEquals(floatArrayOf(0.5f, 1.4f, -2f), at(p, 2f, 3f, 4f), 1e-4f)
  }

  @Test
  fun largeModelsFitATabletopUnlessScaleIsFixed() {
    val room = floatArrayOf(0f, 0f, 0f, 3f, 0f, 4f) // radius 5
    assertEquals(0.06f, ArPlacement(room).scale, 1e-5f)
    assertEquals(1f, ArPlacement(room, fixedScale = true).scale, 0f)
    assertEquals(1f, ArPlacement(floatArrayOf(0f, 0f, 0f, 0.2f, 0f, 0f)).scale, 0f)
  }

  @Test
  fun frontFacesTheCamera() {
    val p = ArPlacement(floatArrayOf(0f, 0f, 0f, 0.2f, 0f, 0f))
    p.preview(floatArrayOf(0f, 0f, 0f), 1f, 0f)
    assertArrayEquals(floatArrayOf(1f, 0f, 0f), at(p, 0f, 0f, 1f), 1e-5f)
  }

  @Test
  fun previewStopsOncePlacedAndDragMovesIt() {
    val p = ArPlacement(null)
    p.moveTo(floatArrayOf(9f, 9f, 9f))
    assertEquals("cannot move before placing", null, p.position)
    p.preview(floatArrayOf(0f, 0f, -1f), 0f, 0f)
    p.place()
    p.preview(floatArrayOf(5f, 0f, 5f), 0f, 0f)
    assertArrayEquals(floatArrayOf(0f, 0f, -1f), p.position, 0f)
    p.moveTo(floatArrayOf(1f, 0f, -2f))
    assertArrayEquals(floatArrayOf(1f, 0f, -2f), p.position, 0f)
  }

  @Test
  fun pinchIsLimitedAndTwistTakesTheShortWay() {
    val p = ArPlacement(floatArrayOf(0f, 0f, 0f, 0.2f, 0f, 0f))
    repeat(20) { p.pinch(2f, 0f) }
    assertEquals(6f, p.scale, 1e-4f)
    p.pinch(Float.NaN, Float.NaN)
    assertEquals(6f, p.scale, 1e-4f)
    p.pinch(1f, (2 * PI - 0.1).toFloat())
    assertEquals(0.1f, p.yaw, 1e-4f)
  }
}
