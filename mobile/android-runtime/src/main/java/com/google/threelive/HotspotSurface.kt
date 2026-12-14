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

import java.util.Locale
import kotlin.math.sqrt

/**
 * Parsed `<model-viewer>` `data-surface` triangle/barycentric pin:
 * - 8 numbers: `meshIndex primitiveIndex v0 v1 v2 w0 w1 w2` (`modelIndex = 0`)
 * - 9 numbers: `modelIndex meshIndex primitiveIndex v0 v1 v2 w0 w1 w2`
 */
data class HotspotSurface(
  val modelIndex: Int = 0,
  val meshIndex: Int,
  val primitiveIndex: Int,
  val v0: Int,
  val v1: Int,
  val v2: Int,
  val w0: Double,
  val w1: Double,
  val w2: Double,
) {
  /** Serializes to the exact `<model-viewer>` `surfaceFromPoint` string format. */
  fun serialize(): String {
    val base =
      String.format(
        Locale.US,
        "%d %d %d %d %d %.3f %.3f %.3f",
        meshIndex,
        primitiveIndex,
        v0,
        v1,
        v2,
        w0,
        w1,
        w2,
      )
    return if (modelIndex == 0) base else "$modelIndex $base"
  }

  /**
   * Evaluates the barycentric position and unit face normal from current (static, morphed, or
   * skinned) triangle vertex positions (`doubleArrayOf(x, y, z)`).
   */
  fun evaluate(
    p0: DoubleArray,
    p1: DoubleArray,
    p2: DoubleArray,
  ): Pair<DoubleArray, DoubleArray> {
    val pos =
      doubleArrayOf(
        p0[0] * w0 + p1[0] * w1 + p2[0] * w2,
        p0[1] * w0 + p1[1] * w1 + p2[1] * w2,
        p0[2] * w0 + p1[2] * w1 + p2[2] * w2,
      )
    val e1x = p1[0] - p0[0]
    val e1y = p1[1] - p0[1]
    val e1z = p1[2] - p0[2]
    val e2x = p2[0] - p0[0]
    val e2y = p2[1] - p0[1]
    val e2z = p2[2] - p0[2]
    val nx = e1y * e2z - e1z * e2y
    val ny = e1z * e2x - e1x * e2z
    val nz = e1x * e2y - e1y * e2x
    val len = sqrt(nx * nx + ny * ny + nz * nz)
    val norm =
      if (len > 1e-12) doubleArrayOf(nx / len, ny / len, nz / len) else doubleArrayOf(0.0, 1.0, 0.0)
    return pos to norm
  }

  companion object {
    /** Parses an upstream `<model-viewer>` `data-surface` string, returning `null` if malformed. */
    @JvmStatic
    fun parse(raw: String?): HotspotSurface? {
      val trimmed = raw?.trim() ?: return null
      if (trimmed.isEmpty()) return null
      val tokens = trimmed.split(Regex("\\s+"))
      if (tokens.size != 8 && tokens.size != 9) return null
      val off = tokens.size - 8
      val ints = IntArray(off + 5)
      for (i in 0 until off + 5) {
        val v = tokens[i].toIntOrNull() ?: return null
        if (v < 0) return null
        ints[i] = v
      }
      val weights = DoubleArray(3)
      for (i in 0 until 3) {
        val w = tokens[off + 5 + i].toDoubleOrNull() ?: return null
        if (!w.isFinite()) return null
        weights[i] = w
      }
      return HotspotSurface(
        modelIndex = if (off == 1) ints[0] else 0,
        meshIndex = ints[off],
        primitiveIndex = ints[off + 1],
        v0 = ints[off + 2],
        v1 = ints[off + 3],
        v2 = ints[off + 4],
        w0 = weights[0],
        w1 = weights[1],
        w2 = weights[2],
      )
    }

    /** Computes a surface pin from a mesh triangle hit (`surfaceFromPoint` parity). */
    @JvmStatic
    fun fromHit(
      meshIndex: Int,
      primitiveIndex: Int,
      v0: Int,
      v1: Int,
      v2: Int,
      p0: DoubleArray,
      p1: DoubleArray,
      p2: DoubleArray,
      localHitPoint: DoubleArray,
      modelIndex: Int = 0,
    ): HotspotSurface? {
      if (modelIndex < 0 || meshIndex < 0 || primitiveIndex < 0 || v0 < 0 || v1 < 0 || v2 < 0) {
        return null
      }
      val e0x = p2[0] - p0[0]
      val e0y = p2[1] - p0[1]
      val e0z = p2[2] - p0[2]
      val e1x = p1[0] - p0[0]
      val e1y = p1[1] - p0[1]
      val e1z = p1[2] - p0[2]
      val epx = localHitPoint[0] - p0[0]
      val epy = localHitPoint[1] - p0[1]
      val epz = localHitPoint[2] - p0[2]
      val d00 = e0x * e0x + e0y * e0y + e0z * e0z
      val d01 = e0x * e1x + e0y * e1y + e0z * e1z
      val d02 = e0x * epx + e0y * epy + e0z * epz
      val d11 = e1x * e1x + e1y * e1y + e1z * e1z
      val d12 = e1x * epx + e1y * epy + e1z * epz
      val denom = d00 * d11 - d01 * d01
      if (denom == 0.0 || !denom.isFinite()) return null
      val w2 = (d11 * d02 - d01 * d12) / denom
      val w1 = (d00 * d12 - d01 * d02) / denom
      val w0 = 1.0 - w1 - w2
      if (!w0.isFinite() || !w1.isFinite() || !w2.isFinite()) return null
      return HotspotSurface(modelIndex, meshIndex, primitiveIndex, v0, v1, v2, w0, w1, w2)
    }
  }
}

/** Snapshot returned by [HotspotRegistry.queryHotspot] (`<model-viewer>` `queryHotspot` parity). */
class HotspotData(
  val name: String,
  val position: DoubleArray,
  val normal: DoubleArray,
  val canvasPosition: DoubleArray,
  val facingCamera: Boolean,
) {
  val positionString: String
    get() = "${position[0]}m ${position[1]}m ${position[2]}m"

  val normalString: String
    get() = "${normal[0]}m ${normal[1]}m ${normal[2]}m"
}

/** Stored hotspot configuration (static position/normal or surface-pinned). */
class HotspotRecord(
  val name: String,
  var position: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0),
  var normal: DoubleArray = doubleArrayOf(0.0, 1.0, 0.0),
  var surface: HotspotSurface? = null,
  /** Optional `<model-viewer>` `data-model-index` override (`0` = primary, `1..N` = `<extra-model>`). */
  var modelIndex: Int? = null,
)

/** Native registry mirroring `<model-viewer>` `updateHotspot` and `queryHotspot`. */
class HotspotRegistry {
  private val records = LinkedHashMap<String, HotspotRecord>()

  fun register(record: HotspotRecord) {
    if (!records.containsKey(record.name)) {
      records[record.name] = record
    }
  }

  /**
   * Updates position, normal, surface, or `data-model-index` on an existing hotspot. Passing
   * `surface = null` clears surface pinning just like `<model-viewer>` `updateHotspot`.
   */
  fun updateHotspot(
    name: String,
    position: DoubleArray? = null,
    normal: DoubleArray? = null,
    surface: HotspotSurface? = null,
    modelIndex: Int? = null,
  ) {
    val rec = records[name] ?: return
    if (position != null) rec.position = position.copyOf()
    if (normal != null) rec.normal = normal.copyOf()
    rec.surface = surface
    if (modelIndex != null && modelIndex >= 0) rec.modelIndex = modelIndex
  }

  /** Resolves the effective model index (`data-model-index` overrides 8-number `data-surface`). */
  fun resolvedModelIndex(name: String): Int {
    val rec = records[name] ?: return 0
    return rec.modelIndex ?: rec.surface?.modelIndex ?: 0
  }

  fun remove(name: String) {
    records.remove(name)
  }

  fun queryHotspot(
    name: String,
    cameraPosition: DoubleArray,
    project: (DoubleArray) -> DoubleArray?,
    evaluateSurface: ((HotspotSurface) -> Pair<DoubleArray, DoubleArray>?)? = null,
    transformForModel: ((Int, DoubleArray, DoubleArray) -> Pair<DoubleArray, DoubleArray>)? = null,
  ): HotspotData? {
    val rec = records[name] ?: return null
    val resolvedIndex = rec.modelIndex ?: rec.surface?.modelIndex ?: 0
    var pos = rec.position
    var norm = rec.normal
    val surf = rec.surface
    if (surf != null && evaluateSurface != null) {
      val coerced = if (surf.modelIndex == resolvedIndex) surf else surf.copy(modelIndex = resolvedIndex)
      val eval = evaluateSurface(coerced)
      if (eval != null) {
        pos = eval.first
        norm = eval.second
      }
    } else if (surf == null && resolvedIndex > 0 && transformForModel != null) {
      val transformed = transformForModel(resolvedIndex, pos, norm)
      pos = transformed.first
      norm = transformed.second
    }
    val canvasPos = project(pos) ?: return null
    if (canvasPos.size < 3 || !canvasPos[0].isFinite() || !canvasPos[1].isFinite()) return null
    val vx = cameraPosition[0] - pos[0]
    val vy = cameraPosition[1] - pos[1]
    val vz = cameraPosition[2] - pos[2]
    val dot = vx * norm[0] + vy * norm[1] + vz * norm[2]
    val facing = dot >= 0.0 && canvasPos[2] >= -1.0 && canvasPos[2] <= 1.0
    return HotspotData(name, pos.copyOf(), norm.copyOf(), canvasPos.copyOf(), facing)
  }
}

/** Result of `<model-viewer>` `materialFromPoint` resolution for a native raycast hit. */
data class MaterialPickResult(
  val materialIndex: Int,
  val materialName: String,
)

/**
 * Resolves a raycast hit (`nodeIndex`, `primitiveIndex`) to its glTF material in [GltfSceneIndex]
 * (`materialFromPoint` parity).
 */
object MaterialPicker {
  @JvmStatic
  fun materialFromHit(
    nodeIndex: Int,
    primitiveIndex: Int = 0,
    sceneIndex: GltfSceneIndex,
  ): MaterialPickResult? {
    val mats = sceneIndex.materialsOfNode(nodeIndex)
    if (mats.isEmpty()) return null
    val matIdx = if (primitiveIndex in mats.indices) mats[primitiveIndex] else mats[0]
    if (matIdx < 0 || matIdx >= sceneIndex.materialNames.size) return null
    val name = sceneIndex.materialNames[matIdx].ifEmpty { "material_$matIdx" }
    return MaterialPickResult(matIdx, name)
  }
}
