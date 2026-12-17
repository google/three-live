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

import com.google.threelive.SceneEditCore.Doc
import com.google.threelive.SceneEditCore.arr
import com.google.threelive.SceneEditCore.fail
import com.google.threelive.SceneEditCore.int
import com.google.threelive.SceneEditCore.obj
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

/**
 * Scene edit operation (mirrors Web `op: 'replace' | 'append' | 'remove'`).
 * - [REPLACE]: the target keeps its name/transform, drops its mesh and old children, and parents
 *   the replacement's roots; the document is then compacted (Web parity).
 * - [APPEND]: add the replacement's roots under [SceneEditOptions.parent] (or the active scene
 *   root list) without reindexing anything that already exists ([SceneEditor.prepareSceneEditResult]).
 * - [REMOVE]: detach the named subtree(s) (detach-only; [SceneEditor.prepareSceneEditResult]
 *   keeps node indices stable).
 *
 * [SceneEditor] previews of append/remove may auto-compact (renumbering indices; see
 * [SceneEditAutoCompact]); use [SceneEditAutoCompact.DISABLED] to keep indices stable.
 * - [COMPACT]: receipt-only op reported by [SceneEditor.compact]; passing it to
 *   [SceneEditor.prepareSceneEditResult] throws `Unknown edit op "compact"` (Web parity).
 */
enum class SceneEditOp {
  REPLACE,
  APPEND,
  REMOVE,
  COMPACT,
}

/**
 * Auto-compaction policy for append/remove previews (Web `autoCompact`). Compaction runs when the
 * reclaimable BIN bytes reach [minWastedBytes] or [minWastedRatio] of the BIN (either one).
 */
data class SceneEditAutoCompact
@JvmOverloads
constructor(
  val enabled: Boolean = true,
  val minWastedBytes: Long = 4L * 1024 * 1024,
  val minWastedRatio: Double = 0.25,
) {
  companion object {
    /** Never compact automatically (append/remove keep every existing index stable). */
    @JvmField val DISABLED = SceneEditAutoCompact(enabled = false)
  }
}

/** Result of [SceneEditor.compactSceneDocument] (Web `SceneCompactionResult`). */
class SceneCompactionResult(
  /** Compacted GLB, or the untouched input when compaction was skipped. */
  val glb: ByteArray,
  val compacted: Boolean,
  /** BIN bytes reclaimed (4-byte padded input BIN minus compacted BIN). */
  val reclaimedBytes: Int,
  /** `Compaction skipped: …` when a reference could not be proven safe. */
  val warnings: List<String>,
)

/**
 * Local transform applied to each appended root, composed in the parent's space with the root's
 * own transform. Must be TRS-decomposable (no shear / projection).
 */
sealed class SceneEditTransform {
  /** Translation (3), unit-quaternion rotation `[x, y, z, w]` (4), and scale (3). */
  data class Trs(
    val translation: DoubleArray? = null,
    val rotation: DoubleArray? = null,
    val scale: DoubleArray? = null,
  ) : SceneEditTransform()

  /** Column-major 4x4 affine matrix (16 values). */
  data class Matrix(val values: DoubleArray) : SceneEditTransform()
}

/**
 * Constraints graded on the edited subtree in world space (Web parity): tolerances are relative
 * (`tol * max(beforeSize, 1e-6)`), `maxBounds` is an absolute world size.
 */
data class SceneEditConstraints
@JvmOverloads
constructor(
  val preserveHeightTolerance: Double? = null,
  val preserveBoundsTolerance: Double? = null,
  val preserveFootprintTolerance: Double? = null,
  val maxBounds: DoubleArray? = null,
  /** Every edited primitive must match the first material of this named node. */
  val matchMaterialOf: String? = null,
)

/**
 * Options for [SceneEditor.previewNodeEdit]. A target is required for [SceneEditOp.REPLACE] and
 * [SceneEditOp.REMOVE] ([target] and/or [targets]; empty [target] = unset); for
 * [SceneEditOp.APPEND] it is an alias for [parent].
 */
data class SceneEditOptions
@JvmOverloads
constructor(
  val target: String = "",
  val replacementTarget: String? = null,
  val preserveTransform: Boolean = true,
  val preserveTargetName: Boolean = true,
  val constraints: SceneEditConstraints? = null,
  val op: SceneEditOp = SceneEditOp.REPLACE,
  /** Append only: named node to attach under (default: active scene root list). */
  val parent: String? = null,
  /** Append only: transform composed onto each appended root. */
  val transform: SceneEditTransform? = null,
  /** Replace/append: assign a copy of this named node's first material to the new subtree. */
  val copyMaterialFrom: String? = null,
  /** Multi-target replace/remove (Web `target: string[]`); [target] is prepended when non-empty. */
  val targets: List<String> = emptyList(),
) {
  /** Every requested target name: [target] (when non-empty) followed by [targets]. */
  val allTargets: List<String>
    get() = (if (target.isEmpty()) emptyList() else listOf(target)) + targets
}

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
  /** Replace/remove: the target; append: `[parent]`, or empty for the scene root. */
  val targets: List<String>,
  val constraints: List<SceneEditConstraintResult>,
  val errors: List<String>,
  val warnings: List<String>,
  val undoDepth: Int,
  val op: SceneEditOp = SceneEditOp.REPLACE,
  /** BIN bytes reclaimed by [SceneEditor.compact] or auto-compaction (when it ran). */
  val reclaimedBytes: Int? = null,
)

/** Result of [SceneEditor.prepareSceneEditResult]. */
class PreparedSceneEdit(
  val glb: ByteArray,
  val constraints: List<SceneEditConstraintResult>,
  /** Non-fatal notes (name collisions, ignored options, empty scene). */
  val warnings: List<String>,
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
  /** Auto-compaction policy for append/remove previews (default on: 4 MiB or 25% of the BIN). */
  val autoCompact: SceneEditAutoCompact = SceneEditAutoCompact(),
) {
  private var current: ByteArray = baseGlb.copyOf()

  /** The active (accepted) GLB. Returns a defensive copy. */
  val currentGlb: ByteArray
    get() = current.copyOf()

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

  /**
   * Stages a scene edit preview without committing it to the undo stack yet. [replacementGlb] is
   * required for [SceneEditOp.REPLACE] / [SceneEditOp.APPEND] and must be null for
   * [SceneEditOp.REMOVE]. When a constraint fails nothing is published and a `REJECTED` receipt
   * (`errors = ["Edit constraints failed"]`) is returned. Invalid edits throw
   * [SceneEditException].
   */
  fun previewNodeEdit(replacementGlb: ByteArray?, options: SceneEditOptions): SceneEditReceipt {
    check(pendingPreview == null) {
      "A preview edit is already pending; accept or reject it first."
    }
    val prepared = prepareSceneEditResult(current, replacementGlb, options)
    editCounter += 1
    val receipt =
      SceneEditReceipt(
        editId = editCounter,
        revision = revision,
        status = SceneEditStatus.PREVIEW,
        applied = true,
        targets = editTargets(options),
        constraints = prepared.constraints,
        errors = emptyList(),
        warnings = prepared.warnings,
        undoDepth = undoStack.size,
        op = options.op,
      )
    if (prepared.constraints.any { !it.passed }) {
      return receipt.copy(
        status = SceneEditStatus.REJECTED,
        applied = false,
        errors = listOf("Edit constraints failed"),
      )
    }
    var glb = prepared.glb
    var rc = receipt
    // `replace` already compacts; append/remove only detach.
    if (options.op != SceneEditOp.REPLACE) {
      val warnings = ArrayList(receipt.warnings)
      val (out, reclaimed) = autoCompactSceneDocument(glb, autoCompact, warnings)
      glb = out
      rc = receipt.copy(warnings = warnings, reclaimedBytes = if (reclaimed > 0) reclaimed else null)
    }
    pendingPreview = glb to rc
    onApplyModel?.invoke(glb.copyOf())
    return rc
  }

  /**
   * Compacts the accepted GLB now (see [compactSceneDocument]). Not an undo step: undo still
   * restores the exact pre-edit GLB of the last accepted edit. Throws while a preview is pending.
   */
  fun compact(): SceneEditReceipt {
    if (pendingPreview != null) fail("Accept or reject the active preview before compacting")
    val c = compactSceneDocument(current)
    editCounter += 1
    if (c.compacted) {
      current = c.glb
      revision += 1
      onApplyModel?.invoke(current.copyOf())
    }
    return SceneEditReceipt(
      editId = editCounter,
      revision = revision,
      status = SceneEditStatus.ACCEPTED,
      applied = c.compacted,
      targets = emptyList(),
      constraints = emptyList(),
      errors = emptyList(),
      warnings = c.warnings,
      undoDepth = undoStack.size,
      op = SceneEditOp.COMPACT,
      reclaimedBytes = c.reclaimedBytes,
    )
  }

  /** Stages a [SceneEditOp.REMOVE] preview (no replacement GLB). */
  fun previewNodeEdit(options: SceneEditOptions): SceneEditReceipt = previewNodeEdit(null, options)

  /** Commits the staged preview edit, pushing the prior GLB onto the bounded undo stack. */
  fun acceptNodeEdit(): SceneEditReceipt {
    val (glb, prevReceipt) =
      checkNotNull(pendingPreview) { "No pending preview edit." }
    undoStack.addLast(current)
    while (undoStack.size > maxUndoDepth) {
      undoStack.removeFirst()
    }
    current = glb
    revision += 1
    pendingPreview = null
    return prevReceipt.copy(
      revision = revision,
      status = SceneEditStatus.ACCEPTED,
      applied = true,
      errors = emptyList(),
      undoDepth = undoStack.size,
    )
  }

  /** Discards the staged preview and restores the last accepted GLB. */
  fun rejectNodeEdit(): SceneEditReceipt {
    val (_, prevReceipt) =
      checkNotNull(pendingPreview) { "No pending preview edit." }
    pendingPreview = null
    onApplyModel?.invoke(current.copyOf())
    return prevReceipt.copy(
      revision = revision,
      status = SceneEditStatus.REJECTED,
      applied = false,
      errors = emptyList(),
      undoDepth = undoStack.size,
    )
  }

  /** Undoes the most recently accepted edit and restores the previous GLB. */
  fun undoNodeEdit(): SceneEditReceipt {
    pendingPreview = null
    check(undoStack.isNotEmpty()) { "Undo stack is empty." }
    current = undoStack.removeLast()
    revision += 1
    editCounter += 1
    onApplyModel?.invoke(current.copyOf())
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

    /** Receipt targets: replace/remove targets, or `[parent]` for append. */
    @JvmStatic
    fun editTargets(options: SceneEditOptions): List<String> {
      if (options.op == SceneEditOp.APPEND) {
        options.parent?.takeIf { it.isNotEmpty() }?.let { return listOf(it) }
      }
      return options.allTargets
    }

    /**
     * Drops nodes unreachable from every scene plus the meshes, materials, textures, images,
     * samplers, accessors, bufferViews, and BIN bytes only they used, remapping every reference
     * with the `replace` compaction code (Web `compactSceneDocument`). Rendering is unchanged;
     * indices are renumbered. Fails closed: on any unprovable reference the input is returned with
     * a warning.
     */
    @JvmStatic
    fun compactSceneDocument(glb: ByteArray): SceneCompactionResult = compactDocument(glb).first

    /** [compactSceneDocument] plus the 4-byte padded input BIN size (0 when skipped). */
    private fun compactDocument(glb: ByteArray): Pair<SceneCompactionResult, Int> =
      try {
        val doc = SceneEditCore.unpack(glb)
        val before = (doc.bin.size + 3) and 3.inv()
        if ((arr(doc.gltf["scenes"])?.size ?: 0) == 0) fail("Document has no scenes")
        SceneEditCore.assertSupportedBaseExtensions(doc.gltf)
        SceneEditCore.assertBufferViewRanges(doc)
        val counts = listCounts(doc.gltf)
        SceneEditCore.compactGltfDocument(doc)
        val reclaimed = before - doc.bin.size
        // Aliased bufferViews are repacked separately: never grow the BIN.
        if (reclaimed < 0) fail("Compaction would grow the BIN")
        // Already compact: keep the input (no renumbering, no host reload).
        if (reclaimed <= 0 && counts == listCounts(doc.gltf)) {
          SceneCompactionResult(glb, false, 0, emptyList()) to before
        } else {
          SceneCompactionResult(SceneEditCore.pack(doc), true, reclaimed, emptyList()) to before
        }
      } catch (e: Exception) {
        SceneCompactionResult(glb, false, 0, listOf("Compaction skipped: ${e.message}")) to 0
      }

    /**
     * Compacts [glb] when the reclaimable BIN bytes reach the [policy] thresholds (Web
     * `autoCompactSceneDocument`). Returns the GLB to publish and the reclaimed bytes (0 = as is).
     */
    @JvmStatic
    fun autoCompactSceneDocument(
      glb: ByteArray,
      policy: SceneEditAutoCompact,
      warnings: MutableList<String>,
    ): Pair<ByteArray, Int> {
      if (!policy.enabled) return glb to 0
      if (policy.minWastedBytes < 0 || !policy.minWastedRatio.isFinite() || policy.minWastedRatio < 0) {
        fail("Invalid autoCompact threshold")
      }
      val pre = try {
        SceneEditCore.unpack(glb)
      } catch (e: Exception) {
        null
      }
      val padded = ((pre?.bin?.size ?: 0) + 3) and 3.inv()
      fun due(w: Int) = w > 0 && (w >= policy.minWastedBytes || w >= policy.minWastedRatio * padded)
      // Cheap estimate first: skip the full compaction (and its warnings) when even the upper
      // bound stays under the thresholds.
      if (pre != null && !due(reclaimableUpperBound(pre))) return glb to 0
      val (c, _) = compactDocument(glb)
      warnings.addAll(c.warnings)
      return if (c.compacted && due(c.reclaimedBytes)) c.glb to c.reclaimedBytes else glb to 0
    }

    private fun listCounts(g: Map<String, Any?>): List<Int> =
      listOf(
        "nodes", "meshes", "materials", "textures", "images", "samplers", "accessors", "bufferViews",
        "animations", "skins", "cameras",
      ).map { arr(g[it])?.size ?: 0 }

    /**
     * Cheap upper bound of the BIN bytes compaction could reclaim (Web `reclaimableUpperBound`):
     * padded BIN minus the bufferViews provably kept by scene-attached content.
     */
    internal fun reclaimableUpperBound(doc: Doc): Int {
      val g = doc.gltf
      val live = SceneEditCore.attachedNodes(g) ?: return 0
      val bvs = HashSet<Int>()
      fun at(key: String, i: Any?): MutableMap<String, Any?>? = obj(arr(g[key])?.getOrNull(int(i) ?: -1))
      fun acc(i: Any?) {
        val a = at("accessors", i) ?: return
        val sp = obj(a["sparse"])
        for (b in listOf(a["bufferView"], obj(sp?.get("indices"))?.get("bufferView"), obj(sp?.get("values"))?.get("bufferView"))) {
          int(b)?.let { bvs.add(it) }
        }
      }
      fun accs(o: Any?) {
        obj(o)?.values?.forEach { acc(it) }
      }
      val nodes = arr(g["nodes"]) ?: emptyList<Any?>()
      for (ni in live) {
        val n = obj(nodes.getOrNull(ni)) ?: continue
        for (pAny in arr(at("meshes", n["mesh"])?.get("primitives")) ?: emptyList()) {
          val p = obj(pAny) ?: continue
          accs(p["attributes"])
          for (t in arr(p["targets"]) ?: emptyList()) accs(t)
          acc(p["indices"])
          SceneEditCore.visitMatTextures(at("materials", p["material"])) { t ->
            int(at("images", at("textures", t["index"])?.get("source"))?.get("bufferView"))?.let { bvs.add(it) }
          }
        }
        accs(obj(obj(n["extensions"])?.get("EXT_mesh_gpu_instancing"))?.get("attributes"))
        acc(at("skins", n["skin"])?.get("inverseBindMatrices"))
      }
      for (aAny in arr(g["animations"]) ?: emptyList()) {
        val a = obj(aAny) ?: continue
        for (chAny in arr(a["channels"]) ?: emptyList()) {
          val ch = obj(chAny)
          val node = obj(ch?.get("target"))?.get("node")
          if (node != null && int(node)?.let { it in live } != true) continue
          val sm = obj(arr(a["samplers"])?.getOrNull(int(ch?.get("sampler")) ?: -1))
          acc(sm?.get("input"))
          acc(sm?.get("output"))
        }
      }
      var kept = 0
      for (b in bvs) {
        val bv = at("bufferViews", b) ?: continue
        val m = SceneEditCore.meshoptExt(bv)
        if (m != null) {
          kept += int(m["byteLength"]) ?: 0
        } else if ((SceneEditCore.num(bv["buffer"]) ?: 0.0) == 0.0) {
          kept += int(bv["byteLength"]) ?: 0
        }
      }
      return ((doc.bin.size + 3) and 3.inv()) - kept
    }

    /** Back-compat wrapper returning `(glb, constraints)`; see [prepareSceneEditResult]. */
    @JvmStatic
    fun prepareSceneEdit(
      baseGlb: ByteArray,
      replacementGlb: ByteArray?,
      options: SceneEditOptions,
    ): Pair<ByteArray, List<SceneEditConstraintResult>> {
      val r = prepareSceneEditResult(baseGlb, replacementGlb, options)
      return r.glb to r.constraints
    }

    /**
     * Applies a scene edit at the glTF document level and grades constraints (line-by-line Web
     * `prepareSceneEdit` parity, including error strings). Existing indices never move for
     * append/remove; replace compacts like Web.
     */
    @JvmStatic
    fun prepareSceneEditResult(
      baseGlb: ByteArray,
      replacementGlb: ByteArray?,
      options: SceneEditOptions,
    ): PreparedSceneEdit =
      when (options.op) {
        SceneEditOp.REMOVE -> prepareRemove(baseGlb, replacementGlb, options)
        SceneEditOp.APPEND ->
          prepareAppend(baseGlb, replacementGlb ?: fail("op 'append' needs a replacement"), options)
        SceneEditOp.REPLACE -> {
          val rep = replacementGlb ?: fail("op 'replace' needs a replacement")
          if (options.parent != null || options.transform != null) {
            fail("`parent` and `transform` are only valid for op 'append'")
          }
          if (options.allTargets.isEmpty()) fail("op 'replace' needs a target")
          prepareReplace(baseGlb, rep, options)
        }
        SceneEditOp.COMPACT -> fail("Unknown edit op \"compact\"")
      }

    private fun readTol(t: Double): Double {
      if (!t.isFinite() || t < 0) fail("Invalid constraint tolerance")
      return t
    }

    private fun gradeSubtree(
      c: SceneEditConstraints,
      input: Doc,
      g: MutableMap<String, Any?>,
      after: SceneEditCore.Bounds,
      afterTargets: List<Int>,
      checks: MutableList<SceneEditConstraintResult>,
    ) {
      c.maxBounds?.let { mb ->
        if (mb.size != 3 || mb.any { !it.isFinite() || it < 0 }) fail("Invalid maxBounds constraint")
        checks.add(SceneEditConstraintResult("maxBounds", (0 until 3).all { after.size[it] <= mb[it] }))
      }
      c.matchMaterialOf?.takeIf { it.isNotEmpty() }?.let { name ->
        val refMat =
          SceneEditCore.firstMaterial(input.gltf, SceneEditCore.resolveTargets(input.gltf, listOf(name)))
        var all = true
        val meshes = arr(g["meshes"])
        for (i in SceneEditCore.collectDescendants(g, afterTargets)) {
          val n = obj(arr(g["nodes"])!![i])!!
          val mesh = obj(meshes?.getOrNull(int(n["mesh"]) ?: -1)) ?: continue
          for (p in arr(mesh["primitives"]) ?: emptyList()) {
            val mat = obj(arr(g["materials"])?.getOrNull(int(obj(p)?.get("material")) ?: -1)) ?: LinkedHashMap()
            if (!SceneEditCore.sameMaterialProps(mat, refMat)) all = false
          }
        }
        checks.add(SceneEditConstraintResult("matchMaterialOf", all))
      }
    }

    private fun assignMaterial(g: MutableMap<String, Any?>, copied: MutableMap<String, Any?>?, roots: List<Int>) {
      if (copied == null) return
      val mats = arr(g["materials"]) ?: ArrayList<Any?>().also { g["materials"] = it }
      mats.add(copied)
      val matIndex = mats.size - 1
      for (i in SceneEditCore.collectDescendants(g, roots)) {
        val n = obj(arr(g["nodes"])!![i])!!
        val mesh = obj(arr(g["meshes"])?.getOrNull(int(n["mesh"]) ?: -1)) ?: continue
        for (p in arr(mesh["primitives"]) ?: emptyList()) obj(p)?.set("material", matIndex)
      }
    }

    private fun prepareRemove(baseGlb: ByteArray, replacementGlb: ByteArray?, options: SceneEditOptions): PreparedSceneEdit {
      val base = SceneEditCore.unpack(baseGlb)
      val g = base.gltf
      SceneEditCore.assertSupportedBaseExtensions(g)
      val warnings = ArrayList<String>()
      if (replacementGlb != null) fail("op 'remove' does not take a replacement")
      if (options.allTargets.isEmpty()) fail("op 'remove' needs a target")
      val selected = SceneEditCore.resolveTargets(g, options.allTargets)
      val attached = SceneEditCore.attachedNodes(g)
      for (i in selected) {
        if (attached != null && i !in attached) {
          fail("Target \"${obj(arr(g["nodes"])!![i])!!["name"]}\" is not attached to a scene")
        }
      }
      SceneEditCore.assertNoOverlap(g, selected)
      val affected = SceneEditCore.collectDescendants(g, selected)
      SceneEditCore.assertSafeEditSubtree(g, affected, emptySet())
      for (sk in arr(g["skins"]) ?: emptyList()) {
        val skin = obj(sk) ?: continue
        if ((arr(skin["joints"]) ?: emptyList()).any { int(it)?.let { j -> j in affected } == true } ||
          int(skin["skeleton"])?.let { it in affected } == true) {
          fail("Edit detaches skin joints")
        }
      }
      SceneEditCore.assertNodesUnreferenced(g, affected)
      if (options.constraints != null) warnings.add("\"constraints\" is ignored for op 'remove'")
      if (!options.copyMaterialFrom.isNullOrEmpty()) warnings.add("\"copyMaterialFrom\" is ignored for op 'remove'")
      if (options.parent != null) warnings.add("\"parent\" is ignored for op 'remove'")
      if (options.transform != null) warnings.add("\"transform\" is ignored for op 'remove'")
      if (!options.replacementTarget.isNullOrEmpty()) warnings.add("\"replacementTarget\" is ignored for op 'remove'")
      if (!options.preserveTransform) warnings.add("\"preserveTransform\" is ignored for op 'remove'")
      if (!options.preserveTargetName) warnings.add("\"preserveTargetName\" is ignored for op 'remove'")
      val removed = selected.toSet()
      for (nAny in arr(g["nodes"]) ?: emptyList()) {
        val n = obj(nAny) ?: continue
        val ch = arr(n["children"]) ?: continue
        val kept = ch.filter { int(it)?.let { c -> c in removed } != true }
        if (kept.isEmpty()) n.remove("children") else n["children"] = kept.toMutableList()
      }
      for (sAny in arr(g["scenes"]) ?: emptyList()) {
        val s = obj(sAny) ?: continue
        val sn = arr(s["nodes"]) ?: continue
        s["nodes"] = sn.filter { int(it)?.let { c -> c in removed } != true }.toMutableList()
      }
      if (!SceneEditCore.activeSceneHasMesh(g)) warnings.add("Removal leaves the active scene without meshes")
      return PreparedSceneEdit(SceneEditCore.pack(base), emptyList(), warnings)
    }

    private fun prepareAppend(baseGlb: ByteArray, replacementGlb: ByteArray, options: SceneEditOptions): PreparedSceneEdit {
      val input = SceneEditCore.unpack(baseGlb)
      val base = SceneEditCore.unpack(baseGlb)
      val candidate = SceneEditCore.unpack(replacementGlb)
      val g = base.gltf
      val warnings = ArrayList<String>()
      SceneEditCore.assertSupportedBaseExtensions(g)
      val transform = SceneEditCore.validateTransform(options.transform)

      var parentName = options.parent
      val t = options.allTargets
      if (t.isNotEmpty()) {
        if (t.size != 1 || (parentName != null && parentName != t[0])) {
          fail("op 'append' takes a single `parent` (`target` is an alias)")
        }
        parentName = t[0]
      }
      var parentIdx: Int? = null
      if (parentName != null) {
        val p = SceneEditCore.resolveTargets(g, listOf(parentName))[0]
        val attached = SceneEditCore.attachedNodes(g)
        if (attached != null && p !in attached) fail("Parent \"$parentName\" is not attached to a scene")
        // TRS animation on the parent is fine: appended content follows it.
        SceneEditCore.assertSafeEditSubtree(g, setOf(p), setOf(p))
        parentIdx = p
      }
      if (!options.preserveTransform) warnings.add("\"preserveTransform\" is ignored for op 'append'")
      if (!options.preserveTargetName) warnings.add("\"preserveTargetName\" is ignored for op 'append'")

      SceneEditCore.assertReplacementSupported(g, candidate.gltf)
      SceneEditCore.assertBufferViewRanges(base)
      val copied = options.copyMaterialFrom?.takeIf { it.isNotEmpty() }?.let {
        SceneEditCore.clone(SceneEditCore.firstMaterial(g, SceneEditCore.resolveTargets(g, listOf(it))))
      }

      // Prune the replacement to the chosen roots (reindexes the replacement only).
      val r = candidate.gltf
      val pruneRoots: List<Int> =
        if (!options.replacementTarget.isNullOrEmpty()) {
          SceneEditCore.resolveTargets(r, listOf(options.replacementTarget))
        } else {
          val scene = obj(arr(r["scenes"])?.getOrNull(int(r["scene"] ?: 0.0) ?: -1))
          (arr(scene?.get("nodes")) ?: emptyList()).map { int(it) ?: fail("Invalid node reference") }
        }
      if (pruneRoots.isEmpty()) fail("Replacement has no scene roots")
      SceneEditCore.assertNoOverlap(r, pruneRoots)
      r["scenes"] = mutableListOf<Any?>(linkedMapOf<String, Any?>("nodes" to pruneRoots.toMutableList<Any?>()))
      r["scene"] = 0
      SceneEditCore.compactGltfDocument(candidate)
      val roots = (arr(obj(arr(r["scenes"])!![0])!!["nodes"]) ?: emptyList()).map { int(it)!! }
      val repFallback = obj(arr(r["buffers"])?.getOrNull(1))
      val baseFallback = obj(arr(g["buffers"])?.getOrNull(1))

      val offset = SceneEditCore.mergeReplacementResources(base, candidate)
      val nodeOffset = offset["nodes"]!!
      val newRoots = roots.map { it + nodeOffset }

      if (baseFallback != null || repFallback != null) {
        val baseLen = if (baseFallback != null) ((SceneEditCore.num(baseFallback["byteLength"]) ?: 0.0).toInt() + 3) and -4 else 0
        var repLen = 0
        val bvs = arr(g["bufferViews"])!!
        for (k in offset["bufferViews"]!! until bvs.size) {
          val bv = obj(bvs[k]) ?: continue
          val ext = obj(bv["extensions"])
          val isMeshopt = ext?.containsKey("KHR_meshopt_compression") == true || ext?.containsKey("EXT_meshopt_compression") == true
          if (isMeshopt && (SceneEditCore.num(bv["buffer"]) ?: 0.0) == 1.0) {
            val off = (int(bv["byteOffset"] ?: 0.0) ?: 0) + baseLen
            bv["byteOffset"] = off
            repLen = max(repLen, off + (int(bv["byteLength"] ?: 0.0) ?: 0))
          }
        }
        val fb = SceneEditCore.clone(baseFallback ?: repFallback!!)
        fb["byteLength"] = max(baseLen, repLen)
        arr(g["buffers"])!!.add(fb)
      }

      val nodes = arr(g["nodes"])!!
      if (transform != null) for (i in newRoots) SceneEditCore.applyAppendTransform(obj(nodes[i])!!, transform)
      if (parentIdx != null) {
        val parent = obj(nodes[parentIdx])!!
        parent["children"] = ((arr(parent["children"]) ?: emptyList()) + newRoots).toMutableList()
      } else {
        val scenes = arr(g["scenes"]) ?: ArrayList<Any?>().also { g["scenes"] = it }
        val si = if (g.containsKey("scene")) int(g["scene"]) ?: -1 else 0
        if (scenes.isEmpty() && si == 0) scenes.add(LinkedHashMap<String, Any?>())
        val scene = obj(scenes.getOrNull(si)) ?: fail("Invalid active scene")
        scene["nodes"] = ((arr(scene["nodes"]) ?: emptyList()) + newRoots).toMutableList()
        if (!g.containsKey("scene")) g["scene"] = si
      }
      assignMaterial(g, copied, newRoots)

      val existing = HashSet<String>()
      val attached = SceneEditCore.attachedNodes(g)
      for (i in 0 until nodeOffset) {
        val name = obj(nodes[i])?.get("name") as? String ?: continue
        if (attached == null || i in attached) existing.add(name)
      }
      // Collisions with existing nodes first, then duplicates inside the appended set.
      val collisions = LinkedHashSet<String>()
      val dupes = LinkedHashSet<String>()
      val seenNames = HashSet<String>()
      for (i in SceneEditCore.collectDescendants(g, newRoots).sorted()) {
        val name = obj(nodes[i])?.get("name") as? String ?: continue
        if (name in existing) collisions.add(name) else if (name in seenNames) dupes.add(name)
        seenNames.add(name)
      }
      for (name in collisions) {
        warnings.add("Appended node name \"$name\" duplicates an existing node; targeting \"$name\" by name is now ambiguous")
      }
      for (name in dupes) {
        warnings.add("Appended node name \"$name\" is used by more than one appended node; targeting \"$name\" by name is now ambiguous")
      }

      val after = SceneEditCore.computeSubtreeBounds(base, newRoots)
      val checks = ArrayList<SceneEditConstraintResult>()
      options.constraints?.let { c ->
        if (c.preserveHeightTolerance != null) warnings.add("Constraint \"preserveHeight\" is ignored for op 'append'")
        if (c.preserveBoundsTolerance != null) warnings.add("Constraint \"preserveBounds\" is ignored for op 'append'")
        if (c.preserveFootprintTolerance != null) warnings.add("Constraint \"preserveFootprint\" is ignored for op 'append'")
        gradeSubtree(c, input, g, after, newRoots, checks)
      }
      return PreparedSceneEdit(SceneEditCore.pack(base), checks, warnings)
    }

    private fun prepareReplace(baseGlb: ByteArray, replacementGlb: ByteArray, options: SceneEditOptions): PreparedSceneEdit {
      val input = SceneEditCore.unpack(baseGlb)
      val base = SceneEditCore.unpack(baseGlb)
      val candidate = SceneEditCore.unpack(replacementGlb)
      val g = base.gltf
      val r = candidate.gltf
      SceneEditCore.assertSupportedBaseExtensions(g)
      val targetNames = options.allTargets
      val selected = SceneEditCore.resolveTargets(g, targetNames)
      val attached = SceneEditCore.attachedNodes(g)
      for (i in selected) {
        if (attached != null && i !in attached) {
          fail("Target \"${obj(arr(g["nodes"])!![i])!!["name"]}\" is not attached to a scene")
        }
      }
      val selectedSet = selected.toSet()
      val affected = SceneEditCore.collectDescendants(g, selected)
      SceneEditCore.assertSafeEditSubtree(g, affected, selectedSet)
      SceneEditCore.assertNoOverlap(g, selected)
      SceneEditCore.assertReplacementSupported(g, r)

      val copied = options.copyMaterialFrom?.takeIf { it.isNotEmpty() }?.let {
        SceneEditCore.clone(SceneEditCore.firstMaterial(g, SceneEditCore.resolveTargets(g, listOf(it))))
      }
      val roots: List<Int> =
        if (!options.replacementTarget.isNullOrEmpty()) {
          SceneEditCore.resolveTargets(r, listOf(options.replacementTarget))
        } else {
          val scene = obj(arr(r["scenes"])?.getOrNull(int(r["scene"] ?: 0.0) ?: -1))
          (arr(scene?.get("nodes")) ?: emptyList()).map { int(it) ?: fail("Invalid node reference") }
        }
      if (roots.isEmpty()) fail("Replacement has no scene roots")
      // Every root must be a real replacement node (no aliasing base nodes / cycles).
      SceneEditCore.collectDescendants(r, roots)

      val offset = SceneEditCore.mergeReplacementResources(base, candidate)
      val nodes = arr(g["nodes"])!!
      val repNodeCount = arr(r["nodes"])!!.size
      val repNodes = nodes.subList(offset["nodes"]!!, offset["nodes"]!! + repNodeCount).map { SceneEditCore.clone(obj(it) ?: fail("Invalid node reference")) }
      val inserted = ArrayList<List<Int>>()
      for (i in selected) {
        val node = obj(nodes[i])!!
        node.remove("mesh")
        var nodeOffset = offset["nodes"]!!
        if (i != selected[0]) {
          nodeOffset = nodes.size
          for (cl in repNodes) {
            val clone = SceneEditCore.clone(cl)
            arr(clone["children"])?.let { ch ->
              clone["children"] = ch.map { int(it)!! - offset["nodes"]!! + nodeOffset }.toMutableList<Any?>()
            }
            nodes.add(clone)
          }
        }
        val kids = roots.map { it + nodeOffset }
        node["children"] = kids.toMutableList<Any?>()
        inserted.add(kids)
        if (options.preserveTargetName) {
          for (root in kids) {
            val rn = obj(nodes[root])!!
            if (rn["name"] == node["name"]) rn.remove("name")
          }
        }
        if (!options.preserveTransform) {
          for (k in listOf("matrix", "translation", "rotation", "scale")) node.remove(k)
        }
        if (!options.preserveTargetName && roots.size == 1) {
          val nextName = obj(arr(r["nodes"])!![roots[0]])!!["name"]
          if (nextName == null) node.remove("name") else node["name"] = nextName
          obj(nodes[kids[0]])!!.remove("name")
        }
      }
      if (copied != null) {
        val mats = arr(g["materials"]) ?: ArrayList<Any?>().also { g["materials"] = it }
        mats.add(copied)
        val matIndex = mats.size - 1
        for (list in inserted) {
          for (i in SceneEditCore.collectDescendants(g, list)) {
            val mesh = obj(arr(g["meshes"])?.getOrNull(int(obj(nodes[i])!!["mesh"]) ?: -1)) ?: continue
            for (p in arr(mesh["primitives"]) ?: emptyList()) obj(p)?.set("material", matIndex)
          }
        }
      }

      val nodeRemap = SceneEditCore.compactGltfDocument(base, selectedSet)
      val afterTargets = selected.map { nodeRemap[it] ?: fail("Invalid node reference") }
      val after = SceneEditCore.computeSubtreeBounds(base, afterTargets)
      val checks = ArrayList<SceneEditConstraintResult>()
      val c = options.constraints
      if (c != null) {
        val before = SceneEditCore.computeSubtreeBounds(input, SceneEditCore.resolveTargets(input.gltf, targetNames))
        fun placement(ax: Int, tol: Double): Boolean {
          val scale = max(before.size[ax], 1e-6)
          return abs(after.min[ax] - before.min[ax]) <= tol * scale && abs(after.max[ax] - before.max[ax]) <= tol * scale
        }
        c.preserveHeightTolerance?.let {
          val tol = readTol(it)
          checks.add(SceneEditConstraintResult("preserveHeight", abs(after.size[1] - before.size[1]) <= tol * max(before.size[1], 1e-6)))
        }
        c.preserveBoundsTolerance?.let {
          val tol = readTol(it)
          checks.add(SceneEditConstraintResult("preserveBounds", (0 until 3).all { ax -> placement(ax, tol) }))
        }
        c.preserveFootprintTolerance?.let {
          val tol = readTol(it)
          checks.add(SceneEditConstraintResult("preserveFootprint",
            listOf(0, 2).all { ax -> placement(ax, tol) } && abs(after.min[1] - before.min[1]) <= tol * max(before.size[1], 1e-6)))
        }
        gradeSubtree(c, input, g, after, afterTargets, checks)
      }
      return PreparedSceneEdit(SceneEditCore.pack(base), checks, emptyList())
    }
  }
}
