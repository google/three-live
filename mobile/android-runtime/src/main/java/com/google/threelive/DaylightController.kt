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

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/** Host mode for automatic dusk/daylight lamp switching (`daylight-lamps`). */
enum class DaylightLampsMode {
  AUTO,
  ALL_PUNCTUAL,
  ON,
  OFF,
}

/** Evaluated physical solar & sky lighting state for a given hour + azimuth. */
data class DaylightState(
  val hour: Double,
  val sunAzimuthDeg: Double,
  val elevationDeg: Double,
  val lightDirection: FloatArray,
  val isNight: Boolean,
  val sunColor: FloatArray,
  val sunIntensity: Float,
  val skyZenithColor: FloatArray,
  val skyHorizonColor: FloatArray,
  val groundColor: FloatArray,
  val ambientIntensity: Float,
)

/**
 * Cross-platform physical time-of-day solar model and daylight-dependent lamp
 * switching controller mirroring `three-live/src/daylight.ts` and
 * `DaylightController.swift`.
 */
class DaylightController {
  var timeOfDay: Double? = null
    private set
  var sunAzimuthDeg: Double = 145.0
    private set
  var daylightLamps: DaylightLampsMode = DaylightLampsMode.AUTO
    private set

  fun setTimeOfDay(value: String?) {
    timeOfDay = parseTimeOfDay(value)
  }

  fun setTimeOfDay(hour: Double?) {
    timeOfDay = if (hour == null || !hour.isFinite()) null else ((hour % 24.0) + 24.0) % 24.0
  }

  fun setSunAzimuth(deg: Double) {
    sunAzimuthDeg = parseSunAzimuth(deg, 145.0)
  }

  fun setDaylightLamps(mode: DaylightLampsMode) {
    daylightLamps = mode
  }

  fun setDaylightLamps(mode: String?) {
    daylightLamps = parseDaylightLampsMode(mode)
  }

  /** Evaluates the current solar/sky state, or `null` when `timeOfDay` is off. */
  fun evaluate(): DaylightState? {
    val h = timeOfDay ?: return null
    return evaluateDaylightState(h, sunAzimuthDeg)
  }

  /**
   * Computes the lamp intensity multiplier (`0..1`) for a punctual light node
   * given the current `timeOfDay` and `daylightLamps` mode.
   */
  fun lampFactorFor(trait: XRLightingTrait?): Float {
    val state = evaluate() ?: return 1.0f
    return evaluateLampFactor(state.elevationDeg, daylightLamps, trait)
  }

  /**
   * Computes target `emissiveIntensity` per mesh name across all tagged lights/fixtures.
   * When multiple fixtures target the same mesh, the maximum emissive intensity wins.
   */
  fun computeTargetMeshEmissives(
    fixtures: Collection<Pair<String, XRLightingTrait>>,
  ): Map<String, Float> {
    val state = evaluate() ?: return emptyMap()
    val out = LinkedHashMap<String, Float>()
    for ((nodeName, trait) in fixtures) {
      if (trait.role == "sun") continue
      val factor = evaluateLampFactor(state.elevationDeg, daylightLamps, trait)
      val emissive = (factor * trait.emissivePeak).toFloat()
      val target = trait.targetMesh ?: nodeName
      val prev = out[target] ?: 0f
      if (emissive > prev) {
        out[target] = emissive
      }
    }
    return out
  }

  companion object {
    val PRESETS: Map<String, Double> =
      mapOf(
        "dawn" to 6.0,
        "morning" to 9.0,
        "noon" to 12.0,
        "golden-hour" to 17.5,
        "golden_hour" to 17.5,
        "goldenhour" to 17.5,
        "dusk" to 18.25,
        "night" to 22.5,
      )

    fun parseTimeOfDay(raw: String?): Double? {
      if (raw == null) return null
      val s = raw.trim().lowercase()
      if (s.isEmpty() || s == "off" || s == "none" || s == "false") return null
      PRESETS[s]?.let { return it }
      val n = s.toDoubleOrNull() ?: return null
      if (!n.isFinite()) return null
      return ((n % 24.0) + 24.0) % 24.0
    }

    fun parseSunAzimuth(raw: Double, fallback: Double = 145.0): Double {
      if (!raw.isFinite()) return fallback
      return ((raw % 360.0) + 360.0) % 360.0
    }

    fun parseDaylightLampsMode(raw: String?): DaylightLampsMode {
      return when (raw?.trim()?.lowercase()) {
        "all-punctual" -> DaylightLampsMode.ALL_PUNCTUAL
        "on" -> DaylightLampsMode.ON
        "off" -> DaylightLampsMode.OFF
        else -> DaylightLampsMode.AUTO
      }
    }

    fun evaluateDaylightState(rawHour: Double, rawAzimuthDeg: Double = 145.0): DaylightState {
      val hour = if (rawHour.isFinite()) ((rawHour % 24.0) + 24.0) % 24.0 else 12.0
      val sunAzimuthDeg = parseSunAzimuth(rawAzimuthDeg)
      val elevationDeg = 75.0 * sin(((hour - 6.0) / 12.0) * PI)
      val elRad = elevationDeg * PI / 180.0
      val azRad = sunAzimuthDeg * PI / 180.0

      val cosEl = cos(elRad)
      val sx = cosEl * sin(azRad)
      val sy = sin(elRad)
      val sz = cosEl * cos(azRad)

      val isNight = elevationDeg < -4.0
      val lightDirection =
        if (isNight) {
          val mx = -sx
          val my = max(0.35, -sy)
          val mz = -sz
          val mLen = hypot(hypot(mx, my), mz).let { if (it > 0.0) it else 1.0 }
          floatArrayOf((mx / mLen).toFloat(), (my / mLen).toFloat(), (mz / mLen).toFloat())
        } else {
          val sLen = hypot(hypot(sx, sy), sz).let { if (it > 0.0) it else 1.0 }
          floatArrayOf((sx / sLen).toFloat(), (sy / sLen).toFloat(), (sz / sLen).toFloat())
        }

      val dayT = smoothstep(-6.0, 15.0, elevationDeg)
      val horizonWarmth = 1.0 - smoothstep(0.0, 32.0, max(0.0, elevationDeg))
      val twilightPeak =
        smoothstep(-12.0, 0.0, elevationDeg) * (1.0 - smoothstep(4.0, 24.0, elevationDeg))

      val noonSun = floatArrayOf(1.0f, 0.98f, 0.94f)
      val goldenSun = floatArrayOf(1.0f, 0.62f, 0.30f)
      val moonColor = floatArrayOf(0.55f, 0.68f, 0.92f)
      val daySunColor = lerpRgb(noonSun, goldenSun, horizonWarmth)
      val sunColor = lerpRgb(moonColor, daySunColor, smoothstep(-6.0, -1.0, elevationDeg))
      val sunIntensity = (if (dayT > 0.0) 0.12 + 2.68 * dayT.pow(0.85) else 0.12).toFloat()

      val nightZenith = floatArrayOf(0.04f, 0.06f, 0.14f)
      val twilightZenith = floatArrayOf(0.22f, 0.30f, 0.52f)
      val dayZenith = floatArrayOf(0.32f, 0.58f, 0.92f)
      val skyZenithColor =
        lerpRgb(
          lerpRgb(nightZenith, dayZenith, smoothstep(-8.0, 22.0, elevationDeg)),
          twilightZenith,
          twilightPeak * 0.6,
        )

      val nightHorizon = floatArrayOf(0.07f, 0.09f, 0.16f)
      val twilightHorizon = floatArrayOf(0.92f, 0.52f, 0.32f)
      val dayHorizon = floatArrayOf(0.76f, 0.86f, 0.96f)
      val skyHorizonColor =
        lerpRgb(
          lerpRgb(nightHorizon, dayHorizon, smoothstep(-8.0, 22.0, elevationDeg)),
          twilightHorizon,
          twilightPeak * 0.85,
        )

      val nightGround = floatArrayOf(0.05f, 0.05f, 0.07f)
      val dayGround = floatArrayOf(0.32f, 0.30f, 0.28f)
      val groundColor = lerpRgb(nightGround, dayGround, smoothstep(-8.0, 20.0, elevationDeg))

      val ambientIntensity = (0.12 + 0.88 * smoothstep(-10.0, 20.0, elevationDeg)).toFloat()

      return DaylightState(
        hour = hour,
        sunAzimuthDeg = sunAzimuthDeg,
        elevationDeg = elevationDeg,
        lightDirection = lightDirection,
        isNight = isNight,
        sunColor = sunColor,
        sunIntensity = sunIntensity,
        skyZenithColor = skyZenithColor,
        skyHorizonColor = skyHorizonColor,
        groundColor = groundColor,
        ambientIntensity = ambientIntensity,
      )
    }

    fun evaluateLampFactor(
      elevationDeg: Double,
      mode: DaylightLampsMode,
      trait: XRLightingTrait? = null,
    ): Float {
      if (trait?.role == "sun") return 1.0f
      if (mode == DaylightLampsMode.ON) return 1.0f
      if (mode == DaylightLampsMode.OFF) return if (trait != null) 0.0f else 1.0f

      val duskThreshold: Double
      val fadeWidth: Double
      if (trait != null) {
        duskThreshold = trait.duskThreshold
        fadeWidth = trait.fadeWidth
      } else if (mode == DaylightLampsMode.ALL_PUNCTUAL) {
        duskThreshold = 10.0
        fadeWidth = 12.0
      } else {
        return 1.0f
      }

      val half = max(0.25, fadeWidth * 0.5)
      val t = clamp01((duskThreshold + half - elevationDeg) / (2.0 * half))
      return (t * t * (3.0 - 2.0 * t)).toFloat()
    }

    /**
     * Evaluates linear RGB procedural sky dome radiance along `(dx, dy, dz)` for a
     * given [DaylightState]. Mirrors `evaluateSkyDomeColor` in TS and Swift.
     */
    fun evaluateSkyDomeColor(
      dx: Double,
      dy: Double,
      dz: Double,
      state: DaylightState,
    ): FloatArray {
      val len = hypot(hypot(dx, dy), dz).let { if (it > 0.0) it else 1.0 }
      val nx = dx / len
      val ny = dy / len
      val nz = dz / len

      if (ny < 0.0) {
        val g = smoothstep(0.0, 0.25, -ny)
        return lerpRgb(state.skyHorizonColor, state.groundColor, g)
      }

      val zenithT = clamp01(ny).pow(0.55)
      val base = lerpRgb(state.skyHorizonColor, state.skyZenithColor, zenithT)
      val ld = state.lightDirection
      val sunDot = nx * ld[0] + ny * ld[1] + nz * ld[2]
      val clampedDot = max(0.0, sunDot)
      val halo =
        clampedDot.pow(if (state.isNight) 24.0 else 14.0) *
          (if (state.isNight) 0.25 else 0.45)
      val disc =
        smoothstep(0.9992, 0.99985, sunDot) * (if (state.isNight) 1.2 else 4.5)
      val boost = (halo + disc).toFloat()
      return floatArrayOf(
        base[0] + state.sunColor[0] * boost,
        base[1] + state.sunColor[1] * boost,
        base[2] + state.sunColor[2] * boost,
      )
    }

    /**
     * Returns true for glossy transparent architectural glazing (`transparent`,
     * `clearcoat >= 0.5`, `roughness <= 0.15`), excluding matte/frosted glass.
     * Mirrors `isReflectiveClearcoatGlass` in `daylight.ts` and `DaylightController.swift`.
     */
    fun isReflectiveClearcoatGlass(
      transparent: Boolean,
      clearcoat: Float,
      roughness: Float,
    ): Boolean =
      transparent && clearcoat.isFinite() && clearcoat >= 0.5f && roughness.isFinite() && roughness <= 0.15f

    /**
     * Evaluates whether a PBR material should receive an independent per-material
     * PMREM `envMapIntensity` (decoupled from scene diffuse IBL), returning the
     * target intensity or `null` to inherit scene ambient IBL.
     * Mirrors `evaluateMaterialEnvIntensity` in `daylight.ts` and `DaylightController.swift`.
     */
    fun evaluateMaterialEnvIntensity(
      transparent: Boolean,
      metallic: Float,
      roughness: Float,
      clearcoat: Float,
      origEnvMapIntensity: Float = 1.0f,
      explicitEnvMapIntensity: Float? = null,
      dielecEnv: Float? = null,
      daylightAmbientIntensity: Float? = null,
    ): Float? {
      val dlScale: Float? =
        daylightAmbientIntensity?.takeIf { it.isFinite() }?.let { clamp01(it.toDouble()).toFloat() }
      if (explicitEnvMapIntensity != null && explicitEnvMapIntensity.isFinite()) {
        val base = max(0f, explicitEnvMapIntensity)
        return if (dlScale != null) base * dlScale else base
      }
      val orig = if (origEnvMapIntensity.isFinite()) max(0f, origEnvMapIntensity) else 1.0f
      val cc = if (clearcoat.isFinite()) clamp01(clearcoat.toDouble()).toFloat() else 0f
      val isGlass = isReflectiveClearcoatGlass(transparent, cc, roughness)
      if (dlScale != null) {
        return if (isGlass) orig * (1.0f + 0.35f * cc) * dlScale else null
      }
      if (dielecEnv != null && dielecEnv.isFinite()) {
        val metal = if (metallic.isFinite()) clamp01(metallic.toDouble()).toFloat() else 0f
        if (!transparent && metal > 0.1f) {
          val factor = dielecEnv + (1.05f - dielecEnv) * metal.toDouble().pow(0.65).toFloat()
          return orig * factor
        }
        if (isGlass) {
          val factor = max(dielecEnv, 1.0f + 0.35f * cc)
          return orig * factor
        }
      }
      return null
    }

    /**
     * Maps a decoupled material `targetEnvIntensity` into calibrated Filament/RealityKit
     * `[clearcoat, specular]` factors in `[0, 1]`, dimming smoothly with daylight sky
     * luminance at dusk and night.
     */
    fun evaluateGlassReflectionFactors(
      clearcoat: Float,
      targetEnvIntensity: Float,
      sceneEnvIntensity: Float,
      daylightAmbientIntensity: Float? = null,
    ): FloatArray {
      val cc = if (clearcoat.isFinite()) clamp01(clearcoat.toDouble()).toFloat() else 0f
      val target = if (targetEnvIntensity.isFinite()) max(0f, targetEnvIntensity) else 0f
      val sceneEnv = if (sceneEnvIntensity.isFinite()) max(0.20f, sceneEnvIntensity) else 0.56f
      val dlScale =
        daylightAmbientIntensity?.takeIf { it.isFinite() }?.let { clamp01(it.toDouble()).toFloat() }
          ?: 1.0f
      val effClearcoat = clamp01((cc * min(1.0f, target)).toDouble()).toFloat()
      val ratio = min(2.0f, target / sceneEnv)
      val effSpecular = clamp01((0.5f * ratio * dlScale).toDouble()).toFloat()
      return floatArrayOf(effClearcoat, effSpecular)
    }

    private fun clamp01(x: Double): Double = max(0.0, min(1.0, x))

    private fun smoothstep(edge0: Double, edge1: Double, x: Double): Double {
      val denom = edge1 - edge0
      if (abs(denom) < 1e-6) return if (x >= edge1) 1.0 else 0.0
      val t = clamp01((x - edge0) / denom)
      return t * t * (3.0 - 2.0 * t)
    }

    private fun lerpRgb(a: FloatArray, b: FloatArray, t: Double): FloatArray {
      val u = clamp01(t).toFloat()
      return floatArrayOf(
        a[0] + (b[0] - a[0]) * u,
        a[1] + (b[1] - a[1]) * u,
        a[2] + (b[2] - a[2]) * u,
      )
    }

    /** Normalized per-channel RGB UltraHDR gainmap metadata matching Web `rgbe-env.ts` & iOS. */
    data class UltraHDRGainMapMetadata(
      val gainMapMin: List<Double>,
      val gainMapMax: List<Double>,
      val gamma: List<Double>,
      val offsetSDR: List<Double>,
      val offsetHDR: List<Double>,
      val hdrCapacityMin: Double,
      val hdrCapacityMax: Double,
      val baseRenditionIsHDR: Boolean,
    )

    /** Parses Adobe `hdrgm:` XMP metadata (attribute, scalar element, or RGB `<rdf:Seq>`). */
    fun parseUltraHDRGainMapXmp(xmp: String): UltraHDRGainMapMetadata? {
      if (!xmp.contains("hdrgm:")) return null
      fun toRgb(vals: List<Double>?, fb: Double): List<Double> =
        if (vals.isNullOrEmpty()) listOf(fb, fb, fb)
        else listOf(vals[0], vals.getOrElse(1) { vals[0] }, vals.getOrElse(2) { vals.getOrElse(1) { vals[0] } })
      // Pair(present, parsedValuesOrNullIfMalformed)
      fun field(name: String): Pair<Boolean, List<Double>?> {
        val am = Regex("""(?:^|\s)hdrgm:$name\s*=\s*(["'])([^"']*)\1""").find(xmp)
        if (am != null) {
          val v = am.groupValues[2].trim().toDoubleOrNull()
          return true to if (v != null && v.isFinite()) listOf(v) else null
        }
        if (!xmp.contains("</hdrgm:$name>")) return false to null
        val em = Regex("""<hdrgm:$name(?:\s[^>]*[^/>])?>([\s\S]*?)</hdrgm:$name>""").find(xmp)
          ?: return false to null
        val body = em.groupValues[1]
        val li = Regex("""<rdf:li\b[^>]*>([^<]*)</rdf:li>""").findAll(body).take(3).map { it.groupValues[1] }.toList()
        val tokens = if (li.isNotEmpty()) li else listOf(body)
        val nums = tokens.map { it.trim().toDoubleOrNull() }
        return true to if (nums.all { it != null && it.isFinite() }) nums.filterNotNull() else null
      }
      val rawMax = field("GainMapMax").second ?: return null
      val (hasGam, rawGam) = field("Gamma")
      if (hasGam && rawGam == null) return null
      val gMax = toRgb(rawMax, 0.0)
      val gamma = toRgb(rawGam, 1.0)
      if (gamma.any { it <= 0.0 }) return null
      val baseHdr = Regex(
        """(?:^|\s)hdrgm:BaseRenditionIsHDR\s*=\s*(["'])true\1|<hdrgm:BaseRenditionIsHDR(?:\s[^>]*[^/>])?>\s*true\s*</hdrgm:BaseRenditionIsHDR>""",
        RegexOption.IGNORE_CASE,
      ).containsMatchIn(xmp)
      return UltraHDRGainMapMetadata(
        gainMapMin = toRgb(field("GainMapMin").second, 0.0),
        gainMapMax = gMax,
        gamma = gamma,
        offsetSDR = toRgb(field("OffsetSDR").second, 1.0 / 64.0),
        offsetHDR = toRgb(field("OffsetHDR").second, 1.0 / 64.0),
        hdrCapacityMin = field("HDRCapacityMin").second?.firstOrNull() ?: 0.0,
        hdrCapacityMax = field("HDRCapacityMax").second?.firstOrNull() ?: max(gMax[0], max(gMax[1], gMax[2])),
        baseRenditionIsHDR = baseHdr,
      )
    }

    /** Linear-space UltraHDR channel recovery matching Web `reconstructUltraHDR` / ISO 21496-1. */
    fun reconstructUltraHDRChannel(
      sdrSrgb: Double,
      gainSample: Double,
      gainMapMin: Double,
      gainMapMax: Double,
      gamma: Double,
      offsetSDR: Double,
      offsetHDR: Double,
      weight: Double = 1.0,
    ): Double {
      val s = clamp01(sdrSrgb)
      val lin = if (s <= 0.04045) s / 12.92 else ((s + 0.055) / 1.055).pow(2.4)
      if (weight == 0.0) return lin
      val g = clamp01(gainSample)
      val logRec = if (gamma == 1.0) g else g.pow(1.0 / max(gamma, 1e-6))
      val logBoost = min(24.0, max(-24.0, (gainMapMin * (1.0 - logRec) + gainMapMax * logRec) * weight))
      val hdr = (lin + offsetSDR) * 2.0.pow(logBoost) - offsetHDR
      return if (hdr.isFinite()) min(65504.0, max(0.0, hdr)) else if (hdr > 0.0) 65504.0 else 0.0
    }
  }
}
