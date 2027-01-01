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
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Normalized per-material PBR override applied to a resolved asset instance.
 *
 * All RGB triples are stored in linear glTF 2.0 space (`baseColor` in `[0, 1]`, `emissive` in
 * `[0, 100]` where `peak > 1` emits `KHR_materials_emissive_strength`). Hex strings (`"#d6cfc4"`,
 * `"#fff"`, `"#d6cfc4cc"`, `"0xd6cfc4"`) and 24-bit integers (`0xd6cfc4`) parsed from
 * `extras.asset.materialOverrides` are converted from sRGB to linear; numeric `[r, g, b]` /
 * `[r, g, b, a]` arrays are treated as direct linear values.
 */
data class AssetMaterialOverride
@JvmOverloads
constructor(
  val baseColor: List<Double>? = null,
  val alpha: Double? = null,
  val explicitOpacity: Boolean = false,
  val roughness: Double? = null,
  val metalness: Double? = null,
  val emissive: List<Double>? = null,
)

/** Parsed `node.extras.asset` placeholder specification (cross-platform parity with Web & Rust). */
data class AssetPlaceholderSpec
@JvmOverloads
constructor(
  val id: String,
  val fit: String = "contain",
  val anchor: String = "bottom",
  val provenance: String? = null,
  val license: String? = null,
  val variant: String? = null,
  val materialOverrides: Map<String, AssetMaterialOverride>? = null,
)

/** Discovered asset placeholder inside a compiled GLB scene. */
data class AssetPlaceholderRef(
  val nodeIndex: Int,
  val nodeName: String,
  val spec: AssetPlaceholderSpec,
)

/** Resource limits enforced by [AssetResolver]. */
data class AssetResolverLimits
@JvmOverloads
constructor(
  val maxAssetBytes: Int = 16 * 1024 * 1024,
  val maxTriangles: Int = 250_000,
  val maxAssetRefs: Int = 64,
  /** Optional cumulative byte cap (defaults to `max(maxAssetBytes * 8, 128 MiB)` when `null`). */
  val maxTotalBytes: Int? = null,
  /** Optional cumulative triangle cap across instances (defaults to `max(maxTriangles * 16, 4_000_000)` when `null`). */
  val maxTotalTriangles: Int? = null,
)

/** Structured diagnostic emitted when an asset placeholder cannot be resolved (or a variant is missing). */
data class AssetResolveDiagnostic(
  val code: String,
  val id: String,
  val nodeName: String,
  val message: String,
)

/** Summary record for each successfully resolved placeholder. */
data class AssetResolutionRecord
@JvmOverloads
constructor(
  val id: String,
  val nodeName: String,
  val bytes: Int,
  val triangles: Int,
  val deduped: Boolean,
  val provenance: String? = null,
  val license: String? = null,
  val variant: String? = null,
)

/** Result of [AssetResolver.resolve]. */
class AssetResolveResult(
  val glb: ByteArray,
  val resolved: List<AssetResolutionRecord>,
  val diagnostics: List<AssetResolveDiagnostic>,
)

/** Optional host catalog manifest entry (`catalog.json`). */
data class AssetCatalogEntry
@JvmOverloads
constructor(
  val id: String,
  val file: String? = null,
  val title: String? = null,
  val category: String? = null,
  val tags: List<String>? = null,
  val size: List<Double>? = null,
  val frontAxis: String? = null,
  val defaultFit: String? = null,
  val defaultAnchor: String? = null,
  val license: String? = null,
  val provenance: String? = null,
  val variants: List<String>? = null,
  val materials: List<String>? = null,
  val triangles: Int? = null,
  val bytes: Int? = null,
  val notes: String? = null,
)

/** Parsed optional `catalog.json` manifest describing approved GLB assets. */
data class AssetCatalog
@JvmOverloads
constructor(
  val version: Int = 1,
  val assets: List<AssetCatalogEntry> = emptyList(),
) {
  val byId: Map<String, AssetCatalogEntry> =
    LinkedHashMap<String, AssetCatalogEntry>(assets.size).also { map ->
      for (entry in assets) {
        if (!map.containsKey(entry.id)) map[entry.id] = entry
      }
    }

  /**
   * Resolves a logical asset [id] to its validated relative `.glb` path using this catalog as a
   * strict allowlist; returns `null` if [id] is unsafe, unlisted, or maps to a non-`.glb` path.
   */
  fun relativeFilePath(id: String): String? {
    if (!AssetResolver.isSafeAssetId(id)) return null
    val entry = byId[id] ?: return null
    val rel = entry.file ?: if (id.lowercase().endsWith(".glb")) id else "$id.glb"
    if (!AssetResolver.isSafeAssetId(rel) || !rel.lowercase().endsWith(".glb")) return null
    return rel
  }
}

/**
 * Thread-safe bounded LRU byte cache for host GLB resolvers (parity with
 * `createCachedAssetResolver` in `three-live/assets` and iOS `AssetResolverCache`).
 *
 * Returns defensive byte-array copies so callers cannot mutate cached buffers.
 */
class AssetResolverCache
@JvmOverloads
constructor(
  maxEntries: Int = 64,
  maxTotalBytes: Int = 128 * 1024 * 1024,
  private val cacheMissing: Boolean = false,
) {
  private class CacheItem(val bytes: ByteArray?) {
    val size: Int get() = bytes?.size ?: 0
  }

  private val maxEntries = max(1, maxEntries)
  private val maxTotalBytes = max(1024, maxTotalBytes).toLong()
  private val lock = Any()
  private val entries = LinkedHashMap<String, CacheItem>(16, 0.75f, true)
  private var totalBytes = 0L
  private var generation = 0L

  val size: Int
    get() = synchronized(lock) { entries.size }

  fun clear() {
    synchronized(lock) {
      entries.clear()
      totalBytes = 0L
      generation += 1L
    }
  }

  fun delete(id: String): Boolean =
    synchronized(lock) {
      generation += 1L
      val removed = entries.remove(id) ?: return false
      totalBytes = max(0L, totalBytes - removed.size.toLong())
      true
    }

  /** Looks up [id] in the LRU cache, invoking [loader] outside the lock on a miss. */
  fun resolve(
    id: String,
    spec: AssetPlaceholderSpec,
    loader: (String, AssetPlaceholderSpec) -> ByteArray?,
  ): ByteArray? {
    val startGen: Long
    synchronized(lock) {
      val hit = entries[id]
      if (hit != null) return hit.bytes?.copyOf()
      startGen = generation
    }

    val fetched = loader(id, spec)
    val stored = fetched?.copyOf()

    synchronized(lock) {
      if (generation != startGen) return stored
      if (stored == null && !cacheMissing) return null
      val sz = (stored?.size ?: 0).toLong()
      if (sz > maxTotalBytes) return stored

      val prev = entries.remove(id)
      if (prev != null) totalBytes = max(0L, totalBytes - prev.size.toLong())

      val iter = entries.entries.iterator()
      while (iter.hasNext() && (entries.size >= maxEntries || sz > maxTotalBytes - totalBytes)) {
        val oldest = iter.next()
        totalBytes = max(0L, totalBytes - oldest.value.size.toLong())
        iter.remove()
      }
      entries[id] = CacheItem(stored)
      totalBytes += sz
    }
    return stored?.copyOf()
  }
}

/**
 * Deduplicated host GLB asset placeholder resolver supporting full multi-node GLB subtree splicing,
 * per-instance `fit`/`anchor` alignment (with ancestor world-scale compensation),
 * `KHR_materials_variants` baking, PBR `materialOverrides`, `catalog.json` parsing, and full glTF
 * 2.0 safety validation (cross-platform parity with `three-live/src/asset-resolver.ts`, Rust
 * `compiler/src/asset_resolver.rs`, and iOS `AssetResolver.swift`).
 */
object AssetResolver {
  const val DEFAULT_MAX_ASSET_BYTES = 16 * 1024 * 1024
  const val DEFAULT_MAX_TOTAL_BYTES = 128 * 1024 * 1024
  const val DEFAULT_MAX_TRIANGLES = 250_000
  const val DEFAULT_MAX_ASSET_REFS = 64

  private const val MAX_MATERIAL_OVERRIDES = 32
  private const val MAX_ASSET_MESHES = 512
  private const val MAX_ASSET_IMAGES = 128
  private const val MAX_CLONED_MESHES = 512
  private const val MAX_TOTAL_SPLICED_NODES = 65_536
  private const val MAX_MESHOPT_FALLBACK_BYTES = 256L * 1024L * 1024L
  private const val MAX_GRAPH_DEPTH = 128
  private const val MAX_GRAPH_VISITS = 65_536
  private const val MAX_CATALOG_MANIFEST_ENTRIES = 2_048
  private const val MAX_CATALOG_JSON_CHARS = 4 * 1024 * 1024
  private const val MAX_EXACT_DOUBLE_INT = 9_007_199_254_740_991.0

  private val VALID_FITS = setOf("none", "contain", "cover", "stretch")
  private val VALID_ANCHORS = setOf("bottom", "center", "origin")
  private val VALID_FRONT_AXES = setOf("+z", "-z", "+x", "-x")
  private val FORBIDDEN_KEYS = setOf("__proto__", "constructor", "prototype")
  private val MERGED_ROOT_EXTENSIONS = setOf("KHR_materials_variants", "KHR_lights_punctual")
  private val SAFE_ID_REGEX = Regex("^[a-zA-Z0-9._/-]{1,128}$")
  private val TEX_INFO_KEYS =
    setOf("index", "texCoord", "scale", "strength", "intensity", "extensions", "extras")
  private val EXPLICIT_TEX_INFO_KEYS = setOf("MOZ_lightmap", "EXT_lightmap")
  private val SAFE_IMAGE_DATA_URI_PREFIXES =
    listOf(
      "data:image/png;base64,",
      "data:image/jpeg;base64,",
      "data:image/jpg;base64,",
      "data:image/webp;base64,",
      "data:image/ktx2;base64,",
      "data:image/avif;base64,",
    )
  private val SAFE_BUFFER_DATA_URI_PREFIXES =
    listOf(
      "data:application/octet-stream;base64,",
      "data:application/gltf-buffer;base64,",
    )
  private val IDENTITY_MAT4 =
    doubleArrayOf(
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
    )
  private val BASE64_LUT =
    IntArray(128) { -1 }.also { lut ->
      for (c in 'A'..'Z') lut[c.code] = c.code - 'A'.code
      for (c in 'a'..'z') lut[c.code] = c.code - 'a'.code + 26
      for (c in '0'..'9') lut[c.code] = c.code - '0'.code + 52
      lut['+'.code] = 62
      lut['/'.code] = 63
    }

  private const val GLB_MAGIC = 0x46546C67
  private const val CHUNK_JSON = 0x4E4F534A
  private const val CHUNK_BIN = 0x004E4942

  // ---------------------------------------------------------------------------
  // Validation & parsing helpers
  // ---------------------------------------------------------------------------

  /** Validates that [id] is a safe catalog identifier (no traversal, dotfiles, or URL scheme). */
  @JvmStatic
  fun isSafeAssetId(id: String?): Boolean {
    if (id.isNullOrEmpty() || !SAFE_ID_REGEX.matches(id)) return false
    if (id.startsWith("/") || id.endsWith("/") || id.contains("..") || id.contains("//")) {
      return false
    }
    for (seg in id.split('/')) {
      if (seg.isEmpty() || seg.startsWith(".")) return false
    }
    return true
  }

  private fun trimmedShortString(raw: Any?, maxLen: Int): String? {
    val s = (raw as? String)?.trim() ?: return null
    if (s.isEmpty()) return null
    return if (s.length > maxLen) s.substring(0, maxLen) else s
  }

  private fun finiteDouble(raw: Any?): Double? {
    val n = raw as? Number ?: return null
    val d = n.toDouble()
    return if (d.isFinite()) d else null
  }

  private fun intVal(raw: Any?): Int? {
    val n = raw as? Number ?: return null
    if (n is Int) return if (n >= 0) n else null
    if (n is Long) return if (n in 0L..Int.MAX_VALUE.toLong()) n.toInt() else null
    val d = n.toDouble()
    if (!d.isFinite() || d < 0.0 || d > Int.MAX_VALUE.toDouble() || d % 1.0 != 0.0) return null
    return d.toInt()
  }

  private fun longVal(raw: Any?): Long? {
    val n = raw as? Number ?: return null
    if (n is Int) return if (n >= 0) n.toLong() else null
    if (n is Long) return if (n >= 0L) n else null
    val d = n.toDouble()
    if (!d.isFinite() || d < 0.0 || d > MAX_EXACT_DOUBLE_INT || d % 1.0 != 0.0) return null
    return d.toLong()
  }

  private fun saturatingCountLong(raw: Any?): Long? {
    val n = raw as? Number ?: return null
    if (n is Int) return if (n >= 0) n.toLong() else null
    if (n is Long) return if (n >= 0L) n else null
    val d = n.toDouble()
    if (!d.isFinite() || d < 0.0) return null
    return if (d >= MAX_EXACT_DOUBLE_INT) Long.MAX_VALUE else floor(d).toLong()
  }

  private fun satAddLong(a: Long, b: Long): Long =
    if (a > Long.MAX_VALUE - b) Long.MAX_VALUE else a + b

  private fun satMulLong(a: Long, b: Long): Long =
    if (a == 0L || b == 0L) 0L else if (a > Long.MAX_VALUE / b) Long.MAX_VALUE else a * b

  private fun srgbByteToLinear(b: Int): Double {
    val c = b.coerceIn(0, 255) / 255.0
    return if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
  }

  private fun hexDigit(c: Char): Int =
    when (c) {
      in '0'..'9' -> c.code - '0'.code
      in 'A'..'F' -> c.code - 'A'.code + 10
      in 'a'..'f' -> c.code - 'a'.code + 10
      else -> -1
    }

  private class ParsedColor(val r: Double, val g: Double, val b: Double, val a: Double?)

  private fun parseColorRgba(raw: Any?, maxLinear: Double): ParsedColor? {
    val num = finiteDouble(raw)
    if (num != null) {
      if (num < 0.0 || num > 0xFF_FFFF.toDouble()) return null
      val u = floor(num).toInt()
      return ParsedColor(
        srgbByteToLinear((u ushr 16) and 0xFF),
        srgbByteToLinear((u ushr 8) and 0xFF),
        srgbByteToLinear(u and 0xFF),
        null,
      )
    }
    if (raw is String) {
      val t = raw.trim()
      val hex =
        when {
          t.startsWith("#") -> t.substring(1)
          t.startsWith("0x") || t.startsWith("0X") -> t.substring(2)
          else -> return null
        }
      if (hex.length == 3) {
        val d0 = hexDigit(hex[0])
        val d1 = hexDigit(hex[1])
        val d2 = hexDigit(hex[2])
        if (d0 < 0 || d1 < 0 || d2 < 0) return null
        return ParsedColor(
          srgbByteToLinear(d0 * 17),
          srgbByteToLinear(d1 * 17),
          srgbByteToLinear(d2 * 17),
          null,
        )
      }
      if (hex.length == 6 || hex.length == 8) {
        val digits = IntArray(hex.length)
        for (i in hex.indices) {
          val d = hexDigit(hex[i])
          if (d < 0) return null
          digits[i] = d
        }
        val r = (digits[0] shl 4) or digits[1]
        val g = (digits[2] shl 4) or digits[3]
        val b = (digits[4] shl 4) or digits[5]
        val a = if (hex.length == 8) ((digits[6] shl 4) or digits[7]) / 255.0 else null
        return ParsedColor(srgbByteToLinear(r), srgbByteToLinear(g), srgbByteToLinear(b), a)
      }
      return null
    }
    val list = MiniJson.asList(raw)
    if (list != null && (list.size == 3 || list.size == 4)) {
      val r = finiteDouble(list[0]) ?: return null
      val g = finiteDouble(list[1]) ?: return null
      val b = finiteDouble(list[2]) ?: return null
      val a =
        if (list.size == 4) {
          (finiteDouble(list[3]) ?: return null).coerceIn(0.0, 1.0)
        } else {
          null
        }
      return ParsedColor(
        r.coerceIn(0.0, maxLinear),
        g.coerceIn(0.0, maxLinear),
        b.coerceIn(0.0, maxLinear),
        a,
      )
    }
    return null
  }

  private fun parseMaterialOverride(raw: Any?): AssetMaterialOverride? {
    val map = MiniJson.asMap(raw) ?: return null
    val bcfRaw = map["baseColorFactor"]
    val col =
      (if (MiniJson.asList(bcfRaw) != null) parseColorRgba(bcfRaw, 1.0) else null)
        ?: parseColorRgba(map["color"], 1.0)
    val baseColor = col?.let { listOf(it.r, it.g, it.b) }
    var alpha = col?.a
    var explicitOpacity = false
    val op = finiteDouble(map["opacity"])
    if (op != null) {
      alpha = op.coerceIn(0.0, 1.0)
      explicitOpacity = true
    }
    val roughness = finiteDouble(map["roughness"])?.coerceIn(0.0, 1.0)
    val metalness = finiteDouble(map["metalness"])?.coerceIn(0.0, 1.0)
    val emissive = parseColorRgba(map["emissive"], 100.0)?.let { listOf(it.r, it.g, it.b) }
    if (baseColor == null && alpha == null && roughness == null && metalness == null && emissive == null) {
      return null
    }
    return AssetMaterialOverride(baseColor, alpha, explicitOpacity, roughness, metalness, emissive)
  }

  private fun parseMaterialOverridesMap(raw: Any?): Map<String, AssetMaterialOverride>? {
    val map = MiniJson.asMap(raw) ?: return null
    val out = LinkedHashMap<String, AssetMaterialOverride>()
    for (key in map.keys.sorted()) {
      if (out.size >= MAX_MATERIAL_OVERRIDES) break
      if (key.isEmpty() || key.length > 128 || key in FORBIDDEN_KEYS) continue
      val ov = parseMaterialOverride(map[key]) ?: continue
      out[key] = ov
    }
    return if (out.isEmpty()) null else out
  }

  private fun sanitizeOverride(ov: AssetMaterialOverride): AssetMaterialOverride? {
    val bc =
      ov.baseColor?.takeIf { it.size >= 3 && it[0].isFinite() && it[1].isFinite() && it[2].isFinite() }
        ?.let { listOf(it[0].coerceIn(0.0, 1.0), it[1].coerceIn(0.0, 1.0), it[2].coerceIn(0.0, 1.0)) }
    val alpha = ov.alpha?.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)
    val explicitOpacity = if (alpha != null) ov.explicitOpacity else false
    val roughness = ov.roughness?.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)
    val metalness = ov.metalness?.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)
    val emissive =
      ov.emissive?.takeIf { it.size >= 3 && it[0].isFinite() && it[1].isFinite() && it[2].isFinite() }
        ?.let {
          listOf(it[0].coerceIn(0.0, 100.0), it[1].coerceIn(0.0, 100.0), it[2].coerceIn(0.0, 100.0))
        }
    if (bc == null && alpha == null && roughness == null && metalness == null && emissive == null) {
      return null
    }
    return AssetMaterialOverride(bc, alpha, explicitOpacity, roughness, metalness, emissive)
  }

  private fun mergeOverrides(
    wild: AssetMaterialOverride?,
    named: AssetMaterialOverride?,
  ): AssetMaterialOverride? {
    if (wild == null && named == null) return null
    return AssetMaterialOverride(
      baseColor = named?.baseColor ?: wild?.baseColor,
      alpha = named?.alpha ?: wild?.alpha,
      explicitOpacity = if (named?.alpha != null) named.explicitOpacity else (wild?.explicitOpacity ?: false),
      roughness = named?.roughness ?: wild?.roughness,
      metalness = named?.metalness ?: wild?.metalness,
      emissive = named?.emissive ?: wild?.emissive,
    )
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
    val provenance = trimmedShortString(map["provenance"], 256)
    val license = trimmedShortString(map["license"], 128)
    val variant = trimmedShortString(map["variant"], 128)
    val materialOverrides = parseMaterialOverridesMap(map["materialOverrides"])
    return AssetPlaceholderSpec(id, fit, anchor, provenance, license, variant, materialOverrides)
  }

  /** Parses and sanitizes an optional `catalog.json` manifest from a decoded JSON value or string. */
  @JvmStatic
  fun parseCatalog(raw: Any?): AssetCatalog {
    if (raw is String) return parseCatalog(raw) ?: AssetCatalog()
    val obj = MiniJson.asMap(raw) ?: return AssetCatalog()
    val version = finiteDouble(obj["version"])?.let { max(1, floor(it).toInt()) } ?: 1
    val list = MiniJson.asList(obj["assets"]) ?: return AssetCatalog(version, emptyList())
    val assets = ArrayList<AssetCatalogEntry>()
    val seenIds = HashSet<String>()
    for (item in list) {
      if (assets.size >= MAX_CATALOG_MANIFEST_ENTRIES) break
      val rec = MiniJson.asMap(item) ?: continue
      val id = (rec["id"] as? String)?.trim() ?: continue
      if (!isSafeAssetId(id) || id in seenIds) continue

      var file: String? = null
      if (rec.containsKey("file") && rec["file"] != null) {
        val fs = rec["file"] as? String ?: continue
        val trimmed = fs.trim()
        if (trimmed.isNotEmpty()) {
          if (!isSafeAssetId(trimmed) || !trimmed.lowercase().endsWith(".glb")) continue
          file = trimmed
        }
      }

      fun strList(key: String, maxItems: Int): List<String>? {
        val arr = MiniJson.asList(rec[key]) ?: return null
        val out = ArrayList<String>()
        for (elem in arr) {
          if (out.size >= maxItems) break
          trimmedShortString(elem, 128)?.let { out.add(it) }
        }
        return if (out.isEmpty()) null else out
      }

      val size =
        MiniJson.asList(rec["size"])?.takeIf { it.size == 3 }?.let { sz ->
          val sx = finiteDouble(sz[0])
          val sy = finiteDouble(sz[1])
          val szv = finiteDouble(sz[2])
          if (sx != null && sy != null && szv != null && sx >= 0.0 && sy >= 0.0 && szv >= 0.0) {
            listOf(sx, sy, szv)
          } else {
            null
          }
        }
      val frontAxis = (rec["frontAxis"] as? String)?.takeIf { it in VALID_FRONT_AXES }
      val defaultFit = (rec["defaultFit"] as? String)?.takeIf { it in VALID_FITS }
      val defaultAnchor = (rec["defaultAnchor"] as? String)?.takeIf { it in VALID_ANCHORS }
      val triangles =
        finiteDouble(rec["triangles"])
          ?.takeIf { it >= 0.0 && it <= Int.MAX_VALUE.toDouble() }
          ?.let { floor(it).toInt() }
      val bytes =
        finiteDouble(rec["bytes"])
          ?.takeIf { it >= 0.0 && it <= Int.MAX_VALUE.toDouble() }
          ?.let { floor(it).toInt() }

      seenIds.add(id)
      assets.add(
        AssetCatalogEntry(
          id = id,
          file = file,
          title = trimmedShortString(rec["title"], 160),
          category = trimmedShortString(rec["category"], 80),
          tags = strList("tags", 24),
          size = size,
          frontAxis = frontAxis,
          defaultFit = defaultFit,
          defaultAnchor = defaultAnchor,
          license = trimmedShortString(rec["license"], 128),
          provenance = trimmedShortString(rec["provenance"], 256),
          variants = strList("variants", 64),
          materials = strList("materials", 128),
          triangles = triangles,
          bytes = bytes,
          notes = trimmedShortString(rec["notes"], 512),
        )
      )
    }
    return AssetCatalog(version, assets)
  }

  /** Parses and sanitizes an optional `catalog.json` manifest from a JSON string (null-safe for Java callers). */
  @JvmStatic
  fun parseCatalog(jsonString: String?): AssetCatalog? {
    if (jsonString == null || jsonString.length > MAX_CATALOG_JSON_CHARS) return null
    if (jsonString.toByteArray(Charsets.UTF_8).size > MAX_CATALOG_JSON_CHARS) return null
    val parsed = MiniJson.parseOrNull(jsonString, maxChars = MAX_CATALOG_JSON_CHARS) ?: return null
    return if (parsed is Map<*, *>) parseCatalog(parsed as Any?) else AssetCatalog()
  }

  /** Parses and sanitizes an optional `catalog.json` manifest from UTF-8 JSON bytes. */
  @JvmStatic
  fun parseCatalogBytes(jsonBytes: ByteArray?): AssetCatalog? {
    if (jsonBytes == null || jsonBytes.size > MAX_CATALOG_JSON_CHARS) return null
    return parseCatalog(String(jsonBytes, Charsets.UTF_8))
  }

  // ---------------------------------------------------------------------------
  // GLB binary chunk, deep copy & pure-Kotlin RFC 4648 base64 helpers
  // ---------------------------------------------------------------------------

  private class GlbChunks(val gltf: LinkedHashMap<String, Any?>, var bin: ByteArray)

  private fun deepCopy(value: Any?, depth: Int = 0): Any? {
    if (depth > MAX_GRAPH_DEPTH) throw IllegalArgumentException("JSON nesting exceeds max depth.")
    return when (value) {
      is Map<*, *> -> {
        val copy = LinkedHashMap<String, Any?>(value.size)
        for ((k, v) in value) {
          if (k is String && k !in FORBIDDEN_KEYS) copy[k] = deepCopy(v, depth + 1)
        }
        copy
      }
      is List<*> -> {
        val copy = ArrayList<Any?>(value.size)
        for (item in value) copy.add(deepCopy(item, depth + 1))
        copy
      }
      else -> value
    }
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
    val totalLen = bb.getInt(8).toLong() and 0xFFFF_FFFFL
    if (totalLen < 20L || totalLen > bytes.size.toLong()) return null

    var offset = 12L
    var gltf: LinkedHashMap<String, Any?>? = null
    var bin = ByteArray(0)
    while (offset + 8L <= totalLen) {
      val chunkLen = bb.getInt(offset.toInt()).toLong() and 0xFFFF_FFFFL
      val chunkType = bb.getInt((offset + 4L).toInt())
      offset += 8L
      if (offset + chunkLen > totalLen) return null
      val offInt = offset.toInt()
      val lenInt = chunkLen.toInt()
      if (chunkType == CHUNK_JSON && gltf == null) {
        val jsonStr = String(bytes, offInt, lenInt, Charsets.UTF_8).trimEnd('\u0000', ' ')
        val parsed = MiniJson.parseObjectOrNull(jsonStr) ?: return null
        @Suppress("UNCHECKED_CAST")
        gltf =
          try {
            deepCopy(parsed) as LinkedHashMap<String, Any?>
          } catch (_: IllegalArgumentException) {
            return null
          }
      } else if (chunkType == CHUNK_BIN && bin.isEmpty()) {
        bin = bytes.copyOfRange(offInt, offInt + lenInt)
      }
      offset += chunkLen
    }
    val root = gltf ?: return null
    return GlbChunks(root, bin)
  }

  private fun packGlbChunks(gltf: Map<String, Any?>, bin: ByteArray): ByteArray? {
    val rawJson = MiniJson.stringify(gltf).toByteArray(Charsets.UTF_8)
    val jsonPad = (4 - (rawJson.size % 4)) % 4
    val jsonLenLong = rawJson.size.toLong() + jsonPad.toLong()
    val binPad = (4 - (bin.size % 4)) % 4
    val binLenLong = bin.size.toLong() + binPad.toLong()

    val hasBin = binLenLong > 0L
    val totalLong = 12L + 8L + jsonLenLong + if (hasBin) 8L + binLenLong else 0L
    if (totalLong > Int.MAX_VALUE.toLong()) return null
    val total = totalLong.toInt()
    val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(GLB_MAGIC)
    out.putInt(2)
    out.putInt(total)
    out.putInt(jsonLenLong.toInt())
    out.putInt(CHUNK_JSON)
    out.put(rawJson)
    for (i in 0 until jsonPad) out.put(0x20.toByte())
    if (hasBin) {
      out.putInt(binLenLong.toInt())
      out.putInt(CHUNK_BIN)
      out.put(bin)
      for (i in 0 until binPad) out.put(0x00.toByte())
    }
    return out.array()
  }

  private fun hasSafeImageDataUri(uri: String): Boolean {
    val head = uri.substring(0, min(uri.length, 32)).lowercase()
    return SAFE_IMAGE_DATA_URI_PREFIXES.any { head.startsWith(it) }
  }

  private fun safeBufferDataUriPayloadStart(uri: String): Int {
    val head = uri.substring(0, min(uri.length, 48)).lowercase()
    for (prefix in SAFE_BUFFER_DATA_URI_PREFIXES) {
      if (head.startsWith(prefix)) return prefix.length
    }
    return -1
  }

  /**
   * Strict pure-Kotlin RFC 4648 base64 decoder (works on Android API 24+ and plain JVM tests),
   * rejecting non-zero trailing pad bits and overflowing lengths.
   */
  private fun decodeBase64Bounded(uri: String, startIndex: Int, maxBytes: Int): ByteArray? {
    val initCap = min(min(maxBytes, 1_048_576), max(16, ((uri.length - startIndex) / 4) * 3))
    val out = ByteArrayOutputStream(initCap)
    var q0 = 0
    var q1 = 0
    var q2 = 0
    var qLen = 0
    var seenPad = false
    for (i in startIndex until uri.length) {
      val ch = uri[i]
      if (ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t') continue
      val code = ch.code
      if (ch == '=') {
        if (qLen < 2) return null
        seenPad = true
        if (qLen == 2) {
          q2 = -2
          qLen = 3
        } else {
          // qLen == 3 -> finish quartet (enforce RFC 4648 §3.5 canonical zero pad bits)
          if (q2 == -2) {
            if ((q1 and 0x0F) != 0 || out.size() > maxBytes - 1) return null
            out.write((q0 shl 2) or (q1 ushr 4))
          } else {
            if ((q2 and 0x03) != 0 || out.size() > maxBytes - 2) return null
            out.write((q0 shl 2) or (q1 ushr 4))
            out.write(((q1 and 0x0F) shl 4) or (q2 ushr 2))
          }
          qLen = 0
        }
        continue
      }
      if (seenPad || code >= 128) return null
      val v = BASE64_LUT[code]
      if (v < 0) return null
      when (qLen) {
        0 -> {
          q0 = v
          qLen = 1
        }
        1 -> {
          q1 = v
          qLen = 2
        }
        2 -> {
          q2 = v
          qLen = 3
        }
        else -> {
          if (out.size() > maxBytes - 3) return null
          out.write((q0 shl 2) or (q1 ushr 4))
          out.write(((q1 and 0x0F) shl 4) or (q2 ushr 2))
          out.write(((q2 and 0x03) shl 6) or v)
          qLen = 0
        }
      }
    }
    if (qLen != 0) return null
    return out.toByteArray()
  }

  private fun hasBuffer0Uri(gltf: Map<String, Any?>): Boolean {
    val bufs = MiniJson.asList(gltf["buffers"]) ?: return false
    if (bufs.isEmpty()) return false
    return MiniJson.asMap(bufs[0])?.containsKey("uri") == true
  }

  /**
   * Decodes a self-contained `buffers[0].uri` base64 data URI when [chunks.bin] is empty. Returns
   * `false` if a safe buffer data URI was present but invalid or exceeded [maxBytes].
   */
  private fun decodeBuffer0DataUri(chunks: GlbChunks, maxBytes: Int): Boolean {
    if (chunks.bin.isNotEmpty()) return true
    val bufs = asMutableList(chunks.gltf["buffers"]) ?: return true
    if (bufs.isEmpty()) return true
    val b0 = asMutableMap(bufs[0]) ?: return true
    val uri = b0["uri"] as? String ?: return true
    val payloadStart = safeBufferDataUriPayloadStart(uri)
    if (payloadStart < 0) return true
    val decoded = decodeBase64Bounded(uri, payloadStart, maxBytes) ?: return false
    chunks.bin = decoded
    b0.remove("uri")
    b0["byteLength"] = decoded.size
    return true
  }

  // ---------------------------------------------------------------------------
  // Matrix & AABB bounds math (exact match with TS, Rust & Swift)
  // ---------------------------------------------------------------------------

  private class Aabb(
    var minX: Double,
    var minY: Double,
    var minZ: Double,
    var maxX: Double,
    var maxY: Double,
    var maxZ: Double,
  ) {
    fun expand(x: Double, y: Double, z: Double) {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
  }

  private fun expandAabb(dst: Aabb?, x: Double, y: Double, z: Double): Aabb {
    if (dst == null) return Aabb(x, y, z, x, y, z)
    dst.expand(x, y, z)
    return dst
  }

  private fun expandTransformedAabb(dst: Aabb?, src: Aabb, m: DoubleArray): Aabb? {
    var out = dst
    for (ix in 0..1) {
      val x = if (ix == 0) src.minX else src.maxX
      for (iy in 0..1) {
        val y = if (iy == 0) src.minY else src.maxY
        for (iz in 0..1) {
          val z = if (iz == 0) src.minZ else src.maxZ
          val wx = m[0] * x + m[4] * y + m[8] * z + m[12]
          val wy = m[1] * x + m[5] * y + m[9] * z + m[13]
          val wz = m[2] * x + m[6] * y + m[10] * z + m[14]
          if (wx.isFinite() && wy.isFinite() && wz.isFinite()) {
            out = expandAabb(out, wx, wy, wz)
          }
        }
      }
    }
    return out
  }

  private fun mat4Mul(a: DoubleArray, b: DoubleArray): DoubleArray {
    val out = DoubleArray(16)
    for (c in 0..3) {
      val b0 = b[c * 4]
      val b1 = b[c * 4 + 1]
      val b2 = b[c * 4 + 2]
      val b3 = b[c * 4 + 3]
      for (r in 0..3) {
        out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3
      }
    }
    return out
  }

  private fun elem(list: List<Any?>?, idx: Int, fallback: Double): Double =
    if (list != null && idx < list.size) finiteDouble(list[idx]) ?: fallback else fallback

  private fun mat4FromNode(node: Map<String, Any?>): DoubleArray {
    val mat = MiniJson.asList(node["matrix"])
    if (mat != null && mat.size == 16) {
      val vals = DoubleArray(16)
      var allOk = true
      for (i in 0..15) {
        val d = finiteDouble(mat[i])
        if (d == null) {
          allOk = false
          break
        }
        vals[i] = d
      }
      if (allOk) return vals
    }
    val t = MiniJson.asList(node["translation"])
    val r = MiniJson.asList(node["rotation"])
    val s = MiniJson.asList(node["scale"])
    val tx = elem(t, 0, 0.0)
    val ty = elem(t, 1, 0.0)
    val tz = elem(t, 2, 0.0)
    val sx = elem(s, 0, 1.0)
    val sy = elem(s, 1, 1.0)
    val sz = elem(s, 2, 1.0)
    var qx = elem(r, 0, 0.0)
    var qy = elem(r, 1, 0.0)
    var qz = elem(r, 2, 0.0)
    var qw = elem(r, 3, 1.0)
    val ql = hypot(hypot(qx, qy), hypot(qz, qw))
    if (ql.isFinite() && ql > 1e-8) {
      qx /= ql
      qy /= ql
      qz /= ql
      qw /= ql
    } else {
      qx = 0.0
      qy = 0.0
      qz = 0.0
      qw = 1.0
    }
    val x2 = qx + qx
    val y2 = qy + qy
    val z2 = qz + qz
    val xx = qx * x2
    val xy = qx * y2
    val xz = qx * z2
    val yy = qy * y2
    val yz = qy * z2
    val zz = qz * z2
    val wx = qw * x2
    val wy = qw * y2
    val wz = qw * z2
    return doubleArrayOf(
      (1.0 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0.0,
      (xy - wz) * sy, (1.0 - (xx + zz)) * sy, (yz + wx) * sy, 0.0,
      (xz + wy) * sz, (yz - wx) * sz, (1.0 - (xx + yy)) * sz, 0.0,
      tx, ty, tz, 1.0,
    )
  }

  /** Returns the column-major transform of [nodeIndex] in its glTF scene. */
  internal fun sceneMatrix(
    nodes: List<Any?>,
    parentOf: Map<Int, Int>,
    nodeIndex: Int,
  ): DoubleArray {
    val chain = ArrayList<Int>()
    val seen = HashSet<Int>()
    var cur: Int? = nodeIndex
    while (cur != null && seen.add(cur) && chain.size < MAX_GRAPH_DEPTH) {
      chain.add(cur)
      cur = parentOf[cur]
    }
    var m = IDENTITY_MAT4.copyOf()
    for (i in chain.size - 1 downTo 0) {
      val idx = chain[i]
      if (idx in nodes.indices) {
        val n = MiniJson.asMap(nodes[idx])
        if (n != null) m = mat4Mul(m, mat4FromNode(n))
      }
    }
    return m
  }

  private fun worldScaleMagnitudes(
    nodes: List<Any?>,
    parentOf: Map<Int, Int>,
    nodeIndex: Int,
  ): DoubleArray {
    val m = sceneMatrix(nodes, parentOf, nodeIndex)
    fun safe(x: Double, y: Double, z: Double): Double {
      val l = hypot(hypot(x, y), z)
      return if (l.isFinite() && l > 1e-6) l else 1.0
    }
    return doubleArrayOf(
      safe(m[0], m[1], m[2]),
      safe(m[4], m[5], m[6]),
      safe(m[8], m[9], m[10]),
    )
  }

  private fun computeMeshBounds(gltf: Map<String, Any?>, bin: ByteArray, meshIdx: Int): Aabb? {
    val meshes = MiniJson.asList(gltf["meshes"]) ?: return null
    if (meshIdx !in meshes.indices) return null
    val mesh = MiniJson.asMap(meshes[meshIdx]) ?: return null
    val prims = MiniJson.asList(mesh["primitives"]) ?: return null
    val accessors = MiniJson.asList(gltf["accessors"]) ?: emptyList()
    val bufferViews = MiniJson.asList(gltf["bufferViews"]) ?: emptyList()
    var box: Aabb? = null
    var bb: ByteBuffer? = null

    for (pRaw in prims) {
      val prim = MiniJson.asMap(pRaw) ?: continue
      val posIdx = intVal(MiniJson.asMap(prim["attributes"])?.get("POSITION")) ?: continue
      if (posIdx !in accessors.indices) continue
      val acc = MiniJson.asMap(accessors[posIdx]) ?: continue

      val mn = MiniJson.asList(acc["min"])
      val mx = MiniJson.asList(acc["max"])
      if (mn != null && mn.size >= 3 && mx != null && mx.size >= 3) {
        val mn0 = finiteDouble(mn[0])
        val mn1 = finiteDouble(mn[1])
        val mn2 = finiteDouble(mn[2])
        val mx0 = finiteDouble(mx[0])
        val mx1 = finiteDouble(mx[1])
        val mx2 = finiteDouble(mx[2])
        if (mn0 != null && mn1 != null && mn2 != null && mx0 != null && mx1 != null && mx2 != null) {
          val compType = intVal(acc["componentType"]) ?: 5126
          val isNorm = acc["normalized"] == true
          box =
            expandAabb(
              box,
              GltfSceneIndex.denormalizeAccessorValue(mn0, compType, isNorm),
              GltfSceneIndex.denormalizeAccessorValue(mn1, compType, isNorm),
              GltfSceneIndex.denormalizeAccessorValue(mn2, compType, isNorm),
            )
          box =
            expandAabb(
              box,
              GltfSceneIndex.denormalizeAccessorValue(mx0, compType, isNorm),
              GltfSceneIndex.denormalizeAccessorValue(mx1, compType, isNorm),
              GltfSceneIndex.denormalizeAccessorValue(mx2, compType, isNorm),
            )
          continue
        }
      }

      // Fallback: scan uncompressed FLOAT VEC3 POSITION bytes when min/max omitted.
      if (intVal(acc["componentType"]) != 5126 || acc["type"] != "VEC3") continue
      val bvIdx = intVal(acc["bufferView"]) ?: continue
      val count = intVal(acc["count"]) ?: continue
      if (count <= 0 || bvIdx !in bufferViews.indices) continue
      val bv = MiniJson.asMap(bufferViews[bvIdx]) ?: continue
      if (bv.containsKey("buffer") && intVal(bv["buffer"]) != 0) continue
      val bvExts = MiniJson.asMap(bv["extensions"])
      if (
        bvExts != null &&
          (bvExts["EXT_meshopt_compression"] != null || bvExts["KHR_meshopt_compression"] != null)
      ) {
        continue
      }
      val bvOff = if (bv.containsKey("byteOffset")) longVal(bv["byteOffset"]) ?: continue else 0L
      val bvLen = longVal(bv["byteLength"]) ?: continue
      if (bvLen < 12L) continue
      val accOff = if (acc.containsKey("byteOffset")) longVal(acc["byteOffset"]) ?: continue else 0L
      val stride = if (bv.containsKey("byteStride")) longVal(bv["byteStride"]) ?: continue else 12L
      if (stride < 12L) continue

      val baseOff = satAddLong(bvOff, accOff)
      val maxEnd = min(bin.size.toLong(), satAddLong(bvOff, bvLen))
      if (baseOff > maxEnd - 12L) continue
      val avail = (maxEnd - baseOff - 12L) / stride + 1L
      val n = min(count.toLong(), avail)
      val view = bb ?: ByteBuffer.wrap(bin).order(ByteOrder.LITTLE_ENDIAN).also { bb = it }
      var i = 0L
      while (i < n) {
        val o = (baseOff + i * stride).toInt()
        val x = view.getFloat(o).toDouble()
        val y = view.getFloat(o + 4).toDouble()
        val z = view.getFloat(o + 8).toDouble()
        if (x.isFinite() && y.isFinite() && z.isFinite()) {
          box = expandAabb(box, x, y, z)
        }
        i += 1L
      }
    }
    return box
  }

  private fun computeSubtreeBounds(
    gltf: Map<String, Any?>,
    bin: ByteArray,
    startIndices: List<Int>,
    includeStartTransform: Boolean,
  ): Aabb? {
    val nodes = MiniJson.asList(gltf["nodes"]) ?: return null
    val meshCache = HashMap<Int, Aabb?>()
    var total: Aabb? = null
    var visits = 0
    val ancestors = HashSet<Int>()

    fun walk(idx: Int, parentMat: DoubleArray, applyOwn: Boolean, depth: Int) {
      if (
        idx !in nodes.indices ||
          depth > MAX_GRAPH_DEPTH ||
          visits >= MAX_GRAPH_VISITS ||
          idx in ancestors
      ) {
        return
      }
      visits += 1
      val node = MiniJson.asMap(nodes[idx]) ?: return
      val mat = if (applyOwn) mat4Mul(parentMat, mat4FromNode(node)) else parentMat
      val mi = intVal(node["mesh"])
      if (mi != null) {
        val mb =
          if (meshCache.containsKey(mi)) meshCache[mi]
          else computeMeshBounds(gltf, bin, mi).also { meshCache[mi] = it }
        if (mb != null) total = expandTransformedAabb(total, mb, mat)
      }
      val children = MiniJson.asList(node["children"])
      if (!children.isNullOrEmpty()) {
        ancestors.add(idx)
        for (ch in children) {
          val ci = intVal(ch) ?: continue
          walk(ci, mat, true, depth + 1)
        }
        ancestors.remove(idx)
      }
    }

    for (s in startIndices) {
      walk(s, IDENTITY_MAT4, includeStartTransform, 0)
    }
    return total
  }

  private class FitTransform(val translation: List<Double>?, val scale: List<Double>?)

  private fun computeFitTransform(
    pBounds: Aabb?,
    aBounds: Aabb?,
    pScaleMag: DoubleArray,
    fit: String,
    anchor: String,
  ): FitTransform? {
    if (aBounds == null) return null
    if (fit == "none" && anchor == "origin") return null

    val aSize =
      doubleArrayOf(
        aBounds.maxX - aBounds.minX,
        aBounds.maxY - aBounds.minY,
        aBounds.maxZ - aBounds.minZ,
      )
    var sx = 1.0
    var sy = 1.0
    var sz = 1.0

    if (pBounds != null && fit != "none") {
      val pSize =
        doubleArrayOf(
          pBounds.maxX - pBounds.minX,
          pBounds.maxY - pBounds.minY,
          pBounds.maxZ - pBounds.minZ,
        )
      if (fit == "stretch") {
        sx = if (aSize[0] > 1e-6 && pSize[0] > 1e-6) pSize[0] / aSize[0] else 1.0
        sy = if (aSize[1] > 1e-6 && pSize[1] > 1e-6) pSize[1] / aSize[1] else 1.0
        sz = if (aSize[2] > 1e-6 && pSize[2] > 1e-6) pSize[2] / aSize[2] else 1.0
      } else {
        var hasRatio = false
        var k = 1.0
        for (i in 0..2) {
          val effP = pSize[i] * pScaleMag[i]
          if (aSize[i] > 1e-6 && effP > 1e-6) {
            val r = effP / aSize[i]
            k = if (!hasRatio) r else if (fit == "cover") max(k, r) else min(k, r)
            hasRatio = true
          }
        }
        if (hasRatio) {
          sx = k / pScaleMag[0]
          sy = k / pScaleMag[1]
          sz = k / pScaleMag[2]
        }
      }
      if (!sx.isFinite() || sx <= 0.0) sx = 1.0
      if (!sy.isFinite() || sy <= 0.0) sy = 1.0
      if (!sz.isFinite() || sz <= 0.0) sz = 1.0
    }

    var tx = 0.0
    var ty = 0.0
    var tz = 0.0
    if (anchor != "origin") {
      val aCx = 0.5 * (aBounds.minX + aBounds.maxX)
      val aCy = if (anchor == "bottom") aBounds.minY else 0.5 * (aBounds.minY + aBounds.maxY)
      val aCz = 0.5 * (aBounds.minZ + aBounds.maxZ)
      val pCx = if (pBounds != null) 0.5 * (pBounds.minX + pBounds.maxX) else 0.0
      val pCy =
        if (pBounds != null) {
          if (anchor == "bottom") pBounds.minY else 0.5 * (pBounds.minY + pBounds.maxY)
        } else {
          0.0
        }
      val pCz = if (pBounds != null) 0.5 * (pBounds.minZ + pBounds.maxZ) else 0.0
      tx = pCx - sx * aCx
      ty = pCy - sy * aCy
      tz = pCz - sz * aCz
      if (!tx.isFinite()) tx = 0.0
      if (!ty.isFinite()) ty = 0.0
      if (!tz.isFinite()) tz = 0.0
    }

    val hasScale = abs(sx - 1.0) > 1e-5 || abs(sy - 1.0) > 1e-5 || abs(sz - 1.0) > 1e-5
    val hasTrans = abs(tx) > 1e-5 || abs(ty) > 1e-5 || abs(tz) > 1e-5
    if (!hasScale && !hasTrans) return null
    return FitTransform(
      translation = if (hasTrans) listOf(tx, ty, tz) else null,
      scale = if (hasScale) listOf(sx, sy, sz) else null,
    )
  }

  // ---------------------------------------------------------------------------
  // glTF 2.0 safety validation & triangle counting
  // ---------------------------------------------------------------------------

  private fun checkOptIdx(map: Map<String, Any?>?, key: String, limit: Int): Boolean {
    if (map == null || !map.containsKey(key)) return true
    val idx = intVal(map[key]) ?: return false
    return idx in 0 until limit
  }

  private fun optionalObjectList(map: Map<String, Any?>, key: String): List<Map<String, Any?>>? {
    if (!map.containsKey(key)) return emptyList()
    val raw = MiniJson.asList(map[key]) ?: return null
    val out = ArrayList<Map<String, Any?>>(raw.size)
    for (item in raw) {
      val obj = MiniJson.asMap(item) ?: return null
      out.add(obj)
    }
    return out
  }

  private fun isMeshoptFallbackBuffer(b: Map<String, Any?>?): Boolean {
    if (b == null || b.containsKey("uri")) return false
    val exts = MiniJson.asMap(b["extensions"]) ?: return false
    val extFb = MiniJson.asMap(exts["EXT_meshopt_compression"])?.get("fallback") == true
    val khrFb = MiniJson.asMap(exts["KHR_meshopt_compression"])?.get("fallback") == true
    return extFb || khrFb
  }

  private fun validateExtrasLightmapMoods(extras: Any?, nTex: Int): Boolean {
    val map = MiniJson.asMap(extras) ?: return true
    fun checkMoodMap(raw: Any?): Boolean {
      val moods = MiniJson.asMap(raw) ?: return true
      for ((k, v) in moods) {
        if (k in FORBIDDEN_KEYS) continue
        val entry = MiniJson.asMap(v) ?: continue
        if (entry.containsKey("index")) {
          val idx = intVal(entry["index"]) ?: return false
          if (idx >= nTex) return false
        }
      }
      return true
    }
    fun checkSingle(raw: Any?): Boolean {
      val entry = MiniJson.asMap(raw) ?: return true
      if (entry.containsKey("index")) {
        val idx = intVal(entry["index"]) ?: return false
        if (idx >= nTex) return false
      }
      return true
    }
    if (!checkMoodMap(map["lightMapMoods"])) return false
    if (!checkSingle(map["lightMapElectric"])) return false
    for (ns in listOf("xr", "threeLive")) {
      val sub = MiniJson.asMap(map[ns])
      if (!checkMoodMap(sub?.get("lightMapMoods"))) return false
      if (!checkSingle(sub?.get("lightMapElectric"))) return false
    }
    return true
  }

  private fun validateMaterialTextureIndices(
    value: Any?,
    nTex: Int,
    depth: Int,
    forceTexInfo: Boolean = false,
  ): Boolean {
    if (depth > MAX_GRAPH_DEPTH) return false
    val map = MiniJson.asMap(value)
    if (map != null) {
      if (map.containsKey("index") && (forceTexInfo || map.keys.all { it in TEX_INFO_KEYS })) {
        val idx = intVal(map["index"]) ?: return false
        if (idx >= nTex) return false
      }
      for ((k, v) in map) {
        if (k == "extras") {
          if (!validateExtrasLightmapMoods(v, nTex)) return false
        } else if (!validateMaterialTextureIndices(v, nTex, depth + 1, k in EXPLICIT_TEX_INFO_KEYS)) {
          return false
        }
      }
      return true
    }
    val list = MiniJson.asList(value)
    if (list != null) {
      for (item in list) {
        if (!validateMaterialTextureIndices(item, nTex, depth + 1)) return false
      }
    }
    return true
  }

  private fun validateAssetGltfSafety(gltf: Map<String, Any?>, binLen: Int): String? {
    val nodes = optionalObjectList(gltf, "nodes")
    if (nodes.isNullOrEmpty()) return "Asset GLB contains no valid nodes."
    val nNode = nodes.size
    if (nNode > MAX_GRAPH_VISITS) return "Asset GLB exceeds max node count ($MAX_GRAPH_VISITS)."

    val buffers = optionalObjectList(gltf, "buffers") ?: return "Asset GLB has invalid buffers table."
    val bufferViews =
      optionalObjectList(gltf, "bufferViews") ?: return "Asset GLB has invalid bufferViews table."
    val accessors =
      optionalObjectList(gltf, "accessors") ?: return "Asset GLB has invalid accessors table."
    val samplers =
      optionalObjectList(gltf, "samplers") ?: return "Asset GLB has invalid samplers table."
    val images = optionalObjectList(gltf, "images") ?: return "Asset GLB has invalid images table."
    val textures =
      optionalObjectList(gltf, "textures") ?: return "Asset GLB has invalid textures table."
    val materials =
      optionalObjectList(gltf, "materials") ?: return "Asset GLB has invalid materials table."
    val meshes = optionalObjectList(gltf, "meshes") ?: return "Asset GLB has invalid meshes table."
    val cameras =
      optionalObjectList(gltf, "cameras") ?: return "Asset GLB has invalid cameras table."
    val skins = optionalObjectList(gltf, "skins") ?: return "Asset GLB has invalid skins table."
    val scenes = optionalObjectList(gltf, "scenes") ?: return "Asset GLB has invalid scenes table."

    val nBv = bufferViews.size
    val nAcc = accessors.size
    val nSamp = samplers.size
    val nImg = images.size
    val nTex = textures.size
    val nMat = materials.size
    val nMesh = meshes.size
    val nCam = cameras.size
    val nSkin = skins.size
    if (nMesh > MAX_ASSET_MESHES) return "Asset exceeds max meshes ($MAX_ASSET_MESHES)."
    if (nImg > MAX_ASSET_IMAGES) return "Asset exceeds max images ($MAX_ASSET_IMAGES)."

    val rootExts = MiniJson.asMap(gltf["extensions"])
    val nLight =
      MiniJson.asList(MiniJson.asMap(rootExts?.get("KHR_lights_punctual"))?.get("lights"))?.size
        ?: 0
    val nVar =
      MiniJson.asList(MiniJson.asMap(rootExts?.get("KHR_materials_variants"))?.get("variants"))?.size
        ?: 0

    // Reject required extensions whose root-level tables are not merged by the splicer.
    val reqs = MiniJson.asList(gltf["extensionsRequired"])
    if (reqs != null && rootExts != null) {
      for (req in reqs) {
        if (req is String && rootExts.containsKey(req) && req !in MERGED_ROOT_EXTENSIONS) {
          return "Unsupported required root extension \"$req\" in asset GLB."
        }
      }
    }

    // Buffers (disallow external URIs; buffers[0] is bounded by BIN; buffers[1..] allow meshopt fallback with cumulative cap).
    val fallbackBufs = HashMap<Int, Long>()
    var totalFallbackBytes = 0L
    val binLenLong = binLen.toLong()
    for (i in buffers.indices) {
      val b = buffers[i]
      if (b.containsKey("uri")) {
        return "Rejected external or unsupported buffer[$i].uri in asset GLB."
      }
      if (i > 0) {
        if (isMeshoptFallbackBuffer(b)) {
          val bl = if (!b.containsKey("byteLength")) 0L else longVal(b["byteLength"]) ?: -1L
          totalFallbackBytes = satAddLong(totalFallbackBytes, max(0L, bl))
          if (bl < 0L || totalFallbackBytes > MAX_MESHOPT_FALLBACK_BYTES) {
            return "Invalid meshopt fallback buffer[$i].byteLength."
          }
          fallbackBufs[i] = bl
        } else {
          val bl = if (!b.containsKey("byteLength")) 0L else longVal(b["byteLength"]) ?: 1L
          if (bl > 0L) return "Unsupported multi-buffer GLB (buffer[$i])."
        }
      }
    }

    // Images
    for (i in images.indices) {
      val img = images[i]
      if (img.containsKey("uri")) {
        val uri = img["uri"] as? String
        if (uri == null || !hasSafeImageDataUri(uri)) {
          return "Rejected external or unsupported image[$i].uri in asset GLB."
        }
      }
      if (!checkOptIdx(img, "bufferView", nBv)) return "Out-of-range image[$i].bufferView."
    }

    // BufferViews
    for (i in bufferViews.indices) {
      val bv = bufferViews[i]
      val off =
        if (bv.containsKey("byteOffset")) {
          longVal(bv["byteOffset"]) ?: return "Invalid byteOffset in bufferView[$i]."
        } else {
          0L
        }
      val len = longVal(bv["byteLength"]) ?: return "Invalid byteLength in bufferView[$i]."
      val exts = MiniJson.asMap(bv["extensions"])
      val extM = MiniJson.asMap(exts?.get("EXT_meshopt_compression"))
      val khrM = MiniJson.asMap(exts?.get("KHR_meshopt_compression"))
      if (extM != null || khrM != null) {
        val bufIdx =
          if (bv.containsKey("buffer")) {
            intVal(bv["buffer"]) ?: return "Unsupported buffer index in meshopt bufferView[$i]."
          } else {
            0
          }
        val targetLen =
          fallbackBufs[bufIdx]
            ?: if (bufIdx == 0) binLenLong
            else return "Unsupported buffer index $bufIdx in meshopt bufferView[$i]."
        if (len > MAX_MESHOPT_FALLBACK_BYTES || satAddLong(off, len) > targetLen) {
          return "Meshopt bufferView[$i] exceeds target buffer bounds."
        }
        for (mo in listOfNotNull(extM, khrM)) {
          if (mo.containsKey("buffer") && intVal(mo["buffer"]) != 0) {
            return "Unsupported meshopt buffer index in bufferView[$i]."
          }
          val moOff =
            if (mo.containsKey("byteOffset")) {
              longVal(mo["byteOffset"]) ?: return "Meshopt bufferView[$i] invalid byteOffset."
            } else {
              0L
            }
          val moLen =
            longVal(mo["byteLength"]) ?: return "Meshopt bufferView[$i] invalid byteLength."
          if (satAddLong(moOff, moLen) > binLenLong) {
            return "Meshopt bufferView[$i] out of BIN bounds."
          }
        }
        continue
      }
      if (bv.containsKey("buffer") && intVal(bv["buffer"]) != 0) {
        return "Unsupported buffer index in bufferView[$i]."
      }
      if (satAddLong(off, len) > binLenLong) return "bufferView[$i] exceeds BIN size."
    }

    // Accessors
    for (i in accessors.indices) {
      val acc = accessors[i]
      val sp = MiniJson.asMap(acc["sparse"])
      if (
        !checkOptIdx(acc, "bufferView", nBv) ||
          !checkOptIdx(MiniJson.asMap(sp?.get("indices")), "bufferView", nBv) ||
          !checkOptIdx(MiniJson.asMap(sp?.get("values")), "bufferView", nBv)
      ) {
        return "Out-of-range bufferView in accessor[$i]."
      }
    }

    // Textures
    for (i in textures.indices) {
      val tex = textures[i]
      val exts = MiniJson.asMap(tex["extensions"])
      if (
        !checkOptIdx(tex, "sampler", nSamp) ||
          !checkOptIdx(tex, "source", nImg) ||
          !checkOptIdx(MiniJson.asMap(exts?.get("EXT_texture_webp")), "source", nImg) ||
          !checkOptIdx(MiniJson.asMap(exts?.get("KHR_texture_basisu")), "source", nImg) ||
          !checkOptIdx(MiniJson.asMap(exts?.get("EXT_texture_avif")), "source", nImg)
      ) {
        return "Out-of-range reference in texture[$i]."
      }
    }

    // Materials
    for (i in materials.indices) {
      if (!validateMaterialTextureIndices(materials[i], nTex, 0)) {
        return "Out-of-range texture index in material[$i]."
      }
    }

    // Meshes
    for (i in meshes.indices) {
      val mesh = meshes[i]
      if (!mesh.containsKey("primitives")) return "Invalid mesh[$i]."
      val prims = optionalObjectList(mesh, "primitives") ?: return "Invalid mesh[$i]."
      for (p in prims) {
        if (!checkOptIdx(p, "indices", nAcc) || !checkOptIdx(p, "material", nMat)) {
          return "Out-of-range indices/material in mesh[$i]."
        }
        if (p.containsKey("attributes")) {
          val attrs = MiniJson.asMap(p["attributes"]) ?: return "Invalid attributes in mesh[$i]."
          for (ak in attrs.keys) {
            if (!checkOptIdx(attrs, ak, nAcc)) return "Out-of-range attribute in mesh[$i]."
          }
        }
        if (p.containsKey("targets")) {
          val targets = MiniJson.asList(p["targets"]) ?: return "Invalid targets in mesh[$i]."
          for (tRaw in targets) {
            val tgt = MiniJson.asMap(tRaw) ?: return "Invalid morph target in mesh[$i]."
            for (tk in tgt.keys) {
              if (!checkOptIdx(tgt, tk, nAcc)) return "Out-of-range target in mesh[$i]."
            }
          }
        }
        val pExts = MiniJson.asMap(p["extensions"])
        if (!checkOptIdx(MiniJson.asMap(pExts?.get("KHR_draco_mesh_compression")), "bufferView", nBv)) {
          return "Out-of-range Draco bufferView in mesh[$i]."
        }
        val mv = MiniJson.asMap(pExts?.get("KHR_materials_variants"))
        val mappings = MiniJson.asList(mv?.get("mappings"))
        if (mappings != null) {
          for (mpRaw in mappings) {
            val mp = MiniJson.asMap(mpRaw) ?: continue
            if (!checkOptIdx(mp, "material", nMat)) {
              return "Out-of-range variant material in mesh[$i]."
            }
            val vars = MiniJson.asList(mp["variants"])
            if (vars != null) {
              for (v in vars) {
                val vi = intVal(v)
                if (vi == null || vi >= nVar) return "Out-of-range variant index in mesh[$i]."
              }
            }
          }
        }
      }
    }

    // Skins
    for (i in skins.indices) {
      val sk = skins[i]
      if (!checkOptIdx(sk, "inverseBindMatrices", nAcc) || !checkOptIdx(sk, "skeleton", nNode)) {
        return "Out-of-range reference in skin[$i]."
      }
      val joints = MiniJson.asList(sk["joints"])
      if (joints != null) {
        for (j in joints) {
          val ji = intVal(j)
          if (ji == null || ji >= nNode) return "Out-of-range joint in skin[$i]."
        }
      }
    }

    // Nodes + single-parent check
    val parentCount = ByteArray(nNode)
    val childrenByNode = Array<IntArray?>(nNode) { null }
    for (i in nodes.indices) {
      val n = nodes[i]
      val nExts = MiniJson.asMap(n["extensions"])
      if (
        !checkOptIdx(n, "mesh", nMesh) ||
          !checkOptIdx(n, "camera", nCam) ||
          !checkOptIdx(n, "skin", nSkin) ||
          !checkOptIdx(MiniJson.asMap(nExts?.get("KHR_lights_punctual")), "light", nLight)
      ) {
        return "Out-of-range reference in node[$i]."
      }
      val instAttrs = MiniJson.asMap(MiniJson.asMap(nExts?.get("EXT_mesh_gpu_instancing"))?.get("attributes"))
      if (instAttrs != null) {
        for (ak in instAttrs.keys) {
          if (!checkOptIdx(instAttrs, ak, nAcc)) return "Out-of-range instancing accessor in node[$i]."
        }
      }
      val lodIds = MiniJson.asList(MiniJson.asMap(nExts?.get("MSFT_lod"))?.get("ids"))
      if (lodIds != null) {
        for (li in lodIds) {
          val idx = intVal(li)
          if (idx == null || idx >= nNode) return "Out-of-range MSFT_lod id in node[$i]."
        }
      }
      if (n.containsKey("children")) {
        val ch = MiniJson.asList(n["children"]) ?: return "Invalid children in node[$i]."
        val parsed = IntArray(ch.size)
        for (ciIdx in ch.indices) {
          val ci = intVal(ch[ciIdx])
          if (ci == null || ci >= nNode) return "Out-of-range child in node[$i]."
          if (parentCount[ci].toInt() > 0) {
            return "Node[$ci] has multiple parents (invalid glTF hierarchy)."
          }
          parentCount[ci] = 1
          parsed[ciIdx] = ci
        }
        childrenByNode[i] = parsed
      }
    }

    // Iterative 3-color DFS: traverse roots (parentCount == 0) first so reverse-indexed chains
    // cannot mask depth, then traverse remaining unvisited nodes to catch disconnected cycles.
    val color = ByteArray(nNode) // 0=unvisited, 1=visiting, 2=done
    val stackNode = IntArray(MAX_GRAPH_DEPTH)
    val stackChild = IntArray(MAX_GRAPH_DEPTH)
    for (pass in 0..1) {
      for (start in 0 until nNode) {
        if (color[start].toInt() != 0) continue
        if (pass == 0 && parentCount[start].toInt() != 0) continue
        var sp = 0
        stackNode[0] = start
        stackChild[0] = 0
        color[start] = 1
        while (sp >= 0) {
          val cur = stackNode[sp]
          val ci = stackChild[sp]
          val ch = childrenByNode[cur]
          if (ch == null || ci >= ch.size) {
            color[cur] = 2
            sp -= 1
            continue
          }
          stackChild[sp] = ci + 1
          val next = ch[ci]
          when (color[next].toInt()) {
            1 -> return "Cyclic node hierarchy detected at node[$next]."
            0 -> {
              if (sp + 1 >= MAX_GRAPH_DEPTH) return "Asset node hierarchy exceeds max depth."
              color[next] = 1
              sp += 1
              stackNode[sp] = next
              stackChild[sp] = 0
            }
          }
        }
      }
    }

    // Scenes
    for (i in scenes.indices) {
      val sn = MiniJson.asList(scenes[i]["nodes"]) ?: continue
      for (r in sn) {
        val ri = intVal(r)
        if (ri == null || ri >= nNode) return "Out-of-range root node in scene[$i]."
      }
    }

    return null
  }

  private fun countTriangles(json: Map<String, Any?>): Int {
    val meshes = MiniJson.asList(json["meshes"]) ?: emptyList()
    val accessors = MiniJson.asList(json["accessors"]) ?: emptyList()
    val meshTris = LongArray(meshes.size)
    var defSum = 0L

    for (mi in meshes.indices) {
      val mesh = MiniJson.asMap(meshes[mi]) ?: continue
      val prims = MiniJson.asList(mesh["primitives"]) ?: continue
      var mt = 0L
      for (pRaw in prims) {
        val prim = MiniJson.asMap(pRaw) ?: continue
        val mode = intVal(prim["mode"]) ?: 4
        val idx = intVal(prim["indices"])
        val idxCount =
          if (idx != null && idx in accessors.indices) {
            saturatingCountLong(MiniJson.asMap(accessors[idx])?.get("count"))
          } else {
            null
          }
        val pos = intVal(MiniJson.asMap(prim["attributes"])?.get("POSITION"))
        val posCount =
          if (pos != null && pos in accessors.indices) {
            saturatingCountLong(MiniJson.asMap(accessors[pos])?.get("count"))
          } else {
            null
          }
        val count = idxCount ?: posCount ?: 0L
        if (count <= 0L) continue
        val add =
          when (mode) {
            4 -> count / 3L
            5, 6 -> max(0L, count - 2L)
            in 0..3 -> satAddLong(count, 2L) / 3L
            else -> 0L
          }
        mt = satAddLong(mt, add)
      }
      meshTris[mi] = mt
      defSum = satAddLong(defSum, mt)
    }

    var nodeSum = 0L
    for (nRaw in MiniJson.asList(json["nodes"]) ?: emptyList()) {
      val n = MiniJson.asMap(nRaw) ?: continue
      val mi = intVal(n["mesh"]) ?: continue
      if (mi !in meshTris.indices) continue
      var instances = 1L
      val instAttrs =
        MiniJson.asMap(
          MiniJson.asMap(MiniJson.asMap(n["extensions"])?.get("EXT_mesh_gpu_instancing"))
            ?.get("attributes")
        )
      if (instAttrs != null) {
        // Inspect ALL attributes to take the maximum instance count (saturating on > 2^53).
        for (v in instAttrs.values) {
          val ai = intVal(v) ?: continue
          if (ai in accessors.indices) {
            val c = saturatingCountLong(MiniJson.asMap(accessors[ai])?.get("count")) ?: 1L
            instances = max(instances, c)
          }
        }
      }
      nodeSum = satAddLong(nodeSum, satMulLong(meshTris[mi], instances))
    }
    return min(Int.MAX_VALUE.toLong(), max(defSum, nodeSum)).toInt()
  }

  // ---------------------------------------------------------------------------
  // Shifting, merging, KHR_materials_variants baking & PBR overrides
  // ---------------------------------------------------------------------------

  private fun shiftIntField(map: MutableMap<String, Any?>, key: String, offset: Int) {
    if (offset == 0) return
    val v = intVal(map[key]) ?: return
    map[key] = v + offset
  }

  private fun shiftExtrasLightmapMoods(extras: Any?, texBase: Int) {
    val map = asMutableMap(extras) ?: return
    fun shiftMoodMap(raw: Any?) {
      val moods = asMutableMap(raw) ?: return
      for ((k, v) in moods) {
        if (k in FORBIDDEN_KEYS) continue
        val entry = asMutableMap(v) ?: continue
        shiftIntField(entry, "index", texBase)
      }
    }
    shiftMoodMap(map["lightMapMoods"])
    asMutableMap(map["lightMapElectric"])?.let { shiftIntField(it, "index", texBase) }
    for (ns in listOf("xr", "threeLive")) {
      val sub = asMutableMap(map[ns])
      shiftMoodMap(sub?.get("lightMapMoods"))
      asMutableMap(sub?.get("lightMapElectric"))?.let { shiftIntField(it, "index", texBase) }
    }
  }

  private fun shiftMaterialTextures(
    value: Any?,
    texBase: Int,
    depth: Int = 0,
    forceTexInfo: Boolean = false,
  ) {
    if (texBase == 0 || depth > MAX_GRAPH_DEPTH) return
    val map = asMutableMap(value)
    if (map != null) {
      val isTexInfo =
        intVal(map["index"]) != null && (forceTexInfo || map.keys.all { it in TEX_INFO_KEYS })
      if (isTexInfo) shiftIntField(map, "index", texBase)
      for ((k, v) in map) {
        if (k == "extras") {
          shiftExtrasLightmapMoods(v, texBase)
        } else {
          shiftMaterialTextures(v, texBase, depth + 1, k in EXPLICIT_TEX_INFO_KEYS)
        }
      }
      return
    }
    val list = asMutableList(value)
    if (list != null) {
      for (item in list) shiftMaterialTextures(item, texBase, depth + 1)
    }
  }

  private class PrimVariantMapping(val variants: List<Int>, val material: Int)

  private class CachedSubtree(
    val templateNodes: List<Map<String, Any?>>,
    val templateSkins: List<Map<String, Any?>>,
    val rootLocalIndices: List<Int>,
    val bounds: Aabb?,
    val bytes: Int,
    val triangles: Int,
    val variantIndexByName: Map<String, Int>,
    val primVariantMaps: Map<Int, List<List<PrimVariantMapping>?>>,
    val instanceMeshCache: HashMap<String, Map<Int, Int>> = HashMap(),
  )

  private sealed class CacheEntry {
    class Ok(val subtree: CachedSubtree) : CacheEntry()
    class Fail(val code: String, val message: String) : CacheEntry()
  }

  private fun validateBaseTableShapes(baseGltf: Map<String, Any?>): Boolean {
    val arrayKeys =
      listOf(
        "buffers", "bufferViews", "accessors", "samplers", "images", "textures",
        "materials", "meshes", "cameras", "skins", "nodes", "extensionsUsed", "extensionsRequired",
      )
    for (k in arrayKeys) {
      if (baseGltf.containsKey(k) && asMutableList(baseGltf[k]) == null) return false
    }
    if (baseGltf.containsKey("extensions")) {
      val exts = asMutableMap(baseGltf["extensions"]) ?: return false
      if (exts.containsKey("KHR_materials_variants")) {
        val mv = asMutableMap(exts["KHR_materials_variants"]) ?: return false
        if (mv.containsKey("variants") && asMutableList(mv["variants"]) == null) return false
      }
      if (exts.containsKey("KHR_lights_punctual")) {
        val lp = asMutableMap(exts["KHR_lights_punctual"]) ?: return false
        if (lp.containsKey("lights") && asMutableList(lp["lights"]) == null) return false
      }
    }
    if (baseGltf.containsKey("asset")) {
      val asset = asMutableMap(baseGltf["asset"]) ?: return false
      if (asset.containsKey("extras") && asMutableMap(asset["extras"]) == null) return false
    }
    return true
  }

  private fun mergeAssetResources(
    baseGltf: MutableMap<String, Any?>,
    baseBinStream: ByteArrayOutputStream,
    assetGltf: MutableMap<String, Any?>,
    assetBin: ByteArray,
    bytes: Int,
    triangles: Int,
  ): CachedSubtree? {
    if (!validateBaseTableShapes(baseGltf)) return null

    val rawNodes = asMutableList(assetGltf["nodes"]) ?: return null
    val sceneIdx = intVal(assetGltf["scene"]) ?: 0
    val scenes = asMutableList(assetGltf["scenes"])
    val rootLocals = ArrayList<Int>()
    val seenRoots = HashSet<Int>()
    if (scenes != null && sceneIdx in scenes.indices) {
      val rNodes = asMutableList(asMutableMap(scenes[sceneIdx])?.get("nodes"))
      if (rNodes != null) {
        for (r in rNodes) {
          val ri = intVal(r)
          if (ri != null && ri in rawNodes.indices && seenRoots.add(ri)) {
            rootLocals.add(ri)
          }
        }
      }
    }
    if (rootLocals.isEmpty() && rawNodes.isNotEmpty()) rootLocals.add(0)

    // Compute asset bounds in asset-root space BEFORE shifting bufferViews/accessors/meshes.
    val bounds = computeSubtreeBounds(assetGltf, assetBin, rootLocals, includeStartTransform = true)

    val assetBufs = asMutableList(assetGltf["buffers"])

    // Append meshopt fallback buffers (buffers[1..]) preserving indices.
    val bufRemap = HashMap<Int, Int>()
    if (assetBufs != null && assetBufs.size > 1) {
      for (bi in 1 until assetBufs.size) {
        val b = MiniJson.asMap(assetBufs[bi]) ?: continue
        if (isMeshoptFallbackBuffer(b)) {
          val baseBufs = ensureMutableList(baseGltf, "buffers")
          if (baseBufs.isEmpty()) baseBufs.add(linkedMapOf<String, Any?>("byteLength" to 0))
          bufRemap[bi] = baseBufs.size
          baseBufs.add(b)
        }
      }
    }

    // Append BIN aligned to 4 bytes.
    while (baseBinStream.size() % 4 != 0) baseBinStream.write(0)
    val binOffset = baseBinStream.size()
    if (assetBin.isNotEmpty()) baseBinStream.write(assetBin)

    // bufferViews
    val bvBase = asMutableList(baseGltf["bufferViews"])?.size ?: 0
    val assetBvs = asMutableList(assetGltf["bufferViews"])
    if (!assetBvs.isNullOrEmpty()) {
      val dstBvs = ensureMutableList(baseGltf, "bufferViews")
      for (bv in assetBvs) {
        val m = asMutableMap(bv) ?: continue
        val exts = asMutableMap(m["extensions"])
        val extM = asMutableMap(exts?.get("EXT_meshopt_compression"))
        val khrM = asMutableMap(exts?.get("KHR_meshopt_compression"))
        if (extM != null || khrM != null) {
          val origBuf = intVal(m["buffer"])
          val remapped = if (origBuf != null) bufRemap[origBuf] else null
          if (remapped != null) {
            m["buffer"] = remapped
          } else {
            m["buffer"] = 0
            m["byteOffset"] = (intVal(m["byteOffset"]) ?: 0) + binOffset
          }
          for (mo in listOfNotNull(extM, khrM)) {
            mo["buffer"] = 0
            mo["byteOffset"] = (intVal(mo["byteOffset"]) ?: 0) + binOffset
          }
        } else {
          m["buffer"] = 0
          m["byteOffset"] = (intVal(m["byteOffset"]) ?: 0) + binOffset
        }
        dstBvs.add(m)
      }
    }

    // accessors
    val accBase = asMutableList(baseGltf["accessors"])?.size ?: 0
    val assetAccs = asMutableList(assetGltf["accessors"])
    if (!assetAccs.isNullOrEmpty()) {
      val dstAccs = ensureMutableList(baseGltf, "accessors")
      for (acc in assetAccs) {
        val m = asMutableMap(acc) ?: continue
        shiftIntField(m, "bufferView", bvBase)
        val sp = asMutableMap(m["sparse"])
        if (sp != null) {
          asMutableMap(sp["indices"])?.let { shiftIntField(it, "bufferView", bvBase) }
          asMutableMap(sp["values"])?.let { shiftIntField(it, "bufferView", bvBase) }
        }
        dstAccs.add(m)
      }
    }

    // samplers
    val sampBase = asMutableList(baseGltf["samplers"])?.size ?: 0
    val assetSamps = asMutableList(assetGltf["samplers"])
    if (!assetSamps.isNullOrEmpty()) {
      ensureMutableList(baseGltf, "samplers").addAll(assetSamps)
    }

    // images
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

    // textures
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
          for (extName in listOf("EXT_texture_webp", "KHR_texture_basisu", "EXT_texture_avif")) {
            asMutableMap(exts[extName])?.let { shiftIntField(it, "source", imgBase) }
          }
        }
        dstTexs.add(m)
      }
    }

    // materials
    val matBase = asMutableList(baseGltf["materials"])?.size ?: 0
    val assetMats = asMutableList(assetGltf["materials"])
    if (!assetMats.isNullOrEmpty()) {
      val dstMats = ensureMutableList(baseGltf, "materials")
      for (mat in assetMats) {
        shiftMaterialTextures(mat, texBase)
        dstMats.add(mat)
      }
    }

    // KHR_materials_variants root table merged lazily by trimmed (<= 128-char) name
    val variantIndexByName = HashMap<String, Int>()
    val variantLocalToBase = HashMap<Int, Int>()
    val assetRootExts = asMutableMap(assetGltf["extensions"])
    val srcVariants =
      asMutableList(asMutableMap(assetRootExts?.get("KHR_materials_variants"))?.get("variants"))
    if (!srcVariants.isNullOrEmpty()) {
      val parsedSrc = ArrayList<Pair<Int, String>>()
      for (i in srcVariants.indices) {
        val nm = trimmedShortString(MiniJson.asMap(srcVariants[i])?.get("name"), 128) ?: continue
        parsedSrc.add(i to nm)
      }
      if (parsedSrc.isNotEmpty()) {
        val baseExts =
          asMutableMap(baseGltf["extensions"])
            ?: LinkedHashMap<String, Any?>().also { baseGltf["extensions"] = it }
        val baseMv =
          asMutableMap(baseExts["KHR_materials_variants"])
            ?: LinkedHashMap<String, Any?>().also { baseExts["KHR_materials_variants"] = it }
        val baseVariants = ensureMutableList(baseMv, "variants")
        val baseNameToIdx = HashMap<String, Int>()
        for (i in baseVariants.indices) {
          val nm = trimmedShortString(MiniJson.asMap(baseVariants[i])?.get("name"), 128)
          if (nm != null && !baseNameToIdx.containsKey(nm)) baseNameToIdx[nm] = i
        }
        for ((i, nm) in parsedSrc) {
          if (!variantIndexByName.containsKey(nm)) variantIndexByName[nm] = i
          val bi =
            baseNameToIdx.getOrPut(nm) {
              val idx = baseVariants.size
              baseVariants.add(linkedMapOf<String, Any?>("name" to nm))
              idx
            }
          variantLocalToBase[i] = bi
        }
      }
    }

    // meshes
    val meshBase = asMutableList(baseGltf["meshes"])?.size ?: 0
    val primVariantMaps = HashMap<Int, List<List<PrimVariantMapping>?>>()
    val assetMeshes = asMutableList(assetGltf["meshes"])
    if (!assetMeshes.isNullOrEmpty()) {
      val dstMeshes = ensureMutableList(baseGltf, "meshes")
      for (mi in assetMeshes.indices) {
        val m = asMutableMap(assetMeshes[mi]) ?: continue
        val baseMeshIdx = meshBase + mi
        val pMaps = ArrayList<List<PrimVariantMapping>?>()
        var anyVariantMap = false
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
          var primLocal: List<PrimVariantMapping>? = null
          val pExts = asMutableMap(pm["extensions"])
          if (pExts != null) {
            asMutableMap(pExts["KHR_draco_mesh_compression"])?.let {
              shiftIntField(it, "bufferView", bvBase)
            }
            val mv = asMutableMap(pExts["KHR_materials_variants"])
            val mappings = asMutableList(mv?.get("mappings"))
            if (mv != null && mappings != null) {
              val localMappings = ArrayList<PrimVariantMapping>()
              val remappedMappings = ArrayList<Any?>()
              for (mpRaw in mappings) {
                val mp = asMutableMap(mpRaw) ?: continue
                shiftIntField(mp, "material", matBase)
                val shiftedMat = intVal(mp["material"]) ?: continue
                val rawVars = asMutableList(mp["variants"]) ?: continue
                val origVars = ArrayList<Int>()
                val remappedVars = ArrayList<Int>()
                val seenBaseVar = HashSet<Int>()
                for (v in rawVars) {
                  val vi = intVal(v) ?: continue
                  val bi = variantLocalToBase[vi] ?: continue
                  origVars.add(vi)
                  if (seenBaseVar.add(bi)) remappedVars.add(bi)
                }
                if (origVars.isNotEmpty()) {
                  localMappings.add(PrimVariantMapping(origVars, shiftedMat))
                  mp["variants"] = remappedVars
                  remappedMappings.add(mp)
                }
              }
              if (remappedMappings.isNotEmpty()) {
                mv["mappings"] = remappedMappings
              } else {
                pExts.remove("KHR_materials_variants")
              }
              if (localMappings.isNotEmpty()) {
                anyVariantMap = true
                primLocal = localMappings
              }
            }
            if (pExts.isEmpty()) pm.remove("extensions")
          }
          pMaps.add(primLocal)
        }
        if (anyVariantMap) primVariantMaps[baseMeshIdx] = pMaps
        dstMeshes.add(m)
      }
    }

    // cameras
    val camBase = asMutableList(baseGltf["cameras"])?.size ?: 0
    val assetCams = asMutableList(assetGltf["cameras"])
    if (!assetCams.isNullOrEmpty()) {
      ensureMutableList(baseGltf, "cameras").addAll(assetCams)
    }

    // KHR_lights_punctual
    var lightBase = 0
    val assetLights =
      asMutableList(asMutableMap(assetRootExts?.get("KHR_lights_punctual"))?.get("lights"))
    if (!assetLights.isNullOrEmpty()) {
      val baseExts =
        asMutableMap(baseGltf["extensions"])
          ?: LinkedHashMap<String, Any?>().also { baseGltf["extensions"] = it }
      val baseLp =
        asMutableMap(baseExts["KHR_lights_punctual"])
          ?: LinkedHashMap<String, Any?>().also { baseExts["KHR_lights_punctual"] = it }
      val dstLights = ensureMutableList(baseLp, "lights")
      lightBase = dstLights.size
      dstLights.addAll(assetLights)
    }

    // extensionsUsed / extensionsRequired (strings only, deduplicated)
    for (extKey in listOf("extensionsUsed", "extensionsRequired")) {
      val assetExts = asMutableList(assetGltf[extKey])
      if (!assetExts.isNullOrEmpty()) {
        val dst = ensureMutableList(baseGltf, extKey)
        val existing = HashSet<String>()
        for (item in dst) if (item is String) existing.add(item)
        for (item in assetExts) {
          if (item is String && existing.add(item)) dst.add(item)
        }
      }
    }
    for (lmExt in listOf("MOZ_lightmap", "EXT_lightmap")) {
      val hasLmExt =
        assetMats?.any {
          asMutableMap(asMutableMap(asMutableMap(it)?.get("extensions"))?.get(lmExt)) != null
        } == true
      if (hasLmExt) {
        val dst = ensureMutableList(baseGltf, "extensionsUsed")
        if (!dst.contains(lmExt)) dst.add(lmExt)
      }
    }

    // asset.extras (shallow, non-clobbering, skip forbidden keys)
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
      for ((k, v) in srcExtras) {
        if (k !in FORBIDDEN_KEYS && !dstExtras.containsKey(k)) {
          dstExtras[k] = v
        }
      }
    }

    // templateSkins (inverseBindMatrices shifted; skeleton/joints remain local)
    val templateSkins = ArrayList<Map<String, Any?>>()
    for (sk in asMutableList(assetGltf["skins"]) ?: emptyList()) {
      val sm = asMutableMap(sk) ?: continue
      shiftIntField(sm, "inverseBindMatrices", accBase)
      templateSkins.add(sm)
    }

    // templateNodes (mesh/camera/light/instancing shifted; children/skin/MSFT_lod remain local)
    val templateNodes = ArrayList<Map<String, Any?>>(rawNodes.size)
    for (node in rawNodes) {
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
        asMutableMap(exts["KHR_lights_punctual"])?.let { shiftIntField(it, "light", lightBase) }
      }
      templateNodes.add(nm)
    }

    return CachedSubtree(
      templateNodes = templateNodes,
      templateSkins = templateSkins,
      rootLocalIndices = rootLocals,
      bounds = bounds,
      bytes = bytes,
      triangles = triangles,
      variantIndexByName = variantIndexByName,
      primVariantMaps = primVariantMaps,
    )
  }

  private fun doubleKey(v: Double?): String {
    if (v == null || !v.isFinite()) return "-"
    val norm = if (v == 0.0) 0.0 else v
    return java.lang.Double.doubleToLongBits(norm).toString(16)
  }

  private fun overrideKey(ov: AssetMaterialOverride): String {
    val bc = ov.baseColor?.take(3)?.joinToString(",") { doubleKey(it) } ?: "-"
    val em = ov.emissive?.take(3)?.joinToString(",") { doubleKey(it) } ?: "-"
    return "$bc|${doubleKey(ov.alpha)}|${if (ov.explicitOpacity) 1 else 0}|${doubleKey(ov.roughness)}|${doubleKey(ov.metalness)}|$em"
  }

  private fun canonicalOverridesKey(
    variantIdx: Int?,
    overrides: Map<String, AssetMaterialOverride>,
  ): String {
    val sb = StringBuilder("v:").append(variantIdx?.toString() ?: "none")
    for (k in overrides.keys.sorted()) {
      val ov = overrides[k] ?: continue
      sb.append(';').append(k.length).append(':').append(k).append('=').append(overrideKey(ov))
    }
    return sb.toString()
  }

  private fun applyOverrideToMaterial(
    mat: MutableMap<String, Any?>,
    ov: AssetMaterialOverride,
  ): Boolean {
    var needsEmissiveStrengthExt = false
    val pbr =
      asMutableMap(mat["pbrMetallicRoughness"])
        ?: LinkedHashMap<String, Any?>().also { mat["pbrMetallicRoughness"] = it }
    if (ov.baseColor != null || ov.alpha != null) {
      val existing = MiniJson.asList(pbr["baseColorFactor"])
      val cur =
        if (existing != null && existing.size == 4) {
          val c0 = finiteDouble(existing[0])
          val c1 = finiteDouble(existing[1])
          val c2 = finiteDouble(existing[2])
          val c3 = finiteDouble(existing[3])
          if (c0 != null && c1 != null && c2 != null && c3 != null) {
            doubleArrayOf(c0, c1, c2, c3)
          } else {
            doubleArrayOf(1.0, 1.0, 1.0, 1.0)
          }
        } else {
          doubleArrayOf(1.0, 1.0, 1.0, 1.0)
        }
      val bc = ov.baseColor
      if (bc != null && bc.size >= 3) {
        cur[0] = bc[0].coerceIn(0.0, 1.0)
        cur[1] = bc[1].coerceIn(0.0, 1.0)
        cur[2] = bc[2].coerceIn(0.0, 1.0)
      }
      val a = ov.alpha
      if (a != null) {
        val clampedA = a.coerceIn(0.0, 1.0)
        cur[3] = clampedA
        val curMode = mat["alphaMode"] as? String
        if (clampedA < 1.0) {
          if (curMode == "MASK") mat.remove("alphaCutoff")
          mat["alphaMode"] = "BLEND"
        } else if (
          clampedA >= 1.0 &&
            curMode == "BLEND" &&
            (ov.explicitOpacity || MiniJson.asMap(pbr["baseColorTexture"]) == null)
        ) {
          mat["alphaMode"] = "OPAQUE"
        }
      }
      pbr["baseColorFactor"] = arrayListOf(cur[0], cur[1], cur[2], cur[3])
    }
    ov.roughness?.let { pbr["roughnessFactor"] = it.coerceIn(0.0, 1.0) }
    ov.metalness?.let { pbr["metallicFactor"] = it.coerceIn(0.0, 1.0) }

    val em = ov.emissive
    if (em != null && em.size >= 3) {
      val e0 = em[0].coerceIn(0.0, 100.0)
      val e1 = em[1].coerceIn(0.0, 100.0)
      val e2 = em[2].coerceIn(0.0, 100.0)
      val peak = max(e0, max(e1, e2))
      if (peak > 1.0) {
        mat["emissiveFactor"] = arrayListOf(e0 / peak, e1 / peak, e2 / peak)
        val exts =
          asMutableMap(mat["extensions"])
            ?: LinkedHashMap<String, Any?>().also { mat["extensions"] = it }
        exts["KHR_materials_emissive_strength"] =
          linkedMapOf<String, Any?>("emissiveStrength" to peak)
        needsEmissiveStrengthExt = true
      } else {
        mat["emissiveFactor"] = arrayListOf(e0, e1, e2)
        val exts = asMutableMap(mat["extensions"])
        if (exts != null && exts.containsKey("KHR_materials_emissive_strength")) {
          exts.remove("KHR_materials_emissive_strength")
          if (exts.isEmpty()) mat.remove("extensions")
        }
      }
    }
    return needsEmissiveStrengthExt
  }

  /**
   * Atomically clones only the mesh/material headers affected by `(variantIdx, rawOverrides)`.
   * Returns `null` if [cloneBudget] would be exceeded (leaving [baseGltf] untouched).
   */
  @Suppress("UNCHECKED_CAST")
  private fun getOrCloneInstanceMeshes(
    baseGltf: MutableMap<String, Any?>,
    subtree: CachedSubtree,
    variantIdx: Int?,
    rawOverrides: Map<String, AssetMaterialOverride>?,
    cloneBudget: IntArray,
  ): Map<Int, Int>? {
    val overrides = LinkedHashMap<String, AssetMaterialOverride>()
    if (rawOverrides != null) {
      for (k in rawOverrides.keys.sorted()) {
        if (overrides.size >= MAX_MATERIAL_OVERRIDES) break
        if (k.isEmpty() || k.length > 128 || k in FORBIDDEN_KEYS) continue
        val rawOv = rawOverrides[k] ?: continue
        sanitizeOverride(rawOv)?.let { overrides[k] = it }
      }
    }
    if (variantIdx == null && overrides.isEmpty()) return emptyMap()

    val cacheKey = canonicalOverridesKey(variantIdx, overrides)
    subtree.instanceMeshCache[cacheKey]?.let { return it }

    val origMats = asMutableList(baseGltf["materials"]) ?: emptyList<Any?>()
    val origMeshes = asMutableList(baseGltf["meshes"]) ?: emptyList<Any?>()
    val stagedMats = ArrayList<MutableMap<String, Any?>>()
    val matCloneCache = HashMap<String, Int>()
    var needsEmissiveExt = false
    val wildOv = overrides["*"]

    fun overrideMatIndex(matIdx: Int?): Int? {
      if (overrides.isEmpty()) return matIdx
      val origMat = if (matIdx != null && matIdx in origMats.indices) MiniJson.asMap(origMats[matIdx]) else null
      val matName = (origMat?.get("name") as? String) ?: ""
      val merged = mergeOverrides(wildOv, if (matName.isNotEmpty()) overrides[matName] else null) ?: return matIdx
      val mk = "${matIdx?.toString() ?: "default"}:${overrideKey(merged)}"
      matCloneCache[mk]?.let { return it }
      val clonedMat =
        if (origMat != null) {
          deepCopy(origMat) as MutableMap<String, Any?>
        } else {
          linkedMapOf<String, Any?>(
            "pbrMetallicRoughness" to
              linkedMapOf<String, Any?>(
                "baseColorFactor" to arrayListOf(1.0, 1.0, 1.0, 1.0),
                "metallicFactor" to 1.0,
                "roughnessFactor" to 1.0,
              )
          )
        }
      if (applyOverrideToMaterial(clonedMat, merged)) needsEmissiveExt = true
      val newIdx = origMats.size + stagedMats.size
      stagedMats.add(clonedMat)
      matCloneCache[mk] = newIdx
      return newIdx
    }

    val seenMeshes = LinkedHashSet<Int>()
    for (n in subtree.templateNodes) {
      intVal(n["mesh"])?.let { seenMeshes.add(it) }
    }

    val prepared = ArrayList<Pair<Int, MutableMap<String, Any?>>>()
    for (baseMeshIdx in seenMeshes) {
      if (baseMeshIdx !in origMeshes.indices) continue
      val srcMesh = MiniJson.asMap(origMeshes[baseMeshIdx]) ?: continue
      val srcPrims = MiniJson.asList(srcMesh["primitives"]) ?: continue
      val pMaps = subtree.primVariantMaps[baseMeshIdx]
      var meshChanged = false
      val clonedPrims = Array<MutableMap<String, Any?>?>(srcPrims.size) { null }

      for (pi in srcPrims.indices) {
        val srcPrim = MiniJson.asMap(srcPrims[pi]) ?: continue
        var matIdx = intVal(srcPrim["material"])
        var primChanged = false
        var stripVariants = false
        val srcExts = MiniJson.asMap(srcPrim["extensions"])

        if (variantIdx != null) {
          if (srcExts != null && srcExts.containsKey("KHR_materials_variants")) {
            stripVariants = true
            primChanged = true
          }
          val mappings = if (pMaps != null && pi < pMaps.size) pMaps[pi] else null
          val match = mappings?.firstOrNull { variantIdx in it.variants }
          if (match != null) {
            matIdx = match.material
            primChanged = true
          }
        }

        val nextMat = overrideMatIndex(matIdx)
        if (nextMat != matIdx) {
          matIdx = nextMat
          primChanged = true
        }

        // If materialOverrides applies without baking a variant, remap variant mapping materials.
        var remappedVarMats: IntArray? = null
        if (!stripVariants && overrides.isNotEmpty()) {
          val srcMappings =
            MiniJson.asList(MiniJson.asMap(srcExts?.get("KHR_materials_variants"))?.get("mappings"))
          if (srcMappings != null) {
            for (mi in srcMappings.indices) {
              val origVm = intVal(MiniJson.asMap(srcMappings[mi])?.get("material")) ?: continue
              val ovVm = overrideMatIndex(origVm) ?: continue
              if (ovVm != origVm) {
                if (remappedVarMats == null) {
                  remappedVarMats =
                    IntArray(srcMappings.size) { j ->
                      intVal(MiniJson.asMap(srcMappings[j])?.get("material")) ?: -1
                    }
                }
                remappedVarMats[mi] = ovVm
                primChanged = true
              }
            }
          }
        }

        if (primChanged) {
          meshChanged = true
          val cp = deepCopy(srcPrim) as MutableMap<String, Any?>
          if (matIdx != null) cp["material"] = matIdx
          val cpExts = asMutableMap(cp["extensions"])
          if (stripVariants && cpExts != null) {
            cpExts.remove("KHR_materials_variants")
            if (cpExts.isEmpty()) cp.remove("extensions")
          } else if (remappedVarMats != null && cpExts != null) {
            val cpMappings =
              asMutableList(asMutableMap(cpExts["KHR_materials_variants"])?.get("mappings"))
            if (cpMappings != null) {
              val count = min(remappedVarMats.size, cpMappings.size)
              for (mi in 0 until count) {
                if (remappedVarMats[mi] >= 0) {
                  asMutableMap(cpMappings[mi])?.set("material", remappedVarMats[mi])
                }
              }
            }
          }
          clonedPrims[pi] = cp
        }
      }

      if (meshChanged) {
        if (prepared.size + 1 > cloneBudget[0]) return null
        val fullPrims = ArrayList<Any?>(srcPrims.size)
        for (pi in srcPrims.indices) {
          fullPrims.add(clonedPrims[pi] ?: deepCopy(srcPrims[pi]))
        }
        val clonedMesh = LinkedHashMap<String, Any?>(srcMesh.size)
        for ((mk, mv) in srcMesh) {
          clonedMesh[mk] = if (mk == "primitives") fullPrims else deepCopy(mv)
        }
        prepared.add(baseMeshIdx to clonedMesh)
      }
    }

    // Atomic commit.
    if (stagedMats.isNotEmpty()) {
      ensureMutableList(baseGltf, "materials").addAll(stagedMats)
    }
    if (needsEmissiveExt) {
      val used = ensureMutableList(baseGltf, "extensionsUsed")
      if ("KHR_materials_emissive_strength" !in used) used.add("KHR_materials_emissive_strength")
    }
    val meshRemap = HashMap<Int, Int>()
    if (prepared.isNotEmpty()) {
      val dstMeshes = ensureMutableList(baseGltf, "meshes")
      for ((baseMeshIdx, clonedMesh) in prepared) {
        meshRemap[baseMeshIdx] = dstMeshes.size
        dstMeshes.add(clonedMesh)
        cloneBudget[0] -= 1
      }
    }
    subtree.instanceMeshCache[cacheKey] = meshRemap
    return meshRemap
  }

  private fun clearMeshAttachments(node: MutableMap<String, Any?>, isDetachedDescendant: Boolean) {
    node.remove("mesh")
    node.remove("skin")
    node.remove("weights")
    if (isDetachedDescendant) {
      node.remove("camera")
      node.remove("extras")
    }
    val exts = asMutableMap(node["extensions"])
    if (exts != null) {
      exts.remove("EXT_mesh_gpu_instancing")
      if (isDetachedDescendant) exts.remove("KHR_lights_punctual")
      if (exts.isEmpty()) node.remove("extensions")
    }
  }

  // ---------------------------------------------------------------------------
  // Public discovery & resolution API
  // ---------------------------------------------------------------------------

  private fun findPlaceholdersInGltf(gltf: Map<String, Any?>): ArrayList<AssetPlaceholderRef> {
    val nodes = MiniJson.asList(gltf["nodes"]) ?: return ArrayList()
    val out = ArrayList<AssetPlaceholderRef>()
    for (i in nodes.indices) {
      val node = MiniJson.asMap(nodes[i]) ?: continue
      val extras = MiniJson.asMap(node["extras"]) ?: continue
      val spec = parsePlaceholder(extras["asset"]) ?: continue
      val rawName = node["name"] as? String
      val nodeName = if (!rawName.isNullOrBlank()) rawName else "node_$i"
      out.add(AssetPlaceholderRef(i, nodeName, spec))
    }
    return out
  }

  /** Finds all nodes carrying `extras.asset` in a compiled GLB scene. */
  @JvmStatic
  fun findPlaceholders(sceneGlb: ByteArray): List<AssetPlaceholderRef> {
    val chunks = parseGlbChunks(sceneGlb) ?: return emptyList()
    return findPlaceholdersInGltf(chunks.gltf)
  }

  /**
   * Resolves `extras.asset` placeholders in [sceneGlb] via [resolver], deduplicating repeated IDs,
   * honoring per-instance `fit`/`anchor` alignment (compensating for accumulated ancestor world
   * scale), baking `KHR_materials_variants`, applying PBR `materialOverrides`, and losslessly
   * splicing full multi-node GLB subtrees (preserving hierarchy, skins, lights, cameras, textures,
   * `extras`, `urdfJoint`, copper layers, pins, nets, `interactivity`, and `asset.extras`).
   */
  @JvmStatic
  @JvmOverloads
  fun resolve(
    sceneGlb: ByteArray,
    limits: AssetResolverLimits = AssetResolverLimits(),
    resolver: (String, AssetPlaceholderSpec) -> ByteArray?,
  ): AssetResolveResult {
    val baseChunks =
      parseGlbChunks(sceneGlb) ?: return AssetResolveResult(sceneGlb, emptyList(), emptyList())

    val maxGlbBytes = Int.MAX_VALUE.toLong()
    val rawMaxBytes = min(maxGlbBytes, max(1024L, limits.maxAssetBytes.toLong()))
    val defaultTotalBytes =
      min(maxGlbBytes, max(satMulLong(rawMaxBytes, 8L), DEFAULT_MAX_TOTAL_BYTES.toLong()))
    val maxTotalBytes =
      min(maxGlbBytes, limits.maxTotalBytes?.let { max(1024L, it.toLong()) } ?: defaultTotalBytes)
    val maxBytes = min(rawMaxBytes, maxTotalBytes)
    val maxTris = max(1L, limits.maxTriangles.toLong())
    val defaultTotalTris = max(satMulLong(maxTris, 16L), 4_000_000L)
    val maxTotalTris = limits.maxTotalTriangles?.let { max(1L, it.toLong()) } ?: defaultTotalTris
    val maxRefs = max(0, limits.maxAssetRefs)

    val baseGltf = baseChunks.gltf
    val placeholders = findPlaceholdersInGltf(baseGltf)
    if (placeholders.isEmpty()) {
      return AssetResolveResult(sceneGlb, emptyList(), emptyList())
    }

    // Decode self-contained base buffers[0] data URI if present with empty BIN; fail closed if
    // decoding fails or an unsupported/external buffers[0].uri remains so base views stay intact.
    val baseBuf0Ok = decodeBuffer0DataUri(baseChunks, maxTotalBytes.toInt())
    if (!baseBuf0Ok || hasBuffer0Uri(baseGltf)) {
      val firstPh = placeholders[0]
      return AssetResolveResult(
        sceneGlb,
        emptyList(),
        listOf(
          AssetResolveDiagnostic(
            "ASSET_INVALID_GLB",
            firstPh.spec.id,
            firstPh.nodeName,
            "Base GLB buffers[0].uri could not be decoded safely.",
          )
        ),
      )
    }
    val initialBin = baseChunks.bin
    val baseBinStream = ByteArrayOutputStream(initialBin.size)
    if (initialBin.isNotEmpty()) baseBinStream.write(initialBin)

    // Snapshot unmodified original nodes for accurate placeholder bounds & world scale.
    // (Base meshes/accessors/bufferViews are append-only, so existing indices never mutate.)
    @Suppress("UNCHECKED_CAST")
    val origNodes: List<Any?> =
      (try {
        deepCopy(baseGltf["nodes"]) as? List<Any?>
      } catch (_: IllegalArgumentException) {
        null
      }) ?: emptyList()
    val origBaseGltf = LinkedHashMap<String, Any?>(baseGltf).apply { this["nodes"] = origNodes }

    // Build parentOf, live parentCounts (O(N) detached cleanup), and pinnedNodes.
    val parentOf = HashMap<Int, Int>()
    val parentCounts = IntArray(origNodes.size)
    val pinnedNodes = HashSet<Int>()
    for (pi in origNodes.indices) {
      val node = MiniJson.asMap(origNodes[pi]) ?: continue
      val ch = MiniJson.asList(node["children"])
      if (ch != null) {
        for (c in ch) {
          val ci = intVal(c) ?: continue
          if (ci in origNodes.indices) {
            if (!parentOf.containsKey(ci)) parentOf[ci] = pi
            parentCounts[ci] += 1
          }
        }
      }
      val lodIds =
        MiniJson.asList(MiniJson.asMap(MiniJson.asMap(node["extensions"])?.get("MSFT_lod"))?.get("ids"))
      if (lodIds != null) {
        for (li in lodIds) intVal(li)?.let { pinnedNodes.add(it) }
      }
    }
    for (scRaw in MiniJson.asList(origBaseGltf["scenes"]) ?: emptyList()) {
      for (r in MiniJson.asList(MiniJson.asMap(scRaw)?.get("nodes")) ?: emptyList()) {
        intVal(r)?.let { pinnedNodes.add(it) }
      }
    }
    for (skRaw in MiniJson.asList(origBaseGltf["skins"]) ?: emptyList()) {
      val sk = MiniJson.asMap(skRaw) ?: continue
      intVal(sk["skeleton"])?.let { pinnedNodes.add(it) }
      for (j in MiniJson.asList(sk["joints"]) ?: emptyList()) {
        intVal(j)?.let { pinnedNodes.add(it) }
      }
    }

    // Sort placeholders ancestor-first so nested placeholders are cleared cleanly.
    val placeholderSet = placeholders.mapTo(HashSet()) { it.nodeIndex }
    val depthCache = HashMap<Int, Int>(placeholders.size)
    for (ph in placeholders) {
      var d = 0
      var steps = 0
      var cur = parentOf[ph.nodeIndex]
      val seen = HashSet<Int>().apply { add(ph.nodeIndex) }
      while (cur != null && seen.add(cur) && steps < MAX_GRAPH_DEPTH) {
        steps += 1
        if (cur in placeholderSet) d += 1
        cur = parentOf[cur]
      }
      depthCache[ph.nodeIndex] = d
    }
    placeholders.sortWith(compareBy<AssetPlaceholderRef>({ depthCache[it.nodeIndex] ?: 0 }, { it.nodeIndex }))

    val resolved = ArrayList<AssetResolutionRecord>()
    val diagnostics = ArrayList<AssetResolveDiagnostic>()
    val cache = HashMap<String, CacheEntry>()
    val clearedNodes = HashSet<Int>()
    var seenRefs = 0
    var cumulativeBytes = initialBin.size.toLong()
    var cumulativeTris = 0L
    val cloneBudget = intArrayOf(MAX_CLONED_MESHES)
    var splicedNodes = 0

    for (ph in placeholders) {
      if (ph.nodeIndex in clearedNodes) continue
      if (seenRefs >= maxRefs) {
        diagnostics.add(
          AssetResolveDiagnostic(
            "ASSET_LIMIT_EXCEEDED",
            ph.spec.id,
            ph.nodeName,
            "Exceeded maxAssetRefs ($maxRefs).",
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
          val raw: ByteArray? =
            try {
              resolver(ph.spec.id, ph.spec)
            } catch (_: Exception) {
              return@getOrPut CacheEntry.Fail(
                "ASSET_MISSING",
                "Host resolver failed for asset \"${ph.spec.id}\".",
              )
            }
          when {
            raw == null ->
              CacheEntry.Fail("ASSET_MISSING", "Asset \"${ph.spec.id}\" not found by host resolver.")
            raw.size.toLong() > maxBytes ->
              CacheEntry.Fail(
                "ASSET_LIMIT_EXCEEDED",
                "Asset \"${ph.spec.id}\" (${raw.size} B) exceeds maxAssetBytes ($maxBytes B).",
              )
            satAddLong(cumulativeBytes, raw.size.toLong()) > maxTotalBytes ->
              CacheEntry.Fail(
                "ASSET_LIMIT_EXCEEDED",
                "Asset \"${ph.spec.id}\" exceeds cumulative maxTotalBytes ($maxTotalBytes B).",
              )
            else -> {
              val assetChunks = parseGlbChunks(raw)
              if (assetChunks == null) {
                CacheEntry.Fail("ASSET_INVALID_GLB", "Asset \"${ph.spec.id}\" is not a valid GLB.")
              } else if (!decodeBuffer0DataUri(assetChunks, min(maxBytes, Int.MAX_VALUE.toLong()).toInt())) {
                CacheEntry.Fail(
                  "ASSET_INVALID_GLB",
                  "Asset \"${ph.spec.id}\": invalid or oversized buffer[0].uri data URI.",
                )
              } else {
                val safetyErr = validateAssetGltfSafety(assetChunks.gltf, assetChunks.bin.size)
                if (safetyErr != null) {
                  CacheEntry.Fail("ASSET_INVALID_GLB", "Asset \"${ph.spec.id}\": $safetyErr")
                } else {
                  val tris = countTriangles(assetChunks.gltf)
                  val assetNodeCount = MiniJson.asList(assetChunks.gltf["nodes"])?.size ?: 0
                  val pad = ((4 - (baseBinStream.size() % 4)) % 4).toLong()
                  when {
                    tris.toLong() > maxTris ->
                      CacheEntry.Fail(
                        "ASSET_LIMIT_EXCEEDED",
                        "Asset \"${ph.spec.id}\" ($tris tris) exceeds maxTriangles ($maxTris).",
                      )
                    satAddLong(cumulativeTris, tris.toLong()) > maxTotalTris ->
                      CacheEntry.Fail(
                        "ASSET_LIMIT_EXCEEDED",
                        "Asset \"${ph.spec.id}\" exceeds cumulative maxTotalTriangles ($maxTotalTris).",
                      )
                    splicedNodes + assetNodeCount > MAX_TOTAL_SPLICED_NODES ->
                      CacheEntry.Fail(
                        "ASSET_LIMIT_EXCEEDED",
                        "Exceeded max total spliced nodes ($MAX_TOTAL_SPLICED_NODES).",
                      )
                    satAddLong(satAddLong(baseBinStream.size().toLong(), pad), assetChunks.bin.size.toLong()) >
                      maxTotalBytes ->
                      CacheEntry.Fail(
                        "ASSET_LIMIT_EXCEEDED",
                        "Asset \"${ph.spec.id}\" exceeds cumulative maxTotalBytes ($maxTotalBytes B).",
                      )
                    else -> {
                      val merged =
                        mergeAssetResources(
                          baseGltf,
                          baseBinStream,
                          assetChunks.gltf,
                          assetChunks.bin,
                          raw.size,
                          tris,
                        )
                      if (merged == null) {
                        CacheEntry.Fail(
                          "ASSET_SPLICE_FAILED",
                          "Failed to merge resources for asset \"${ph.spec.id}\".",
                        )
                      } else {
                        cumulativeBytes = satAddLong(cumulativeBytes, raw.size.toLong())
                        CacheEntry.Ok(merged)
                      }
                    }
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
          if (satAddLong(cumulativeTris, subtree.triangles.toLong()) > maxTotalTris) {
            diagnostics.add(
              AssetResolveDiagnostic(
                "ASSET_LIMIT_EXCEEDED",
                ph.spec.id,
                ph.nodeName,
                "Asset \"${ph.spec.id}\" exceeds cumulative maxTotalTriangles ($maxTotalTris).",
              )
            )
            continue
          }

          try {
            val pBounds =
              computeSubtreeBounds(
                origBaseGltf,
                initialBin,
                listOf(ph.nodeIndex),
                includeStartTransform = false,
              )
            val pScaleMag = worldScaleMagnitudes(origNodes, parentOf, ph.nodeIndex)
            val fitTx =
              computeFitTransform(pBounds, subtree.bounds, pScaleMag, ph.spec.fit, ph.spec.anchor)

            val addedNodes = subtree.templateNodes.size + if (fitTx != null) 1 else 0
            if (splicedNodes + addedNodes > MAX_TOTAL_SPLICED_NODES) {
              diagnostics.add(
                AssetResolveDiagnostic(
                  "ASSET_LIMIT_EXCEEDED",
                  ph.spec.id,
                  ph.nodeName,
                  "Exceeded max total spliced nodes ($MAX_TOTAL_SPLICED_NODES).",
                )
              )
              continue
            }

            // Verify placeholder node exists before cloning any materials/meshes into baseGltf.
            val baseNodes = asMutableList(baseGltf["nodes"])
            val phNode =
              if (baseNodes != null && ph.nodeIndex in baseNodes.indices) {
                asMutableMap(baseNodes[ph.nodeIndex])
              } else {
                null
              }
            if (baseNodes == null || phNode == null) {
              diagnostics.add(
                AssetResolveDiagnostic(
                  "ASSET_SPLICE_FAILED",
                  ph.spec.id,
                  ph.nodeName,
                  "Placeholder node \"${ph.nodeName}\" is missing or invalid.",
                )
              )
              continue
            }

            var variantIdx: Int? = null
            var appliedVariant: String? = null
            val requestedVar = trimmedShortString(ph.spec.variant, 128)
            if (requestedVar != null) {
              val found = subtree.variantIndexByName[requestedVar]
              if (found != null) {
                variantIdx = found
                appliedVariant = requestedVar
              } else {
                diagnostics.add(
                  AssetResolveDiagnostic(
                    "ASSET_VARIANT_NOT_FOUND",
                    ph.spec.id,
                    ph.nodeName,
                    "Variant \"$requestedVar\" not found on asset \"${ph.spec.id}\".",
                  )
                )
              }
            }

            val meshRemap =
              if (variantIdx != null || !ph.spec.materialOverrides.isNullOrEmpty()) {
                val remapped =
                  getOrCloneInstanceMeshes(
                    baseGltf,
                    subtree,
                    variantIdx,
                    ph.spec.materialOverrides,
                    cloneBudget,
                  )
                if (remapped == null) {
                  diagnostics.add(
                    AssetResolveDiagnostic(
                      "ASSET_LIMIT_EXCEEDED",
                      ph.spec.id,
                      ph.nodeName,
                      "Exceeded max cloned override/variant meshes ($MAX_CLONED_MESHES).",
                    )
                  )
                  continue
                }
                remapped
              } else {
                emptyMap()
              }

            // Stage cloned skins and nodes completely before mutating baseGltf tables.
            val nodeBase = baseNodes.size
            val skinBase = asMutableList(baseGltf["skins"])?.size ?: 0
            val stagedSkins = ArrayList<MutableMap<String, Any?>>(subtree.templateSkins.size)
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
              stagedSkins.add(sc)
            }

            val stagedNodes = ArrayList<MutableMap<String, Any?>>(addedNodes)
            for (tmpl in subtree.templateNodes) {
              @Suppress("UNCHECKED_CAST")
              val nc = deepCopy(tmpl) as MutableMap<String, Any?>
              if (stagedSkins.isNotEmpty()) shiftIntField(nc, "skin", skinBase)
              else nc.remove("skin")
              val ch = asMutableList(nc["children"])
              if (ch != null) {
                for (ci in ch.indices) {
                  intVal(ch[ci])?.let { ch[ci] = it + nodeBase }
                }
              }
              val lodIds =
                asMutableList(asMutableMap(asMutableMap(nc["extensions"])?.get("MSFT_lod"))?.get("ids"))
              if (lodIds != null) {
                for (li in lodIds.indices) {
                  intVal(lodIds[li])?.let { lodIds[li] = it + nodeBase }
                }
              }
              if (meshRemap.isNotEmpty()) {
                val mi = intVal(nc["mesh"])
                val remapped = if (mi != null) meshRemap[mi] else null
                if (remapped != null) nc["mesh"] = remapped
              }
              // Strip embedded extras.asset to block second-pass recursion.
              val nExtras = asMutableMap(nc["extras"])
              if (nExtras != null && nExtras.containsKey("asset")) {
                nExtras.remove("asset")
                if (nExtras.isEmpty()) nc.remove("extras")
              }
              stagedNodes.add(nc)
            }

            var attachedChildren: ArrayList<Int> =
              subtree.rootLocalIndices.mapTo(ArrayList(subtree.rootLocalIndices.size)) { nodeBase + it }
            if (fitTx != null) {
              val wrapper = linkedMapOf<String, Any?>("name" to "${ph.nodeName}__fit")
              if (fitTx.translation != null) wrapper["translation"] = ArrayList(fitTx.translation)
              if (fitTx.scale != null) wrapper["scale"] = ArrayList(fitTx.scale)
              wrapper["children"] = attachedChildren
              val wrapperIdx = nodeBase + stagedNodes.size
              stagedNodes.add(wrapper)
              attachedChildren = arrayListOf(wrapperIdx)
            }

            // Atomic commit of staged skins and nodes.
            if (stagedSkins.isNotEmpty()) {
              ensureMutableList(baseGltf, "skins").addAll(stagedSkins)
            }
            baseNodes.addAll(stagedNodes)

            val oldChildren = ArrayList<Int>()
            val rawOldCh = asMutableList(phNode["children"])
            if (rawOldCh != null) {
              for (c in rawOldCh) {
                val ci = intVal(c)
                if (ci != null && ci in parentCounts.indices && ci != ph.nodeIndex) {
                  oldChildren.add(ci)
                }
              }
            }
            clearMeshAttachments(phNode, isDetachedDescendant = false)
            phNode["children"] = attachedChildren
            val phExtras = asMutableMap(phNode["extras"])
            if (phExtras != null) {
              phExtras.remove("asset")
              if (phExtras.isEmpty()) phNode.remove("extras")
            }

            // O(N) refcount-based cleanup of detached stand-in descendants, preserving pinned & shared nodes.
            val staleStack = ArrayDeque<Int>()
            for (ci in oldChildren) {
              if (parentCounts[ci] > 0) parentCounts[ci] -= 1
              if (parentCounts[ci] == 0 && ci !in pinnedNodes && ci !in clearedNodes) {
                staleStack.addLast(ci)
              }
            }
            while (staleStack.isNotEmpty()) {
              val descIdx = staleStack.removeLast()
              if (descIdx in pinnedNodes || !clearedNodes.add(descIdx) || descIdx !in baseNodes.indices) {
                continue
              }
              val dNode = asMutableMap(baseNodes[descIdx]) ?: continue
              val dChildren = asMutableList(dNode.remove("children"))
              if (dChildren != null) {
                for (c in dChildren) {
                  val ci = intVal(c)
                  if (ci != null && ci in parentCounts.indices && ci != ph.nodeIndex) {
                    if (parentCounts[ci] > 0) parentCounts[ci] -= 1
                    if (parentCounts[ci] == 0 && ci !in pinnedNodes && ci !in clearedNodes) {
                      staleStack.addLast(ci)
                    }
                  }
                }
              }
              clearMeshAttachments(dNode, isDetachedDescendant = true)
            }

            splicedNodes += addedNodes
            cumulativeTris = satAddLong(cumulativeTris, subtree.triangles.toLong())
            resolved.add(
              AssetResolutionRecord(
                id = ph.spec.id,
                nodeName = ph.nodeName,
                bytes = subtree.bytes,
                triangles = subtree.triangles,
                deduped = deduped,
                provenance = ph.spec.provenance,
                license = ph.spec.license,
                variant = appliedVariant,
              )
            )
          } catch (_: Exception) {
            diagnostics.add(
              AssetResolveDiagnostic(
                "ASSET_SPLICE_FAILED",
                ph.spec.id,
                ph.nodeName,
                "Failed to splice asset \"${ph.spec.id}\" onto \"${ph.nodeName}\".",
              )
            )
          }
        }
      }
    }

    if (resolved.isEmpty()) {
      return AssetResolveResult(sceneGlb, emptyList(), diagnostics)
    }

    while (baseBinStream.size() % 4 != 0) baseBinStream.write(0)
    val outBin = baseBinStream.toByteArray()
    if (outBin.isNotEmpty()) {
      val bufs = asMutableList(baseGltf["buffers"])
      if (bufs != null && bufs.size > 1) {
        bufs[0] = linkedMapOf<String, Any?>("byteLength" to outBin.size)
      } else {
        baseGltf["buffers"] = arrayListOf<Any?>(linkedMapOf<String, Any?>("byteLength" to outBin.size))
      }
    } else {
      val bufs = asMutableList(baseGltf["buffers"])
      if (bufs != null) {
        val b0 = if (bufs.isNotEmpty()) MiniJson.asMap(bufs[0]) else null
        val keep = bufs.size > 1 || (b0?.get("uri") is String) || isMeshoptFallbackBuffer(b0)
        if (!keep) baseGltf.remove("buffers")
      }
    }
    val packed = packGlbChunks(baseGltf, outBin)
    if (packed == null) {
      val first = resolved[0]
      diagnostics.add(
        AssetResolveDiagnostic(
          "ASSET_SPLICE_FAILED",
          first.id,
          first.nodeName,
          "Failed to pack resolved GLB output.",
        )
      )
      return AssetResolveResult(sceneGlb, emptyList(), diagnostics)
    }
    return AssetResolveResult(packed, resolved, diagnostics)
  }
}
