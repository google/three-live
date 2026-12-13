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

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * `<model-viewer>` / `<three-live>` `skybox-height` geometry: the three.js `GroundedSkybox` sphere
 * whose lower half is flattened onto a ground plane `height` below its center, with equirectangular
 * UVs. Draw it with an unlit material of the `skybox-image` texture, centered on the camera target
 * and raised by `height` (the web viewer uses a radius of [RADIUS_SCALE] × the model's bounding
 * radius). Shared with the web and iOS viewers.
 */
class GroundedSkybox
private constructor(
  /** Flat `x y z` positions. */
  val positions: FloatArray,
  /** Flat `u v` equirectangular texture coordinates (`v = 1` at the top). */
  val uvs: FloatArray,
  /** Triangle indices, wound to face the inside of the sphere. */
  val indices: IntArray,
) {
  companion object {
    /** `<model-viewer>` `GROUNDED_SKYBOX_SIZE`: the skybox radius in model bounding radii. */
    const val RADIUS_SCALE = 10.0

    /** Builds the geometry, or `null` unless [height], [radius] and [resolution] are positive. */
    @JvmStatic
    fun make(height: Double, radius: Double, resolution: Int = 128): GroundedSkybox? {
      if (!(height > 0) || !(radius > 0) || resolution <= 0) return null
      if (!height.isFinite() || !radius.isFinite()) return null
      val w = 2 * resolution
      val h = resolution
      val positions = FloatArray((w + 1) * (h + 1) * 3)
      val uvs = FloatArray((w + 1) * (h + 1) * 2)
      val y1 = -height * 3 / 2
      var p = 0
      var q = 0
      for (iy in 0..h) {
        val v = iy.toDouble() / h
        val y = radius * cos(v * PI)
        val ring = sqrt(maxOf(0.0, radius * radius - y * y))
        val uOffset = if (iy == 0) 0.5 / w else if (iy == h) -0.5 / w else 0.0
        for (ix in 0..w) {
          val u = ix.toDouble() / w
          val phi = u * 2 * PI
          // three.js SphereGeometry, mirrored in z (`geometry.scale(1, 1, -1)`).
          var x = -ring * cos(phi)
          var yy = y
          var z = -ring * sin(phi)
          if (yy < 0) {
            // Smooth transition from the flat floor to the sphere.
            val f = if (yy < y1) -height / yy else 1 - yy * yy / (3 * y1 * y1)
            x *= f
            yy *= f
            z *= f
          }
          positions[p++] = x.toFloat()
          positions[p++] = yy.toFloat()
          positions[p++] = z.toFloat()
          uvs[q++] = (u + uOffset).toFloat()
          uvs[q++] = (1 - v).toFloat()
        }
      }
      val idx = ArrayList<Int>(w * h * 6)
      for (iy in 0 until h) {
        for (ix in 0 until w) {
          val a = iy * (w + 1) + ix + 1
          val b = iy * (w + 1) + ix
          val c = (iy + 1) * (w + 1) + ix
          val d = (iy + 1) * (w + 1) + ix + 1
          if (iy != 0) idx.addAll(listOf(a, b, d))
          if (iy != h - 1) idx.addAll(listOf(b, c, d))
        }
      }
      return GroundedSkybox(positions, uvs, idx.toIntArray())
    }
  }
}
