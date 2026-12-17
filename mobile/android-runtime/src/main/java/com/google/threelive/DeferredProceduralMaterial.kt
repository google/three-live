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

import java.math.BigDecimal
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.truncate

/**
 * Synthesized RGBA8 maps produced for a [DeferredProceduralRecipe].
 * [orm] packs cavity AO in R (when [hasAo] is `true`), roughness in G, and metalness in B.
 */
data class DeferredProceduralMaps(
  val size: Int,
  val albedo: ByteArray,
  val normal: ByteArray,
  val orm: ByteArray,
  val hasAo: Boolean,
) {
  /** True when all three RGBA8 buffers contain exactly `size * size * 4` bytes. */
  val isValid: Boolean
    get() {
      if (size !in DeferredProceduralRecipe.MIN_TEXTURE_SIZE..DeferredProceduralRecipe.MAX_TEXTURE_SIZE) {
        return false
      }
      val expected = size * size * 4
      return albedo.size == expected && normal.size == expected && orm.size == expected
    }

  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is DeferredProceduralMaps) return false
    return size == other.size &&
      hasAo == other.hasAo &&
      albedo.contentEquals(other.albedo) &&
      normal.contentEquals(other.normal) &&
      orm.contentEquals(other.orm)
  }

  override fun hashCode(): Int {
    var result = size
    result = 31 * result + albedo.contentHashCode()
    result = 31 * result + normal.contentHashCode()
    result = 31 * result + orm.contentHashCode()
    result = 31 * result + hasAo.hashCode()
    return result
  }
}

/**
 * Injectable synthesizer invoked lazily per unique [DeferredProceduralRecipe.memoKey]
 * (e.g. backed by `ThreeLiveKernels` `three_live_kernel_material_preset`).
 */
fun interface ProceduralPresetSynthesizer {
  fun synthesize(recipe: DeferredProceduralRecipe): DeferredProceduralMaps?
}

/**
 * Canonical validated deferred procedural PBR recipe parsed from glTF
 * `material.extras.xr.material` (P1a parity with Web `procedural.ts`, Rust `material_preset.rs`,
 * and iOS `XRDeferredProceduralRecipe`).
 */
data class DeferredProceduralRecipe(
  val preset: String,
  val kind: Int,
  val size: Int,
  val scale: Int,
  val color: String,
  val color2: String,
  val colorRgb: List<Double>,
  val color2Rgb: List<Double>,
  val roughness: Double,
  val normalStrength: Double,
  val seed: Long,
  val repeat: List<Double>,
  val offset: List<Double>,
  val rotation: Double,
  val buttJoints: Int,
  val boardAspect: Double,
  val aoStrength: Double,
  val includeAo: Boolean,
  val slots: List<String>,
  val baseTint: List<Double>,
  val baseRoughness: Double,
  val baseMetalness: Double,
  val normalScale: Double,
  val deferred: Boolean,
  val memoKey: String,
  val grain: String = "cathedral",
  val waviness: Double = 0.45,
  val groutWidth: Double = 0.024,
  val bevel: Double = 0.5,
  val variation: Double = 0.5,
  val weave: String = "plain",
) {
  /** True when this preset packs cavity AO into `orm.R`. */
  val hasAo: Boolean
    get() = presetHasAo(kind)

  /** True when hydration should wire the shared ORM texture to [TextureSlot.OCCLUSION]. */
  val expectsOcclusionSlot: Boolean
    get() = hasAo && includeAo && "aoMap" in slots

  companion object {
    /** All 24 canonical preset names in `ThreeLiveKernels` kernel-index order. */
    val PRESET_NAMES: List<String> =
      listOf(
        "checkerboard",
        "grid",
        "wood",
        "marble",
        "brushedMetal",
        "carbonFiber",
        "concrete",
        "brick",
        "fabric",
        "leather",
        "rust",
        "clapboard",
        "shiplap",
        "stucco",
        "shingle",
        "subwayTile",
        "stackedTile",
        "herringbone",
        "hexTile",
        "terrazzo",
        "bark",
        "asphalt",
        "soil",
        "turf",
      )

    /** Bitmask of preset indices packing cavity AO into `orm.R` (shared with JS, Rust & iOS). */
    const val AO_PRESET_MASK: Int = 0x00F7FDC4

    /** Maximum unique deferred procedural recipes materialized per GLB (DoS guard). */
    const val MAX_DEFERRED_RECIPES: Int = 128

    /** Maximum cumulative synthesized RGBA8 bytes across unique deferred recipes per GLB (128 MiB). */
    const val MAX_DEFERRED_SYNTH_BYTES: Long = 128L * 1024L * 1024L

    /** Minimum allowed deferred procedural texture side length (pixels). */
    const val MIN_TEXTURE_SIZE: Int = 16

    /** Maximum allowed deferred procedural texture side length (pixels). */
    const val MAX_TEXTURE_SIZE: Int = 1024

    /** Default sampler anisotropy for procedural and loaded PBR textures (parity with Web & iOS). */
    const val DEFAULT_TEXTURE_ANISOTROPY: Int = RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY

    /** Effective sampler anisotropy capped by device support (`[1, 16]`, default `8`). */
    @JvmStatic
    @JvmOverloads
    fun effectiveTextureAnisotropy(
      requested: Int = DEFAULT_TEXTURE_ANISOTROPY,
      deviceMax: Int = RenderScalePolicy.MAX_TEXTURE_ANISOTROPY,
    ): Int = RenderScalePolicy.effectiveTextureAnisotropy(requested, deviceMax)

    private class PresetDefault(
      val scale: Int,
      val color: Int,
      val color2: Int,
      val roughness: Double,
    )

    private val PRESET_DEFAULTS: List<PresetDefault> =
      listOf(
        PresetDefault(8, 0x334155, 0xE2E8F0, 0.6),
        PresetDefault(8, 0xF8FAFC, 0x64748B, 0.7),
        PresetDefault(10, 0x8B5A2B, 0, 0.6),
        PresetDefault(3, 0xF1F5F9, 0x475569, 0.25),
        PresetDefault(1, 0xB8BCC2, 0, 0.32),
        PresetDefault(8, 0x1F2328, 0, 0.35),
        PresetDefault(4, 0x9CA3AF, 0, 0.9),
        PresetDefault(8, 0x9A3B2E, 0xC8C2B8, 0.85),
        PresetDefault(32, 0x3B5B8C, 0, 0.9),
        PresetDefault(12, 0x5A3A28, 0, 0.6),
        PresetDefault(4, 0x8B3A1A, 0x8A9099, 0.9),
        PresetDefault(8, 0xE8E4DA, 0, 0.7),
        PresetDefault(8, 0xA47148, 0x3B2A1E, 0.6),
        PresetDefault(4, 0xE9DCC4, 0, 0.92),
        PresetDefault(8, 0x4B5563, 0x1F2937, 0.85),
        PresetDefault(8, 0xF4F5F7, 0xD2D6DC, 0.22),
        PresetDefault(8, 0xF2F0EB, 0xC9C6BE, 0.35),
        PresetDefault(8, 0xC2A378, 0x7D654B, 0.52),
        PresetDefault(8, 0xF3F4F6, 0x9AA1AB, 0.28),
        PresetDefault(6, 0xEAE5DC, 0x6B7280, 0.24),
        PresetDefault(12, 0x73695F, 0x2D2722, 0.92),
        PresetDefault(32, 0x3B3E43, 0x767A80, 0.9),
        PresetDefault(14, 0x6B523E, 0x2E2218, 0.95),
        PresetDefault(20, 0x648246, 0x525230, 0.88),
      )

    /** Default normal-map strength per preset (`concrete`: `0.5`, `stucco`: `0.45`, others: `1.0`). */
    fun defaultNormalStrength(kind: Int): Double =
      when (kind) {
        6 -> 0.5
        13 -> 0.45
        else -> 1.0
      }

    /** Default cavity AO intensity per preset (`concrete`: `0.6`, `stucco`: `0.55`, others: `1.0`). */
    fun defaultAoStrength(kind: Int): Double =
      when (kind) {
        6 -> 0.6
        13 -> 0.55
        else -> 1.0
      }

    /** Default grout width per tile preset (`stackedTile`: `0.022`, others: `0.024`). */
    fun defaultGroutWidth(kind: Int): Double = if (kind == 16) 0.022 else 0.024

    /** Default wood grain waviness (`"straight"`: `0.12`, `"cathedral"`: `0.45`). */
    fun defaultWoodWaviness(grain: String): Double = if (grain == "straight") 0.12 else 0.45

    private val VALID_SLOTS: Set<String> =
      setOf("map", "normalMap", "roughnessMap", "metalnessMap", "aoMap")

    private val KIND_BY_NAME: Map<String, Int> =
      PRESET_NAMES.withIndex().associate { (idx, name) -> name to idx }

    /** Resolves a canonical preset name to its kernel index (`0..23`), or `null` if unknown. */
    fun presetKind(name: String): Int? = KIND_BY_NAME[name]

    /** Returns `true` when preset [kind] packs cavity AO into `orm.R`. */
    fun presetHasAo(kind: Int): Boolean = kind in 0..31 && ((AO_PRESET_MASK ushr kind) and 1) != 0

    private fun canonicalScale(kind: Int, raw: Double): Int? {
      if (!raw.isFinite()) return null
      val clamped = raw.coerceIn(1.0, 256.0)
      var s = clamped.roundToInt().coerceIn(1, 256)
      if ((kind == 0 || kind == 7 || kind == 8 || kind == 14 || kind == 15 || kind == 18) && s % 2 == 1) {
        s = minOf(256, s + 1)
      }
      if (kind == 17) {
        s = (((s + 3) / 4) * 4).coerceIn(4, 256)
      }
      return s
    }

    private fun hexToRgb(hex: Int): List<Double> =
      listOf(
        ((hex ushr 16) and 255) / 255.0,
        ((hex ushr 8) and 255) / 255.0,
        (hex and 255) / 255.0,
      )

    private fun parseOptHex(
      map: Map<String, Any?>,
      key: String,
      fallback: Int,
    ): Triple<String, Int, List<Double>>? {
      val raw = map[key]
      if (raw == null) {
        val h = fallback and 0x00FFFFFF
        return Triple(String.format(Locale.ROOT, "#%06x", h), h, hexToRgb(h))
      }
      val s = raw as? String ?: return null
      if (s.length != 7 || s[0] != '#') return null
      for (i in 1 until 7) {
        val c = s[i]
        val isHex = (c in '0'..'9') || (c in 'a'..'f') || (c in 'A'..'F')
        if (!isHex) return null
      }
      val lower = s.substring(1).lowercase(Locale.ROOT)
      val h = lower.toIntOrNull(16) ?: return null
      return Triple("#$lower", h, hexToRgb(h))
    }

    private fun parseOptFinite(map: Map<String, Any?>, key: String, fallback: Double): Double? {
      val raw = map[key] ?: return fallback
      val n = (raw as? Number)?.toDouble() ?: return null
      return if (n.isFinite()) n else null
    }

    private fun parseOptVec(
      map: Map<String, Any?>,
      key: String,
      count: Int,
      fallback: List<Double>,
    ): List<Double>? {
      val raw = map[key] ?: return fallback
      val list = MiniJson.asList(raw) ?: return null
      if (list.size < count) return null
      val out = ArrayList<Double>(count)
      for (i in 0 until count) {
        val n = (list[i] as? Number)?.toDouble() ?: return null
        if (!n.isFinite()) return null
        out.add(n)
      }
      return out
    }

    private fun formatNumber(v: Double): String {
      if (!v.isFinite()) return "0"
      val x = if (v == 0.0) 0.0 else v
      if (truncate(x) == x && abs(x) < 1e15) {
        return x.toLong().toString()
      }
      return BigDecimal.valueOf(x).stripTrailingZeros().toPlainString()
    }

    /**
     * Parses a deferred procedural preset recipe from a glTF material's `extras` map
     * (`extras.xr.material` with `deferred == true`). Returns `null` when absent, non-deferred, or invalid.
     */
    fun parse(materialExtras: Map<String, Any?>?): DeferredProceduralRecipe? {
      val xr = MiniJson.asMap(materialExtras?.get("xr")) ?: return null
      val raw = MiniJson.asMap(xr["material"]) ?: return null
      return parseRecipeMap(raw)
    }

    /** Parses a deferred procedural preset recipe from a raw `xr.material` map. */
    fun parseRecipeMap(raw: Map<String, Any?>): DeferredProceduralRecipe? {
      if (raw["deferred"] != true) return null
      val preset = raw["preset"] as? String ?: return null
      val kind = presetKind(preset) ?: return null
      val defs = PRESET_DEFAULTS[kind]
      val isWood = kind == 2
      val isTile = kind == 15 || kind == 16
      val isFab = kind == 8
      val hasVar = isTile || isFab || kind == 21
      val grain =
        if (isWood && raw["grain"] != null) {
          val g = raw["grain"] as? String ?: return null
          if (g != "cathedral" && g != "straight") return null
          g
        } else {
          "cathedral"
        }
      val weave =
        if (isFab && raw["weave"] != null) {
          val w = raw["weave"] as? String ?: return null
          if (w != "plain" && w != "twill" && w != "linen") return null
          w
        } else {
          "plain"
        }
      val defNs = defaultNormalStrength(kind)
      val defAo = defaultAoStrength(kind)
      val defGw = defaultGroutWidth(kind)
      val defWav = defaultWoodWaviness(grain)

      val rawSize = parseOptFinite(raw, "size", 256.0) ?: return null
      val rawScale = parseOptFinite(raw, "scale", defs.scale.toDouble()) ?: return null
      val scale = canonicalScale(kind, rawScale) ?: return null
      val (color, colorHex, colorRgb) = parseOptHex(raw, "color", defs.color) ?: return null
      val rawC2Key =
        when {
          raw["color2"] != null -> "color2"
          raw["groutColor"] != null -> "groutColor"
          else -> "mortarColor"
        }
      val (color2, _, color2Rgb) =
        parseOptHex(raw, rawC2Key, if (defs.color2 != 0) defs.color2 else colorHex) ?: return null
      val rawRough = parseOptFinite(raw, "roughness", defs.roughness) ?: return null
      val rawNs = parseOptFinite(raw, "normalStrength", defNs) ?: return null
      val rawSeed = parseOptFinite(raw, "seed", 1.0) ?: return null
      val rawBj = if (kind == 12) (parseOptFinite(raw, "buttJoints", 2.0) ?: return null) else 2.0
      val rawBa = if (kind == 12) (parseOptFinite(raw, "boardAspect", 1.0) ?: return null) else 1.0
      if (kind == 12 && raw["boardAspect"] != null && rawBa <= 0.0) return null
      val rawWav = if (isWood) (parseOptFinite(raw, "waviness", defWav) ?: return null) else 0.45
      val rawGw = if (isTile) (parseOptFinite(raw, "groutWidth", defGw) ?: return null) else defGw
      if (isTile && raw["groutWidth"] != null && rawGw <= 0.0) return null
      val rawBevel = if (isTile) (parseOptFinite(raw, "bevel", 0.5) ?: return null) else 0.5
      val rawVar = if (hasVar) (parseOptFinite(raw, "variation", 0.5) ?: return null) else 0.5
      val rawAo =
        if (raw["aoMapIntensity"] != null) {
          parseOptFinite(raw, "aoMapIntensity", defAo) ?: return null
        } else {
          parseOptFinite(raw, "aoStrength", defAo) ?: return null
        }
      val rawNormalScale = parseOptFinite(raw, "normalScale", 1.0) ?: return null
      val rawBaseRough = parseOptFinite(raw, "baseRoughness", 1.0) ?: return null
      val rawBaseMetal = parseOptFinite(raw, "baseMetalness", 1.0) ?: return null
      val rawTint = parseOptVec(raw, "baseTint", 3, listOf(1.0, 1.0, 1.0)) ?: return null
      if (rawTint[0] < 0.0 || rawTint[1] < 0.0 || rawTint[2] < 0.0) return null
      val rawRepeat = parseOptVec(raw, "repeat", 2, listOf(1.0, 1.0)) ?: return null
      val rawOffset = parseOptVec(raw, "offset", 2, listOf(0.0, 0.0)) ?: return null
      val rawRot = parseOptFinite(raw, "rotation", 0.0) ?: return null

      val size =
        rawSize
          .coerceIn(MIN_TEXTURE_SIZE.toDouble(), MAX_TEXTURE_SIZE.toDouble())
          .roundToInt()
          .coerceIn(MIN_TEXTURE_SIZE, MAX_TEXTURE_SIZE)
      val seedMag = abs(rawSeed)
      val seedMod = seedMag % 4294967296.0
      if (!seedMod.isFinite()) return null
      val seed = seedMod.roundToLong() and 0xFFFFFFFFL
      val buttJoints = if (kind == 12) rawBj.coerceIn(0.0, 16.0).roundToInt().coerceIn(0, 16) else 2
      val boardAspect = if (kind == 12) rawBa.coerceIn(0.125, 16.0) else 1.0
      val waviness = if (isWood) rawWav.coerceIn(0.0, 1.0) else 0.45
      val groutWidth = if (isTile) rawGw.coerceIn(0.005, 0.25) else defGw
      val bevel = if (isTile) rawBevel.coerceIn(0.0, 1.0) else 0.5
      val variation = if (hasVar) rawVar.coerceIn(0.0, 1.0) else 0.5
      val roughness = rawRough.coerceIn(0.0, 1.0)
      val normalStrength = rawNs.coerceIn(0.0, 8.0)
      val hasAo = presetHasAo(kind)
      val includeAo = raw["includeAo"] != false
      val aoStrength = rawAo.coerceIn(0.0, 1.0)
      val normalScale = maxOf(0.0, rawNormalScale)
      val baseRoughness = rawBaseRough.coerceIn(0.0, 1.0)
      val baseMetalness = rawBaseMetal.coerceIn(0.0, 1.0)
      val repList = listOf(rawRepeat[0].coerceIn(1e-3, 1e4), rawRepeat[1].coerceIn(1e-3, 1e4))

      val rawSlotsVal = raw["slots"]
      val slots = ArrayList<String>(5)
      if (rawSlotsVal != null) {
        val rawSlots = MiniJson.asList(rawSlotsVal) ?: return null
        val seen = HashSet<String>()
        for (item in rawSlots) {
          val s = item as? String ?: continue
          if (s !in VALID_SLOTS || s in seen) continue
          if (s == "aoMap" && !(hasAo && includeAo)) continue
          seen.add(s)
          slots.add(s)
        }
      } else {
        slots.add("map")
        if (normalStrength > 0.0) slots.add("normalMap")
        slots.add("roughnessMap")
        slots.add("metalnessMap")
        if (hasAo && includeAo) slots.add("aoMap")
      }
      if (slots.isEmpty()) return null

      val memoTail =
        when {
          isWood && (grain != "cathedral" || waviness != 0.45) ->
            "|g=$grain|w=${formatNumber(waviness)}"
          isTile && (groutWidth != defGw || bevel != 0.5 || variation != 0.5) ->
            "|gw=${formatNumber(groutWidth)}|bv=${formatNumber(bevel)}|vr=${formatNumber(variation)}"
          isFab && (weave != "plain" || variation != 0.5) ->
            "|wv=$weave|vr=${formatNumber(variation)}"
          kind == 21 && variation != 0.5 -> "|vr=${formatNumber(variation)}"
          else -> ""
        }
      val memoKey =
        listOf(
            preset,
            size.toString(),
            scale.toString(),
            color,
            color2,
            formatNumber(roughness),
            formatNumber(normalStrength),
            seed.toString(),
            buttJoints.toString(),
            formatNumber(boardAspect),
          )
          .joinToString("|") + memoTail

      return DeferredProceduralRecipe(
        preset = preset,
        kind = kind,
        size = size,
        scale = scale,
        color = color,
        color2 = color2,
        colorRgb = colorRgb,
        color2Rgb = color2Rgb,
        roughness = roughness,
        normalStrength = normalStrength,
        seed = seed,
        repeat = repList,
        offset = rawOffset,
        rotation = rawRot,
        buttJoints = buttJoints,
        boardAspect = boardAspect,
        aoStrength = aoStrength,
        includeAo = includeAo,
        slots = slots,
        baseTint = rawTint,
        baseRoughness = baseRoughness,
        baseMetalness = baseMetalness,
        normalScale = normalScale,
        deferred = true,
        memoKey = memoKey,
        grain = grain,
        waviness = waviness,
        groutWidth = groutWidth,
        bevel = bevel,
        variation = variation,
        weave = weave,
      )
    }

    /** Parses deferred procedural recipes for every material in a glTF root map. */
    fun parseFromGltf(
      root: Map<String, Any?>,
      maxMaterials: Int = Int.MAX_VALUE,
    ): List<DeferredProceduralRecipe?> {
      val rawMats = MiniJson.asList(root["materials"]) ?: emptyList()
      val limit = maxOf(0, minOf(rawMats.size, maxMaterials))
      val out = ArrayList<DeferredProceduralRecipe?>(limit)
      for (i in 0 until limit) {
        val m = MiniJson.asMap(rawMats[i])
        out.add(if (m != null) parse(MiniJson.asMap(m["extras"])) else null)
      }
      return out
    }
  }
}
