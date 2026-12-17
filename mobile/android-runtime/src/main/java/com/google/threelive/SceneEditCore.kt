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

/** Error raised by [SceneEditor] edits; messages match Web `three-live/edits` verbatim. */
class SceneEditException(message: String) : IllegalArgumentException(message)

/**
 * Line-by-line port of the Web `three-live/src/plugins/edits.ts` scene edit algorithm (document
 * validation, subtree merge, compaction with `KHR_interactivity` / `KHR_animation_pointer` /
 * `MSFT_lod` / meshopt remapping, world-space vertex bounds, and constraint grading). Error strings
 * are identical to Web so receipts and tests match across platforms.
 */
internal object SceneEditCore {
  const val MAX_BYTES = 64 * 1024 * 1024
  const val MAX_JSON_BYTES = 4 * 1024 * 1024

  private fun khrMat(s: String) = s.split(' ').map { "KHR_materials_$it" }

  private val ALLOWED_REPLACEMENT_EXTENSIONS: Set<String> =
    (khrMat("unlit clearcoat transmission ior volume specular sheen") +
        listOf(
          "KHR_mesh_quantization",
          "KHR_node_visibility",
          "KHR_texture_transform",
          "EXT_meshopt_compression",
          "KHR_meshopt_compression",
        ))
      .toSet()

  private val SAFE_TARGET_NODE_EXTENSIONS =
    setOf("KHR_node_visibility", "ANDROID_xr_scenecore", "MOZ_hubs_components")

  private val SUPPORTED_BASE_EXTENSIONS: Set<String> =
    ALLOWED_REPLACEMENT_EXTENSIONS +
      SAFE_TARGET_NODE_EXTENSIONS +
      khrMat("emissive_strength iridescence anisotropy dispersion variants") +
      listOf(
        "KHR_texture_transform",
        "KHR_lights_punctual",
        "KHR_audio_emitter",
        "KHR_interactivity",
        "KHR_animation_pointer",
        "EXT_mesh_gpu_instancing",
        "MSFT_lod",
      )

  private val FORBIDDEN_PTR_SEGMENTS = setOf("__proto__", "constructor", "prototype")
  private val INDEX_LEAF_SEGMENTS =
    "mesh skin camera children material indices bufferView source sampler".split(' ').toSet()

  fun fail(m: String): Nothing = throw SceneEditException(m)

  // ---- JSON helpers (values are MutableMap<String, Any?> / MutableList<Any?> / Double / ...) ---

  class Doc(var gltf: MutableMap<String, Any?>, var bin: ByteArray)

  @Suppress("UNCHECKED_CAST")
  fun obj(v: Any?): MutableMap<String, Any?>? = v as? MutableMap<String, Any?>

  @Suppress("UNCHECKED_CAST")
  fun arr(v: Any?): MutableList<Any?>? = v as? MutableList<Any?>

  fun num(v: Any?): Double? = if (v is Number && v !is Byte) v.toDouble() else null

  /** JS `Number.isInteger` + safe Int conversion. */
  fun int(v: Any?): Int? {
    val d = num(v) ?: return null
    if (!d.isFinite() || d != Math.rint(d) || d < Int.MIN_VALUE || d > Int.MAX_VALUE) return null
    return d.toInt()
  }

  /** `v !== undefined` for a JSON-ish value (Kotlin null == JSON null or absent). */
  private fun has(m: Map<String, Any?>?, k: String): Boolean = m != null && m.containsKey(k)

  fun deepMutable(v: Any?): Any? =
    when (v) {
      is Map<*, *> -> {
        val out = LinkedHashMap<String, Any?>()
        for ((k, vv) in v) if (k is String) out[k] = deepMutable(vv)
        out
      }
      is List<*> -> v.mapTo(ArrayList(v.size)) { deepMutable(it) }
      else -> v
    }

  @Suppress("UNCHECKED_CAST")
  fun clone(m: MutableMap<String, Any?>): MutableMap<String, Any?> =
    deepMutable(m) as MutableMap<String, Any?>

  /** JS `o[k] = v` where `undefined` drops the key on serialization. */
  private fun put(o: MutableMap<String, Any?>, k: String, v: Any?) {
    if (v == null) o.remove(k) else o[k] = v
  }

  private fun list(g: MutableMap<String, Any?>, key: String): MutableList<Any?> =
    arr(g[key]) ?: ArrayList<Any?>().also { g[key] = it }

  private fun nodesOf(g: Map<String, Any?>): MutableList<Any?> = arr(g["nodes"]) ?: ArrayList()

  private fun nodeAt(g: Map<String, Any?>, i: Int): MutableMap<String, Any?> =
    obj(nodesOf(g).getOrNull(i)) ?: fail("Invalid node reference")

  private fun children(n: Map<String, Any?>?): List<Any?> = arr(n?.get("children")) ?: emptyList()

  internal fun meshoptExt(holder: Any?): MutableMap<String, Any?>? {
    val ext = obj(obj(holder)?.get("extensions")) ?: return null
    return obj(ext["KHR_meshopt_compression"]) ?: obj(ext["EXT_meshopt_compression"])
  }

  // ---- GLB container ------------------------------------------------------------------------

  private fun u32(bb: ByteBuffer, at: Int): Long = bb.getInt(at).toLong() and 0xffffffffL

  fun unpack(bytes: ByteArray): Doc {
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    if (bytes.size < 20 || u32(bb, 0) != 0x46546c67L || u32(bb, 4) != 2L) fail("Invalid GLB header")
    val totalLen = u32(bb, 8)
    val jsonLen = u32(bb, 12)
    if (totalLen > bytes.size || u32(bb, 16) != 0x4e4f534aL || 20 + jsonLen > totalLen) {
      fail("Invalid GLB JSON chunk")
    }
    if (jsonLen > MAX_JSON_BYTES) fail("Edit document exceeds storage limit")
    val root =
      try {
        MiniJson.parse(String(bytes, 20, jsonLen.toInt(), Charsets.UTF_8))
      } catch (e: Exception) {
        fail("Invalid GLB JSON chunk")
      }
    val gltf = obj(deepMutable(root as? Map<*, *> ?: fail("Invalid GLB JSON chunk"))) ?: fail("Invalid GLB JSON chunk")
    var bin = ByteArray(0)
    val bh = 20 + jsonLen
    if (bh + 8 <= totalLen && u32(bb, bh.toInt() + 4) == 0x004e4942L) {
      val bl = u32(bb, bh.toInt())
      if (bh + 8 + bl > totalLen) fail("Truncated GLB BIN")
      if (bl > MAX_BYTES) fail("Edit document exceeds storage limit")
      bin = bytes.copyOfRange(bh.toInt() + 8, (bh + 8 + bl).toInt())
    }
    return Doc(gltf, bin)
  }

  fun pack(doc: Doc): ByteArray {
    val rawJson = MiniJson.stringify(doc.gltf).toByteArray(Charsets.UTF_8)
    if (rawJson.size > MAX_JSON_BYTES || doc.bin.size > MAX_BYTES) {
      fail("Edit document exceeds storage limit")
    }
    val paddedJsonLen = (rawJson.size + 3) and -4
    val paddedBinLen = (doc.bin.size + 3) and -4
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
      System.arraycopy(doc.bin, 0, out, binOff + 8, doc.bin.size)
    }
    return out
  }

  // ---- Validation -------------------------------------------------------------------------------

  private fun checkExtObj(holder: Any?) {
    val h = obj(holder) ?: return
    val ext = h["extensions"] ?: return
    if (ext is List<*>) fail("Invalid extensions container")
    val m = ext as? Map<*, *> ?: return
    for (k in m.keys) if (k !in SUPPORTED_BASE_EXTENSIONS) fail("Unsupported extension \"$k\"")
  }

  fun visitMatTextures(v: Any?, fn: (MutableMap<String, Any?>) -> Unit) {
    val m = obj(v) ?: return
    for ((k, c) in m.entries.toList()) {
      val cm = obj(c) ?: continue
      if (k.endsWith("Texture") && cm["index"] is Number) fn(cm)
      visitMatTextures(cm, fn)
    }
  }

  fun assertSupportedBaseExtensions(g: Map<String, Any?>) {
    for (k in (arr(g["extensionsUsed"]) ?: emptyList()) + (arr(g["extensionsRequired"]) ?: emptyList())) {
      if (k !in SUPPORTED_BASE_EXTENSIONS) fail("Unsupported extension \"$k\"")
    }
    checkExtObj(g)
    for (key in listOf("scenes", "nodes", "meshes", "materials", "textures", "samplers", "images",
      "accessors", "bufferViews", "buffers", "skins", "cameras", "animations")) {
      for (item in arr(g[key]) ?: emptyList()) checkExtObj(item)
    }
    for (m in arr(g["meshes"]) ?: emptyList()) for (p in arr(obj(m)?.get("primitives")) ?: emptyList()) checkExtObj(p)
    for (m in arr(g["materials"]) ?: emptyList()) visitMatTextures(m) { checkExtObj(it) }
    for (a in arr(g["animations"]) ?: emptyList()) {
      for (s in arr(obj(a)?.get("samplers")) ?: emptyList()) checkExtObj(s)
      for (c in arr(obj(a)?.get("channels")) ?: emptyList()) {
        checkExtObj(c)
        checkExtObj(obj(c)?.get("target"))
      }
    }
  }

  /** Nodes reachable from any scene, or null when the document has no scenes. */
  fun attachedNodes(g: Map<String, Any?>): Set<Int>? {
    val scenes = arr(g["scenes"]) ?: return null
    if (scenes.isEmpty()) return null
    val nodes = nodesOf(g)
    val out = HashSet<Int>()
    val pending = ArrayList<Any?>()
    for (s in scenes) pending.addAll(arr(obj(s)?.get("nodes")) ?: emptyList())
    while (pending.isNotEmpty()) {
      val i = int(pending.removeAt(pending.size - 1)) ?: continue
      if (i in out) continue
      val n = obj(nodes.getOrNull(i)) ?: continue
      out.add(i)
      pending.addAll(children(n))
    }
    return out
  }

  fun resolveTargets(g: Map<String, Any?>, names: List<String>): List<Int> {
    if (names.isEmpty() || names.any { it.isBlank() }) fail("An edit needs named targets")
    val nodes = nodesOf(g)
    val attached = attachedNodes(g)
    val out = LinkedHashSet<Int>()
    for (name in names) {
      var found = nodes.indices.filter { obj(nodes[it])?.get("name") == name }
      if (attached != null) {
        val live = found.filter { it in attached }
        if (live.isNotEmpty()) found = live
      }
      if (found.size != 1) fail("Target \"$name\" is absent or ambiguous")
      out.add(found[0])
    }
    return out.toList()
  }

  fun collectDescendants(g: Map<String, Any?>, roots: List<Int>): LinkedHashSet<Int> {
    val nodes = nodesOf(g)
    val result = LinkedHashSet<Int>()
    val pending = ArrayList<Any?>(roots)
    while (pending.isNotEmpty()) {
      val raw = pending.removeAt(pending.size - 1)
      val i = int(raw) ?: fail("Invalid node reference")
      if (i in result) continue
      val n = obj(nodes.getOrNull(i)) ?: fail("Invalid node reference")
      result.add(i)
      pending.addAll(children(n))
    }
    return result
  }

  // ---- Bounds -------------------------------------------------------------------------------

  class Bounds(val min: DoubleArray, val max: DoubleArray) {
    val size = DoubleArray(3) { max[it] - min[it] }
  }

  private val COMPONENT_SIZE = mapOf(5120 to 1, 5121 to 1, 5122 to 2, 5123 to 2, 5125 to 4, 5126 to 4)

  /** Random-access POSITION reader (no full-array allocation). */
  private class PosReader(val count: Int, val get: (Int, Int) -> Double)

  private fun readPositions(g: Map<String, Any?>, bin: ByteArray, accAny: Any?): PosReader? {
    val acc = obj(accAny) ?: return null
    val bvIdx = int(acc["bufferView"]) ?: return null
    val bv = obj(arr(g["bufferViews"])?.getOrNull(bvIdx)) ?: return null
    val count = int(acc["count"] ?: 0.0) ?: return null
    if (count <= 0) return null
    val ct = int(acc["componentType"] ?: 5126.0) ?: 5126
    val size = COMPONENT_SIZE[ct] ?: fail("glTF accessor has unsupported componentType $ct")
    val elem = size * 3
    val bs = int(bv["byteStride"]) ?: 0
    val stride = if (bs > 0) bs else elem
    val baseD = (num(bv["byteOffset"]) ?: 0.0) + (num(acc["byteOffset"]) ?: 0.0)
    if (baseD != Math.rint(baseD) || baseD < 0 || stride < elem ||
      baseD + (count - 1).toDouble() * stride + elem > bin.size) {
      fail("glTF accessor reads past the end of the binary buffer (${bin.size} bytes)")
    }
    val base = baseD.toInt()
    val bb = ByteBuffer.wrap(bin).order(ByteOrder.LITTLE_ENDIAN)
    val norm = acc["normalized"] == true
    return PosReader(count) { i, c ->
      val o = base + i * stride + c * size
      when (ct) {
        5126 -> bb.getFloat(o).toDouble()
        5120 -> bb.get(o).toDouble().let { if (norm) max(it / 127, -1.0) else it }
        5121 -> (bb.get(o).toInt() and 0xff).toDouble().let { if (norm) it / 255 else it }
        5122 -> bb.getShort(o).toDouble().let { if (norm) max(it / 32767, -1.0) else it }
        5123 -> (bb.getShort(o).toInt() and 0xffff).toDouble().let { if (norm) it / 65535 else it }
        else -> (bb.getInt(o).toLong() and 0xffffffffL).toDouble().let { if (norm) it / 4294967295.0 else it }
      }
    }
  }

  private fun readPrimitiveIndices(g: Map<String, Any?>, bin: ByteArray, idxIndex: Int, vertexCount: Int): IntArray {
    val acc = obj(arr(g["accessors"])?.getOrNull(idxIndex))
    val bv = obj(arr(g["bufferViews"])?.getOrNull(int(acc?.get("bufferView")) ?: -1))
    if (acc == null || bv == null || acc["sparse"] != null || meshoptExt(bv) != null ||
      acc["normalized"] == true || (acc["type"] != null && acc["type"] != "SCALAR")) {
      fail("Invalid or compressed index accessor")
    }
    val count = int(acc["count"] ?: 0.0) ?: -1
    val ct = int(acc["componentType"]) ?: 0
    val size = when (ct) { 5121 -> 1; 5123 -> 2; 5125 -> 4; else -> 0 }
    val bs = int(bv["byteStride"]) ?: 0
    val stride = if (bs > 0) bs else size
    val baseD = (num(bv["byteOffset"]) ?: 0.0) + (num(acc["byteOffset"]) ?: 0.0)
    if (size == 0 || count <= 0 || baseD != Math.rint(baseD) || baseD < 0 || stride < size ||
      baseD + (count - 1).toDouble() * stride + size > bin.size) {
      fail("Invalid index accessor range")
    }
    val base = baseD.toInt()
    val bb = ByteBuffer.wrap(bin).order(ByteOrder.LITTLE_ENDIAN)
    val out = IntArray(count)
    for (i in 0 until count) {
      val o = base + i * stride
      val v: Long = when (ct) {
        5121 -> (bb.get(o).toInt() and 0xff).toLong()
        5123 -> (bb.getShort(o).toInt() and 0xffff).toLong()
        else -> bb.getInt(o).toLong() and 0xffffffffL
      }
      if (v >= vertexCount) fail("Vertex index out of bounds")
      out[i] = v.toInt()
    }
    return out
  }

  /** JS-like TRS read: absent -> default, malformed components -> NaN (Web parity). */
  private fun trsArrays(n: Map<String, Any?>): Triple<DoubleArray?, DoubleArray?, DoubleArray?> {
    fun vec(key: String, len: Int): DoubleArray? {
      val v = n[key] ?: return null
      val l = v as? List<*>
      return DoubleArray(len) { i -> num(l?.getOrNull(i)) ?: Double.NaN }
    }
    return Triple(vec("translation", 3), vec("rotation", 4), vec("scale", 3))
  }

  fun trsMatrix(t: DoubleArray?, q: DoubleArray?, s: DoubleArray?): DoubleArray {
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

  fun mulMat4(a: DoubleArray, b: DoubleArray): DoubleArray {
    val out = DoubleArray(16)
    for (col in 0 until 4) for (row in 0 until 4) {
      var v = 0.0
      for (k in 0 until 4) v += a[k * 4 + row] * b[col * 4 + k]
      out[col * 4 + row] = v
    }
    return out
  }

  fun localMatrix(n: Map<String, Any?>): DoubleArray {
    val m = n["matrix"] as? List<*>
    if (m != null && m.size == 16) return DoubleArray(16) { num(m[it]) ?: Double.NaN }
    val (t, r, s) = trsArrays(n)
    return trsMatrix(t, r, s)
  }

  /** Port of Web `resolveNodeWorldMatrices` (active scene roots, then orphans; depth <= 128). */
  fun worldMatrices(g: Map<String, Any?>): Array<DoubleArray> {
    val nodes = nodesOf(g)
    val count = nodes.size
    val out = Array(count) { doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0) }
    if (count == 0) return out
    val childIdx = HashSet<Int>()
    for (n in nodes) for (c in children(obj(n))) int(c)?.let { childIdx.add(it) }
    val visited = HashSet<Int>()
    fun compute(i: Int, parent: DoubleArray?, depth: Int) {
      if (depth > 128 || i < 0 || i >= count || i in visited) return
      visited.add(i)
      val n = obj(nodes[i]) ?: return
      val local = localMatrix(n)
      out[i] = if (parent != null) mulMat4(parent, local) else local
      for (c in children(n)) int(c)?.let { compute(it, out[i], depth + 1) }
    }
    val roots = ArrayList<Int>()
    val scenes = arr(g["scenes"])
    val active = obj(scenes?.getOrNull(int(g["scene"] ?: 0.0) ?: -1))
    val activeNodes = arr(active?.get("nodes"))
    if (activeNodes != null) {
      for (r in activeNodes) int(r)?.let { roots.add(it) }
    } else {
      for (i in 0 until count) if (i !in childIdx) roots.add(i)
    }
    for (r in roots) compute(r, null, 0)
    for (i in 0 until count) if (i !in childIdx && i !in roots) compute(i, null, 0)
    return out
  }

  fun computeSubtreeBounds(doc: Doc, roots: List<Int>): Bounds {
    val g = doc.gltf
    val matrices = worldMatrices(g)
    val mn = doubleArrayOf(Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY)
    val mx = doubleArrayOf(Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY)
    for (i in collectDescendants(g, roots)) {
      val node = nodeAt(g, i)
      if (obj(node["extensions"])?.containsKey("EXT_mesh_gpu_instancing") == true || node.containsKey("skin")) {
        fail("Bounds constraints on skinned or instanced targets need an explicit adapter")
      }
      val mesh = obj(arr(g["meshes"])?.getOrNull(int(node["mesh"]) ?: -1)) ?: continue
      for (pAny in arr(mesh["primitives"]) ?: emptyList()) {
        val p = obj(pAny) ?: continue
        val accessor = obj(arr(g["accessors"])?.getOrNull(int(obj(p["attributes"])?.get("POSITION")) ?: -1))
        if (accessor?.get("sparse") != null ||
          meshoptExt(arr(g["bufferViews"])?.getOrNull(int(accessor?.get("bufferView")) ?: -1)) != null) {
          fail("Compressed or sparse bounds need decoded bufferViews")
        }
        val positions = readPositions(g, doc.bin, accessor) ?: fail("Target has no readable positions")
        val vertCount = positions.count
        val indices =
          if (p.containsKey("indices")) {
            readPrimitiveIndices(g, doc.bin, int(p["indices"]) ?: -1, vertCount)
          } else {
            null
          }
        val seen = if (indices != null) BooleanArray(vertCount) else null
        val drawCount = indices?.size ?: vertCount
        val m = matrices[i]
        for (k in 0 until drawCount) {
          val vi = indices?.get(k) ?: k
          if (seen != null) {
            if (seen[vi]) continue
            seen[vi] = true
          }
          val px = positions.get(vi, 0)
          val py = positions.get(vi, 1)
          val pz = positions.get(vi, 2)
          for (axis in 0 until 3) {
            val v = m[axis] * px + m[4 + axis] * py + m[8 + axis] * pz + m[12 + axis]
            if (!v.isFinite() || !v.toFloat().isFinite()) fail("Target transform is not representable")
            mn[axis] = min(mn[axis], v)
            mx[axis] = max(mx[axis], v)
          }
        }
      }
    }
    if (!mn[0].isFinite()) fail("Target has no geometry")
    return Bounds(mn, mx)
  }

  // ---- Compaction ---------------------------------------------------------------------------

  /** True when [v] (any JSON value) contains an object key [key] at any depth. */
  fun hasKey(v: Any?, key: String): Boolean =
    when (v) {
      is Map<*, *> -> v.containsKey(key) || v.values.any { hasKey(it, key) }
      is List<*> -> v.any { hasKey(it, key) }
      else -> false
    }

  private fun compactList(g: MutableMap<String, Any?>, key: String, live: Set<Int>): Map<Int, Int> {
    val remap = HashMap<Int, Int>()
    val src = arr(g[key]) ?: return remap
    val out = ArrayList<Any?>()
    for (i in src.indices) {
      if (i in live) {
        remap[i] = out.size
        out.add(src[i])
      }
    }
    if (out.isNotEmpty()) g[key] = out else g.remove(key)
    return remap
  }

  /** Port of Web `compactGltfDocument`. Returns the node remap. */
  fun compactGltfDocument(doc: Doc, replacedTargets: Set<Int> = emptySet()): Map<Int, Int> {
    val g = doc.gltf
    val sceneRoots = ArrayList<Int>()
    for (s in arr(g["scenes"]) ?: emptyList()) {
      for (r in arr(obj(s)?.get("nodes")) ?: emptyList()) sceneRoots.add(int(r) ?: fail("Invalid node reference"))
    }
    val liveNodes = collectDescendants(g, sceneRoots)
    val queue = ArrayList(liveNodes)
    while (queue.isNotEmpty()) {
      val ni = queue.removeAt(queue.size - 1)
      val nd = obj(nodesOf(g).getOrNull(ni))
      val skin = obj(arr(g["skins"])?.getOrNull(int(nd?.get("skin")) ?: -1))
      val extra = ArrayList<Any?>()
      if (skin != null) {
        extra.addAll(arr(skin["joints"]) ?: emptyList())
        extra.add(skin["skeleton"])
      }
      extra.addAll(arr(obj(obj(nd?.get("extensions"))?.get("MSFT_lod"))?.get("ids")) ?: emptyList())
      for (j in extra) {
        val ji = int(j) ?: continue
        for (d in collectDescendants(g, listOf(ji))) {
          if (liveNodes.add(d)) queue.add(d)
        }
      }
    }

    val nodeCount = arr(g["nodes"])?.size ?: 0
    val nodeMap = compactList(g, "nodes", liveNodes)
    if (nodeMap.size != nodeCount && (arr(g["nodes"]) ?: emptyList<Any?>()).any { hasKey(it, "__mhc_link_type") }) {
      fail("Unsupported MOZ_hubs_components node link")
    }
    for (s in arr(g["scenes"]) ?: emptyList()) {
      val sm = obj(s) ?: continue
      val sn = arr(sm["nodes"]) ?: continue
      sm["nodes"] = sn.mapNotNull { int(it)?.let { i -> nodeMap[i] } }.toMutableList<Any?>()
    }
    val nodes = nodesOf(g)
    for (nAny in nodes) {
      val n = obj(nAny) ?: continue
      if (n.containsKey("children")) {
        val ch = children(n).map { nodeMap[int(it) ?: -1] ?: fail("Invalid node reference") }
        if (ch.isEmpty()) n.remove("children") else n["children"] = ch.toMutableList<Any?>()
      }
      val lod = obj(obj(n["extensions"])?.get("MSFT_lod"))
      val ids = arr(lod?.get("ids"))
      if (lod != null && ids != null) {
        lod["ids"] = ids.map { nodeMap[int(it) ?: -1] ?: fail("Detached MSFT_lod node") }.toMutableList<Any?>()
      }
    }
    obj(obj(g["asset"])?.get("extras"))?.let { extras ->
      val lights = arr(extras["lights"])
      if (lights != null) {
        extras["lights"] = lights.filter { lAny ->
          val l = obj(lAny)
          val ni = num(l?.get("nodeIndex"))
          if (l == null || ni == null) return@filter true
          val next = nodeMap[int(ni) ?: -1] ?: return@filter false
          l["nodeIndex"] = next
          true
        }.toMutableList()
      }
    }

    val animMap = HashMap<Int, Int>()
    arr(g["animations"])?.let { anims ->
      val kept = ArrayList<Any?>()
      for ((oldIdx, aAny) in anims.withIndex()) {
        val anim = obj(aAny) ?: continue
        val chs = (arr(anim["channels"]) ?: emptyList()).filter { c ->
          val t = obj(obj(c)?.get("target"))
          !has(t, "node") || nodeMap.containsKey(int(t?.get("node")) ?: -1)
        }
        if (chs.isEmpty()) continue
        val liveS = HashSet<Int>()
        for (c in chs) {
          val cm = obj(c) ?: continue
          val t = obj(cm["target"])
          if (has(t, "node")) t!!["node"] = nodeMap[int(t["node"]) ?: -1]
          int(cm["sampler"])?.let { liveS.add(it) }
        }
        val sm = compactList(anim, "samplers", liveS)
        for (c in chs) {
          val cm = obj(c) ?: continue
          int(cm["sampler"])?.let { cm["sampler"] = sm[it] }
        }
        anim["channels"] = chs.toMutableList()
        animMap[oldIdx] = kept.size
        kept.add(anim)
      }
      if (kept.isNotEmpty()) g["animations"] = kept else g.remove("animations")
    }

    val liveSkins = HashSet<Int>()
    val liveCams = HashSet<Int>()
    val liveMeshes = HashSet<Int>()
    for (nAny in nodes) {
      val n = obj(nAny) ?: continue
      int(n["skin"])?.let { liveSkins.add(it) }
      int(n["camera"])?.let { liveCams.add(it) }
      int(n["mesh"])?.let { liveMeshes.add(it) }
    }
    val skinMap = compactList(g, "skins", liveSkins)
    val camMap = compactList(g, "cameras", liveCams)
    val meshMap = compactList(g, "meshes", liveMeshes)
    for (nAny in nodes) {
      val n = obj(nAny) ?: continue
      if (n.containsKey("skin")) put(n, "skin", skinMap[int(n["skin"]) ?: -1])
      if (n.containsKey("camera")) put(n, "camera", camMap[int(n["camera"]) ?: -1])
      if (n.containsKey("mesh")) put(n, "mesh", meshMap[int(n["mesh"]) ?: -1])
    }
    for (skAny in arr(g["skins"]) ?: emptyList()) {
      val sk = obj(skAny) ?: continue
      arr(sk["joints"])?.let { j -> sk["joints"] = j.map { nodeMap[int(it) ?: -1] }.toMutableList<Any?>() }
      if (sk.containsKey("skeleton")) put(sk, "skeleton", nodeMap[int(sk["skeleton"]) ?: -1])
    }

    val liveMats = HashSet<Int>()
    val liveAccs = HashSet<Int>()
    var matMap: Map<Int, Int>? = null
    var accMap: Map<Int, Int>? = null
    fun ref(o: MutableMap<String, Any?>?, k: String, set: MutableSet<Int>, map: Map<Int, Int>?) {
      if (o == null) return
      val v = num(o[k]) ?: return
      if (map != null) put(o, k, map[int(v) ?: -1]) else int(v)?.let { set.add(it) }
    }
    fun visitMeshAndAnimRefs() {
      for (sk in arr(g["skins"]) ?: emptyList()) ref(obj(sk), "inverseBindMatrices", liveAccs, accMap)
      for (a in arr(g["animations"]) ?: emptyList()) {
        for (s in arr(obj(a)?.get("samplers")) ?: emptyList()) {
          ref(obj(s), "input", liveAccs, accMap)
          ref(obj(s), "output", liveAccs, accMap)
        }
      }
      for (nAny in nodes) {
        val ia = obj(obj(obj(obj(nAny)?.get("extensions"))?.get("EXT_mesh_gpu_instancing"))?.get("attributes"))
        if (ia != null) for (k in ia.keys.toList()) ref(ia, k, liveAccs, accMap)
      }
      for (m in arr(g["meshes"]) ?: emptyList()) {
        for (pAny in arr(obj(m)?.get("primitives")) ?: emptyList()) {
          val p = obj(pAny) ?: continue
          ref(p, "material", liveMats, matMap)
          ref(p, "indices", liveAccs, accMap)
          for (a in listOf(p["attributes"]) + (arr(p["targets"]) ?: emptyList())) {
            val am = obj(a) ?: continue
            for (k in am.keys.toList()) ref(am, k, liveAccs, accMap)
          }
          for (vm in arr(obj(obj(p["extensions"])?.get("KHR_materials_variants"))?.get("mappings")) ?: emptyList()) {
            ref(obj(vm), "material", liveMats, matMap)
          }
        }
      }
    }
    visitMeshAndAnimRefs()
    // Material-level MSFT_lod: lower LODs stay live with their highest LOD.
    fun lodIds(mi: Int): List<Any?> =
      arr(obj(obj(obj(arr(g["materials"])?.getOrNull(mi))?.get("extensions"))?.get("MSFT_lod"))?.get("ids")) ?: emptyList()
    val matQueue = ArrayDeque(liveMats)
    while (matQueue.isNotEmpty()) {
      for (id in lodIds(matQueue.removeLast())) {
        val i = int(id) ?: continue
        if (liveMats.add(i)) matQueue.addLast(i)
      }
    }
    matMap = compactList(g, "materials", liveMats)
    accMap = compactList(g, "accessors", liveAccs)
    visitMeshAndAnimRefs()
    for (m in arr(g["materials"]) ?: emptyList()) {
      val lod = obj(obj(obj(m)?.get("extensions"))?.get("MSFT_lod")) ?: continue
      val ids = arr(lod["ids"]) ?: continue
      val mm = matMap!!
      lod["ids"] = ids.map { mm[int(it) ?: -1] ?: fail("Detached MSFT_lod material") }.toMutableList<Any?>()
    }

    val liveTexs = HashSet<Int>()
    for (m in arr(g["materials"]) ?: emptyList()) visitMatTextures(m) { t -> int(t["index"])?.let { liveTexs.add(it) } }
    val texMap = compactList(g, "textures", liveTexs)
    for (m in arr(g["materials"]) ?: emptyList()) visitMatTextures(m) { t -> t["index"] = texMap[int(t["index"]) ?: -1] }

    val liveSamps = HashSet<Int>()
    val liveImgs = HashSet<Int>()
    for (tAny in arr(g["textures"]) ?: emptyList()) {
      val t = obj(tAny) ?: continue
      int(t["sampler"])?.let { liveSamps.add(it) }
      int(t["source"])?.let { liveImgs.add(it) }
    }
    val sampMap = compactList(g, "samplers", liveSamps)
    val imgMap = compactList(g, "images", liveImgs)
    for (tAny in arr(g["textures"]) ?: emptyList()) {
      val t = obj(tAny) ?: continue
      if (t.containsKey("sampler")) put(t, "sampler", sampMap[int(t["sampler"]) ?: -1])
      if (t.containsKey("source")) put(t, "source", imgMap[int(t["source"]) ?: -1])
    }

    val liveBvs = HashSet<Int>()
    var bvMap: Map<Int, Int>? = null
    fun visitBvRefs() {
      for (aAny in arr(g["accessors"]) ?: emptyList()) {
        val a = obj(aAny) ?: continue
        ref(a, "bufferView", liveBvs, bvMap)
        ref(obj(obj(a["sparse"])?.get("indices")), "bufferView", liveBvs, bvMap)
        ref(obj(obj(a["sparse"])?.get("values")), "bufferView", liveBvs, bvMap)
      }
      for (im in arr(g["images"]) ?: emptyList()) ref(obj(im), "bufferView", liveBvs, bvMap)
      for (au in arr(obj(obj(g["extensions"])?.get("KHR_audio_emitter"))?.get("audio")) ?: emptyList()) {
        ref(obj(au), "bufferView", liveBvs, bvMap)
      }
    }
    visitBvRefs()
    bvMap = compactList(g, "bufferViews", liveBvs)
    visitBvRefs()

    val ptrMaps: Map<String, Map<Int, Int>> = mapOf(
      "nodes" to nodeMap, "meshes" to meshMap, "materials" to matMap, "textures" to texMap,
      "images" to imgMap, "samplers" to sampMap, "skins" to skinMap, "cameras" to camMap,
      "animations" to animMap, "accessors" to accMap, "bufferViews" to bvMap,
    )
    fun remapSlot(bag: MutableMap<String, Any?>?, key: String, fn: (Any?) -> Any?): Boolean {
      if (bag == null || !bag.containsKey(key)) return false
      val raw = bag[key]
      val rawObj = obj(raw)
      if (rawObj != null) {
        if (rawObj.containsKey("node")) fail("Dynamic interactivity reference cannot be remapped")
        if (!rawObj.containsKey("value")) fail("Invalid interactivity binding")
        val v = rawObj["value"]
        val va = arr(v)
        if (va != null && va.size == 1) va[0] = fn(va[0]) else rawObj["value"] = fn(v)
        return true
      }
      bag[key] = fn(raw)
      return true
    }
    fun remapPointer(ptr: Any?, tplNode: MutableMap<String, Any?>?): String {
      if (ptr !is String || !ptr.startsWith("/")) fail("Invalid glTF pointer")
      val segs = ptr.substring(1).split("/").toMutableList()
      if (segs.size < 2) fail("Invalid glTF pointer")
      for ((si, seg) in segs.withIndex()) {
        val unesc = seg.replace("~1", "/").replace("~0", "~")
        if (unesc.isEmpty() || unesc in FORBIDDEN_PTR_SEGMENTS || seg in FORBIDDEN_PTR_SEGMENTS ||
          (si >= 2 && unesc in INDEX_LEAF_SEGMENTS)) {
          fail("Unsupported glTF pointer segment")
        }
      }
      if (segs[0] == "extensions") {
        val lightCount = arr(obj(obj(g["extensions"])?.get("KHR_lights_punctual"))?.get("lights"))?.size ?: 0
        if (segs[1] == "KHR_lights_punctual" && segs.getOrNull(2) == "lights" &&
          segs.getOrNull(3)?.let { s -> s.isNotEmpty() && s.all { it in '0'..'9' } && (s.toBigInteger() < lightCount.toBigInteger()) } == true) {
          return ptr
        }
        fail("Unsupported extension pointer")
      }
      val map = ptrMaps[segs[0]] ?: fail("Unsupported pointer root \"${segs[0]}\"")
      fun checkReplacedNodeProp(oldIdx: Int) {
        val s2 = segs.getOrNull(2)
        if (segs[0] == "nodes" && oldIdx in replacedTargets &&
          !(s2 == "translation" || s2 == "rotation" || s2 == "scale" || s2 == "visible" ||
            (s2 == "extensions" && segs.getOrNull(3) == "KHR_node_visibility"))) {
          fail("Pointer targets replaced node payload")
        }
      }
      fun mapCollectionIdx(v: Any?): Int {
        val i = int(v) ?: fail("Invalid pointer index")
        val next = map[i] ?: fail("Edit detaches resource referenced by pointer")
        checkReplacedNodeProp(i)
        return next
      }
      if (segs[1].isNotEmpty() && segs[1].all { it in '0'..'9' }) {
        val idx = segs[1].toBigInteger().let { if (it > Int.MAX_VALUE.toBigInteger()) -1 else it.toInt() }
        segs[1] = mapCollectionIdx(idx).toString()
        return "/" + segs.joinToString("/")
      }
      val tpl = if (tplNode != null) Regex("^\\{([a-zA-Z0-9_]+)\\}$").find(segs[1]) else null
      if (tpl != null) {
        val param = tpl.groupValues[1]
        val inVals = remapSlot(obj(tplNode!!["values"]), param) { mapCollectionIdx(it) }
        val inCfg = remapSlot(obj(tplNode["configuration"]), param) { mapCollectionIdx(it) }
        if (!inVals && !inCfg) fail("Unbound interactivity pointer template")
        return ptr
      }
      fail("Unremappable glTF pointer")
    }

    for (aAny in arr(g["animations"]) ?: emptyList()) {
      for (chAny in arr(obj(aAny)?.get("channels")) ?: emptyList()) {
        val target = obj(obj(chAny)?.get("target"))
        val kp = obj(obj(target?.get("extensions"))?.get("KHR_animation_pointer"))
        if (kp != null) {
          kp["pointer"] = remapPointer(kp["pointer"], null)
        } else if (target?.get("path") == "pointer") {
          fail("Invalid KHR_animation_pointer channel")
        }
      }
    }

    val gExt = obj(g["extensions"])
    if (gExt != null && gExt.containsKey("KHR_interactivity")) {
      val ext = obj(gExt["KHR_interactivity"])
      val graphs: List<Any?> = arr(ext?.get("graphs"))
        ?: if (arr(ext?.get("nodes")) != null) listOf(ext) else fail("Invalid KHR_interactivity extension")
      for (grAny in graphs) {
        val gr = obj(grAny)
        val decls = arr(gr?.get("declarations")) ?: emptyList()
        val gnodes = arr(gr?.get("nodes")) ?: fail("Invalid KHR_interactivity graph")
        for (gnAny in gnodes) {
          val gn = obj(gnAny) ?: fail("Invalid KHR_interactivity node")
          val vals = obj(gn["values"])
          for (k in vals?.keys?.toList() ?: emptyList()) {
            val sv = obj(vals!![k])
            val sock = sv?.get("socket")
            if (sv != null && num(sv["node"]) != null &&
              (sock == "nodeIndex" || sock == "meshIndex" || sock == "hitNodeIndex")) {
              fail("Dynamic interactivity nodeIndex output cannot be remapped")
            }
          }
          val opRaw = gn["op"]
          // JS: `gn.op || (typeof gn.declaration === 'number' ? decls[gn.declaration]?.op : '')`.
          val op: String = (opRaw as? String)?.takeIf { it.isNotEmpty() }
            ?: if (num(gn["declaration"]) != null) {
              (obj(decls.getOrNull(int(gn["declaration"]) ?: -1))?.get("op") as? String) ?: "undefined"
            } else {
              ""
            }
          if (op == "pointer/get" || op == "pointer/set" || op == "pointer/interpolate") {
            val cOk = remapSlot(obj(gn["configuration"]), "pointer") { remapPointer(it, gn) }
            val vOk = remapSlot(obj(gn["values"]), "pointer") { remapPointer(it, gn) }
            if (!cOk && !vOk) fail("Missing interactivity pointer")
          } else if (Regex("^(pointer|event|scene)/on(Select|HoverIn|HoverOut)$").matches(op)) {
            val mapHitNode: (Any?) -> Any? = { v ->
              if (v == null) {
                v
              } else {
                val i = int(v) ?: fail("Invalid interactivity nodeIndex")
                if (i < 0) i else (nodeMap[i] ?: fail("Edit detaches node referenced by KHR_interactivity"))
              }
            }
            for (k in listOf("nodeIndex", "node")) {
              remapSlot(obj(gn["configuration"]), k, mapHitNode)
              remapSlot(obj(gn["values"]), k, mapHitNode)
            }
          } else if (Regex("^animation/(start|stop|stopAt|resetAt)$").matches(op)) {
            val mapAnim: (Any?) -> Any? = { v ->
              when {
                v == null -> v
                v is String -> {
                  if ((arr(g["animations"]) ?: emptyList()).none { obj(it)?.get("name") == v }) {
                    fail("Edit detaches animation referenced by KHR_interactivity")
                  }
                  v
                }
                else -> {
                  val i = int(v) ?: fail("Invalid interactivity animation")
                  animMap[i] ?: fail("Edit detaches animation referenced by KHR_interactivity")
                }
              }
            }
            remapSlot(obj(gn["configuration"]), "animation", mapAnim)
            remapSlot(obj(gn["values"]), "animation", mapAnim)
          } else if (!Regex("^(flow/|math/|type/|variable/|(customE|e)vent/(onStart|onTick|send|receive)$|debug/log$)").containsMatchIn(op)) {
            fail("Unsupported KHR_interactivity op \"$op\"")
          }
        }
      }
    }

    // Repack BIN (meshopt fallback bufferViews move to buffer 1).
    val src = doc.bin
    val bvs = arr(g["bufferViews"]) ?: emptyList()
    val slices = ArrayList<Triple<Int, Int, Int>>() // srcOff, len, dstOff
    var len = 0
    var fbLen = 0
    var fbExt: String? = null
    var usedExt = false
    var usedKhr = false
    fun rangeOk(off: Double, bl: Double) =
      off == Math.rint(off) && bl == Math.rint(bl) && off >= 0 && bl >= 0 && off + bl <= src.size
    for (bvAny in bvs) {
      val bv = obj(bvAny) ?: fail("Invalid bufferView byte range")
      val mExt = meshoptExt(bv)
      if (mExt != null) {
        if ((num(mExt["buffer"]) ?: 0.0) != 0.0) fail("Unsupported meshopt buffer")
        val off = num(mExt["byteOffset"]) ?: 0.0
        val bl = num(mExt["byteLength"]) ?: 0.0
        if (!rangeOk(off, bl)) fail("Invalid meshopt byte range")
        if (obj(bv["extensions"])?.containsKey("KHR_meshopt_compression") == true) usedKhr = true else usedExt = true
        len = (len + 3) and -4
        mExt["buffer"] = 0
        mExt["byteOffset"] = len
        slices.add(Triple(off.toInt(), bl.toInt(), len))
        len += bl.toInt()
        if ((num(bv["buffer"]) ?: 0.0) != 0.0) {
          fbExt = if (obj(bv["extensions"])?.containsKey("KHR_meshopt_compression") == true) "KHR_meshopt_compression" else "EXT_meshopt_compression"
          fbLen = (fbLen + 3) and -4
          bv["buffer"] = 1
          bv["byteOffset"] = fbLen
          fbLen += int(bv["byteLength"] ?: 0.0) ?: fail("Invalid bufferView byte range")
        } else {
          bv["buffer"] = 0
          bv["byteOffset"] = 0
        }
      } else {
        if ((num(bv["buffer"]) ?: 0.0) != 0.0) fail("Unsupported buffer reference")
        val off = num(bv["byteOffset"]) ?: 0.0
        val bl = num(bv["byteLength"]) ?: 0.0
        if (!rangeOk(off, bl)) fail("Invalid bufferView byte range")
        len = (len + 3) and -4
        bv["buffer"] = 0
        bv["byteOffset"] = len
        slices.add(Triple(off.toInt(), bl.toInt(), len))
        len += bl.toInt()
      }
      if (len > MAX_BYTES) fail("Edit document exceeds storage limit")
    }
    val total = (len + 3) and -4
    val packed = ByteArray(total)
    for ((o, l, d) in slices) System.arraycopy(src, o, packed, d, l)
    doc.bin = packed
    if (total > 0 || fbLen > 0) {
      val buffers = mutableListOf<Any?>(linkedMapOf<String, Any?>("byteLength" to total))
      if (fbLen > 0 && fbExt != null) {
        buffers.add(linkedMapOf<String, Any?>(
          "byteLength" to ((fbLen + 3) and -4),
          "extensions" to linkedMapOf<String, Any?>(fbExt to linkedMapOf<String, Any?>("fallback" to true)),
        ))
      }
      g["buffers"] = buffers
    } else {
      g.remove("buffers")
    }
    for (field in listOf("extensionsUsed", "extensionsRequired")) {
      val l = arr(g[field]) ?: continue
      val kept = l.filter { e ->
        (e != "EXT_meshopt_compression" || usedExt) && (e != "KHR_meshopt_compression" || usedKhr)
      }
      if (kept.isEmpty()) g.remove(field) else g[field] = kept.toMutableList()
    }
    return nodeMap
  }

  // ---- Materials ----------------------------------------------------------------------------

  fun firstMaterial(g: Map<String, Any?>, roots: List<Int>): MutableMap<String, Any?> {
    for (i in collectDescendants(g, roots)) {
      val mesh = obj(arr(g["meshes"])?.getOrNull(int(nodeAt(g, i)["mesh"]) ?: -1))
      val primitive = obj(arr(mesh?.get("primitives"))?.getOrNull(0))
      if (primitive != null) {
        return obj(arr(g["materials"])?.getOrNull(int(primitive["material"]) ?: -1)) ?: LinkedHashMap()
      }
    }
    fail("Material target has no primitives")
  }

  private fun canon(v: Any?): Any? =
    when (v) {
      is Number -> v.toDouble()
      is List<*> -> v.map { canon(it) }
      else -> v
    }

  fun sameMaterialProps(a: Map<String, Any?>, b: Map<String, Any?>): Boolean {
    fun pick(m: Map<String, Any?>): List<Any?> {
      val p = obj(m["pbrMetallicRoughness"])
      return listOf(
        p?.let { listOf(canon(it["baseColorFactor"] ?: listOf(1, 1, 1, 1)), canon(it["metallicFactor"] ?: 1), canon(it["roughnessFactor"] ?: 1)) },
        canon(m["emissiveFactor"] ?: listOf(0, 0, 0)),
        m["alphaMode"] ?: "OPAQUE",
        m["doubleSided"] == true,
      )
    }
    return pick(a) == pick(b)
  }

  // ---- Guards -----------------------------------------------------------------------------

  fun assertSafeEditSubtree(g: Map<String, Any?>, affected: Set<Int>, allowAnimatedRoots: Set<Int>) {
    val nodes = nodesOf(g)
    var bad = affected.any { i ->
      val n = obj(nodes[i])!!
      n.containsKey("skin") || (obj(n["extensions"])?.keys?.any { it !in SAFE_TARGET_NODE_EXTENSIONS } == true)
    }
    if (!bad) {
      bad = nodes.indices.any { ni ->
        ni !in affected &&
          (arr(obj(obj(obj(nodes[ni])?.get("extensions"))?.get("MSFT_lod"))?.get("ids"))?.any { int(it)?.let { x -> x in affected } == true } == true)
      }
    }
    if (!bad) {
      for (a in arr(g["animations"]) ?: emptyList()) for (ch in arr(obj(a)?.get("channels")) ?: emptyList()) {
        val t = obj(obj(ch)?.get("target"))
        val tn = int(t?.get("node")) ?: continue
        if ((tn in affected && tn !in allowAnimatedRoots) || (tn in allowAnimatedRoots && t?.get("path") == "weights")) bad = true
      }
    }
    if (bad) fail("Skinned, instanced, LOD, or animated targets unsupported")
  }

  fun assertNoOverlap(g: Map<String, Any?>, selected: List<Int>) {
    for (i in selected) {
      if (selected.any { j -> j != i && i in collectDescendants(g, listOf(j)) }) fail("Overlapping edit targets")
    }
  }

  fun assertReplacementSupported(g: Map<String, Any?>, r: Map<String, Any?>) {
    val hasDisallowedNodeExt = (arr(r["nodes"]) ?: emptyList()).any { nAny ->
      val n = obj(nAny) ?: return@any false
      n.containsKey("skin") || (obj(n["extensions"])?.keys?.any { it != "KHR_node_visibility" } == true)
    }
    val used = (arr(r["extensionsUsed"]) ?: emptyList()) + (arr(r["extensionsRequired"]) ?: emptyList())
    if (used.any { it !in ALLOWED_REPLACEMENT_EXTENSIONS } || r["extensions"] != null ||
      (arr(r["skins"])?.isNotEmpty() == true) || (arr(r["animations"])?.isNotEmpty() == true) ||
      (arr(r["cameras"])?.isNotEmpty() == true) || hasDisallowedNodeExt) {
      fail("Unsupported replacement features")
    }
    fun badBufs(bufs: Any?) = (arr(bufs) ?: emptyList()).withIndex().any { (i, b) ->
      obj(b)?.get("uri") != null || (i > 0 && meshoptExt(b)?.get("fallback") != true)
    }
    if (badBufs(g["buffers"]) || badBufs(r["buffers"])) fail("Edits require a single embedded binary buffer")
  }

  fun activeSceneHasMesh(g: Map<String, Any?>): Boolean {
    val scene = obj(arr(g["scenes"])?.getOrNull(int(g["scene"] ?: 0.0) ?: -1))
    val seen = HashSet<Int>()
    val pending = ArrayList<Any?>(arr(scene?.get("nodes")) ?: emptyList())
    val nodes = nodesOf(g)
    while (pending.isNotEmpty()) {
      val i = int(pending.removeAt(pending.size - 1)) ?: continue
      if (i in seen) continue
      val n = obj(nodes.getOrNull(i)) ?: continue
      seen.add(i)
      if (n.containsKey("mesh")) return true
      pending.addAll(children(n))
    }
    return false
  }

  private object Dynamic

  fun assertNodesUnreferenced(g: Map<String, Any?>, nodes: Set<Int>) {
    fun ptrNode(p: Any?): Any? {
      if (p !is String) return null
      val m = Regex("^/nodes/([^/]+)").find(p) ?: return null
      val s = m.groupValues[1]
      return if (s.all { it in '0'..'9' }) (s.toBigInteger().let { if (it > Int.MAX_VALUE.toBigInteger()) Dynamic else it.toInt() }) else Dynamic
    }
    for (a in arr(g["animations"]) ?: emptyList()) for (ch in arr(obj(a)?.get("channels")) ?: emptyList()) {
      val n = ptrNode(obj(obj(obj(obj(ch)?.get("target"))?.get("extensions"))?.get("KHR_animation_pointer"))?.get("pointer"))
      if (n === Dynamic || (n is Int && n in nodes)) fail("Edit detaches node referenced by KHR_animation_pointer")
    }
    val gExt = obj(g["extensions"]) ?: return
    if (!gExt.containsKey("KHR_interactivity")) return
    val ext = obj(gExt["KHR_interactivity"])
    val graphs: List<Any?> = arr(ext?.get("graphs"))
      ?: if (arr(ext?.get("nodes")) != null) listOf(ext) else fail("Invalid KHR_interactivity extension")
    fun slotValue(bag: Map<String, Any?>?, key: String): Any? {
      if (bag == null || !bag.containsKey(key)) return Unit // Unit == undefined
      val raw = bag[key]
      val ro = obj(raw)
      if (ro != null) {
        if (ro.containsKey("node")) return Dynamic
        if (!ro.containsKey("value")) return Unit
        val v = ro["value"]
        val va = arr(v)
        return if (va != null && va.size == 1) va[0] else v
      }
      val ra = arr(raw)
      return if (ra != null && ra.size == 1) ra[0] else raw
    }
    for (grAny in graphs) {
      val gnodes = arr(obj(grAny)?.get("nodes")) ?: fail("Invalid KHR_interactivity graph")
      for (gnAny in gnodes) {
        val gn = obj(gnAny) ?: continue
        for (bag in listOf(obj(gn["configuration"]), obj(gn["values"]))) {
          if (bag == null) continue
          for (key in bag.keys.sorted()) {
            val v = slotValue(bag, key)
            if ((key == "nodeIndex" || key == "node") && v is Number) {
              val i = int(v)
              if (i != null && i in nodes) fail("Edit detaches node referenced by KHR_interactivity")
              continue
            }
            val n = ptrNode(v) ?: continue
            if (n is Int) {
              if (n in nodes) fail("Edit detaches node referenced by KHR_interactivity")
              continue
            }
            val tpl = Regex("^/nodes/\\{([a-zA-Z0-9_]+)\\}").find(v as String)
            val bound = if (tpl != null) listOf(slotValue(obj(gn["values"]), tpl.groupValues[1]), slotValue(obj(gn["configuration"]), tpl.groupValues[1])) else listOf(Dynamic)
            val known = bound.filter { it != Unit }
            if (known.isEmpty() || known.any { b -> b !is Number || int(b)?.let { it in nodes } != false }) {
              fail("Edit may detach node referenced by a dynamic KHR_interactivity pointer")
            }
          }
        }
      }
    }
  }

  // ---- Merge ------------------------------------------------------------------------------

  private val MERGE_FIELDS = listOf("bufferViews", "accessors", "images", "samplers", "textures", "materials", "meshes", "nodes")

  fun mergeReplacementResources(base: Doc, candidate: Doc): Map<String, Int> {
    val g = base.gltf
    val r = candidate.gltf
    val offset = HashMap<String, Int>()
    for (f in MERGE_FIELDS) {
      list(g, f)
      list(r, f)
      offset[f] = arr(g[f])!!.size
    }
    val byteOffset = (base.bin.size + 3) and -4
    if (byteOffset.toLong() + candidate.bin.size > MAX_BYTES) fail("Merged edit exceeds storage limit")
    fun shift(o: MutableMap<String, Any?>?, k: String, by: Int) {
      if (o == null || !o.containsKey(k)) return
      o[k] = (int(o[k]) ?: fail("Invalid replacement reference")) + by
    }
    for (bvAny in arr(r["bufferViews"])!!) {
      val bv = obj(bvAny) ?: fail("Invalid bufferView byte range")
      val mExt = meshoptExt(bv)
      if (mExt != null) {
        if ((num(mExt["buffer"]) ?: 0.0) != 0.0) fail("Unsupported meshopt buffer")
        val off = num(mExt["byteOffset"]) ?: 0.0
        val bl = num(mExt["byteLength"]) ?: 0.0
        if (off != Math.rint(off) || off < 0 || bl < 0 || off + bl > candidate.bin.size) fail("Invalid meshopt byte range")
        mExt["buffer"] = 0
        mExt["byteOffset"] = off.toInt() + byteOffset
      } else {
        if ((num(bv["buffer"]) ?: 0.0) != 0.0) fail("Unsupported buffer reference")
        val off = num(bv["byteOffset"]) ?: 0.0
        val bl = num(bv["byteLength"]) ?: 0.0
        if (off != Math.rint(off) || off < 0 || bl < 0 || off + bl > candidate.bin.size) fail("Invalid bufferView byte range")
        bv["buffer"] = 0
        bv["byteOffset"] = off.toInt() + byteOffset
      }
    }
    for (aAny in arr(r["accessors"])!!) {
      val a = obj(aAny) ?: continue
      shift(a, "bufferView", offset["bufferViews"]!!)
      obj(a["sparse"])?.let { sp ->
        for (part in listOf("indices", "values")) shift(obj(sp[part]) ?: fail("Invalid replacement reference"), "bufferView", offset["bufferViews"]!!)
      }
    }
    for (im in arr(r["images"])!!) shift(obj(im), "bufferView", offset["bufferViews"]!!)
    for (tAny in arr(r["textures"])!!) {
      val t = obj(tAny) ?: continue
      shift(t, "source", offset["images"]!!)
      shift(t, "sampler", offset["samplers"]!!)
      if (t["extensions"] != null) fail("Replacement texture extensions require an explicit adapter")
    }
    for (m in arr(r["materials"])!!) visitMatTextures(m) { t -> t["index"] = (int(t["index"]) ?: 0) + offset["textures"]!! }
    for (mAny in arr(r["meshes"])!!) {
      for (pAny in arr(obj(mAny)?.get("primitives")) ?: emptyList()) {
        val p = obj(pAny) ?: continue
        if (p["extensions"] != null) fail("Replacement primitive extensions require an explicit adapter")
        for (attrs in listOf(p["attributes"]) + (arr(p["targets"]) ?: emptyList())) {
          val am = obj(attrs) ?: continue
          for (k in am.keys.toList()) shift(am, k, offset["accessors"]!!)
        }
        shift(p, "indices", offset["accessors"]!!)
        shift(p, "material", offset["materials"]!!)
      }
    }
    for (nAny in arr(r["nodes"])!!) {
      val n = obj(nAny) ?: continue
      shift(n, "mesh", offset["meshes"]!!)
      if (n.containsKey("children")) {
        n["children"] = children(n).map { (int(it) ?: fail("Invalid node reference")) + offset["nodes"]!! }.toMutableList<Any?>()
      }
    }
    for (f in MERGE_FIELDS) arr(g[f])!!.addAll(arr(r[f])!!)
    for (key in listOf("extensionsUsed", "extensionsRequired")) {
      val add = arr(r[key]) ?: continue
      if (add.isEmpty()) continue
      val merged = LinkedHashSet<Any?>(arr(g[key]) ?: emptyList())
      merged.addAll(add)
      g[key] = merged.toMutableList()
    }
    val bytes = ByteArray(byteOffset + candidate.bin.size)
    System.arraycopy(base.bin, 0, bytes, 0, base.bin.size)
    System.arraycopy(candidate.bin, 0, bytes, byteOffset, candidate.bin.size)
    base.bin = bytes
    g["buffers"] = mutableListOf<Any?>(linkedMapOf<String, Any?>("byteLength" to bytes.size))
    return offset
  }

  /** Every (non-meshopt) bufferView must lie inside the BIN chunk. */
  fun assertBufferViewRanges(doc: Doc) {
    for (bvAny in arr(doc.gltf["bufferViews"]) ?: emptyList()) {
      val bv = obj(bvAny) ?: fail("Invalid bufferView byte range")
      val mExt = meshoptExt(bv)
      val holder = mExt ?: bv
      if (mExt == null && (num(bv["buffer"]) ?: 0.0) != 0.0) continue
      val off = num(holder["byteOffset"]) ?: 0.0
      val bl = num(holder["byteLength"]) ?: 0.0
      if (off != Math.rint(off) || bl != Math.rint(bl) || off < 0 || bl < 0 || off + bl > doc.bin.size) {
        fail(if (mExt != null) "Invalid meshopt byte range" else "Invalid bufferView byte range")
      }
    }
  }

  // ---- Transforms -------------------------------------------------------------------------

  private fun finite(v: DoubleArray?, n: Int) = v != null && v.size == n && v.all { it.isFinite() }

  fun isDecomposable(m: DoubleArray): Boolean {
    if (abs(m[3]) > 1e-6 || abs(m[7]) > 1e-6 || abs(m[11]) > 1e-6 || abs(m[15] - 1) > 1e-6) return false
    val cols = Array(3) { c -> doubleArrayOf(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]) }
    for (a in 0 until 3) for (b in a + 1 until 3) {
      val dot = cols[a][0] * cols[b][0] + cols[a][1] * cols[b][1] + cols[a][2] * cols[b][2]
      val la = sqrt(cols[a].sumOf { it * it })
      val lb = sqrt(cols[b].sumOf { it * it })
      if (abs(dot) > 1e-5 * max(la * lb, 1e-12)) return false
    }
    return true
  }

  /** Validates (and normalizes the rotation of) an append transform; null when empty. */
  fun validateTransform(t: SceneEditTransform?): SceneEditTransform? {
    when (t) {
      null -> return null
      is SceneEditTransform.Matrix -> {
        if (!finite(t.values, 16)) fail("transform.matrix must be 16 finite numbers")
        if (!isDecomposable(t.values)) fail("transform.matrix must be an affine TRS matrix (no shear or projection)")
        return SceneEditTransform.Matrix(t.values.copyOf())
      }
      is SceneEditTransform.Trs -> {
        if (t.translation != null && !finite(t.translation, 3)) fail("transform.translation must be 3 finite numbers")
        var rot = t.rotation
        if (rot != null) {
          if (!finite(rot, 4)) fail("transform.rotation must be 4 finite numbers")
          val len = sqrt(rot.sumOf { it * it })
          if (abs(len - 1) > 1e-3) fail("transform.rotation must be a unit quaternion")
          rot = DoubleArray(4) { rot!![it] / len }
        }
        if (t.scale != null && !finite(t.scale, 3)) fail("transform.scale must be 3 finite numbers")
        if (t.translation == null && rot == null && t.scale == null) return null
        return SceneEditTransform.Trs(t.translation?.copyOf(), rot, t.scale?.copyOf())
      }
    }
  }

  private fun DoubleArray.json(): MutableList<Any?> = this.mapTo(ArrayList()) { it }

  fun applyAppendTransform(node: MutableMap<String, Any?>, t: SceneEditTransform) {
    val hasOwn = listOf("matrix", "translation", "rotation", "scale").any { node.containsKey(it) }
    if (!hasOwn) {
      when (t) {
        is SceneEditTransform.Matrix -> node["matrix"] = t.values.json()
        is SceneEditTransform.Trs -> {
          t.translation?.let { node["translation"] = it.json() }
          t.rotation?.let { node["rotation"] = it.json() }
          t.scale?.let { node["scale"] = it.json() }
        }
      }
      return
    }
    if (t is SceneEditTransform.Trs && t.rotation == null && t.scale == null && t.translation != null && !node.containsKey("matrix")) {
      val own = trsArrays(node).first ?: doubleArrayOf(0.0, 0.0, 0.0)
      val sum = DoubleArray(3) { t.translation[it] + own[it] }
      if (!sum.all { it.isFinite() }) fail("Appended transform is not representable")
      node["translation"] = sum.json()
      return
    }
    val tm = when (t) {
      is SceneEditTransform.Matrix -> t.values
      is SceneEditTransform.Trs -> trsMatrix(t.translation, t.rotation, t.scale)
    }
    val m = mulMat4(tm, localMatrix(node))
    if (m.any { !it.isFinite() }) fail("Appended transform is not representable")
    if (!isDecomposable(m)) fail("Appended transform would shear the appended root (non-uniform scale on a rotated root)")
    node["matrix"] = m.json()
    node.remove("translation")
    node.remove("rotation")
    node.remove("scale")
  }
}
