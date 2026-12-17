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
import kotlin.math.sqrt

/** Status of a [SceneEditor] operation (mirrors `three-live/src/plugins/edits.ts`). */
enum class SceneEditStatus {
  PREVIEW,
  ACCEPTED,
  REJECTED,
  UNDONE,
}

/**
 * Scene edit operation (mirrors Web `op: 'replace' | 'append' | 'remove'`).
 * - [REPLACE]: splice the replacement's roots under the named target (target mesh dropped).
 * - [APPEND]: add the replacement's roots under [SceneEditOptions.parent] (or the active scene
 *   root list) without reindexing existing nodes.
 * - [REMOVE]: detach the named subtree (detach-only; node indices stay stable).
 */
enum class SceneEditOp {
  REPLACE,
  APPEND,
  REMOVE,
}

/**
 * Local transform applied to each appended root, composed in the parent's space with the root's
 * own transform (see [SceneEditor.prepareSceneEditResult]).
 */
sealed class SceneEditTransform {
  /** Translation (3), unit-quaternion rotation `[x, y, z, w]` (4), and scale (3). */
  data class Trs(
    val translation: DoubleArray? = null,
    val rotation: DoubleArray? = null,
    val scale: DoubleArray? = null,
  ) : SceneEditTransform()

  /** Column-major 4x4 matrix (16 values). */
  data class Matrix(val values: DoubleArray) : SceneEditTransform()
}

/** Geometric constraints graded when splicing a replacement subtree. */
data class SceneEditConstraints(
  val preserveHeightTolerance: Double? = null,
  val preserveBoundsTolerance: Double? = null,
  val preserveFootprintTolerance: Double? = null,
  val maxBounds: DoubleArray? = null,
  /** Every edited primitive must match the first material of this named node. */
  val matchMaterialOf: String? = null,
)

/**
 * Options for [SceneEditor.previewNodeEdit]. [target] is required for [SceneEditOp.REPLACE] and
 * [SceneEditOp.REMOVE]; for [SceneEditOp.APPEND] it is an alias for [parent].
 */
data class SceneEditOptions(
  val target: String? = null,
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
  /** Replace/remove: the target; append: `[parent]`, or empty for the scene root. */
  val targets: List<String>,
  val constraints: List<SceneEditConstraintResult>,
  val errors: List<String>,
  val warnings: List<String>,
  val undoDepth: Int,
  val op: SceneEditOp = SceneEditOp.REPLACE,
)

/** Result of [SceneEditor.prepareSceneEditResult]. */
class PreparedSceneEdit(
  val glb: ByteArray,
  val constraints: List<SceneEditConstraintResult>,
  /** Non-fatal notes (name collisions, ignored constraints, empty scene). */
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

  /**
   * Stages a scene edit preview without committing it to the undo stack yet. [replacementGlb] is
   * required for [SceneEditOp.REPLACE] / [SceneEditOp.APPEND] and must be null for
   * [SceneEditOp.REMOVE].
   */
  fun previewNodeEdit(replacementGlb: ByteArray?, options: SceneEditOptions): SceneEditReceipt {
    check(pendingPreview == null) {
      "A preview edit is already pending; accept or reject it first."
    }
    val prepared = prepareSceneEditResult(currentGlb, replacementGlb, options)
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
    pendingPreview = prepared.glb to receipt
    onApplyModel?.invoke(prepared.glb)
    return receipt
  }

  /** Stages a [SceneEditOp.REMOVE] preview (no replacement GLB). */
  fun previewNodeEdit(options: SceneEditOptions): SceneEditReceipt = previewNodeEdit(null, options)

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
    onApplyModel?.invoke(currentGlb)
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

    private val ALLOWED_REPLACEMENT_EXTENSIONS =
      setOf(
        "KHR_materials_unlit",
        "KHR_materials_clearcoat",
        "KHR_materials_transmission",
        "KHR_materials_ior",
        "KHR_materials_volume",
        "KHR_materials_specular",
        "KHR_materials_sheen",
        "KHR_mesh_quantization",
        "KHR_node_visibility",
        "KHR_texture_transform",
        "EXT_meshopt_compression",
        "KHR_meshopt_compression",
      )

    private val SAFE_TARGET_NODE_EXTENSIONS =
      setOf("KHR_node_visibility", "ANDROID_xr_scenecore", "MOZ_hubs_components")

    /** Receipt targets: replace/remove target, or `[parent]` for append. */
    @JvmStatic
    fun editTargets(options: SceneEditOptions): List<String> =
      if (options.op == SceneEditOp.APPEND) {
        listOfNotNull(options.parent ?: options.target)
      } else {
        listOfNotNull(options.target)
      }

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

    @Suppress("UNCHECKED_CAST")
    private fun obj(v: Any?): MutableMap<String, Any?>? = v as? MutableMap<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun arr(v: Any?): MutableList<Any?>? = v as? MutableList<Any?>

    private fun list(g: MutableMap<String, Any?>, key: String): MutableList<Any?> =
      arr(g[key]) ?: ArrayList<Any?>().also { g[key] = it }

    private fun node(g: MutableMap<String, Any?>, i: Int): MutableMap<String, Any?> =
      requireNotNull(obj(arr(g["nodes"])?.getOrNull(i))) { "Invalid node reference" }

    private fun intList(v: Any?): List<Int> = (v as? List<*>)?.mapNotNull { asInt(it) } ?: emptyList()

    private fun doubles(v: Any?): DoubleArray? =
      (v as? List<*>)?.let { l -> DoubleArray(l.size) { (l[it] as? Number)?.toDouble() ?: Double.NaN } }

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
     * Applies a scene edit at the glTF document level and grades constraints (Web
     * `prepareSceneEdit` parity). Existing node indices never move for append/remove.
     */
    @JvmStatic
    fun prepareSceneEditResult(
      baseGlb: ByteArray,
      replacementGlb: ByteArray?,
      options: SceneEditOptions,
    ): PreparedSceneEdit {
      val (baseJsonRaw, baseBin) = unpackGlb(baseGlb)
      val g = mutableMap(baseJsonRaw)
      return when (options.op) {
        SceneEditOp.REMOVE -> {
          require(replacementGlb == null) { "op 'remove' does not take a replacement" }
          prepareRemove(g, baseBin, options)
        }
        SceneEditOp.APPEND -> {
          val rep = requireNotNull(replacementGlb) { "op 'append' needs a replacement" }
          prepareAppend(g, baseBin, rep, options)
        }
        SceneEditOp.REPLACE -> {
          val rep = requireNotNull(replacementGlb) { "op 'replace' needs a replacement" }
          require(options.parent == null && options.transform == null) {
            "`parent` and `transform` are only valid for op 'append'"
          }
          prepareReplace(g, baseBin, rep, options)
        }
      }
    }

    // ---- Graph helpers --------------------------------------------------------------------

    /** Nodes reachable from any scene, or null when the document has no scenes. */
    private fun attachedNodes(g: Map<String, Any?>): Set<Int>? {
      val scenes = g["scenes"] as? List<*> ?: return null
      if (scenes.isEmpty()) return null
      val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
      val out = HashSet<Int>()
      val pending = ArrayDeque<Int>()
      for (s in scenes) pending.addAll(intList((s as? Map<*, *>)?.get("nodes")))
      while (pending.isNotEmpty()) {
        val i = pending.removeLast()
        val n = nodes.getOrNull(i) as? Map<*, *> ?: continue
        if (!out.add(i)) continue
        pending.addAll(intList(n["children"]))
      }
      return out
    }

    /** Resolves a unique node name; scene-attached nodes win over detached (removed) ones. */
    private fun resolveNode(g: Map<String, Any?>, name: String): Int {
      require(name.isNotBlank()) { "An edit needs named targets" }
      val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
      var found = nodes.indices.filter { (nodes[it] as? Map<*, *>)?.get("name") == name }
      val attached = attachedNodes(g)
      if (attached != null) {
        val live = found.filter { it in attached }
        if (live.isNotEmpty()) found = live
      }
      require(found.isNotEmpty()) { "Target node not found: $name" }
      require(found.size == 1) { "Target node name is ambiguous: $name" }
      return found[0]
    }

    /** Stack-order descendant walk (matches Web `collectDescendants` iteration order). */
    private fun collectDescendants(g: Map<String, Any?>, roots: List<Int>): LinkedHashSet<Int> {
      val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
      val out = LinkedHashSet<Int>()
      val pending = ArrayList(roots)
      while (pending.isNotEmpty()) {
        val i = pending.removeAt(pending.size - 1)
        if (i in out) continue
        val n = requireNotNull(nodes.getOrNull(i) as? Map<*, *>) { "Invalid node reference" }
        out.add(i)
        pending.addAll(intList(n["children"]))
      }
      return out
    }

    private fun assertSafeSubtree(
      g: Map<String, Any?>,
      affected: Set<Int>,
      allowAnimatedRoots: Set<Int>,
    ) {
      val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
      var unsafe =
        affected.any { i ->
          val n = nodes[i] as Map<*, *>
          n["skin"] != null ||
            ((n["extensions"] as? Map<*, *>)?.keys?.any { it !in SAFE_TARGET_NODE_EXTENSIONS } ==
              true)
        }
      if (!unsafe) {
        unsafe =
          nodes.indices.any { ni ->
            ni !in affected &&
              intList(
                  (((nodes[ni] as? Map<*, *>)?.get("extensions") as? Map<*, *>)?.get("MSFT_lod")
                      as? Map<*, *>)
                    ?.get("ids")
                )
                .any { it in affected }
          }
      }
      if (!unsafe) {
        for (a in g["animations"] as? List<*> ?: emptyList<Any?>()) {
          for (ch in (a as? Map<*, *>)?.get("channels") as? List<*> ?: emptyList<Any?>()) {
            val target = (ch as? Map<*, *>)?.get("target") as? Map<*, *> ?: continue
            val tn = asInt(target["node"]) ?: continue
            if ((tn in affected && tn !in allowAnimatedRoots) ||
              (tn in allowAnimatedRoots && target["path"] == "weights")
            ) {
              unsafe = true
            }
          }
        }
      }
      require(!unsafe) { "Skinned, instanced, LOD, or animated targets unsupported" }
    }

    private fun assertNoOverlap(g: Map<String, Any?>, selected: List<Int>) {
      for (i in selected) {
        require(selected.none { j -> j != i && i in collectDescendants(g, listOf(j)) }) {
          "Overlapping edit targets"
        }
      }
    }

    private fun activeSceneHasMesh(g: Map<String, Any?>): Boolean {
      val scenes = g["scenes"] as? List<*> ?: return false
      val scene = scenes.getOrNull(asInt(g["scene"]) ?: 0) as? Map<*, *> ?: return false
      val nodes = g["nodes"] as? List<*> ?: return false
      val seen = HashSet<Int>()
      val pending = ArrayDeque(intList(scene["nodes"]))
      while (pending.isNotEmpty()) {
        val i = pending.removeLast()
        val n = nodes.getOrNull(i) as? Map<*, *> ?: continue
        if (!seen.add(i)) continue
        if (n["mesh"] != null) return true
        pending.addAll(intList(n["children"]))
      }
      return false
    }

    /** Fail-closed scan: no interactivity/animation pointer may reach [nodes]. */
    private fun assertNodesUnreferenced(g: Map<String, Any?>, nodes: Set<Int>) {
      val dynamic = Any()
      fun ptrNode(p: Any?): Any? {
        if (p !is String) return null
        val m = Regex("^/nodes/([^/]+)").find(p) ?: return null
        val seg = m.groupValues[1]
        return if (seg.all { it.isDigit() }) seg.toIntOrNull() ?: dynamic else dynamic
      }
      for (a in g["animations"] as? List<*> ?: emptyList<Any?>()) {
        for (ch in (a as? Map<*, *>)?.get("channels") as? List<*> ?: emptyList<Any?>()) {
          val kp =
            (((ch as? Map<*, *>)?.get("target") as? Map<*, *>)?.get("extensions") as? Map<*, *>)
              ?.get("KHR_animation_pointer") as? Map<*, *>
          val n = ptrNode(kp?.get("pointer"))
          require(!(n === dynamic || (n is Int && n in nodes))) {
            "Edit detaches node referenced by KHR_animation_pointer"
          }
        }
      }
      val ext = (g["extensions"] as? Map<*, *>)?.get("KHR_interactivity") ?: return
      val extMap = ext as? Map<*, *>
      val graphs: List<*> =
        (extMap?.get("graphs") as? List<*>)
          ?: if (extMap?.get("nodes") is List<*>) listOf(extMap)
          else throw IllegalArgumentException("Invalid KHR_interactivity extension")
      fun slotValue(bag: Map<*, *>?, key: String): Any? {
        val raw = bag?.get(key)
        if (raw is Map<*, *>) {
          if (raw.containsKey("node") && raw["node"] != null) return dynamic
          val v = raw["value"]
          return if (v is List<*> && v.size == 1) v[0] else v
        }
        return if (raw is List<*> && raw.size == 1) raw[0] else raw
      }
      fun asIndex(v: Any?): Int? =
        (v as? Number)?.let { n -> if (n.toDouble() == Math.rint(n.toDouble())) n.toInt() else null }
      for (gr in graphs) {
        val gnodes =
          (gr as? Map<*, *>)?.get("nodes") as? List<*>
            ?: throw IllegalArgumentException("Invalid KHR_interactivity graph")
        for (gnRaw in gnodes) {
          val gn = gnRaw as? Map<*, *> ?: continue
          for (bag in listOf(gn["configuration"] as? Map<*, *>, gn["values"] as? Map<*, *>)) {
            if (bag == null) continue
            for (keyAny in bag.keys) {
              val key = keyAny as? String ?: continue
              val v = slotValue(bag, key)
              if ((key == "nodeIndex" || key == "node") && v is Number) {
                require(asIndex(v)?.let { it !in nodes } ?: true) {
                  "Edit detaches node referenced by KHR_interactivity"
                }
                continue
              }
              val n = ptrNode(v) ?: continue
              if (n is Int) {
                require(n !in nodes) { "Edit detaches node referenced by KHR_interactivity" }
                continue
              }
              val tpl = Regex("^/nodes/\\{([a-zA-Z0-9_]+)\\}").find(v as String)
              val bound =
                if (tpl != null) {
                  listOf(
                    slotValue(gn["values"] as? Map<*, *>, tpl.groupValues[1]),
                    slotValue(gn["configuration"] as? Map<*, *>, tpl.groupValues[1]),
                  )
                } else {
                  listOf(dynamic)
                }
              val known = bound.filterNotNull()
              require(
                known.isNotEmpty() &&
                  known.all { b -> b is Number && asIndex(b)?.let { it !in nodes } == true }
              ) {
                "Edit may detach node referenced by a dynamic KHR_interactivity pointer"
              }
            }
          }
        }
      }
    }

    private fun assertReplacementSupported(g: Map<String, Any?>, r: Map<String, Any?>) {
      val hasDisallowedNodeExt =
        (r["nodes"] as? List<*> ?: emptyList<Any?>()).any { nAny ->
          val n = nAny as? Map<*, *> ?: return@any false
          n["skin"] != null ||
            ((n["extensions"] as? Map<*, *>)?.keys?.any { it != "KHR_node_visibility" } == true)
        }
      val usedExt =
        (r["extensionsUsed"] as? List<*> ?: emptyList<Any?>()) +
          (r["extensionsRequired"] as? List<*> ?: emptyList<Any?>())
      require(
        !(usedExt.any { it !in ALLOWED_REPLACEMENT_EXTENSIONS } ||
          r["extensions"] != null ||
          (r["skins"] as? List<*>)?.isNotEmpty() == true ||
          (r["animations"] as? List<*>)?.isNotEmpty() == true ||
          (r["cameras"] as? List<*>)?.isNotEmpty() == true ||
          hasDisallowedNodeExt)
      ) {
        "Unsupported replacement features"
      }
      fun badBufs(bufs: Any?): Boolean =
        (bufs as? List<*> ?: emptyList<Any?>()).withIndex().any { (i, b) ->
          val bm = b as? Map<*, *>
          bm?.get("uri") != null || (i > 0 && meshoptExt(bm)?.get("fallback") != true)
        }
      require(!badBufs(g["buffers"]) && !badBufs(r["buffers"])) {
        "Edits require a single embedded binary buffer"
      }
    }

    private fun meshoptExt(holder: Map<*, *>?): Map<*, *>? {
      val ext = holder?.get("extensions") as? Map<*, *> ?: return null
      return (ext["KHR_meshopt_compression"] ?: ext["EXT_meshopt_compression"]) as? Map<*, *>
    }

    // ---- Merge ----------------------------------------------------------------------------

    private class Merged(val bin: ByteArray, val newRoots: List<Int>, val nodeOffset: Int)

    private fun visitTextureInfos(v: Any?, fn: (MutableMap<String, Any?>) -> Unit) {
      val m = obj(v) ?: return
      for ((k, c) in m) {
        val cm = obj(c)
        if (cm != null) {
          if (k.endsWith("Texture") && cm["index"] is Number) fn(cm)
          visitTextureInfos(cm, fn)
        } else if (c is MutableList<*>) {
          for (item in c) visitTextureInfos(item, fn)
        }
      }
    }

    /**
     * Appends the subtree(s) of [roots] from the replacement after every existing resource
     * (existing indices never move): nodes, meshes, materials, textures, samplers, images,
     * accessors, and bufferViews reachable from the roots are copied and remapped; the
     * replacement BIN is appended after the 4-byte-aligned base BIN. Meshopt fallback buffers
     * are preserved and concatenated.
     */
    private fun mergeSubtree(
      g: MutableMap<String, Any?>,
      baseBin: ByteArray,
      r: MutableMap<String, Any?>,
      repBin: ByteArray,
      roots: List<Int>,
    ): Merged {
      val rNodes = arr(r["nodes"]) ?: ArrayList()
      val rMeshes = arr(r["meshes"]) ?: ArrayList()
      val rMats = arr(r["materials"]) ?: ArrayList()
      val rTex = arr(r["textures"]) ?: ArrayList()
      val rAccs = arr(r["accessors"]) ?: ArrayList()
      val rBvs = arr(r["bufferViews"]) ?: ArrayList()
      val rImgs = arr(r["images"]) ?: ArrayList()
      val rSamps = arr(r["samplers"]) ?: ArrayList()

      // Reachability (sorted so remapped order follows the replacement's order).
      val liveNodes = collectDescendants(r, roots).sorted()
      val liveMeshes = sortedSetOf<Int>()
      for (i in liveNodes) asInt(obj(rNodes[i])?.get("mesh"))?.let { liveMeshes.add(it) }
      val liveMats = sortedSetOf<Int>()
      val liveAccs = sortedSetOf<Int>()
      for (mi in liveMeshes) {
        val mesh = requireNotNull(obj(rMeshes.getOrNull(mi))) { "Invalid mesh reference" }
        for (pAny in arr(mesh["primitives"]) ?: ArrayList()) {
          val p = obj(pAny) ?: continue
          require(p["extensions"] == null) {
            "Replacement primitive extensions require an explicit adapter"
          }
          asInt(p["material"])?.let { liveMats.add(it) }
          asInt(p["indices"])?.let { liveAccs.add(it) }
          for (attrs in listOf(p["attributes"]) + (arr(p["targets"]) ?: emptyList<Any?>())) {
            for (v in (obj(attrs) ?: emptyMap<String, Any?>()).values) asInt(v)?.let { liveAccs.add(it) }
          }
        }
      }
      val liveTex = sortedSetOf<Int>()
      for (mi in liveMats) {
        visitTextureInfos(rMats.getOrNull(mi)) { t -> asInt(t["index"])?.let { liveTex.add(it) } }
      }
      val liveImgs = sortedSetOf<Int>()
      val liveSamps = sortedSetOf<Int>()
      for (ti in liveTex) {
        val t = requireNotNull(obj(rTex.getOrNull(ti))) { "Invalid texture reference" }
        require(t["extensions"] == null) {
          "Replacement texture extensions require an explicit adapter"
        }
        asInt(t["source"])?.let { liveImgs.add(it) }
        asInt(t["sampler"])?.let { liveSamps.add(it) }
      }
      val liveBvs = sortedSetOf<Int>()
      for (ai in liveAccs) {
        val a = requireNotNull(obj(rAccs.getOrNull(ai))) { "Invalid accessor reference" }
        asInt(a["bufferView"])?.let { liveBvs.add(it) }
        val sparse = obj(a["sparse"])
        if (sparse != null) {
          asInt(obj(sparse["indices"])?.get("bufferView"))?.let { liveBvs.add(it) }
          asInt(obj(sparse["values"])?.get("bufferView"))?.let { liveBvs.add(it) }
        }
      }
      for (ii in liveImgs) asInt(obj(rImgs.getOrNull(ii))?.get("bufferView"))?.let { liveBvs.add(it) }

      fun remap(live: Collection<Int>, base: Int): Map<Int, Int> =
        live.withIndex().associate { (k, old) -> old to base + k }

      val gNodes = list(g, "nodes")
      val gMeshes = list(g, "meshes")
      val gMats = list(g, "materials")
      val gTex = list(g, "textures")
      val gAccs = list(g, "accessors")
      val gBvs = list(g, "bufferViews")
      val gImgs = list(g, "images")
      val gSamps = list(g, "samplers")
      val nodeMap = remap(liveNodes, gNodes.size)
      val meshMap = remap(liveMeshes, gMeshes.size)
      val matMap = remap(liveMats, gMats.size)
      val texMap = remap(liveTex, gTex.size)
      val accMap = remap(liveAccs, gAccs.size)
      val bvMap = remap(liveBvs, gBvs.size)
      val imgMap = remap(liveImgs, gImgs.size)
      val sampMap = remap(liveSamps, gSamps.size)

      val binOffset = (baseBin.size + 3) and -4
      require(binOffset.toLong() + repBin.size <= MAX_GLB_BYTES) {
        "Merged edit exceeds storage limit"
      }
      val baseBuffers = arr(g["buffers"]) ?: ArrayList()
      val repBuffers = arr(r["buffers"]) ?: ArrayList()
      val baseFallback = obj(baseBuffers.getOrNull(1))
      val repFallback = obj(repBuffers.getOrNull(1))
      val baseFallbackLen = ((asInt(baseFallback?.get("byteLength")) ?: 0) + 3) and -4
      var repFallbackEnd = 0

      for (bi in liveBvs) {
        val bv = mutableMap(rBvs[bi])
        val mExt = meshoptExt(bv)
        if (mExt != null) {
          @Suppress("UNCHECKED_CAST") val m = mExt as MutableMap<String, Any?>
          require((asInt(m["buffer"]) ?: 0) == 0) { "Unsupported meshopt buffer" }
          m["buffer"] = 0
          m["byteOffset"] = (asInt(m["byteOffset"]) ?: 0) + binOffset
          if ((asInt(bv["buffer"]) ?: 0) == 1) {
            val off = (asInt(bv["byteOffset"]) ?: 0) + baseFallbackLen
            bv["byteOffset"] = off
            repFallbackEnd = max(repFallbackEnd, off + (asInt(bv["byteLength"]) ?: 0))
          }
        } else {
          require((asInt(bv["buffer"]) ?: 0) == 0) { "Unsupported buffer reference" }
          bv["buffer"] = 0
          bv["byteOffset"] = (asInt(bv["byteOffset"]) ?: 0) + binOffset
        }
        gBvs.add(bv)
      }
      for (ai in liveAccs) {
        val a = mutableMap(rAccs[ai])
        asInt(a["bufferView"])?.let { a["bufferView"] = bvMap.getValue(it) }
        obj(a["sparse"])?.let { sp ->
          for (part in listOf("indices", "values")) {
            obj(sp[part])?.let { pm -> asInt(pm["bufferView"])?.let { pm["bufferView"] = bvMap.getValue(it) } }
          }
        }
        gAccs.add(a)
      }
      for (ii in liveImgs) {
        val im = mutableMap(rImgs[ii])
        asInt(im["bufferView"])?.let { im["bufferView"] = bvMap.getValue(it) }
        gImgs.add(im)
      }
      for (si in liveSamps) gSamps.add(mutableMap(rSamps[si]))
      for (ti in liveTex) {
        val t = mutableMap(rTex[ti])
        asInt(t["source"])?.let { t["source"] = imgMap.getValue(it) }
        asInt(t["sampler"])?.let { t["sampler"] = sampMap.getValue(it) }
        gTex.add(t)
      }
      for (mi in liveMats) {
        val m = mutableMap(rMats.getOrNull(mi))
        visitTextureInfos(m) { t -> t["index"] = texMap.getValue(asInt(t["index"])!!) }
        gMats.add(m)
      }
      for (mi in liveMeshes) {
        val mesh = mutableMap(rMeshes[mi])
        for (pAny in arr(mesh["primitives"]) ?: ArrayList()) {
          val p = obj(pAny) ?: continue
          for (attrs in listOf(p["attributes"]) + (arr(p["targets"]) ?: emptyList<Any?>())) {
            val am = obj(attrs) ?: continue
            for (k in am.keys.toList()) asInt(am[k])?.let { am[k] = accMap.getValue(it) }
          }
          asInt(p["indices"])?.let { p["indices"] = accMap.getValue(it) }
          asInt(p["material"])?.let { p["material"] = matMap.getValue(it) }
        }
        gMeshes.add(mesh)
      }
      val nodeOffset = gNodes.size
      for (ni in liveNodes) {
        val n = mutableMap(rNodes[ni])
        asInt(n["mesh"])?.let { n["mesh"] = meshMap.getValue(it) }
        val ch = intList(n["children"])
        if (ch.isNotEmpty()) n["children"] = ch.map { nodeMap.getValue(it) }.toMutableList<Any?>()
        gNodes.add(n)
      }
      for ((field, items) in
        listOf(
          "nodes" to gNodes,
          "meshes" to gMeshes,
          "accessors" to gAccs,
          "bufferViews" to gBvs,
          "textures" to gTex,
          "samplers" to gSamps,
          "images" to gImgs,
          "materials" to gMats,
        )) {
        if (items.isEmpty()) g.remove(field)
      }
      for (key in listOf("extensionsUsed", "extensionsRequired")) {
        val add = r[key] as? List<*> ?: continue
        if (add.isEmpty()) continue
        val merged = LinkedHashSet<Any?>((g[key] as? List<*>) ?: emptyList<Any?>())
        merged.addAll(add)
        g[key] = merged.toMutableList()
      }

      val mergedBin = ByteArray(((binOffset + repBin.size) + 3) and -4)
      System.arraycopy(baseBin, 0, mergedBin, 0, baseBin.size)
      System.arraycopy(repBin, 0, mergedBin, binOffset, repBin.size)
      val buffers = mutableListOf<Any?>(mutableMapOf<String, Any?>("byteLength" to mergedBin.size))
      if (baseFallback != null || (repFallback != null && repFallbackEnd > 0)) {
        val fb = mutableMap(baseFallback ?: repFallback)
        fb["byteLength"] = max(baseFallbackLen, repFallbackEnd)
        buffers.add(fb)
      }
      g["buffers"] = buffers
      return Merged(mergedBin, roots.map { nodeMap.getValue(it) }, nodeOffset)
    }

    // ---- Transforms & bounds --------------------------------------------------------------

    private fun trsMatrix(t: DoubleArray?, q: DoubleArray?, s: DoubleArray?): DoubleArray {
      val x = q?.get(0) ?: 0.0
      val y = q?.get(1) ?: 0.0
      val z = q?.get(2) ?: 0.0
      val w = q?.get(3) ?: 1.0
      val sx = s?.get(0) ?: 1.0
      val sy = s?.get(1) ?: 1.0
      val sz = s?.get(2) ?: 1.0
      return doubleArrayOf(
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0.0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0.0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0.0,
        t?.get(0) ?: 0.0, t?.get(1) ?: 0.0, t?.get(2) ?: 0.0, 1.0,
      )
    }

    private fun mulMat4(a: DoubleArray, b: DoubleArray): DoubleArray {
      val out = DoubleArray(16)
      for (col in 0 until 4) {
        for (row in 0 until 4) {
          var v = 0.0
          for (k in 0 until 4) v += a[k * 4 + row] * b[col * 4 + k]
          out[col * 4 + row] = v
        }
      }
      return out
    }

    private fun localMatrix(n: Map<*, *>): DoubleArray {
      val m = doubles(n["matrix"])
      if (m != null && m.size == 16) return m
      return trsMatrix(doubles(n["translation"]), doubles(n["rotation"]), doubles(n["scale"]))
    }

    private fun finite(v: DoubleArray?, n: Int): Boolean = v != null && v.size == n && v.all { it.isFinite() }

    private fun validateTransform(t: SceneEditTransform?): SceneEditTransform? {
      when (t) {
        null -> return null
        is SceneEditTransform.Matrix -> {
          require(finite(t.values, 16)) { "transform.matrix must be 16 finite numbers" }
          return t
        }
        is SceneEditTransform.Trs -> {
          t.translation?.let {
            require(finite(it, 3)) { "transform.translation must be 3 finite numbers" }
          }
          t.rotation?.let {
            require(finite(it, 4)) { "transform.rotation must be 4 finite numbers" }
            val len = sqrt(it[0] * it[0] + it[1] * it[1] + it[2] * it[2] + it[3] * it[3])
            require(abs(len - 1) <= 1e-3) { "transform.rotation must be a unit quaternion" }
          }
          t.scale?.let { require(finite(it, 3)) { "transform.scale must be 3 finite numbers" } }
          return if (t.translation == null && t.rotation == null && t.scale == null) null else t
        }
      }
    }

    private fun DoubleArray.toJson(): MutableList<Any?> = this.mapTo(ArrayList()) { it }

    /**
     * Composes [t] (parent space) with an appended root's own transform: (1) root has no
     * transform -> copy [t]; (2) [t] is translation-only and the root uses TRS -> translations
     * add; (3) otherwise `matrix = M(t) * M(root)` (TRS removed).
     */
    private fun applyAppendTransform(n: MutableMap<String, Any?>, t: SceneEditTransform) {
      val hasOwn = listOf("matrix", "translation", "rotation", "scale").any { n[it] != null }
      if (!hasOwn) {
        when (t) {
          is SceneEditTransform.Matrix -> n["matrix"] = t.values.toJson()
          is SceneEditTransform.Trs -> {
            t.translation?.let { n["translation"] = it.toJson() }
            t.rotation?.let { n["rotation"] = it.toJson() }
            t.scale?.let { n["scale"] = it.toJson() }
          }
        }
        return
      }
      if (t is SceneEditTransform.Trs &&
        t.rotation == null &&
        t.scale == null &&
        t.translation != null &&
        n["matrix"] == null
      ) {
        val own = doubles(n["translation"]) ?: doubleArrayOf(0.0, 0.0, 0.0)
        n["translation"] = DoubleArray(3) { t.translation[it] + own[it] }.toJson()
        return
      }
      val tm =
        when (t) {
          is SceneEditTransform.Matrix -> t.values
          is SceneEditTransform.Trs -> trsMatrix(t.translation, t.rotation, t.scale)
        }
      val m = mulMat4(tm, localMatrix(n))
      require(m.all { it.isFinite() }) { "Appended transform is not representable" }
      n["matrix"] = m.toJson()
      n.remove("translation")
      n.remove("rotation")
      n.remove("scale")
    }

    /** World-space AABB size of [roots] from POSITION accessor min/max corners. */
    private fun subtreeWorldSize(g: Map<String, Any?>, roots: List<Int>): DoubleArray? {
      val nodes = g["nodes"] as? List<*> ?: return null
      val parentOf = HashMap<Int, Int>()
      for (i in nodes.indices) {
        for (c in intList((nodes[i] as? Map<*, *>)?.get("children"))) parentOf[c] = i
      }
      fun world(i: Int, depth: Int = 0): DoubleArray {
        val local = localMatrix(nodes[i] as Map<*, *>)
        val p = parentOf[i]
        return if (p == null || depth > nodes.size) local else mulMat4(world(p, depth + 1), local)
      }
      val mn = doubleArrayOf(Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY)
      val mx = doubleArrayOf(Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY)
      val meshes = g["meshes"] as? List<*> ?: emptyList<Any?>()
      val accessors = g["accessors"] as? List<*> ?: emptyList<Any?>()
      for (i in collectDescendants(g, roots)) {
        val n = nodes[i] as Map<*, *>
        val mesh = meshes.getOrNull(asInt(n["mesh"]) ?: continue) as? Map<*, *> ?: continue
        val wm = world(i)
        for (p in mesh["primitives"] as? List<*> ?: emptyList<Any?>()) {
          val pos = asInt(((p as? Map<*, *>)?.get("attributes") as? Map<*, *>)?.get("POSITION")) ?: continue
          val acc = accessors.getOrNull(pos) as? Map<*, *> ?: continue
          val amin = doubles(acc["min"]) ?: continue
          val amax = doubles(acc["max"]) ?: continue
          if (amin.size < 3 || amax.size < 3) continue
          val ct = asInt(acc["componentType"]) ?: 5126
          val norm = acc["normalized"] == true
          val lo = DoubleArray(3) { GltfSceneIndex.denormalizeAccessorValue(amin[it], ct, norm) }
          val hi = DoubleArray(3) { GltfSceneIndex.denormalizeAccessorValue(amax[it], ct, norm) }
          for (c in 0 until 8) {
            val lp = DoubleArray(3) { a -> if ((c shr a) and 1 == 1) hi[a] else lo[a] }
            for (a in 0 until 3) {
              val v = wm[a] * lp[0] + wm[4 + a] * lp[1] + wm[8 + a] * lp[2] + wm[12 + a]
              mn[a] = min(mn[a], v)
              mx[a] = max(mx[a], v)
            }
          }
        }
      }
      if (!mn[0].isFinite()) return null
      return DoubleArray(3) { mx[it] - mn[it] }
    }

    // ---- Materials --------------------------------------------------------------------------

    private fun firstMaterial(g: Map<String, Any?>, roots: List<Int>): Map<String, Any?> {
      val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
      val meshes = g["meshes"] as? List<*> ?: emptyList<Any?>()
      for (i in collectDescendants(g, roots)) {
        val mi = asInt((nodes[i] as? Map<*, *>)?.get("mesh")) ?: continue
        val prim = ((meshes.getOrNull(mi) as? Map<*, *>)?.get("primitives") as? List<*>)?.firstOrNull()
          as? Map<*, *> ?: continue
        val mat = (g["materials"] as? List<*>)?.getOrNull(asInt(prim["material"]) ?: -1)
        return mutableMap(mat)
      }
      throw IllegalArgumentException("Material target has no primitives")
    }

    private fun sameMaterialProps(a: Map<*, *>, b: Map<*, *>): Boolean {
      fun pick(m: Map<*, *>): List<Any?> {
        val p = m["pbrMetallicRoughness"] as? Map<*, *>
        return listOf(
          p?.let {
            listOf(
              doubles(it["baseColorFactor"])?.toList() ?: listOf(1.0, 1.0, 1.0, 1.0),
              (it["metallicFactor"] as? Number)?.toDouble() ?: 1.0,
              (it["roughnessFactor"] as? Number)?.toDouble() ?: 1.0,
            )
          },
          doubles(m["emissiveFactor"])?.toList() ?: listOf(0.0, 0.0, 0.0),
          m["alphaMode"] ?: "OPAQUE",
          m["doubleSided"] == true,
        )
      }
      return pick(a) == pick(b)
    }

    private fun gradeSubtree(
      c: SceneEditConstraints,
      input: Map<String, Any?>,
      g: Map<String, Any?>,
      roots: List<Int>,
      out: MutableList<SceneEditConstraintResult>,
    ) {
      c.maxBounds?.let { mb ->
        require(mb.size == 3 && mb.all { it.isFinite() && it >= 0 }) { "Invalid maxBounds constraint" }
        val size = requireNotNull(subtreeWorldSize(g, roots)) { "Target has no geometry" }
        out.add(SceneEditConstraintResult("maxBounds", (0 until 3).all { size[it] <= mb[it] }))
      }
      c.matchMaterialOf?.let { name ->
        val ref = firstMaterial(input, listOf(resolveNode(input, name)))
        val nodes = g["nodes"] as List<*>
        val meshes = g["meshes"] as? List<*> ?: emptyList<Any?>()
        val mats = g["materials"] as? List<*> ?: emptyList<Any?>()
        var all = true
        for (i in collectDescendants(g, roots)) {
          val mi = asInt((nodes[i] as Map<*, *>)["mesh"]) ?: continue
          for (p in (meshes.getOrNull(mi) as? Map<*, *>)?.get("primitives") as? List<*> ?: emptyList<Any?>()) {
            val m = mats.getOrNull(asInt((p as? Map<*, *>)?.get("material")) ?: -1) as? Map<*, *> ?: emptyMap<Any?, Any?>()
            if (!sameMaterialProps(m, ref)) all = false
          }
        }
        out.add(SceneEditConstraintResult("matchMaterialOf", all))
      }
    }

    private fun assignCopiedMaterial(g: MutableMap<String, Any?>, material: Map<String, Any?>?, roots: List<Int>) {
      if (material == null) return
      val mats = list(g, "materials")
      mats.add(mutableMap(material))
      val idx = mats.size - 1
      val meshes = arr(g["meshes"]) ?: return
      for (i in collectDescendants(g, roots)) {
        val mi = asInt(node(g, i)["mesh"]) ?: continue
        for (p in arr(obj(meshes.getOrNull(mi))?.get("primitives")) ?: ArrayList()) obj(p)?.set("material", idx)
      }
    }

    private fun replacementRoots(r: Map<String, Any?>, options: SceneEditOptions): List<Int> {
      val roots =
        if (!options.replacementTarget.isNullOrEmpty()) {
          listOf(resolveNode(r, options.replacementTarget))
        } else {
          val scenes = r["scenes"] as? List<*>
          intList((scenes?.getOrNull(asInt(r["scene"]) ?: 0) as? Map<*, *>)?.get("nodes"))
        }
      require(roots.isNotEmpty()) { "Replacement has no scene roots" }
      assertNoOverlap(r, roots)
      return roots
    }

    // ---- Ops ---------------------------------------------------------------------------------

    private fun prepareRemove(
      g: MutableMap<String, Any?>,
      baseBin: ByteArray,
      options: SceneEditOptions,
    ): PreparedSceneEdit {
      val target = requireNotNull(options.target) { "op 'remove' needs a target" }
      val idx = resolveNode(g, target)
      val attached = attachedNodes(g)
      require(attached == null || idx in attached) { "Target \"$target\" is not attached to a scene" }
      val affected = collectDescendants(g, listOf(idx))
      assertSafeSubtree(g, affected, emptySet())
      for (sk in g["skins"] as? List<*> ?: emptyList<Any?>()) {
        val skin = sk as? Map<*, *> ?: continue
        require(intList(skin["joints"]).none { it in affected } && asInt(skin["skeleton"])?.let { it in affected } != true) {
          "Edit detaches skin joints"
        }
      }
      assertNodesUnreferenced(g, affected)
      val warnings = ArrayList<String>()
      if (options.constraints != null) warnings.add("\"constraints\" is ignored for op 'remove'")
      if (options.copyMaterialFrom != null) warnings.add("\"copyMaterialFrom\" is ignored for op 'remove'")
      if (options.parent != null) warnings.add("\"parent\" is ignored for op 'remove'")
      if (options.transform != null) warnings.add("\"transform\" is ignored for op 'remove'")
      for (nAny in arr(g["nodes"]) ?: ArrayList()) {
        val n = obj(nAny) ?: continue
        val ch = n["children"] as? List<*> ?: continue
        val kept = ch.filter { asInt(it) != idx }
        if (kept.isEmpty()) n.remove("children") else n["children"] = kept.toMutableList()
      }
      for (sAny in arr(g["scenes"]) ?: ArrayList()) {
        val s = obj(sAny) ?: continue
        val sn = s["nodes"] as? List<*> ?: continue
        s["nodes"] = sn.filter { asInt(it) != idx }.toMutableList()
      }
      if (!activeSceneHasMesh(g)) warnings.add("Removal leaves the active scene without meshes")
      return PreparedSceneEdit(packGlb(g, baseBin), emptyList(), warnings)
    }

    private fun prepareAppend(
      g: MutableMap<String, Any?>,
      baseBin: ByteArray,
      replacementGlb: ByteArray,
      options: SceneEditOptions,
    ): PreparedSceneEdit {
      val input = mutableMap(g)
      val transform = validateTransform(options.transform)
      require(options.target == null || options.parent == null || options.target == options.parent) {
        "op 'append' takes a single `parent` (`target` is an alias)"
      }
      val parentName = options.parent ?: options.target
      var parentIdx: Int? = null
      if (parentName != null) {
        val p = resolveNode(g, parentName)
        val attached = attachedNodes(g)
        require(attached == null || p in attached) { "Parent \"$parentName\" is not attached to a scene" }
        // TRS animation on the parent is fine: appended content follows it.
        assertSafeSubtree(g, setOf(p), setOf(p))
        parentIdx = p
      }
      val (repJsonRaw, repBin) = unpackGlb(replacementGlb)
      val r = mutableMap(repJsonRaw)
      assertReplacementSupported(g, r)
      val copied = options.copyMaterialFrom?.let { firstMaterial(g, listOf(resolveNode(g, it))) }
      val roots = replacementRoots(r, options)
      val merged = mergeSubtree(g, baseBin, r, repBin, roots)
      val newRoots = merged.newRoots
      if (transform != null) for (i in newRoots) applyAppendTransform(node(g, i), transform)
      if (parentIdx != null) {
        val parent = node(g, parentIdx)
        parent["children"] = (intList(parent["children"]) + newRoots).toMutableList<Any?>()
      } else {
        val scenes = list(g, "scenes")
        val si = asInt(g["scene"]) ?: 0
        while (scenes.size <= si) scenes.add(LinkedHashMap<String, Any?>())
        val scene = obj(scenes[si]) ?: LinkedHashMap<String, Any?>().also { scenes[si] = it }
        scene["nodes"] = (intList(scene["nodes"]) + newRoots).toMutableList<Any?>()
        if (g["scene"] == null) g["scene"] = si
      }
      assignCopiedMaterial(g, copied, newRoots)

      val warnings = ArrayList<String>()
      val attached = attachedNodes(g)
      val existing = HashSet<String>()
      for (i in 0 until merged.nodeOffset) {
        val name = node(g, i)["name"] as? String ?: continue
        if (attached == null || i in attached) existing.add(name)
      }
      val collisions = LinkedHashSet<String>()
      for (i in collectDescendants(g, newRoots).sorted()) {
        val name = node(g, i)["name"] as? String ?: continue
        if (name in existing) collisions.add(name)
      }
      for (name in collisions) {
        warnings.add(
          "Appended node name \"$name\" duplicates an existing node; targeting \"$name\" by name is now ambiguous"
        )
      }
      val checks = ArrayList<SceneEditConstraintResult>()
      options.constraints?.let { c ->
        if (c.preserveHeightTolerance != null) warnings.add("Constraint \"preserveHeight\" is ignored for op 'append'")
        if (c.preserveBoundsTolerance != null) warnings.add("Constraint \"preserveBounds\" is ignored for op 'append'")
        if (c.preserveFootprintTolerance != null) {
          warnings.add("Constraint \"preserveFootprint\" is ignored for op 'append'")
        }
        gradeSubtree(c, input, g, newRoots, checks)
      }
      return PreparedSceneEdit(packGlb(g, merged.bin), checks, warnings)
    }

    private fun prepareReplace(
      g: MutableMap<String, Any?>,
      baseBin: ByteArray,
      replacementGlb: ByteArray,
      options: SceneEditOptions,
    ): PreparedSceneEdit {
      val input = mutableMap(g)
      val target = requireNotNull(options.target) { "op 'replace' needs a target" }
      val targetIdx = resolveNode(g, target)
      val affected = collectDescendants(g, listOf(targetIdx))
      assertSafeSubtree(g, affected, setOf(targetIdx))
      val (repJsonRaw, repBin) = unpackGlb(replacementGlb)
      val r = mutableMap(repJsonRaw)
      assertReplacementSupported(g, r)
      val copied = options.copyMaterialFrom?.let { firstMaterial(g, listOf(resolveNode(g, it))) }
      val roots = replacementRoots(r, options)

      // Grade geometric constraints before splicing (local mesh extents, unchanged semantics).
      val repRootIdx =
        if (!options.replacementTarget.isNullOrEmpty()) {
          roots[0]
        } else {
          val repNodes = r["nodes"] as? List<*> ?: emptyList<Any?>()
          val meshNode = repNodes.indexOfFirst { (it as? Map<*, *>)?.get("mesh") != null }
          if (meshNode >= 0) meshNode else roots[0]
        }
      val baseExtent = nodeMeshExtent(g, targetIdx)
      val repExtent = nodeMeshExtent(r, repRootIdx)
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

      val merged = mergeSubtree(g, baseBin, r, repBin, roots)
      // Web parity: the target keeps its name/transform, drops its mesh and old children
      // (detached here; Web compacts them away), and parents the replacement roots.
      val t = node(g, targetIdx)
      t.remove("mesh")
      t["children"] = merged.newRoots.toMutableList<Any?>()
      if (options.preserveTargetName) {
        for (root in merged.newRoots) {
          val rn = node(g, root)
          if (rn["name"] == t["name"]) rn.remove("name")
        }
      }
      if (!options.preserveTransform) {
        for (k in listOf("matrix", "translation", "rotation", "scale")) t.remove(k)
      }
      if (!options.preserveTargetName && merged.newRoots.size == 1) {
        val rn = node(g, merged.newRoots[0])
        val nextName = rn["name"]
        if (nextName == null) t.remove("name") else t["name"] = nextName
        rn.remove("name")
      }
      assignCopiedMaterial(g, copied, merged.newRoots)
      c?.matchMaterialOf?.let {
        gradeSubtree(SceneEditConstraints(matchMaterialOf = it), input, g, listOf(targetIdx), constraintResults)
      }
      return PreparedSceneEdit(packGlb(g, merged.bin), constraintResults, emptyList())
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
