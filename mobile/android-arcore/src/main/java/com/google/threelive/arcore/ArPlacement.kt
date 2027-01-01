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
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sin

/**
 * Where the model sits in the room, and how big it is. Free of Android and ARCore types so it can
 * be unit tested; the numbers match the web viewer's AR mode.
 *
 * @param bounds model box as center x, y, z then half-size x, y, z
 * @param fixedScale keep the model at its real size instead of fitting it to a tabletop
 * @param wallPlacement anchor vertically at the model's center instead of its bottom (`ar-placement="wall"`)
 */
class ArPlacement(
  bounds: FloatArray?,
  fixedScale: Boolean = false,
  wallPlacement: Boolean = false,
) {
  private val pivotX = bounds?.get(0) ?: 0f
  private val pivotY = bounds?.let { if (wallPlacement) it[1] else it[1] - it[4] } ?: 0f
  private val pivotZ = bounds?.get(2) ?: 0f
  private val baseScale: Float
  private var userScale = 1f

  /** Whether the user has put the model down. Until then it follows the middle of the screen. */
  var placed = false
    private set

  var yaw = 0f
    private set

  var position: FloatArray? = null
    private set

  init {
    val radius = bounds?.let { hypot(hypot(it[3], it[4]), it[5]) } ?: 1f
    baseScale =
      when {
        fixedScale -> 1f
        radius > 0.45f -> 0.3f / radius
        radius < 0.05f -> 0.12f / max(radius, 0.001f)
        else -> 1f
      }
  }

  val scale: Float
    get() = max(0.01f, baseScale * userScale)

  /** Previews the model at [point] until it is placed, turned to face the camera. */
  fun preview(point: FloatArray, cameraX: Float, cameraZ: Float) {
    if (placed) return
    if (position == null) yaw = atan2(cameraX - point[0], cameraZ - point[2])
    position = point.copyOf(3)
  }

  /** Puts the model down where it is previewed. Returns `false` with no surface yet. */
  fun place(): Boolean {
    if (placed || position == null) return false
    placed = true
    return true
  }

  fun moveTo(point: FloatArray) {
    if (placed) position = point.copyOf(3)
  }

  /** Applies a two-finger gesture: [factor] zooms, [twist] turns (radians, clockwise on screen). */
  fun pinch(factor: Float, twist: Float) {
    if (factor.isFinite() && factor > 0f) userScale = (userScale * factor).coerceIn(0.15f, 6f)
    var t = twist
    if (t > PI) t -= (2 * PI).toFloat()
    if (t < -PI) t += (2 * PI).toFloat()
    if (t.isFinite()) yaw -= t
  }

  /** Writes the column-major model matrix. Returns `false` while there is nowhere to show it. */
  fun matrix(out: FloatArray): Boolean {
    val p = position ?: return false
    val s = scale
    val c = cos(yaw)
    val n = sin(yaw)
    out.fill(0f)
    out[0] = s * c
    out[2] = -s * n
    out[5] = s
    out[8] = s * n
    out[10] = s * c
    out[12] = p[0] - s * (c * pivotX + n * pivotZ)
    out[13] = p[1] - s * pivotY
    out[14] = p[2] - s * (-n * pivotX + c * pivotZ)
    out[15] = 1f
    return true
  }
}
