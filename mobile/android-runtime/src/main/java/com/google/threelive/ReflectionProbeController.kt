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

package com.google.threelive

import kotlin.math.max
import kotlin.math.min

/** Update cadence for a scene-authored per-room reflection probe. */
enum class ReflectionProbeUpdate {
  ONCE,
  MOOD,
}

/** Normalized world-space AABB for a per-room reflection probe. */
data class ReflectionProbeBounds(
  val minX: Double,
  val minY: Double,
  val minZ: Double,
  val maxX: Double,
  val maxY: Double,
  val maxZ: Double,
) {
  fun contains(x: Double, y: Double, z: Double): Boolean =
    x in minX..maxX && y in minY..maxY && z in minZ..maxZ
}

/** Parsed per-room reflection probe descriptor (`extras.xr.reflectionProbes`). */
data class ReflectionProbe(
  val id: String,
  val x: Double,
  val y: Double,
  val z: Double,
  val bounds: ReflectionProbeBounds? = null,
  val radius: Double? = null,
  val resolution: Int = ReflectionProbeController.DEFAULT_RESOLUTION,
  val update: ReflectionProbeUpdate = ReflectionProbeUpdate.MOOD,
  val priority: Double = 0.0,
)

/**
 * Cross-platform per-room reflection probe parser and deterministic resolver.
 * Mirrors `three-live/src/reflection-probes.ts`, `compiler/src/reflection_probe.rs`,
 * and `ReflectionProbeController.swift`.
 */
object ReflectionProbeController {
  const val MAX_PROBES: Int = 32
  const val DEFAULT_RESOLUTION: Int = 128
  const val AUTO_RESOLUTION: Int = 64
  const val DEFAULT_RADIUS: Double = 6.0
  const val AUTO_RADIUS: Double = 5.0
  const val DEFAULT_BOOKMARK_EYE_HEIGHT: Double = 1.65

  /** Clamps a requested cubemap size into `{32, 64, 128, 256}` deterministically. */
  fun clampResolution(raw: Double?, fallback: Int = DEFAULT_RESOLUTION): Int {
    val n = if (raw != null && raw.isFinite()) raw else fallback.toDouble()
    return when {
      n < 48.0 -> 32
      n < 96.0 -> 64
      n < 192.0 -> 128
      else -> 256
    }
  }

  private fun asDouble(v: Any?): Double? = (v as? Number)?.toDouble()

  private fun readVec3(raw: Any?): DoubleArray? {
    val list = MiniJson.asList(raw) ?: return null
    if (list.size < 3) return null
    val x = asDouble(list[0]) ?: return null
    val y = asDouble(list[1]) ?: return null
    val z = asDouble(list[2]) ?: return null
    if (!x.isFinite() || !y.isFinite() || !z.isFinite()) return null
    return doubleArrayOf(x, y, z)
  }

  private fun parseBounds(raw: Any?): ReflectionProbeBounds? {
    val map = MiniJson.asMap(raw) ?: return null
    val a = readVec3(map["min"]) ?: return null
    val b = readVec3(map["max"]) ?: return null
    return ReflectionProbeBounds(
      minX = min(a[0], b[0]),
      minY = min(a[1], b[1]),
      minZ = min(a[2], b[2]),
      maxX = max(a[0], b[0]),
      maxY = max(a[1], b[1]),
      maxZ = max(a[2], b[2]),
    )
  }

  /** Parses an explicit `reflectionProbes` JSON array (capped at 32 valid entries). */
  fun parse(raw: Any?): List<ReflectionProbe> {
    val list = MiniJson.asList(raw) ?: return emptyList()
    val out = ArrayList<ReflectionProbe>()
    for (item in list) {
      if (out.size >= MAX_PROBES) break
      val map = MiniJson.asMap(item) ?: continue
      val pos = readVec3(map["position"]) ?: continue
      val bounds = parseBounds(map["bounds"])
      val rawRad = asDouble(map["radius"])
      val radius =
        when {
          rawRad != null && rawRad.isFinite() && rawRad > 0.0 -> rawRad
          bounds != null -> null
          else -> DEFAULT_RADIUS
        }
      val id =
        MiniJson.asString(map["id"])?.trim()?.takeIf { it.isNotEmpty() } ?: "probe_${out.size}"
      val update =
        if (MiniJson.asString(map["update"])?.trim()?.equals("once", ignoreCase = true) == true) {
          ReflectionProbeUpdate.ONCE
        } else {
          ReflectionProbeUpdate.MOOD
        }
      val prio = asDouble(map["priority"])?.takeIf { it.isFinite() } ?: 0.0
      val res = clampResolution(asDouble(map["resolution"]))
      out.add(ReflectionProbe(id, pos[0], pos[1], pos[2], bounds, radius, res, update, prio))
    }
    return out
  }

  /**
   * Parses `extras.xr.reflectionProbes` from the active glTF scene (falling back to
   * `asset.extras.xr.reflectionProbes`), supporting `"auto"` bookmark derivation.
   */
  fun parseFromGltf(root: Map<String, Any?>?): List<ReflectionProbe> {
    if (root == null) return emptyList()
    val scenes = MiniJson.asList(root["scenes"])
    val rawScene = asDouble(root["scene"])
    val rawIdx =
      if (rawScene != null && rawScene.isFinite() && rawScene >= 0.0 && rawScene == kotlin.math.floor(rawScene)) {
        rawScene.toInt()
      } else {
        0
      }
    val si = if (scenes != null && rawIdx in scenes.indices) rawIdx else 0
    val sx = MiniJson.asMap(MiniJson.asMap(scenes?.getOrNull(si))?.get("extras"))
    val ax = MiniJson.asMap(MiniJson.asMap(root["asset"])?.get("extras"))
    val sxr = MiniJson.asMap(sx?.get("xr"))
    val axr = MiniJson.asMap(ax?.get("xr"))
    val raw =
      if (sxr != null && sxr.containsKey("reflectionProbes")) sxr["reflectionProbes"]
      else axr?.get("reflectionProbes")
    if (MiniJson.asString(raw)?.trim()?.equals("auto", ignoreCase = true) == true) {
      val out = ArrayList<ReflectionProbe>()
      val lists = listOf(sx?.get("bookmarks"), sxr?.get("bookmarks"), ax?.get("bookmarks"), axr?.get("bookmarks"))
      for (l in lists) {
        val arr = MiniJson.asList(l) ?: continue
        for (bm in arr) {
          if (out.size >= MAX_PROBES) break
          val b = MiniJson.asMap(bm) ?: continue
          val pos =
            readVec3(b["eyePosition"])
              ?: readVec3(b["position"])?.let {
                doubleArrayOf(it[0], it[1] + DEFAULT_BOOKMARK_EYE_HEIGHT, it[2])
              }
              ?: continue
          val id =
            MiniJson.asString(b["name"])?.trim()?.takeIf { it.isNotEmpty() }
              ?: "bookmark_${out.size}"
          out.add(
            ReflectionProbe(
              id = id,
              x = pos[0],
              y = pos[1],
              z = pos[2],
              bounds = null,
              radius = AUTO_RADIUS,
              resolution = AUTO_RESOLUTION,
              update = ReflectionProbeUpdate.MOOD,
              priority = 0.0,
            )
          )
        }
      }
      return out
    }
    return parse(raw)
  }

  /** Returns the winning probe index for `cameraPos`, or `-1` outside all probes. */
  fun resolveActiveIndex(probes: List<ReflectionProbe>, cameraPos: FloatArray?): Int {
    if (probes.isEmpty() || cameraPos == null || cameraPos.size < 3) return -1
    val cx = cameraPos[0].toDouble()
    val cy = cameraPos[1].toDouble()
    val cz = cameraPos[2].toDouble()
    if (!cx.isFinite() || !cy.isFinite() || !cz.isFinite()) return -1
    var bestIdx = -1
    var bestBounded = false
    var bestPrio = Double.NEGATIVE_INFINITY
    var bestD2 = Double.POSITIVE_INFINITY
    for (i in probes.indices) {
      val p = probes[i]
      val dx = cx - p.x
      val dy = cy - p.y
      val dz = cz - p.z
      val d2 = dx * dx + dy * dy + dz * dz
      val bounded: Boolean
      val b = p.bounds
      val r = p.radius
      if (b != null) {
        if (!b.contains(cx, cy, cz)) continue
        bounded = true
      } else if (r != null && r > 0.0) {
        if (d2 > r * r) continue
        bounded = false
      } else {
        continue
      }
      val better =
        bestIdx < 0 ||
          (bounded && !bestBounded) ||
          (bounded == bestBounded &&
            (p.priority > bestPrio || (p.priority == bestPrio && d2 < bestD2)))
      if (better) {
        bestIdx = i
        bestBounded = bounded
        bestPrio = p.priority
        bestD2 = d2
      }
    }
    return bestIdx
  }
}
