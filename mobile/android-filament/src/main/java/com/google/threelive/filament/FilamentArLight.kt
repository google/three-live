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

import kotlin.math.max
import kotlin.math.sqrt

/**
 * The room's light as an AR system estimates it, smoothed over time and converted to what Filament
 * needs. Holds no Filament objects, so it can be tested on its own.
 */
internal class FilamentArLight {
  /** Direction the main light travels, normalized. */
  val direction = floatArrayOf(-0.5f, -1f, -0.8f)

  /** Linear color of the main light; the largest channel is 1. */
  val color = floatArrayOf(1f, 1f, 1f)

  /** Brightness of the main light, in Three.js units. */
  var intensity = 0f
    private set

  /** Three-band irradiance, already divided by [ambientScale]. */
  val irradiance = FloatArray(SH_VALUES)

  /**
   * Room brightness relative to the studio lighting the reflections were made for. Scaling the whole
   * environment by it dims reflections in a dark room too.
   */
  var ambientScale = 1f
    private set

  private val towardLight = FloatArray(3)
  private val rgb = FloatArray(3)
  private val sh = FloatArray(SH_VALUES)
  private var started = false

  /**
   * Blends in one estimate. [toward] points at the main light, [lightRgb] is its linear intensity,
   * and [ambientSh] holds nine RGB spherical harmonics coefficients of the room's radiance.
   *
   * @param blend how far to move toward the new estimate, `0..1`. The first estimate applies fully.
   * @return `false` when the estimate is unusable, leaving the previous one in place.
   */
  fun update(toward: FloatArray, lightRgb: FloatArray, ambientSh: FloatArray, blend: Float): Boolean {
    if (toward.size < 3 || lightRgb.size < 3 || ambientSh.size < SH_VALUES) return false
    val finite = { values: FloatArray -> values.all { it.isFinite() } }
    if (!finite(toward) || !finite(lightRgb) || !finite(ambientSh)) return false
    val t = if (started) blend.coerceIn(0f, 1f) else 1f
    started = true
    for (i in 0 until 3) {
      towardLight[i] += (toward[i] - towardLight[i]) * t
      rgb[i] += (max(0f, lightRgb[i]) - rgb[i]) * t
    }
    for (i in 0 until SH_VALUES) sh[i] += (ambientSh[i] - sh[i]) * t

    val length =
      sqrt(
        towardLight[0] * towardLight[0] +
          towardLight[1] * towardLight[1] +
          towardLight[2] * towardLight[2]
      )
    if (length > 1e-3f) for (i in 0 until 3) direction[i] = -towardLight[i] / length

    intensity = max(rgb[0], max(rgb[1], rgb[2]))
    for (i in 0 until 3) color[i] = if (intensity > 1e-4f) rgb[i] / intensity else 1f

    val average = (sh[0] + sh[1] + sh[2]) / 3f * IRRADIANCE_FACTORS[0]
    ambientScale = (average / STUDIO_AMBIENT).coerceIn(MIN_AMBIENT_SCALE, MAX_AMBIENT_SCALE)
    for (band in 0 until 9) {
      val factor = IRRADIANCE_FACTORS[band] / ambientScale
      for (c in 0 until 3) irradiance[band * 3 + c] = sh[band * 3 + c] * factor
    }
    return true
  }

  companion object {
    const val SH_VALUES = 27

    /** Mean of the first band of the studio environment's irradiance. */
    private const val STUDIO_AMBIENT = 0.213f
    private const val MIN_AMBIENT_SCALE = 0.1f
    private const val MAX_AMBIENT_SCALE = 4f

    /** Turns radiance coefficients into irradiance over pi, in the polynomial form Filament uses. */
    private val IRRADIANCE_FACTORS =
      floatArrayOf(
        0.282095f,
        -0.325735f,
        0.325735f,
        -0.325735f,
        0.273137f,
        -0.273137f,
        0.078848f,
        -0.273137f,
        0.136569f,
      )
  }
}
