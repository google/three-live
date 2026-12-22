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
import java.io.File
import kotlin.math.max
import kotlin.math.min
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase P6 cross-platform parity tests for [SceneEditor] (`three-live/edits`) on Android. */
class SceneEditorTest {

  private fun makeGlb(json: String, binBytes: ByteArray = ByteArray(16)): ByteArray {
    val rawJson = json.toByteArray(Charsets.UTF_8)
    val paddedJson = (rawJson.size + 3) and -4
    val paddedBin = (binBytes.size + 3) and -4
    val total = 12 + 8 + paddedJson + 8 + paddedBin
    val out = ByteArray(total)
    val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    bb.putInt(0, 0x46546C67)
    bb.putInt(4, 2)
    bb.putInt(8, total)
    bb.putInt(12, paddedJson)
    bb.putInt(16, 0x4E4F534A)
    System.arraycopy(rawJson, 0, out, 20, rawJson.size)
    for (i in rawJson.size until paddedJson) out[20 + i] = 0x20
    val binOff = 20 + paddedJson
    bb.putInt(binOff, paddedBin)
    bb.putInt(binOff + 4, 0x004E4942)
    System.arraycopy(binBytes, 0, out, binOff + 8, binBytes.size)
    return out
  }

  @Test
  fun previewRejectAcceptUndoConstraintsAndGlbSplice() {
    val baseGlb =
      makeGlb(
        """
        {
          "asset": {"version": "2.0"},
          "scene": 0,
          "scenes": [{"nodes": [0, 1]}],
          "nodes": [
            {"name": "Chair", "mesh": 0, "translation": [1.5, 0.0, -1.0]},
            {"name": "Table", "mesh": 0}
          ],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 1, "type": "VEC3", "min": [-0.25, 0.0, -0.25], "max": [0.25, 0.9, 0.25]}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
          "buffers": [{"byteLength": 16}]
        }
        """
          .trimIndent()
      )
    val repGlb =
      makeGlb(
        """
        {
          "asset": {"version": "2.0"},
          "scene": 0,
          "scenes": [{"nodes": [0]}],
          "nodes": [
            {"name": "SwivelChair", "mesh": 0}
          ],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 1, "type": "VEC3", "min": [-0.25, 0.0, -0.25], "max": [0.25, 0.92, 0.25]}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
          "buffers": [{"byteLength": 16}]
        }
        """
          .trimIndent()
      )

    val editor = SceneEditor(baseGlb, maxUndoDepth = 2)
    var appliedCount = 0
    editor.onApplyModel = { appliedCount += 1 }

    val opts =
      SceneEditOptions(
        target = "Chair",
        preserveTransform = true,
        preserveTargetName = true,
        constraints =
          SceneEditConstraints(
            preserveHeightTolerance = 0.05,
            maxBounds = doubleArrayOf(1.0, 1.0, 1.0),
          ),
      )

    // 1. Preview + constraint grading + reject.
    val p1 = editor.previewNodeEdit(repGlb, opts)
    assertEquals(SceneEditStatus.PREVIEW, p1.status)
    assertTrue(p1.applied)
    assertEquals(2, p1.constraints.size)
    assertTrue(p1.constraints.all { it.passed })
    assertTrue(editor.hasPendingPreview)
    assertEquals(1, appliedCount)

    val rej = editor.rejectNodeEdit()
    assertEquals(SceneEditStatus.REJECTED, rej.status)
    assertFalse(editor.hasPendingPreview)
    assertEquals(0, editor.revision)
    assertEquals(2, appliedCount)

    // 2. Preview + accept commits spliced GLB and preserves transform & name.
    editor.previewNodeEdit(repGlb, opts)
    val acc = editor.acceptNodeEdit()
    assertEquals(SceneEditStatus.ACCEPTED, acc.status)
    assertEquals(1, acc.revision)
    assertEquals(1, acc.undoDepth)

    val session = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(editor.currentGlb))
    val chairIdx = session.nodeIndexOf("Chair")
    assertTrue(chairIdx >= 0)
    assertTrue(session.nodeIndexOf("Table") >= 0)
    val tr = session.nodeTransform(chairIdx)!!
    assertEquals(1.5f, tr.translation[0], 1e-3f)
    assertEquals(-1.0f, tr.translation[2], 1e-3f)

    // 3. Undo restores original GLB.
    val undone = editor.undoNodeEdit()
    assertEquals(SceneEditStatus.UNDONE, undone.status)
    assertEquals(2, undone.revision)
    assertEquals(0, undone.undoDepth)
    assertArrayEquals(baseGlb, editor.currentGlb)
  }

  // ---- Shared Web/iOS/Android goldens (testdata/golden/scene_edits) ------------------------

  private fun goldenDir(): File =
    listOfNotNull(
        System.getenv("THREE_LIVE_GOLDEN_DIR")?.let { File(it) },
        File("testdata/golden"),
        File("../../testdata/golden"),
        File("../testdata/golden"),
      )
      .map { File(it, "scene_edits") }
      .firstOrNull { File(it, "expected.json").isFile }
      ?: error("testdata/golden/scene_edits not found from ${File(".").absolutePath}")

  private fun unpackJson(glb: ByteArray): Map<String, Any?> {
    val bb = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN)
    val len = bb.getInt(12)
    return MiniJson.asMap(MiniJson.parse(String(glb, 20, len, Charsets.UTF_8)))!!
  }

  private fun nums(v: Any?): DoubleArray? =
    (v as? List<*>)?.let { l -> DoubleArray(l.size) { (l[it] as Number).toDouble() } }

  private fun ints(v: Any?): List<Int> = (v as? List<*>)?.map { (it as Number).toInt() } ?: emptyList()

  private fun localMatrix(n: Map<*, *>): DoubleArray {
    nums(n["matrix"])?.let { if (it.size == 16) return it }
    val q = nums(n["rotation"]) ?: doubleArrayOf(0.0, 0.0, 0.0, 1.0)
    val s = nums(n["scale"]) ?: doubleArrayOf(1.0, 1.0, 1.0)
    val t = nums(n["translation"]) ?: doubleArrayOf(0.0, 0.0, 0.0)
    val (x, y, z, w) = listOf(q[0], q[1], q[2], q[3])
    return doubleArrayOf(
      (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0.0,
      2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0.0,
      2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0.0,
      t[0], t[1], t[2], 1.0,
    )
  }

  private fun mul(a: DoubleArray, b: DoubleArray): DoubleArray {
    val o = DoubleArray(16)
    for (c in 0 until 4) for (r in 0 until 4) {
      var v = 0.0
      for (k in 0 until 4) v += a[k * 4 + r] * b[c * 4 + k]
      o[c * 4 + r] = v
    }
    return o
  }

  private data class SNode(val name: String?, val parent: Int, val mesh: Boolean, val min: DoubleArray?, val max: DoubleArray?)

  private data class Summary(
    val roots: List<String?>,
    val nodes: List<SNode>,
    val meshCount: Int,
    val materialCount: Int,
    val textureCount: Int,
    val rawNodeCount: Int,
  )

  private fun collectTextures(v: Any?, out: MutableSet<Int>) {
    val m = v as? Map<*, *> ?: return
    for ((k, c) in m) {
      if (k is String && k.endsWith("Texture")) ((c as? Map<*, *>)?.get("index") as? Number)?.let { out.add(it.toInt()) }
      collectTextures(c, out)
    }
  }

  /** DFS pre-order over the active scene; world AABBs from POSITION min/max corners. */
  private fun summarize(glb: ByteArray): Summary {
    val g = unpackJson(glb)
    val nodes = g["nodes"] as? List<*> ?: emptyList<Any?>()
    val meshes = g["meshes"] as? List<*> ?: emptyList<Any?>()
    val accessors = g["accessors"] as? List<*> ?: emptyList<Any?>()
    val scene = (g["scenes"] as? List<*>)?.getOrNull((g["scene"] as? Number)?.toInt() ?: 0) as? Map<*, *>
    val out = ArrayList<SNode>()
    val meshSet = HashSet<Int>()
    val matSet = HashSet<Int>()
    fun visit(i: Int, parent: Int, pm: DoubleArray) {
      val n = nodes[i] as Map<*, *>
      val wm = mul(pm, localMatrix(n))
      var mn: DoubleArray? = null
      var mx: DoubleArray? = null
      val mi = (n["mesh"] as? Number)?.toInt()
      if (mi != null) {
        meshSet.add(mi)
        val lo = DoubleArray(3) { Double.POSITIVE_INFINITY }
        val hi = DoubleArray(3) { Double.NEGATIVE_INFINITY }
        for (p in (meshes[mi] as Map<*, *>)["primitives"] as List<*>) {
          val pm2 = p as Map<*, *>
          (pm2["material"] as? Number)?.let { matSet.add(it.toInt()) }
          val acc = accessors[((pm2["attributes"] as Map<*, *>)["POSITION"] as Number).toInt()] as Map<*, *>
          val amin = nums(acc["min"])!!
          val amax = nums(acc["max"])!!
          for (c in 0 until 8) {
            val lp = DoubleArray(3) { a -> if ((c shr a) and 1 == 1) amax[a] else amin[a] }
            for (a in 0 until 3) {
              val v = wm[a] * lp[0] + wm[4 + a] * lp[1] + wm[8 + a] * lp[2] + wm[12 + a]
              lo[a] = min(lo[a], v)
              hi[a] = max(hi[a], v)
            }
          }
        }
        mn = lo
        mx = hi
      }
      val me = out.size
      out.add(SNode(n["name"] as? String, parent, mi != null, mn, mx))
      for (c in ints(n["children"])) visit(c, me, wm)
    }
    val identity = doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
    val roots = ints(scene?.get("nodes"))
    for (r in roots) visit(r, -1, identity)
    val texSet = HashSet<Int>()
    val mats = g["materials"] as? List<*> ?: emptyList<Any?>()
    for (mi in matSet) collectTextures(mats.getOrNull(mi), texSet)
    return Summary(
      roots.map { (nodes[it] as Map<*, *>)["name"] as? String },
      out,
      meshSet.size,
      matSet.size,
      texSet.size,
      nodes.size,
    )
  }

  private fun assertSummary(label: String, actual: Summary, expected: Map<*, *>, tol: Double) {
    assertEquals("$label roots", expected["roots"], actual.roots)
    assertEquals("$label meshCount", (expected["meshCount"] as Number).toInt(), actual.meshCount)
    assertEquals("$label materialCount", (expected["materialCount"] as Number).toInt(), actual.materialCount)
    assertEquals("$label textureCount", (expected["textureCount"] as Number).toInt(), actual.textureCount)
    (expected["rawNodeCount"] as? Number)?.let {
      assertEquals("$label rawNodeCount", it.toInt(), actual.rawNodeCount)
    }
    val en = expected["nodes"] as List<*>
    assertEquals("$label node count", en.size, actual.nodes.size)
    for ((i, a) in actual.nodes.withIndex()) {
      val e = en[i] as Map<*, *>
      assertEquals("$label node $i name", e["name"], a.name)
      assertEquals("$label node $i parent", (e["parent"] as Number).toInt(), a.parent)
      assertEquals("$label node $i mesh", e["mesh"], a.mesh)
      val eb = e["bounds"] as? Map<*, *>
      assertEquals("$label node $i bounds presence", eb == null, a.min == null)
      if (eb != null) {
        val emin = nums(eb["min"])!!
        val emax = nums(eb["max"])!!
        for (k in 0 until 3) {
          assertEquals("$label node $i min[$k]", emin[k], a.min!![k], tol)
          assertEquals("$label node $i max[$k]", emax[k], a.max!![k], tol)
        }
      }
    }
  }

  private fun optionsFrom(o: Map<*, *>): SceneEditOptions {
    val t = o["transform"] as? Map<*, *>
    val transform =
      when {
        t == null -> null
        t["matrix"] != null -> SceneEditTransform.Matrix(nums(t["matrix"])!!)
        else -> SceneEditTransform.Trs(nums(t["translation"]), nums(t["rotation"]), nums(t["scale"]))
      }
    val c = o["constraints"] as? Map<*, *>
    fun tol(v: Any?, fallback: Double): Double? =
      when (v) {
        null, false -> null
        true -> fallback
        is Map<*, *> -> (v["tolerance"] as? Number)?.toDouble() ?: fallback
        else -> null
      }
    val constraints =
      c?.let {
        SceneEditConstraints(
          preserveHeightTolerance = tol(it["preserveHeight"], 0.05),
          preserveBoundsTolerance = tol(it["preserveBounds"], 0.1),
          preserveFootprintTolerance = tol(it["preserveFootprint"], 0.1),
          maxBounds = nums(it["maxBounds"]),
          matchMaterialOf = it["matchMaterialOf"] as? String,
        )
      }
    return SceneEditOptions(
      target = (o["target"] as? String) ?: "",
      replacementTarget = o["replacementTarget"] as? String,
      preserveTransform = o["preserveTransform"] != false,
      preserveTargetName = o["preserveTargetName"] != false,
      constraints = constraints,
      op = SceneEditOp.valueOf((o["op"] as String).uppercase()),
      parent = o["parent"] as? String,
      transform = transform,
      copyMaterialFrom = o["copyMaterialFrom"] as? String,
      targets = (o["target"] as? List<*>)?.map { it as String } ?: emptyList(),
    )
  }

  private fun binSize(glb: ByteArray): Int {
    val start = 28 + ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN).getInt(12)
    return if (start <= glb.size) glb.size - start else 0
  }

  private fun withJsonOf(glb: ByteArray, mutate: (MutableMap<String, Any?>) -> Unit): ByteArray {
    @Suppress("UNCHECKED_CAST")
    val j = (MiniJson.parse(MiniJson.stringify(unpackJson(glb))) as Map<String, Any?>).toMutableMap()
    mutate(j)
    val jsonLen = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN).getInt(12)
    return makeGlb(MiniJson.stringify(j), glb.copyOfRange(28 + jsonLen, glb.size))
  }

  @Test
  fun matchesSharedSceneEditGoldens() {
    val dir = goldenDir()
    val base = File(dir, "base.glb").readBytes()
    val rep = File(dir, "replacement.glb").readBytes()
    val golden = MiniJson.asMap(MiniJson.parse(File(dir, "expected.json").readText()))!!
    val tol = (golden["tolerance"] as Number).toDouble()
    assertSummary("base", summarize(base), golden["base"] as Map<*, *>, tol)
    val cases = golden["cases"] as List<*>
    assertEquals(13, cases.size)
    for (cAny in cases) {
      val c = cAny as Map<*, *>
      val name = c["name"] as String
      val opts = optionsFrom(c["options"] as Map<*, *>)
      val caseRep = (c["replacement"] as? String)?.let { File(dir, it).readBytes() } ?: rep
      val replacement = if (opts.op == SceneEditOp.REMOVE) null else caseRep
      val prepared = SceneEditor.prepareSceneEditResult(base, replacement, opts)
      assertEquals("$name warnings", c["warnings"], prepared.warnings)
      val expectedChecks =
        (c["constraints"] as List<*>).map {
          val m = it as Map<*, *>
          SceneEditConstraintResult(m["name"] as String, m["passed"] == true)
        }
      assertEquals("$name constraints", expectedChecks, prepared.constraints)
      assertSummary(name, summarize(prepared.glb), c["expected"] as Map<*, *>, tol)
      // Explicit compaction: same live graph, fewer raw entries / BIN bytes.
      val compactedExpected = c["compacted"] as Map<*, *>
      val compaction = SceneEditor.compactSceneDocument(prepared.glb)
      assertEquals("$name changed", compactedExpected["changed"] == true, compaction.compacted)
      assertEquals("$name compaction warnings", emptyList<String>(), compaction.warnings)
      assertSummary("$name compacted", summarize(compaction.glb), compactedExpected, tol)
      assertEquals("$name reclaimed", (compactedExpected["reclaimedBytes"] as Number).toInt(), compaction.reclaimedBytes)
      assertEquals("$name compacted BIN", (compactedExpected["binByteLength"] as Number).toInt(), binSize(compaction.glb))
      val autoCompacted = c["autoCompacted"] == true

      // preview -> accept -> undo restores the base bytes exactly.
      val editor = SceneEditor(base)
      var applied = 0
      editor.onApplyModel = { applied++ }
      val pv = editor.previewNodeEdit(replacement, opts)
      assertEquals(opts.op, pv.op)
      assertEquals(prepared.warnings, pv.warnings)
      assertEquals("$name auto-compaction", if (autoCompacted) compaction.reclaimedBytes else null, pv.reclaimedBytes)
      if (expectedChecks.any { !it.passed }) {
        assertEquals("$name rejected", SceneEditStatus.REJECTED, pv.status)
        assertEquals(listOf("Edit constraints failed"), pv.errors)
        assertFalse(editor.hasPendingPreview)
        assertEquals(0, applied)
        assertArrayEquals(base, editor.currentGlb)
        continue
      }
      editor.acceptNodeEdit()
      assertSummary(
        "$name accepted",
        summarize(editor.currentGlb),
        if (autoCompacted) compactedExpected else c["expected"] as Map<*, *>,
        tol,
      )
      editor.undoNodeEdit()
      assertArrayEquals("$name undo", base, editor.currentGlb)
    }

    // Reference remapping: the full compacted glTF matches Web.
    val refsGolden = golden["compactionRefs"] as Map<*, *>
    val refs = SceneEditor.compactSceneDocument(File(dir, refsGolden["file"] as String).readBytes())
    assertEquals(emptyList<String>(), refs.warnings)
    assertEquals((refsGolden["reclaimedBytes"] as Number).toInt(), refs.reclaimedBytes)
    assertEquals((refsGolden["binByteLength"] as Number).toInt(), binSize(refs.glb))
    assertEquals(refsGolden["gltf"], unpackJson(refs.glb))
  }

  @Test
  fun multiTargetCompactionAndBoundedGrowth() {
    val dir = goldenDir()
    val base = File(dir, "base.glb").readBytes()
    val rep = File(dir, "replacement.glb").readBytes()
    val refsGlb = File(dir, "compaction_refs.glb").readBytes()
    fun msg(block: () -> Unit): String? =
      try {
        block()
        null
      } catch (e: IllegalArgumentException) {
        e.message
      }

    // Multi-target replace/remove; receipts list every target.
    val multi = SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(targets = listOf("Table", "Lamp")))
    assertEquals(2, summarize(multi.glb).nodes.count { it.name == "HotPad" })
    assertEquals(
      "Overlapping edit targets",
      msg { SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(targets = listOf("Lamp", "LampShade"))) },
    )
    assertEquals(
      "op 'append' takes a single `parent` (`target` is an alias)",
      msg {
        SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, targets = listOf("Lamp", "Table")))
      },
    )
    assertEquals(
      listOf("Lamp", "Table"),
      SceneEditor.editTargets(SceneEditOptions(target = "Lamp", op = SceneEditOp.REMOVE, targets = listOf("Table"))),
    )
    val multiEditor = SceneEditor(base)
    val mr = multiEditor.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, targets = listOf("Lamp", "Table")))
    assertEquals(listOf("Lamp", "Table"), mr.targets)
    assertEquals(
      "Unknown edit op \"compact\"",
      msg { SceneEditor.prepareSceneEditResult(base, null, SceneEditOptions(op = SceneEditOp.COMPACT)) },
    )

    // Fail closed: unprovable references leave the document untouched.
    @Suppress("UNCHECKED_CAST")
    fun mutateIx(f: (MutableList<Any?>) -> Unit): ByteArray =
      withJsonOf(refsGlb) { j ->
        val ext = j["extensions"] as MutableMap<String, Any?>
        val ix = ext["KHR_interactivity"] as MutableMap<String, Any?>
        val graph = (ix["graphs"] as List<*>)[0] as MutableMap<String, Any?>
        val nodes = (graph["nodes"] as List<Any?>).toMutableList()
        f(nodes)
        graph["nodes"] = nodes
      }
    val dangling = mutateIx {
      it.add(mapOf("op" to "pointer/get", "configuration" to mapOf("pointer" to mapOf("value" to listOf("/nodes/4/translation")))))
    }
    val skipped = SceneEditor.compactSceneDocument(dangling)
    assertFalse(skipped.compacted)
    assertArrayEquals(dangling, skipped.glb)
    assertEquals(listOf("Compaction skipped: Edit detaches resource referenced by pointer"), skipped.warnings)
    val dynamic = mutateIx {
      @Suppress("UNCHECKED_CAST")
      (it[1] as MutableMap<String, Any?>)["values"] = mapOf("n" to mapOf("node" to 0, "socket" to "value"))
    }
    assertEquals(
      listOf("Compaction skipped: Dynamic interactivity reference cannot be remapped"),
      SceneEditor.compactSceneDocument(dynamic).warnings,
    )
    val sceneless = withJsonOf(base) {
      it.remove("scenes")
      it.remove("scene")
    }
    assertEquals(listOf("Compaction skipped: Document has no scenes"), SceneEditor.compactSceneDocument(sceneless).warnings)
    val noop = SceneEditor.compactSceneDocument(base)
    assertEquals(0, noop.reclaimedBytes)
    assertFalse(noop.compacted)
    assertArrayEquals(base, noop.glb)
    assertEquals(emptyList<String>(), noop.warnings)
    var idleApplied = 0
    val idle = SceneEditor(base)
    idle.onApplyModel = { idleApplied++ }
    val idleRc = idle.compact()
    assertFalse(idleRc.applied)
    assertEquals(0, idleApplied)
    assertEquals(0, idle.revision)
    // Material MSFT_lod ids must resolve; MOZ_hubs node links fail closed.
    @Suppress("UNCHECKED_CAST")
    val badLod = withJsonOf(refsGlb) {
      ((it["materials"] as List<*>)[1] as MutableMap<String, Any?>)["extensions"] = mapOf("MSFT_lod" to mapOf("ids" to listOf(7)))
    }
    assertEquals(listOf("Compaction skipped: Detached MSFT_lod material"), SceneEditor.compactSceneDocument(badLod).warnings)
    @Suppress("UNCHECKED_CAST")
    val hubs = withJsonOf(refsGlb) {
      it["extensionsUsed"] = (it["extensionsUsed"] as List<*>) + "MOZ_hubs_components"
      ((it["nodes"] as List<*>)[2] as MutableMap<String, Any?>)["extensions"] =
        mapOf("MOZ_hubs_components" to mapOf("link" to mapOf("target" to mapOf("__mhc_link_type" to "node", "index" to 5))))
    }
    assertEquals(
      listOf("Compaction skipped: Unsupported MOZ_hubs_components node link"),
      SceneEditor.compactSceneDocument(hubs).warnings,
    )
    @Suppress("UNCHECKED_CAST")
    val sceneHubs = withJsonOf(refsGlb) {
      it["extensionsUsed"] = (it["extensionsUsed"] as List<*>) + "MOZ_hubs_components"
      ((it["scenes"] as List<*>)[0] as MutableMap<String, Any?>)["extensions"] =
        mapOf("MOZ_hubs_components" to mapOf("link" to mapOf("__mhc_link_type" to "node", "index" to 5)))
    }
    assertEquals(
      listOf("Compaction skipped: Unsupported MOZ_hubs_components node link"),
      SceneEditor.compactSceneDocument(sceneHubs).warnings,
    )
    // Aliased bufferViews would be repacked twice: never grow the BIN.
    @Suppress("UNCHECKED_CAST")
    val aliased = withJsonOf(base) {
      it["bufferViews"] = (it["bufferViews"] as List<*>) + mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 96)
      val accs = it["accessors"] as List<*>
      it["accessors"] = accs + (accs[0] as Map<String, Any?>).plus("bufferView" to 2)
      val mesh1 = (it["meshes"] as List<*>)[1] as MutableMap<String, Any?>
      ((((mesh1["primitives"] as List<*>)[0] as MutableMap<String, Any?>)["attributes"]) as MutableMap<String, Any?>)["POSITION"] = 2
    }
    val grown = SceneEditor.compactSceneDocument(aliased)
    assertFalse(grown.compacted)
    assertArrayEquals(aliased, grown.glb)
    assertEquals(listOf("Compaction skipped: Compaction would grow the BIN"), grown.warnings)
    // The cheap estimate skips the full measurement (and its warnings) when nothing is reclaimable.
    val appendedDynamic =
      SceneEditor.prepareSceneEditResult(dynamic, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Room"))
    val quiet = ArrayList<String>()
    val estimateOnly = SceneEditor.autoCompactSceneDocument(appendedDynamic.glb, SceneEditAutoCompact(minWastedRatio = 0.9), quiet)
    assertEquals(0, estimateOnly.second)
    assertEquals(emptyList<String>(), quiet)
    assertEquals(
      "Invalid autoCompact threshold",
      msg { SceneEditor.autoCompactSceneDocument(base, SceneEditAutoCompact(minWastedRatio = Double.POSITIVE_INFINITY), quiet) },
    )

    // compact(): explicit, not an undo step, undo stays byte-exact.
    val manual = SceneEditor(base, autoCompact = SceneEditAutoCompact.DISABLED)
    manual.previewNodeEdit(rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter"))
    assertEquals("Accept or reject the active preview before compacting", msg { manual.compact() })
    manual.acceptNodeEdit()
    val afterAppend = manual.currentGlb
    val pv = manual.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, target = "HotPad"))
    assertNull(pv.reclaimedBytes)
    manual.acceptNodeEdit()
    val detached = summarize(manual.currentGlb)
    assertEquals(8, detached.rawNodeCount)
    val cr = manual.compact()
    assertEquals(SceneEditStatus.ACCEPTED, cr.status)
    assertEquals(SceneEditOp.COMPACT, cr.op)
    assertTrue(cr.applied)
    assertEquals(176, cr.reclaimedBytes)
    assertEquals(2, cr.undoDepth)
    val compacted = summarize(manual.currentGlb)
    assertEquals(6, compacted.rawNodeCount)
    assertEquals(detached.nodes.map { it.name }, compacted.nodes.map { it.name })
    manual.undoNodeEdit()
    assertArrayEquals(afterAppend, manual.currentGlb)
    manual.undoNodeEdit()
    assertArrayEquals(base, manual.currentGlb)
    val invalid = SceneEditor(base, autoCompact = SceneEditAutoCompact(minWastedRatio = -1.0))
    assertEquals(
      "Invalid autoCompact threshold",
      msg { invalid.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp")) },
    )

    // 50 append/remove/undo cycles stay bounded with the default auto-compaction.
    fun cycles(policy: SceneEditAutoCompact): Triple<Int, Int, ByteArray> {
      val editor = SceneEditor(base, autoCompact = policy)
      var maxBin = 0
      var maxNodes = 0
      repeat(50) {
        editor.previewNodeEdit(rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter"))
        editor.acceptNodeEdit()
        editor.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, target = "HotPad"))
        editor.acceptNodeEdit()
        editor.undoNodeEdit()
        editor.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, target = "HotPad"))
        editor.acceptNodeEdit()
        maxBin = max(maxBin, binSize(editor.currentGlb))
        maxNodes = max(maxNodes, summarize(editor.currentGlb).rawNodeCount)
      }
      return Triple(maxBin, maxNodes, editor.currentGlb)
    }
    val bounded = cycles(SceneEditAutoCompact())
    assertTrue("bounded BIN ${bounded.first}", bounded.first <= 2 * (168 + 176))
    assertTrue("bounded nodes ${bounded.second}", bounded.second <= 8)
    assertEquals(summarize(base).nodes.map { it.name }, summarize(bounded.third).nodes.map { it.name })
    val unbounded = cycles(SceneEditAutoCompact.DISABLED)
    assertTrue("uncompacted grows ${unbounded.first}", unbounded.first >= 168 + 50 * 176)
  }

  @Test
  fun appendAndRemoveSemanticsAndGuards() {
    val dir = goldenDir()
    val base = File(dir, "base.glb").readBytes()
    val rep = File(dir, "replacement.glb").readBytes()

    // Append keeps existing indices and prunes unreachable replacement content.
    val appended = SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter"))
    val g = unpackJson(appended.glb)
    val g0 = unpackJson(base)
    val nodes = g["nodes"] as List<*>
    assertEquals(8, nodes.size)
    assertEquals(listOf(2, 6), ints((nodes[1] as Map<*, *>)["children"]))
    for (i in 0 until 6) {
      assertEquals((g0["nodes"] as List<*>)[i].let { (it as Map<*, *>)["name"] }, (nodes[i] as Map<*, *>)["name"])
    }
    assertEquals(3, (g["materials"] as List<*>).size)

    // target is an alias for parent; conflicts and missing parents are rejected.
    val viaTarget = SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, target = "Lamp"))
    assertEquals(listOf(4, 6), ints(((unpackJson(viaTarget.glb)["nodes"] as List<*>)[3] as Map<*, *>)["children"]))
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, target = "Room", parent = "Lamp"))
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Nope"))
    }
    for (bad in
      listOf(
        SceneEditTransform.Trs(translation = doubleArrayOf(0.0, Double.NaN, 0.0)),
        SceneEditTransform.Trs(rotation = doubleArrayOf(0.0, 0.0, 0.0, 2.0)),
        SceneEditTransform.Trs(scale = doubleArrayOf(1.0, 1.0)),
        SceneEditTransform.Matrix(DoubleArray(15)),
      )) {
      assertThrows(IllegalArgumentException::class.java) {
        SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, transform = bad))
      }
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(target = "Table", parent = "Room"))
    }

    // Constraints: maxBounds + matchMaterialOf graded, preserve* ignored with a warning.
    val graded =
      SceneEditor.prepareSceneEditResult(
        base,
        rep,
        SceneEditOptions(
          op = SceneEditOp.APPEND,
          parent = "Counter",
          copyMaterialFrom = "Lamp",
          constraints =
            SceneEditConstraints(
              preserveHeightTolerance = 0.05,
              maxBounds = doubleArrayOf(1.0, 1.0, 1.0),
              matchMaterialOf = "LampShade",
            ),
        ),
      )
    assertEquals(
      listOf(SceneEditConstraintResult("maxBounds", true), SceneEditConstraintResult("matchMaterialOf", true)),
      graded.constraints,
    )
    assertEquals(listOf("Constraint \"preserveHeight\" is ignored for op 'append'"), graded.warnings)

    // Remove: detach-only, then remove-then-append resolves to the attached node.
    val removed = SceneEditor.prepareSceneEditResult(base, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    val rg = unpackJson(removed.glb)
    assertEquals(6, (rg["nodes"] as List<*>).size)
    assertEquals(listOf(1, 5), ints(((rg["nodes"] as List<*>)[0] as Map<*, *>)["children"]))
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(removed.glb, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    }

    // Fail-closed guards: animated descendant, interactivity pointer, skin joint.
    fun withJson(mutate: (MutableMap<String, Any?>) -> Unit): ByteArray {
      @Suppress("UNCHECKED_CAST")
      val j = (MiniJson.parse(MiniJson.stringify(unpackJson(base))) as Map<String, Any?>).toMutableMap()
      mutate(j)
      val bb = ByteBuffer.wrap(base).order(ByteOrder.LITTLE_ENDIAN)
      val jsonLen = bb.getInt(12)
      val bin = base.copyOfRange(28 + jsonLen, base.size)
      return makeGlb(MiniJson.stringify(j), bin)
    }
    val animated = withJson {
      it["animations"] =
        listOf(mapOf("samplers" to listOf(mapOf("input" to 0, "output" to 0)), "channels" to listOf(mapOf("sampler" to 0, "target" to mapOf("node" to 4, "path" to "translation")))))
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(animated, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    }
    val pointer = withJson {
      it["extensionsUsed"] = listOf("KHR_interactivity")
      it["extensions"] =
        mapOf("KHR_interactivity" to mapOf("graphs" to listOf(mapOf("nodes" to listOf(mapOf("op" to "pointer/set", "configuration" to mapOf("pointer" to mapOf("value" to listOf("/nodes/4/translation")))))))))
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(pointer, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    }
    SceneEditor.prepareSceneEditResult(pointer, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Table"))
    val skinned = withJson { it["skins"] = listOf(mapOf("joints" to listOf(4))) }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(skinned, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    }
    val instanced = withJson {
      it["extensionsUsed"] = listOf("EXT_mesh_gpu_instancing")
      @Suppress("UNCHECKED_CAST")
      val n1 = ((it["nodes"] as List<*>)[1] as MutableMap<String, Any?>)
      n1["extensions"] = mapOf("EXT_mesh_gpu_instancing" to mapOf("attributes" to emptyMap<String, Any?>()))
    }
    assertThrows(IllegalArgumentException::class.java) {
      SceneEditor.prepareSceneEditResult(instanced, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter"))
    }

    // Receipts and multi-step undo across ops.
    val editor = SceneEditor(base)
    val p1 = editor.previewNodeEdit(rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter"))
    assertEquals(listOf("Counter"), p1.targets)
    editor.acceptNodeEdit()
    val afterAppend = editor.currentGlb
    val p2 = editor.previewNodeEdit(SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp"))
    assertEquals(listOf("Lamp"), p2.targets)
    assertEquals(SceneEditOp.REMOVE, p2.op)
    editor.acceptNodeEdit()
    editor.undoNodeEdit()
    assertArrayEquals(afterAppend, editor.currentGlb)
    editor.undoNodeEdit()
    assertArrayEquals(base, editor.currentGlb)
    assertNull(SceneEditor.editTargets(SceneEditOptions(op = SceneEditOp.APPEND)).firstOrNull())

    // Exact cross-platform error strings.
    fun msg(block: () -> Unit): String? =
      try {
        block()
        null
      } catch (e: IllegalArgumentException) {
        e.message
      }
    assertEquals(
      "Target \"Nope\" is absent or ambiguous",
      msg { SceneEditor.prepareSceneEditResult(base, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Nope")) },
    )
    assertEquals(
      "Target \"Lamp\" is not attached to a scene",
      msg { SceneEditor.prepareSceneEditResult(removed.glb, rep, SceneEditOptions(target = "Lamp")) },
    )
    assertEquals(
      "Edit detaches node referenced by KHR_interactivity",
      msg { SceneEditor.prepareSceneEditResult(pointer, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp")) },
    )
    // Replace runs the same reference checks (old children are compacted away).
    assertEquals(
      "Edit detaches resource referenced by pointer",
      msg { SceneEditor.prepareSceneEditResult(pointer, rep, SceneEditOptions(target = "Lamp")) },
    )

    // Hostile input fails with errors, never crashes.
    val badScene = withJson { it["scene"] = 3_000_000_000.0 }
    assertEquals(
      "Invalid active scene",
      msg { SceneEditor.prepareSceneEditResult(badScene, rep, SceneEditOptions(op = SceneEditOp.APPEND)) },
    )
    val negScene = withJson { it["scene"] = -1 }
    assertTrue(msg { SceneEditor.prepareSceneEditResult(negScene, rep, SceneEditOptions(op = SceneEditOp.APPEND)) } != null)
    val shortTrs = withJson {
      @Suppress("UNCHECKED_CAST")
      ((it["nodes"] as List<*>)[2] as MutableMap<String, Any?>)["rotation"] = listOf(0, 0)
    }
    // Malformed TRS outside the edited subtree does not block an edit (Web parity).
    assertNull(msg { SceneEditor.prepareSceneEditResult(shortTrs, rep, SceneEditOptions(op = SceneEditOp.APPEND, parent = "Counter")) })
    // Replace on a scene-less base and bad replacement roots fail cleanly.
    val sceneless = withJson {
      it.remove("scenes")
      it.remove("scene")
    }
    assertEquals("Invalid node reference", msg { SceneEditor.prepareSceneEditResult(sceneless, rep, SceneEditOptions(target = "Table")) })
    for (badRoot in listOf(-6, 99)) {
      val badRep = run {
        @Suppress("UNCHECKED_CAST")
        val j = (MiniJson.parse(MiniJson.stringify(unpackJson(rep))) as Map<String, Any?>).toMutableMap()
        j["scenes"] = listOf(mapOf("nodes" to listOf(badRoot)))
        val bb = ByteBuffer.wrap(rep).order(ByteOrder.LITTLE_ENDIAN)
        makeGlb(MiniJson.stringify(j), rep.copyOfRange(28 + bb.getInt(12), rep.size))
      }
      assertEquals("Invalid node reference", msg { SceneEditor.prepareSceneEditResult(base, badRep, SceneEditOptions(target = "Table")) })
    }
    val truncated = base.copyOf(base.size - 8)
    ByteBuffer.wrap(truncated).order(ByteOrder.LITTLE_ENDIAN).putInt(8, truncated.size)
    assertEquals("Truncated GLB BIN", msg { SceneEditor.prepareSceneEditResult(truncated, null, SceneEditOptions(op = SceneEditOp.REMOVE, target = "Lamp")) })
    val evilRep = run {
      @Suppress("UNCHECKED_CAST")
      val j = (MiniJson.parse(MiniJson.stringify(unpackJson(rep))) as Map<String, Any?>).toMutableMap()
      @Suppress("UNCHECKED_CAST")
      ((j["bufferViews"] as List<*>)[0] as MutableMap<String, Any?>)["byteOffset"] = -168
      val bb = ByteBuffer.wrap(rep).order(ByteOrder.LITTLE_ENDIAN)
      makeGlb(MiniJson.stringify(j), rep.copyOfRange(28 + bb.getInt(12), rep.size))
    }
    assertEquals(
      "Invalid bufferView byte range",
      msg { SceneEditor.prepareSceneEditResult(base, evilRep, SceneEditOptions(op = SceneEditOp.APPEND)) },
    )
    val rotated = run {
      @Suppress("UNCHECKED_CAST")
      val j = (MiniJson.parse(MiniJson.stringify(unpackJson(rep))) as Map<String, Any?>).toMutableMap()
      @Suppress("UNCHECKED_CAST")
      ((j["nodes"] as List<*>)[0] as MutableMap<String, Any?>)["rotation"] = listOf(0, 0.3826834323650898, 0, 0.9238795325112867)
      val bb = ByteBuffer.wrap(rep).order(ByteOrder.LITTLE_ENDIAN)
      makeGlb(MiniJson.stringify(j), rep.copyOfRange(28 + bb.getInt(12), rep.size))
    }
    assertTrue(
      msg {
        SceneEditor.prepareSceneEditResult(
          base, rotated, SceneEditOptions(op = SceneEditOp.APPEND, transform = SceneEditTransform.Trs(scale = doubleArrayOf(3.0, 1.0, 1.0))),
        )
      }!!.contains("would shear"),
    )

    // Repeated replace stays bounded (compaction reclaims the old subtree).
    var cycled = base
    val sizes = ArrayList<Int>()
    repeat(6) {
      cycled = SceneEditor.prepareSceneEditResult(cycled, rep, SceneEditOptions(target = "Table")).glb
      sizes.add(cycled.size)
    }
    assertEquals(sizes.drop(1), sizes.dropLast(1))

    // Replacements may carry safe KHR material extensions (emissive_strength, iridescence,
    // anisotropy, dispersion), while KHR_materials_variants remains rejected.
    val emRep = run {
      @Suppress("UNCHECKED_CAST")
      val j = (MiniJson.parse(MiniJson.stringify(unpackJson(rep))) as Map<String, Any?>).toMutableMap()
      val extList =
        listOf(
          "KHR_materials_emissive_strength",
          "KHR_materials_iridescence",
          "KHR_materials_anisotropy",
          "KHR_materials_dispersion",
        )
      j["extensionsUsed"] = extList
      @Suppress("UNCHECKED_CAST")
      val mat0 = (j["materials"] as List<*>)[0] as MutableMap<String, Any?>
      mat0["extensions"] =
        mapOf(
          "KHR_materials_emissive_strength" to mapOf("emissiveStrength" to 2.5),
          "KHR_materials_iridescence" to mapOf("iridescenceFactor" to 0.4),
          "KHR_materials_anisotropy" to mapOf("anisotropyStrength" to 0.3),
          "KHR_materials_dispersion" to mapOf("dispersion" to 0.1),
        )
      val bb = ByteBuffer.wrap(rep).order(ByteOrder.LITTLE_ENDIAN)
      makeGlb(MiniJson.stringify(j), rep.copyOfRange(28 + bb.getInt(12), rep.size))
    }
    val emMerged = SceneEditor.prepareSceneEditResult(base, emRep, SceneEditOptions(op = SceneEditOp.APPEND))
    val emUsed = (unpackJson(emMerged.glb)["extensionsUsed"] as List<*>).map { it.toString() }.toSet()
    assertTrue(emUsed.contains("KHR_materials_emissive_strength"))
    assertTrue(emUsed.contains("KHR_materials_iridescence"))
    assertTrue(emUsed.contains("KHR_materials_anisotropy"))
    assertTrue(emUsed.contains("KHR_materials_dispersion"))

    val varRep = run {
      @Suppress("UNCHECKED_CAST")
      val j = (MiniJson.parse(MiniJson.stringify(unpackJson(rep))) as Map<String, Any?>).toMutableMap()
      j["extensionsUsed"] = listOf("KHR_materials_variants")
      val bb = ByteBuffer.wrap(rep).order(ByteOrder.LITTLE_ENDIAN)
      makeGlb(MiniJson.stringify(j), rep.copyOfRange(28 + bb.getInt(12), rep.size))
    }
    assertEquals(
      "Unsupported replacement features",
      msg { SceneEditor.prepareSceneEditResult(base, varRep, SceneEditOptions(op = SceneEditOp.APPEND)) },
    )
  }
}
