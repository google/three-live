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

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Parsed `node.extras.asset` placeholder specification (Phase N8). */
data class AssetPlaceholderSpec(
  val id: String,
  val fit: String = "contain",
  val anchor: String = "bottom",
  val provenance: String? = null,
  val license: String? = null,
)

/** Discovered asset placeholder inside a compiled GLB scene. */
data class AssetPlaceholderRef(
  val nodeIndex: Int,
  val nodeName: String,
  val spec: AssetPlaceholderSpec,
)

/** Resource limits enforced by [AssetResolver]. */
data class AssetResolverLimits(
  val maxAssetBytes: Int = 16 * 1024 * 1024,
  val maxTriangles: Int = 250_000,
  val maxAssetRefs: Int = 64,
)

/** Structured diagnostic emitted when an asset placeholder cannot be resolved. */
data class AssetResolveDiagnostic(
  val code: String,
  val id: String,
  val nodeName: String,
  val message: String,
)

/** Summary record for each successfully resolved placeholder. */
data class AssetResolutionRecord(
  val id: String,
  val nodeName: String,
  val bytes: Int,
  val triangles: Int,
  val deduped: Boolean,
  val provenance: String? = null,
  val license: String? = null,
)

/** Result of [AssetResolver.resolve]. */
class AssetResolveResult(
  val glb: ByteArray,
  val resolved: List<AssetResolutionRecord>,
  val diagnostics: List<AssetResolveDiagnostic>,
)

/**
 * Deduplicated host GLB asset placeholder resolver supporting full multi-node GLB subtree splicing
 * (cross-platform parity with `three-live/src/asset-resolver.ts`, Rust `asset_resolver.rs`, and
 * iOS `AssetResolver.swift`).
 */
object AssetResolver {
  private val VALID_FITS = setOf("none", "contain", "cover", "stretch")
  private val VALID_ANCHORS = setOf("bottom", "center", "origin")
  private val SAFE_ID_REGEX = Regex("^[a-zA-Z0-9._/-]{1,128}$")
  private val TEX_INFO_KEYS = setOf("index", "texCoord", "scale", "strength", "extensions", "extras")
  private const val GLB_MAGIC = 0x46546C67
  private const val CHUNK_JSON = 0x4E4F534A
  private const val CHUNK_BIN = 0x004E4942

  /** Validates that [id] is a safe catalog identifier (no traversal or URL scheme). */
  @JvmStatic
  fun isSafeAssetId(id: String?): Boolean {
    if (id.isNullOrEmpty() || !SAFE_ID_REGEX.matches(id)) return false
    if (id.startsWith("/") || id.endsWith("/") || id.contains("..") || id.contains("//")) {
      return false
    }
    return true
  }

  /** Parses `node.extras.asset`, returning `null` if absent or invalid. */
  @JvmStatic
  fun parsePlaceholder(raw: Any?): AssetPlaceholderSpec? {
    val map = MiniJson.asMap(raw) ?: return null
    val id = (map["id"] as? String)?.trim()
    if (id.isNullOrEmpty()) return null
    val rawFit = map["fit"] as? String
    val fit = if (rawFit != null && rawFit in VALID_FITS) rawFit else "contain"
    val rawAnchor = map["anchor"] as? String
    val anchor = if (rawAnchor != null && rawAnchor in VALID_ANCHORS) rawAnchor else "bottom"
    val provenance = (map["provenance"] as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(256)
    val license = (map["license"] as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(128)
    return AssetPlaceholderSpec(id, fit, anchor, provenance, license)
  }

  private data class GlbChunks(val gltf: LinkedHashMap<String, Any?>, val bin: ByteArray)

  @Suppress("UNCHECKED_CAST")
  private fun deepCopy(value: Any?): Any? =
    when (value) {
      is Map<*, *> -> {
        val copy = LinkedHashMap<String, Any?>(value.size)
        for ((k, v) in value) {
          if (k is String) copy[k] = deepCopy(v)
        }
        copy
      }
      is List<*> -> {
        val copy = ArrayList<Any?>(value.size)
        for (item in value) copy.add(deepCopy(item))
        copy
      }
      else -> value
    }

  @Suppress("UNCHECKED_CAST")
  private fun asMutableMap(raw: Any?): MutableMap<String, Any?>? = raw as? MutableMap<String, Any?>

  @Suppress("UNCHECKED_CAST")
  private fun asMutableList(raw: Any?): MutableList<Any?>? = raw as? MutableList<Any?>

  private fun ensureMutableList(root: MutableMap<String, Any?>, key: String): MutableList<Any?> {
    val existing = asMutableList(root[key])
    if (existing != null) return existing
    val created = ArrayList<Any?>()
    root[key] = created
    return created
  }

  private fun parseGlbChunks(bytes: ByteArray): GlbChunks? {
    if (bytes.size < 20) return null
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    if (bb.getInt(0) != GLB_MAGIC) return null
    if (bb.getInt(4) != 2) return null
    val totalLen = bb.getInt(8)
    if (totalLen < 20 || totalLen > bytes.size) return null

    var offset = 12
    var gltf: LinkedHashMap<String, Any?>? = null
    var bin = ByteArray(0)
    while (offset + 8 <= totalLen) {
      val chunkLen = bb.getInt(offset)
      val chunkType = bb.getInt(offset + 4)
      offset += 8
      if (chunkLen < 0 || offset + chunkLen > totalLen) return null
      if (chunkType == CHUNK_JSON && gltf == null) {
        val jsonStr = String(bytes, offset, chunkLen, Charsets.UTF_8).trimEnd('\u0000', ' ')
        val parsed = MiniJson.parseObjectOrNull(jsonStr) ?: return null
        @Suppress("UNCHECKED_CAST")
        gltf = deepCopy(parsed) as LinkedHashMap<String, Any?>
      } else if (chunkType == CHUNK_BIN && bin.isEmpty()) {
        bin = bytes.copyOfRange(offset, offset + chunkLen)
      }
      offset += chunkLen
    }
    val root = gltf ?: return null
    return GlbChunks(root, bin)
  }

  private fun packGlbChunks(gltf: Map<String, Any?>, bin: ByteArray): ByteArray {
    var jsonBytes = MiniJson.stringify(gltf).toByteArray(Charsets.UTF_8)
    val jsonPad = (4 - (jsonBytes.size % 4)) % 4
    if (jsonPad > 0) jsonBytes += ByteArray(jsonPad) { 0x20 }
    val binPad = (4 - (bin.size % 4)) % 4
    val binPadded = if (binPad > 0) bin + ByteArray(binPad) else bin

    val hasBin = binPadded.isNotEmpty()
    val total = 12 + 8 + jsonBytes.size + if (hasBin) 8 + binPadded.size else 0
    val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(GLB_MAGIC)
    out.putInt(2)
    out.putInt(total)
    out.putInt(jsonBytes.size)
    out.putInt(CHUNK_JSON)
    out.put(jsonBytes)
    if (hasBin) {
      out.putInt(binPadded.size)
      out.putInt(CHUNK_BIN)
      out.put(binPadded)
    }
    return out.array()
  }

  private fun intVal(raw: Any?): Int? {
    val n = raw as? Number ?: return null
    val d = n.toDouble()
    if (!d.isFinite() || d < 0 || d > Int.MAX_VALUE.toDouble() || d % 1.0 != 0.0) return null
    return d.toInt()
  }

  private fun shiftIntField(map: MutableMap<String, Any?>, key: String, offset: Int) {
    val v = intVal(map[key]) ?: return
    map[key] = v + offset
  }

  private fun shiftMaterialTextures(value: Any?, texBase: Int) {
    val map = asMutableMap(value)
    if (map != null) {
      val isTexInfo = intVal(map["index"]) != null && map.keys.all { it in TEX_INFO_KEYS }
      if (isTexInfo) shiftIntField(map, "index", texBase)
      for ((k, v) in map) {
        if (k != "extras") shiftMaterialTextures(v, texBase)
      }
      return
    }
    val list = asMutableList(value)
    if (list != null) {
      for (item in list) shiftMaterialTextures(item, texBase)
    }
  }

  private fun countTriangles(json: Map<String, Any?>): Int {
    val meshes = MiniJson.asList(json["meshes"]) ?: emptyList()
    val accessors = MiniJson.asList(json["accessors"]) ?: emptyList()
    var tris = 0L
    for (m in meshes) {
      val mesh = MiniJson.asMap(m) ?: continue
      val prims = MiniJson.asList(mesh["primitives"]) ?: continue
      for (p in prims) {
        val prim = MiniJson.asMap(p) ?: continue
        val idx = intVal(prim["indices"])
        if (idx != null && idx in accessors.indices) {
          val c = intVal(MiniJson.asMap(accessors[idx])?.get("count")) ?: 0
          tris = (tris + c / 3).coerceAtMost(Int.MAX_VALUE.toLong())
        } else {
          val pos = intVal(MiniJson.asMap(prim["attributes"])?.get("POSITION"))
          if (pos != null && pos in accessors.indices) {
            val c = intVal(MiniJson.asMap(accessors[pos])?.get("count")) ?: 0
            tris = (tris + c / 3).coerceAtMost(Int.MAX_VALUE.toLong())
          }
        }
      }
    }
    return tris.toInt()
  }

  /** Finds all nodes carrying `extras.asset` in a compiled GLB scene. */
  @JvmStatic
  fun findPlaceholders(sceneGlb: ByteArray): List<AssetPlaceholderRef> {
    val chunks = parseGlbChunks(sceneGlb) ?: return emptyList()
    val nodes = MiniJson.asList(chunks.gltf["nodes"]) ?: return emptyList()
    val out = ArrayList<AssetPlaceholderRef>()
    for (i in nodes.indices) {
      val node = MiniJson.asMap(nodes[i]) ?: continue
      val extras = MiniJson.asMap(node["extras"]) ?: continue
      val spec = parsePlaceholder(extras["asset"]) ?: continue
      val rawName = (node["name"] as? String)?.trim()
      val nodeName = if (!rawName.isNullOrEmpty()) rawName else "node_$i"
      out.add(AssetPlaceholderRef(i, nodeName, spec))
    }
    return out
  }

  private class CachedSubtree(
    val templateNodes: List<Map<String, Any?>>,
    val templateSkins: List<Map<String, Any?>>,
    val rootLocalIndices: List<Int>,
    val bytes: Int,
    val triangles: Int,
  )

  private sealed class CacheEntry {
    class Ok(val subtree: CachedSubtree) : CacheEntry()
    class Fail(val code: String, val message: String) : CacheEntry()
  }

  /**
   * Resolves `extras.asset` placeholders in [sceneGlb] via [resolver], deduplicating repeated IDs
   * and losslessly splicing full multi-node GLB subtrees (preserving hierarchy, materials,
   * textures, `extras`, `urdfJoint`, copper layers, pins, nets, `interactivity`, and
   * `asset.extras`).
   */
  @JvmStatic
  @JvmOverloads
  fun resolve(
    sceneGlb: ByteArray,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> ByteArray?,
  ): AssetResolveResult {
    val baseChunks = parseGlbChunks(sceneGlb)
      ?: return AssetResolveResult(sceneGlb, emptyList(), emptyList())
    val baseGltf = baseChunks.gltf
    val baseBinStream = ByteArrayOutputStream(baseChunks.bin.size)
    baseBinStream.write(baseChunks.bin)

    val placeholders = findPlaceholders(sceneGlb)
    if (placeholders.isEmpty()) {
      return AssetResolveResult(sceneGlb, emptyList(), emptyList())
    }

    val resolved = ArrayList<AssetResolutionRecord>()
    val diagnostics = ArrayList<AssetResolveDiagnostic>()
    val cache = HashMap<String, CacheEntry>()
    val clearedNodes = HashSet<Int>()
    var seenRefs = 0

    for (ph in placeholders) {
      if (ph.nodeIndex in clearedNodes) continue
      if (seenRefs >= limits.maxAssetRefs) {
        diagnostics.add(
          AssetResolveDiagnostic(
            "ASSET_LIMIT_EXCEEDED",
            ph.spec.id,
            ph.nodeName,
            "Exceeded maxAssetRefs (${limits.maxAssetRefs}).",
          )
        )
        continue
      }
      seenRefs += 1

      if (!isSafeAssetId(ph.spec.id)) {
        diagnostics.add(
          AssetResolveDiagnostic(
            "ASSET_INVALID_ID",
            ph.spec.id,
            ph.nodeName,
            "Rejected unsafe asset id \"${ph.spec.id}\".",
          )
        )
        continue
      }

      val deduped = cache.containsKey(ph.spec.id)
      val entry =
        cache.getOrPut(ph.spec.id) {
          val raw = resolver(ph.spec.id, ph.spec)
          when {
            raw == null ->
              CacheEntry.Fail("ASSET_MISSING", "Asset \"${ph.spec.id}\" not found by host resolver.")
            raw.size > limits.maxAssetBytes ->
              CacheEntry.Fail("ASSET_LIMIT_EXCEEDED", "Asset \"${ph.spec.id}\" exceeds maxAssetBytes.")
            else -> {
              val assetChunks = parseGlbChunks(raw)
              if (assetChunks == null) {
                CacheEntry.Fail("ASSET_INVALID_GLB", "Asset \"${ph.spec.id}\" is not a valid GLB.")
              } else {
                val assetGltf = assetChunks.gltf
                val tris = countTriangles(assetGltf)
                val assetMeshes = asMutableList(assetGltf["meshes"]) ?: ArrayList()
                when {
                  tris > limits.maxTriangles ->
                    CacheEntry.Fail(
                      "ASSET_LIMIT_EXCEEDED",
                      "Asset \"${ph.spec.id}\" exceeds maxTriangles.",
                    )
                  assetMeshes.isEmpty() ->
                    CacheEntry.Fail("ASSET_INVALID_GLB", "Asset \"${ph.spec.id}\" contains no meshes.")
                  else -> {
                    while (baseBinStream.size() % 4 != 0) baseBinStream.write(0)
                    val binOffset = baseBinStream.size()
                    baseBinStream.write(assetChunks.bin)

                    val baseBvs = ensureMutableList(baseGltf, "bufferViews")
                    val bvBase = baseBvs.size
                    for (bv in asMutableList(assetGltf["bufferViews"]) ?: emptyList()) {
                      val m = asMutableMap(bv) ?: continue
                      m["buffer"] = 0
                      m["byteOffset"] = (intVal(m["byteOffset"]) ?: 0) + binOffset
                      val exts = asMutableMap(m["extensions"])
                      if (exts != null) {
                        for (extName in listOf("EXT_meshopt_compression", "KHR_meshopt_compression")) {
                          val mo = asMutableMap(exts[extName]) ?: continue
                          mo["buffer"] = 0
                          mo["byteOffset"] = (intVal(mo["byteOffset"]) ?: 0) + binOffset
                        }
                      }
                      baseBvs.add(m)
                    }

                    val baseAccs = ensureMutableList(baseGltf, "accessors")
                    val accBase = baseAccs.size
                    for (acc in asMutableList(assetGltf["accessors"]) ?: emptyList()) {
                      val m = asMutableMap(acc) ?: continue
                      shiftIntField(m, "bufferView", bvBase)
                      val sp = asMutableMap(m["sparse"])
                      if (sp != null) {
                        asMutableMap(sp["indices"])?.let { shiftIntField(it, "bufferView", bvBase) }
                        asMutableMap(sp["values"])?.let { shiftIntField(it, "bufferView", bvBase) }
                      }
                      baseAccs.add(m)
                    }

                    val sampBase = asMutableList(baseGltf["samplers"])?.size ?: 0
                    val assetSamps = asMutableList(assetGltf["samplers"])
                    if (!assetSamps.isNullOrEmpty()) {
                      ensureMutableList(baseGltf, "samplers").addAll(assetSamps)
                    }

                    val imgBase = asMutableList(baseGltf["images"])?.size ?: 0
                    val assetImgs = asMutableList(assetGltf["images"])
                    if (!assetImgs.isNullOrEmpty()) {
                      val dstImgs = ensureMutableList(baseGltf, "images")
                      for (img in assetImgs) {
                        val m = asMutableMap(img) ?: continue
                        shiftIntField(m, "bufferView", bvBase)
                        dstImgs.add(m)
                      }
                    }

                    val texBase = asMutableList(baseGltf["textures"])?.size ?: 0
                    val assetTexs = asMutableList(assetGltf["textures"])
                    if (!assetTexs.isNullOrEmpty()) {
                      val dstTexs = ensureMutableList(baseGltf, "textures")
                      for (tex in assetTexs) {
                        val m = asMutableMap(tex) ?: continue
                        shiftIntField(m, "sampler", sampBase)
                        shiftIntField(m, "source", imgBase)
                        val exts = asMutableMap(m["extensions"])
                        if (exts != null) {
                          for (extName in listOf("EXT_texture_webp", "KHR_texture_basisu")) {
                            asMutableMap(exts[extName])?.let { shiftIntField(it, "source", imgBase) }
                          }
                        }
                        dstTexs.add(m)
                      }
                    }

                    val matBase = asMutableList(baseGltf["materials"])?.size ?: 0
                    val assetMats = asMutableList(assetGltf["materials"])
                    if (!assetMats.isNullOrEmpty()) {
                      val dstMats = ensureMutableList(baseGltf, "materials")
                      for (mat in assetMats) {
                        shiftMaterialTextures(mat, texBase)
                        dstMats.add(mat)
                      }
                    }

                    val baseMeshes = ensureMutableList(baseGltf, "meshes")
                    val meshBase = baseMeshes.size
                    for (mesh in assetMeshes) {
                      val m = asMutableMap(mesh) ?: continue
                      for (p in asMutableList(m["primitives"]) ?: emptyList()) {
                        val pm = asMutableMap(p) ?: continue
                        shiftIntField(pm, "indices", accBase)
                        shiftIntField(pm, "material", matBase)
                        asMutableMap(pm["attributes"])?.let { attrs ->
                          for (k in attrs.keys.toList()) {
                            intVal(attrs[k])?.let { attrs[k] = it + accBase }
                          }
                        }
                        for (t in asMutableList(pm["targets"]) ?: emptyList()) {
                          asMutableMap(t)?.let { tm ->
                            for (k in tm.keys.toList()) {
                              intVal(tm[k])?.let { tm[k] = it + accBase }
                            }
                          }
                        }
                      }
                      baseMeshes.add(m)
                    }

                    val camBase = asMutableList(baseGltf["cameras"])?.size ?: 0
                    val assetCams = asMutableList(assetGltf["cameras"])
                    if (!assetCams.isNullOrEmpty()) {
                      ensureMutableList(baseGltf, "cameras").addAll(assetCams)
                    }

                    var lightBase = 0
                    val assetLights =
                      asMutableList(
                        asMutableMap(asMutableMap(assetGltf["extensions"])?.get("KHR_lights_punctual"))
                          ?.get("lights")
                      )
                    if (!assetLights.isNullOrEmpty()) {
                      val exts =
                        asMutableMap(baseGltf["extensions"])
                          ?: LinkedHashMap<String, Any?>().also { baseGltf["extensions"] = it }
                      val khr =
                        asMutableMap(exts["KHR_lights_punctual"])
                          ?: LinkedHashMap<String, Any?>().also { exts["KHR_lights_punctual"] = it }
                      val dstLights = ensureMutableList(khr, "lights")
                      lightBase = dstLights.size
                      dstLights.addAll(assetLights)
                    }

                    for (extKey in listOf("extensionsUsed", "extensionsRequired")) {
                      val assetExts = asMutableList(assetGltf[extKey])
                      if (!assetExts.isNullOrEmpty()) {
                        val dst = ensureMutableList(baseGltf, extKey)
                        for (e in assetExts) {
                          if (e !in dst) dst.add(e)
                        }
                      }
                    }

                    val srcExtras = asMutableMap(asMutableMap(assetGltf["asset"])?.get("extras"))
                    if (srcExtras != null) {
                      val baseAsset =
                        asMutableMap(baseGltf["asset"])
                          ?: LinkedHashMap<String, Any?>().also {
                            it["version"] = "2.0"
                            baseGltf["asset"] = it
                          }
                      val dstExtras =
                        asMutableMap(baseAsset["extras"])
                          ?: LinkedHashMap<String, Any?>().also { baseAsset["extras"] = it }
                      for ((k, v) in srcExtras) dstExtras[k] = v
                    }

                    val templateSkins = ArrayList<Map<String, Any?>>()
                    for (sk in asMutableList(assetGltf["skins"]) ?: emptyList()) {
                      val sm = asMutableMap(sk) ?: continue
                      shiftIntField(sm, "inverseBindMatrices", accBase)
                      templateSkins.add(sm)
                    }

                    val templateNodes = ArrayList<Map<String, Any?>>()
                    for (node in asMutableList(assetGltf["nodes"]) ?: emptyList()) {
                      val nm = asMutableMap(node) ?: continue
                      shiftIntField(nm, "mesh", meshBase)
                      shiftIntField(nm, "camera", camBase)
                      val exts = asMutableMap(nm["extensions"])
                      if (exts != null) {
                        asMutableMap(asMutableMap(exts["EXT_mesh_gpu_instancing"])?.get("attributes"))?.let { attrs ->
                          for (k in attrs.keys.toList()) {
                            intVal(attrs[k])?.let { attrs[k] = it + accBase }
                          }
                        }
                        asMutableMap(exts["KHR_lights_punctual"])?.let { lp ->
                          shiftIntField(lp, "light", lightBase)
                        }
                      }
                      templateNodes.add(nm)
                    }

                    val sceneIdx = intVal(assetGltf["scene"]) ?: 0
                    val scenes = asMutableList(assetGltf["scenes"])
                    val rootLocals = ArrayList<Int>()
                    if (scenes != null && sceneIdx in scenes.indices) {
                      val rNodes = asMutableList(asMutableMap(scenes[sceneIdx])?.get("nodes"))
                      if (rNodes != null) {
                        for (r in rNodes) {
                          val ri = intVal(r)
                          if (ri != null && ri in templateNodes.indices) rootLocals.add(ri)
                        }
                      }
                    }
                    if (rootLocals.isEmpty() && templateNodes.isNotEmpty()) {
                      rootLocals.add(0)
                    }

                    CacheEntry.Ok(
                      CachedSubtree(
                        templateNodes = templateNodes,
                        templateSkins = templateSkins,
                        rootLocalIndices = rootLocals,
                        bytes = raw.size,
                        triangles = tris,
                      )
                    )
                  }
                }
              }
            }
          }
        }

      when (entry) {
        is CacheEntry.Fail ->
          diagnostics.add(AssetResolveDiagnostic(entry.code, ph.spec.id, ph.nodeName, entry.message))
        is CacheEntry.Ok -> {
          val subtree = entry.subtree
          val baseNodes = ensureMutableList(baseGltf, "nodes")
          val nodeBase = baseNodes.size

          var skinBase = 0
          if (subtree.templateSkins.isNotEmpty()) {
            val baseSkins = ensureMutableList(baseGltf, "skins")
            skinBase = baseSkins.size
            for (sk in subtree.templateSkins) {
              @Suppress("UNCHECKED_CAST")
              val sc = deepCopy(sk) as MutableMap<String, Any?>
              shiftIntField(sc, "skeleton", nodeBase)
              val joints = asMutableList(sc["joints"])
              if (joints != null) {
                for (ji in joints.indices) {
                  intVal(joints[ji])?.let { joints[ji] = it + nodeBase }
                }
              }
              baseSkins.add(sc)
            }
          }

          for (tmpl in subtree.templateNodes) {
            @Suppress("UNCHECKED_CAST")
            val nc = deepCopy(tmpl) as MutableMap<String, Any?>
            if (subtree.templateSkins.isNotEmpty()) shiftIntField(nc, "skin", skinBase)
            val ch = asMutableList(nc["children"])
            if (ch != null) {
              for (ci in ch.indices) {
                intVal(ch[ci])?.let { ch[ci] = it + nodeBase }
              }
            }
            baseNodes.add(nc)
          }

          // Clear stale placeholder descendants so LayersController sees only spliced nodes
          val staleStack = ArrayDeque<Int>()
          if (ph.nodeIndex in baseNodes.indices) {
            val oldChildren = asMutableList(asMutableMap(baseNodes[ph.nodeIndex])?.get("children"))
            if (oldChildren != null) {
              for (c in oldChildren) {
                val ci = intVal(c)
                if (ci != null && ci in 0 until nodeBase) staleStack.addLast(ci)
              }
            }
          }
          while (staleStack.isNotEmpty()) {
            val descIdx = staleStack.removeLast()
            if (!clearedNodes.add(descIdx) || descIdx !in baseNodes.indices) continue
            val dNode = asMutableMap(baseNodes[descIdx]) ?: continue
            val dChildren = asMutableList(dNode.remove("children"))
            if (dChildren != null) {
              for (c in dChildren) {
                val ci = intVal(c)
                if (ci != null && ci in 0 until nodeBase) staleStack.addLast(ci)
              }
            }
            dNode.remove("mesh")
            dNode.remove("extras")
          }

          if (ph.nodeIndex in baseNodes.indices) {
            val phNode = asMutableMap(baseNodes[ph.nodeIndex])
            if (phNode != null) {
              phNode.remove("mesh")
              phNode["children"] = subtree.rootLocalIndices.map { nodeBase + it }
              asMutableMap(phNode["extras"])?.remove("asset")
            }
          }

          resolved.add(
            AssetResolutionRecord(
              id = ph.spec.id,
              nodeName = ph.nodeName,
              bytes = subtree.bytes,
              triangles = subtree.triangles,
              deduped = deduped,
              provenance = ph.spec.provenance,
              license = ph.spec.license,
            )
          )
        }
      }
    }

    val outBin = baseBinStream.toByteArray()
    if (outBin.isNotEmpty()) {
      baseGltf["buffers"] = listOf(mapOf("byteLength" to outBin.size))
    }
    return AssetResolveResult(packGlbChunks(baseGltf, outBin), resolved, diagnostics)
  }
}
