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
 * Deduplicated host GLB asset placeholder resolver built on [SceneEditor.prepareSceneEdit]
 * (cross-platform parity with `three-live/src/asset-resolver.ts` and `AssetResolver.swift`).
 */
object AssetResolver {
  private val VALID_FITS = setOf("none", "contain", "cover", "stretch")
  private val VALID_ANCHORS = setOf("bottom", "center", "origin")
  private val SAFE_ID_REGEX = Regex("^[a-zA-Z0-9._/-]{1,128}$")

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

  private fun parseGlbJson(bytes: ByteArray): Map<String, Any?>? {
    if (bytes.size < 20) return null
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val magic = bb.getInt(0)
    if (magic != 0x46546C67) return null
    val jsonLen = bb.getInt(12)
    val jsonType = bb.getInt(16)
    if (jsonType != 0x4E4F534A || jsonLen < 2 || 20 + jsonLen > bytes.size) return null
    val jsonStr = String(bytes, 20, jsonLen, Charsets.UTF_8).trimEnd('\u0000', ' ')
    return MiniJson.parseObjectOrNull(jsonStr)
  }

  private fun countTriangles(json: Map<String, Any?>): Int {
    val meshes = MiniJson.asList(json["meshes"]) ?: emptyList()
    val accessors = MiniJson.asList(json["accessors"]) ?: emptyList()
    var tris = 0
    for (m in meshes) {
      val mesh = MiniJson.asMap(m) ?: continue
      val prims = MiniJson.asList(mesh["primitives"]) ?: continue
      for (p in prims) {
        val prim = MiniJson.asMap(p) ?: continue
        val idx = (prim["indices"] as? Number)?.toInt()
        if (idx != null && idx in accessors.indices) {
          val c = (MiniJson.asMap(accessors[idx])?.get("count") as? Number)?.toInt() ?: 0
          tris += c / 3
        } else {
          val pos = (MiniJson.asMap(prim["attributes"])?.get("POSITION") as? Number)?.toInt()
          if (pos != null && pos in accessors.indices) {
            val c = (MiniJson.asMap(accessors[pos])?.get("count") as? Number)?.toInt() ?: 0
            tris += c / 3
          }
        }
      }
    }
    return tris
  }

  /** Finds all nodes carrying `extras.asset` in a compiled GLB scene. */
  @JvmStatic
  fun findPlaceholders(sceneGlb: ByteArray): List<AssetPlaceholderRef> {
    val json = parseGlbJson(sceneGlb) ?: return emptyList()
    val nodes = MiniJson.asList(json["nodes"]) ?: return emptyList()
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

  private sealed class CacheEntry {
    class Ok(val bytes: ByteArray, val triangles: Int) : CacheEntry()
    class Fail(val code: String, val message: String) : CacheEntry()
  }

  /**
   * Resolves `extras.asset` placeholders in [sceneGlb] via [resolver], deduplicating repeated IDs
   * and splicing approved GLBs via [SceneEditor.prepareSceneEdit].
   */
  @JvmStatic
  @JvmOverloads
  fun resolve(
    sceneGlb: ByteArray,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> ByteArray?,
  ): AssetResolveResult {
    var currentGlb = sceneGlb
    val placeholders = findPlaceholders(currentGlb)
    val resolved = ArrayList<AssetResolutionRecord>()
    val diagnostics = ArrayList<AssetResolveDiagnostic>()
    val cache = HashMap<String, CacheEntry>()

    for ((idx, ph) in placeholders.withIndex()) {
      if (idx >= limits.maxAssetRefs) {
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
              val assetJson = parseGlbJson(raw)
              if (assetJson == null) {
                CacheEntry.Fail("ASSET_INVALID_GLB", "Asset \"${ph.spec.id}\" is not a valid GLB.")
              } else {
                val tris = countTriangles(assetJson)
                if (tris > limits.maxTriangles) {
                  CacheEntry.Fail(
                    "ASSET_LIMIT_EXCEEDED",
                    "Asset \"${ph.spec.id}\" exceeds maxTriangles.",
                  )
                } else {
                  CacheEntry.Ok(raw, tris)
                }
              }
            }
          }
        }

      when (entry) {
        is CacheEntry.Fail ->
          diagnostics.add(AssetResolveDiagnostic(entry.code, ph.spec.id, ph.nodeName, entry.message))
        is CacheEntry.Ok -> {
          try {
            val (spliced, _) =
              SceneEditor.prepareSceneEdit(
                currentGlb,
                entry.bytes,
                SceneEditOptions(target = ph.nodeName),
              )
            currentGlb = spliced
            resolved.add(
              AssetResolutionRecord(
                id = ph.spec.id,
                nodeName = ph.nodeName,
                bytes = entry.bytes.size,
                triangles = entry.triangles,
                deduped = deduped,
                provenance = ph.spec.provenance,
                license = ph.spec.license,
              )
            )
          } catch (e: Exception) {
            diagnostics.add(
              AssetResolveDiagnostic(
                "ASSET_SPLICE_FAILED",
                ph.spec.id,
                ph.nodeName,
                "Failed to splice \"${ph.spec.id}\": ${e.message}",
              )
            )
          }
        }
      }
    }

    return AssetResolveResult(currentGlb, resolved, diagnostics)
  }
}
