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

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Status of a [SceneEditor] operation (mirrors `three-live/src/plugins/edits.ts`). */
enum class SceneEditStatus {
  PREVIEW,
  ACCEPTED,
  REJECTED,
  UNDONE,
}

/** Geometric constraints graded when splicing a replacement subtree. */
data class SceneEditConstraints(
  val preserveHeightTolerance: Double? = null,
  val preserveBoundsTolerance: Double? = null,
  val preserveFootprintTolerance: Double? = null,
  val maxBounds: DoubleArray? = null,
)

/** Options for [SceneEditor.previewNodeEdit]. */
data class SceneEditOptions(
  val target: String,
  val replacementTarget: String? = null,
  val preserveTransform: Boolean = true,
  val preserveTargetName: Boolean = true,
  val constraints: SceneEditConstraints? = null,
)

/** Individual constraint check result. */
data class SceneEditConstraintResult(
  val name: String,
  val passed: Boolean,
)

/** Receipt returned by `previewNodeEdit`, `acceptNodeEdit`, `rejectNodeEdit`, and `undoNodeEdit`. */
data class SceneEditReceipt(
  val editId: Int,
  val revision: Int,
  val status: SceneEditStatus,
  val applied: Boolean,
  val targets: List<String>,
  val constraints: List<SceneEditConstraintResult>,
  val errors: List<String>,
  val warnings: List<String>,
  val undoDepth: Int,
)

/**
 * Native sub-node GLB subtree editor with preview/accept/reject staging, constraint grading, and
 * bounded undo (cross-platform parity with `three-live/edits`).
 */
class SceneEditor
@JvmOverloads
constructor(
  baseGlb: ByteArray,
  maxUndoDepth: Int = DEFAULT_UNDO_DEPTH,
) {
  var currentGlb: ByteArray = baseGlb.copyOf()
    private set

  var revision: Int = 0
    private set

  val maxUndoDepth: Int = max(1, min(MAX_UNDO_DEPTH_LIMIT, maxUndoDepth))

  private var editCounter: Int = 0
  private val undoStack = ArrayDeque<ByteArray>()
  private var pendingPreview: Pair<ByteArray, SceneEditReceipt>? = null

  /** Optional host callback invoked whenever the active GLB changes (preview, reject, undo). */
  var onApplyModel: ((ByteArray) -> Unit)? = null

  val undoDepth: Int
    get() = undoStack.size

  val hasPendingPreview: Boolean
    get() = pendingPreview != null

  /** Stages a subtree replacement preview without committing it to the undo stack yet. */
  fun previewNodeEdit(replacementGlb: ByteArray, options: SceneEditOptions): SceneEditReceipt {
    check(pendingPreview == null) {
      "A preview edit is already pending; accept or reject it first."
    }
    val (merged, constraints) = prepareSceneEdit(currentGlb, replacementGlb, options)
    editCounter += 1
    val receipt =
      SceneEditReceipt(
        editId = editCounter,
        revision = revision,
        status = SceneEditStatus.PREVIEW,
        applied = true,
        targets = listOf(options.target),
        constraints = constraints,
        errors = emptyList(),
        warnings = emptyList(),
        undoDepth = undoStack.size,
      )
    pendingPreview = merged to receipt
    onApplyModel?.invoke(merged)
    return receipt
  }

  /** Commits the staged preview edit, pushing the prior GLB onto the bounded undo stack. */
  fun acceptNodeEdit(): SceneEditReceipt {
    val (glb, prevReceipt) =
      checkNotNull(pendingPreview) { "No pending preview edit." }
    undoStack.addLast(currentGlb)
    while (undoStack.size > maxUndoDepth) {
      undoStack.removeFirst()
    }
    currentGlb = glb
    revision += 1
    pendingPreview = null
    return SceneEditReceipt(
      editId = prevReceipt.editId,
      revision = revision,
      status = SceneEditStatus.ACCEPTED,
      applied = true,
      targets = prevReceipt.targets,
      constraints = prevReceipt.constraints,
      errors = emptyList(),
      warnings = emptyList(),
      undoDepth = undoStack.size,
    )
  }

  /** Discards the staged preview and restores the last accepted GLB. */
  fun rejectNodeEdit(): SceneEditReceipt {
    val (_, prevReceipt) =
      checkNotNull(pendingPreview) { "No pending preview edit." }
    pendingPreview = null
    onApplyModel?.invoke(currentGlb)
    return SceneEditReceipt(
      editId = prevReceipt.editId,
      revision = revision,
      status = SceneEditStatus.REJECTED,
      applied = false,
      targets = prevReceipt.targets,
      constraints = prevReceipt.constraints,
      errors = emptyList(),
      warnings = emptyList(),
      undoDepth = undoStack.size,
    )
  }

  /** Undoes the most recently accepted edit and restores the previous GLB. */
  fun undoNodeEdit(): SceneEditReceipt {
    pendingPreview = null
    check(undoStack.isNotEmpty()) { "Undo stack is empty." }
    currentGlb = undoStack.removeLast()
    revision += 1
    editCounter += 1
    onApplyModel?.invoke(currentGlb)
    return SceneEditReceipt(
      editId = editCounter,
      revision = revision,
      status = SceneEditStatus.UNDONE,
      applied = true,
      targets = emptyList(),
      constraints = emptyList(),
      errors = emptyList(),
      warnings = emptyList(),
      undoDepth = undoStack.size,
    )
  }

  companion object {
    const val MAX_GLB_BYTES = 64 * 1024 * 1024
    const val MAX_JSON_BYTES = 4 * 1024 * 1024
    const val DEFAULT_UNDO_DEPTH = 8
    const val MAX_UNDO_DEPTH_LIMIT = 16

    @Suppress("UNCHECKED_CAST")
    private fun mutableMap(v: Any?): MutableMap<String, Any?> =
      when (v) {
        is Map<*, *> -> {
          val out = LinkedHashMap<String, Any?>()
          for ((k, vv) in v) if (k is String) out[k] = deepMutable(vv)
          out
        }
        else -> LinkedHashMap()
      }

    private fun mutableList(v: Any?): MutableList<Any?> =
      when (v) {
        is List<*> -> v.mapTo(ArrayList(v.size)) { deepMutable(it) }
        else -> ArrayList()
      }

    private fun deepMutable(v: Any?): Any? =
      when (v) {
        is Map<*, *> -> mutableMap(v)
        is List<*> -> mutableList(v)
        else -> v
      }

    private fun asInt(v: Any?): Int? = (v as? Number)?.toInt()

    @JvmStatic
    fun prepareSceneEdit(
      baseGlb: ByteArray,
      replacementGlb: ByteArray,
      options: SceneEditOptions,
    ): Pair<ByteArray, List<SceneEditConstraintResult>> {
      val (baseJsonRaw, baseBinRaw) = unpackGlb(baseGlb)
      val (repJsonRaw, repBin) = unpackGlb(replacementGlb)
      val baseJson = mutableMap(baseJsonRaw)
      val repJson = mutableMap(repJsonRaw)

      val baseNodes = mutableList(baseJson["nodes"])
      val repNodes = mutableList(repJson["nodes"])

      val matches = ArrayList<Int>()
      for (i in baseNodes.indices) {
        val node = baseNodes[i] as? Map<*, *> ?: continue
        if (node["name"] == options.target) matches.add(i)
      }
      require(matches.isNotEmpty()) { "Target node not found: ${options.target}" }
      require(matches.size == 1) { "Target node name is ambiguous: ${options.target}" }
      val targetIdx = matches[0]

      val repRootIdx =
        if (!options.replacementTarget.isNullOrEmpty()) {
          val idx =
            repNodes.indexOfFirst { (it as? Map<*, *>)?.get("name") == options.replacementTarget }
          require(idx >= 0) { "Target node not found: ${options.replacementTarget}" }
          idx
        } else {
          val meshNode = repNodes.indexOfFirst { (it as? Map<*, *>)?.get("mesh") != null }
          when {
            meshNode >= 0 -> meshNode
            repNodes.isNotEmpty() -> 0
            else -> throw IllegalArgumentException("Replacement GLB contains no nodes")
          }
        }

      // Grade geometric constraints before splicing.
      val baseExtent = nodeMeshExtent(baseJson, targetIdx)
      val repExtent = nodeMeshExtent(repJson, repRootIdx)
      val constraintResults = ArrayList<SceneEditConstraintResult>()
      val c = options.constraints
      if (c != null && repExtent != null) {
        c.preserveHeightTolerance?.let { tol ->
          if (baseExtent != null) {
            constraintResults.add(
              SceneEditConstraintResult("preserveHeight", abs(repExtent[1] - baseExtent[1]) <= tol)
            )
          }
        }
        c.preserveBoundsTolerance?.let { tol ->
          if (baseExtent != null) {
            val ok =
              abs(repExtent[0] - baseExtent[0]) <= tol &&
                abs(repExtent[1] - baseExtent[1]) <= tol &&
                abs(repExtent[2] - baseExtent[2]) <= tol
            constraintResults.add(SceneEditConstraintResult("preserveBounds", ok))
          }
        }
        c.preserveFootprintTolerance?.let { tol ->
          if (baseExtent != null) {
            val ok =
              abs(repExtent[0] - baseExtent[0]) <= tol &&
                abs(repExtent[2] - baseExtent[2]) <= tol
            constraintResults.add(SceneEditConstraintResult("preserveFootprint", ok))
          }
        }
        c.maxBounds?.let { mb ->
          if (mb.size >= 3) {
            val ok = repExtent[0] <= mb[0] && repExtent[1] <= mb[1] && repExtent[2] <= mb[2]
            constraintResults.add(SceneEditConstraintResult("maxBounds", ok))
          }
        }
      }

      // Pad base BIN to 4 bytes and append replacement BIN.
      val paddedBaseLen = (baseBinRaw.size + 3) and -4
      val paddedRepLen = (repBin.size + 3) and -4
      val mergedBin = ByteArray(paddedBaseLen + paddedRepLen)
      System.arraycopy(baseBinRaw, 0, mergedBin, 0, baseBinRaw.size)
      System.arraycopy(repBin, 0, mergedBin, paddedBaseLen, repBin.size)
      val binByteOffset = paddedBaseLen

      val baseBvs = mutableList(baseJson["bufferViews"])
      val bvBase = baseBvs.size
      for (rawBv in mutableList(repJson["bufferViews"])) {
        val bv = mutableMap(rawBv)
        val oldOff = asInt(bv["byteOffset"]) ?: 0
        bv["buffer"] = 0
        bv["byteOffset"] = oldOff + binByteOffset
        baseBvs.add(bv)
      }
      baseJson["bufferViews"] = baseBvs
      baseJson["buffers"] = listOf(mapOf("byteLength" to mergedBin.size))

      val baseAccs = mutableList(baseJson["accessors"])
      val accBase = baseAccs.size
      for (rawAcc in mutableList(repJson["accessors"])) {
        val acc = mutableMap(rawAcc)
        asInt(acc["bufferView"])?.let { acc["bufferView"] = it + bvBase }
        baseAccs.add(acc)
      }
      baseJson["accessors"] = baseAccs

      val baseMats = mutableList(baseJson["materials"])
      val matBase = baseMats.size
      for (rawMat in mutableList(repJson["materials"])) {
        baseMats.add(mutableMap(rawMat))
      }
      if (baseMats.isNotEmpty()) baseJson["materials"] = baseMats

      val baseMeshes = mutableList(baseJson["meshes"])
      val meshBase = baseMeshes.size
      for (rawMesh in mutableList(repJson["meshes"])) {
        val mesh = mutableMap(rawMesh)
        val prims = mutableList(mesh["primitives"])
        val newPrims = ArrayList<Any?>(prims.size)
        for (rawPrim in prims) {
          val p = mutableMap(rawPrim)
          val attrs = mutableMap(p["attributes"])
          val newAttrs = LinkedHashMap<String, Any?>()
          for ((k, v) in attrs) {
            asInt(v)?.let { newAttrs[k] = it + accBase }
          }
          p["attributes"] = newAttrs
          asInt(p["indices"])?.let { p["indices"] = it + accBase }
          asInt(p["material"])?.let { p["material"] = it + matBase }
          newPrims.add(p)
        }
        mesh["primitives"] = newPrims
        baseMeshes.add(mesh)
      }
      baseJson["meshes"] = baseMeshes

      val mergedTarget = mutableMap(baseNodes[targetIdx])
      val repNode = mutableMap(repNodes[repRootIdx])
      val repMeshIdx = asInt(repNode["mesh"])
      if (repMeshIdx != null) {
        mergedTarget["mesh"] = repMeshIdx + meshBase
      } else {
        mergedTarget.remove("mesh")
      }
      if (!options.preserveTransform) {
        for (k in listOf("translation", "rotation", "scale", "matrix")) {
          if (repNode.containsKey(k)) mergedTarget[k] = repNode[k] else mergedTarget.remove(k)
        }
      }
      if (!options.preserveTargetName) {
        (repNode["name"] as? String)?.let { mergedTarget["name"] = it }
      }
      baseNodes[targetIdx] = mergedTarget
      baseJson["nodes"] = baseNodes

      return packGlb(baseJson, mergedBin) to constraintResults
    }

    private fun nodeMeshExtent(gltf: Map<String, Any?>, nodeIndex: Int): DoubleArray? {
      val nodes = gltf["nodes"] as? List<*> ?: return null
      val node = nodes.getOrNull(nodeIndex) as? Map<*, *> ?: return null
      val meshIdx = asInt(node["mesh"]) ?: return null
      val meshes = gltf["meshes"] as? List<*> ?: return null
      val mesh = meshes.getOrNull(meshIdx) as? Map<*, *> ?: return null
      val prims = mesh["primitives"] as? List<*> ?: return null
      val accessors = gltf["accessors"] as? List<*> ?: return null

      var minX = Double.POSITIVE_INFINITY
      var minY = Double.POSITIVE_INFINITY
      var minZ = Double.POSITIVE_INFINITY
      var maxX = Double.NEGATIVE_INFINITY
      var maxY = Double.NEGATIVE_INFINITY
      var maxZ = Double.NEGATIVE_INFINITY
      var found = false
      for (p in prims) {
        val attrs = (p as? Map<*, *>)?.get("attributes") as? Map<*, *> ?: continue
        val posIdx = asInt(attrs["POSITION"]) ?: continue
        val acc = accessors.getOrNull(posIdx) as? Map<*, *> ?: continue
        val mn = acc["min"] as? List<*> ?: continue
        val mx = acc["max"] as? List<*> ?: continue
        if (mn.size < 3 || mx.size < 3) continue
        val compType = asInt(acc["componentType"]) ?: 5126
        val isNorm = acc["normalized"] == true
        val x0 = GltfSceneIndex.denormalizeAccessorValue((mn[0] as Number).toDouble(), compType, isNorm)
        val y0 = GltfSceneIndex.denormalizeAccessorValue((mn[1] as Number).toDouble(), compType, isNorm)
        val z0 = GltfSceneIndex.denormalizeAccessorValue((mn[2] as Number).toDouble(), compType, isNorm)
        val x1 = GltfSceneIndex.denormalizeAccessorValue((mx[0] as Number).toDouble(), compType, isNorm)
        val y1 = GltfSceneIndex.denormalizeAccessorValue((mx[1] as Number).toDouble(), compType, isNorm)
        val z1 = GltfSceneIndex.denormalizeAccessorValue((mx[2] as Number).toDouble(), compType, isNorm)
        minX = min(minX, min(x0, x1))
        minY = min(minY, min(y0, y1))
        minZ = min(minZ, min(z0, z1))
        maxX = max(maxX, max(x0, x1))
        maxY = max(maxY, max(y0, y1))
        maxZ = max(maxZ, max(z0, z1))
        found = true
      }
      return if (found) doubleArrayOf(maxX - minX, maxY - minY, maxZ - minZ) else null
    }

    private fun unpackGlb(bytes: ByteArray): Pair<Map<String, Any?>, ByteArray> {
      require(bytes.size in 20..MAX_GLB_BYTES) { "GLB size out of bounds" }
      val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
      require(bb.getInt(0) == 0x46546C67 && bb.getInt(4) == 2) { "Bad GLB v2 header" }
      val jsonLen = bb.getInt(12)
      val jsonType = bb.getInt(16)
      require(jsonType == 0x4E4F534A && jsonLen in 1..MAX_JSON_BYTES && 20 + jsonLen <= bytes.size) {
        "Invalid JSON chunk"
      }
      val jsonStr = String(bytes, 20, jsonLen, Charsets.UTF_8)
      val root =
        requireNotNull(MiniJson.asMap(MiniJson.parse(jsonStr))) { "JSON root is not an object" }
      val binHeaderOffset = 20 + jsonLen
      var bin = ByteArray(0)
      if (binHeaderOffset + 8 <= bytes.size) {
        val binLen = bb.getInt(binHeaderOffset)
        val binType = bb.getInt(binHeaderOffset + 4)
        if (binType == 0x004E4942 && binHeaderOffset + 8 + binLen <= bytes.size) {
          bin = bytes.copyOfRange(binHeaderOffset + 8, binHeaderOffset + 8 + binLen)
        }
      }
      return root to bin
    }

    private fun packGlb(json: Map<String, Any?>, bin: ByteArray): ByteArray {
      val rawJson = MiniJson.stringify(json).toByteArray(Charsets.UTF_8)
      val paddedJsonLen = (rawJson.size + 3) and -4
      val paddedBinLen = (bin.size + 3) and -4
      val hasBin = paddedBinLen > 0
      val totalLen = 12 + 8 + paddedJsonLen + (if (hasBin) 8 + paddedBinLen else 0)
      val out = ByteArray(totalLen)
      val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
      bb.putInt(0, 0x46546C67)
      bb.putInt(4, 2)
      bb.putInt(8, totalLen)
      bb.putInt(12, paddedJsonLen)
      bb.putInt(16, 0x4E4F534A)
      System.arraycopy(rawJson, 0, out, 20, rawJson.size)
      for (i in rawJson.size until paddedJsonLen) out[20 + i] = 0x20
      if (hasBin) {
        val binOff = 20 + paddedJsonLen
        bb.putInt(binOff, paddedBinLen)
        bb.putInt(binOff + 4, 0x004E4942)
        System.arraycopy(bin, 0, out, binOff + 8, bin.size)
      }
      return out
    }
  }
}
