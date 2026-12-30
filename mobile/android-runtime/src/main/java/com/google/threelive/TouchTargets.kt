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

/** Finger-sized tap targets, shared with web (`bodyNearTouch`) and iOS (`XRTouchTargets`). */
internal object TouchTargets {
  /**
   * How far from the exact tap a finger still counts as touching a body, as an angle at the eye:
   * about 24 dp on a phone, half of a 48 dp touch target.
   */
  const val SLOP_RAD = 0.033

  /**
   * How far back a tap looks. It is handled when the finger lifts, but was aimed at what the screen
   * showed when the finger landed. Up close in AR, a moving body is long gone by then.
   */
  const val LOOK_BACK_SEC = 0.25

  /** Where the eye and each body's center (x, y, z in a row) were at one moment. */
  class Frame(val timeSec: Double, val eye: DoubleArray, val centers: DoubleArray)

  /**
   * Index of the body that came nearest a tap on [point] in any of [frames], or `-1` when none came
   * within [SLOP_RAD]. Bodies hidden behind a blocker (min xyz, max xyz) do not count.
   */
  fun bodyNear(
    frames: Iterable<Frame>,
    point: DoubleArray,
    radii: DoubleArray,
    blockers: Array<DoubleArray>,
    accept: (Int) -> Boolean = { true },
  ): Int {
    var best = -1
    var bestMiss = SLOP_RAD
    for (f in frames) {
      val eye = f.eye
      val ray = DoubleArray(3) { point[it] - eye[it] }
      val len = length(ray)
      if (!(len > 1e-6)) continue
      for (i in radii.indices) {
        if (!accept(i)) continue
        val c = DoubleArray(3) { f.centers[i * 3 + it] }
        val toBody = DoubleArray(3) { c[it] - eye[it] }
        val dist = length(toBody)
        if (!(dist > radii[i])) continue
        val cos = (toBody[0] * ray[0] + toBody[1] * ray[1] + toBody[2] * ray[2]) / (dist * len)
        val miss = Math.acos(cos.coerceIn(-1.0, 1.0)) - Math.asin(radii[i] / dist)
        if (miss > bestMiss || blockers.any { segmentHitsBox(eye, c, it) }) continue
        bestMiss = miss
        best = i
      }
    }
    return best
  }

  private fun length(v: DoubleArray) = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])

  private fun segmentHitsBox(a: DoubleArray, b: DoubleArray, box: DoubleArray): Boolean {
    var t0 = 0.0
    var t1 = 1.0
    for (k in 0 until 3) {
      val d = b[k] - a[k]
      if (Math.abs(d) < 1e-9) {
        if (a[k] < box[k] || a[k] > box[3 + k]) return false
        continue
      }
      val u = (box[k] - a[k]) / d
      val v = (box[3 + k] - a[k]) / d
      t0 = maxOf(t0, minOf(u, v))
      t1 = minOf(t1, maxOf(u, v))
      if (t0 > t1) return false
    }
    return true
  }
}
