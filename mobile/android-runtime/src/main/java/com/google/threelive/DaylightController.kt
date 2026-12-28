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

import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** Host mode for automatic dusk/daylight lamp switching (`daylight-lamps`). */
enum class DaylightLampsMode {
  AUTO,
  ALL_PUNCTUAL,
  ON,
  OFF,
}

/** Procedural equirectangular sky mode (`<three-live sky="...">`). */
enum class SkyMode(val wireName: String) {
  GRADIENT("gradient"),
  ATMOSPHERIC("atmospheric"),
  TWILIGHT("twilight"),
}

/** Scene-level procedural sky & neutral IBL configuration (`extras.xr.sky`). */
data class SkyOptions(
  val mode: SkyMode = SkyMode.ATMOSPHERIC,
  val clouds: Float? = null,
  val iblNeutrality: Float? = null,
  val iblGroundLift: Float? = null,
)

/** Distance fog falloff curve (`<three-live fog="...">`). */
enum class FogType(val wireName: String) {
  LINEAR("linear"),
  EXP2("exp2"),
}

/** Cross-platform distance fog specification (`extras.xr.fog`). */
data class FogOptions(
  val type: FogType = FogType.LINEAR,
  val color: String = "#dbe8f2",
  val near: Float? = null,
  val far: Float? = null,
  val density: Float? = null,
  val autoMatchHorizon: Boolean = false,
)

/** Geographic solar ephemeris inputs (`extras.xr.solar` / host attrs). */
data class SolarOptions(
  val latitude: Double,
  val longitude: Double? = null,
  val date: String? = null,
  val timeOfDay: Double? = null,
  val tzOffsetHours: Double? = null,
  val northYawDeg: Double? = null,
  val timeOfDayEvent: String? = null,
)

/** Polar day/night classification for a latitude and date (against `-0.833°` horizon). */
enum class PolarState(val wireName: String) {
  NORMAL("normal"),
  POLAR_DAY("polar-day"),
  POLAR_NIGHT("polar-night"),
}

/**
 * Analytically solved daily solar event times in `[0, 24)` (`null` when uncrossed).
 * Mirrors `SolarEvents` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.swift`.
 */
data class SolarEvents(
  val polarState: PolarState,
  val dayLengthHours: Double,
  val minElevationDeg: Double,
  val maxElevationDeg: Double,
  val solarNoonHours: Double,
  val solarMidnightHours: Double,
  val declinationDeg: Double,
  val eqTimeMinutes: Double,
  val dayOfYear: Int,
  val northYawDeg: Double,
  val dawn: Double?,
  val blueHourMorning: Double?,
  val sunrise: Double?,
  val goldenHourMorning: Double?,
  val morning: Double?,
  val midday: Double,
  val afternoon: Double?,
  val goldenHour: Double?,
  val sunset: Double?,
  val blueHour: Double?,
  val dusk: Double?,
  val night: Double?,
)

/**
 * Continuous C1 elevation-driven physical solar lighting (all colors in linear RGB).
 * Mirrors `SolarElevationLighting` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.swift`.
 */
data class SolarElevationLighting(
  val elevationDeg: Double,
  val skyZenith: DoubleArray,
  val skyHorizon: DoubleArray,
  val groundColor: DoubleArray,
  val fogHorizonColor: DoubleArray,
  val sunColorTempK: Double,
  val sunColor: DoubleArray,
  val sunIntensity: Double,
  val sunsetGlow: Double,
  val ambientIntensity: Double,
  val hemisphereIntensity: Double,
  val skyAmbientFactor: Double,
  val autoLampFactor: Double,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is SolarElevationLighting) return false
    return elevationDeg == other.elevationDeg &&
      skyZenith.contentEquals(other.skyZenith) &&
      skyHorizon.contentEquals(other.skyHorizon) &&
      groundColor.contentEquals(other.groundColor) &&
      fogHorizonColor.contentEquals(other.fogHorizonColor) &&
      sunColorTempK == other.sunColorTempK &&
      sunColor.contentEquals(other.sunColor) &&
      sunIntensity == other.sunIntensity &&
      sunsetGlow == other.sunsetGlow &&
      ambientIntensity == other.ambientIntensity &&
      hemisphereIntensity == other.hemisphereIntensity &&
      skyAmbientFactor == other.skyAmbientFactor &&
      autoLampFactor == other.autoLampFactor
  }

  override fun hashCode(): Int {
    var result = elevationDeg.hashCode()
    result = 31 * result + skyZenith.contentHashCode()
    result = 31 * result + skyHorizon.contentHashCode()
    result = 31 * result + groundColor.contentHashCode()
    result = 31 * result + fogHorizonColor.contentHashCode()
    result = 31 * result + sunColorTempK.hashCode()
    result = 31 * result + sunColor.contentHashCode()
    result = 31 * result + sunIntensity.hashCode()
    result = 31 * result + sunsetGlow.hashCode()
    result = 31 * result + ambientIntensity.hashCode()
    result = 31 * result + hemisphereIntensity.hashCode()
    result = 31 * result + skyAmbientFactor.hashCode()
    result = 31 * result + autoLampFactor.hashCode()
    return result
  }
}

/**
 * Evaluated NOAA/Spencer (1971) geographic solar position.
 * Mirrors `SolarPosition` in `daylight.ts`, `compiler/src/daylight.rs`, and `DaylightController.swift`.
 */
data class SolarPosition(
  val elevationDeg: Double,
  val azimuthDeg: Double,
  val declinationDeg: Double,
  val eqTimeMinutes: Double,
  val dayOfYear: Int,
  val unitDir: DoubleArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is SolarPosition) return false
    return elevationDeg == other.elevationDeg &&
      azimuthDeg == other.azimuthDeg &&
      declinationDeg == other.declinationDeg &&
      eqTimeMinutes == other.eqTimeMinutes &&
      dayOfYear == other.dayOfYear &&
      unitDir.contentEquals(other.unitDir)
  }

  override fun hashCode(): Int {
    var result = elevationDeg.hashCode()
    result = 31 * result + azimuthDeg.hashCode()
    result = 31 * result + declinationDeg.hashCode()
    result = 31 * result + eqTimeMinutes.hashCode()
    result = 31 * result + dayOfYear
    result = 31 * result + unitDir.contentHashCode()
    return result
  }
}

/** Per-role or per-light declarative mood override (`roleOverrides[role]` / `light.userData.xr.moods[mood]`). */
data class MoodLightOverride(
  val intensity: Float? = null,
  val intensityScale: Float? = null,
  val color: FloatArray? = null,
  val decay: Float? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is MoodLightOverride) return false
    val colEq =
      (color == null && other.color == null) ||
        (color != null && other.color != null && color.contentEquals(other.color))
    return intensity == other.intensity &&
      intensityScale == other.intensityScale &&
      colEq &&
      decay == other.decay
  }

  override fun hashCode(): Int {
    var result = intensity?.hashCode() ?: 0
    result = 31 * result + (intensityScale?.hashCode() ?: 0)
    result = 31 * result + (color?.contentHashCode() ?: 0)
    result = 31 * result + (decay?.hashCode() ?: 0)
    return result
  }
}

/** Per-mood post-processing bloom override (`mood.bloom`). */
data class MoodBloomOverride(
  val enabled: Boolean? = null,
  val strength: Float? = null,
  val threshold: Float? = null,
  val radius: Float? = null,
)

/** Partial procedural sky override layered onto baseline sky (`mood.sky`). */
data class SkyOverride(
  val mode: SkyMode? = null,
  val clouds: Float? = null,
  val iblNeutrality: Float? = null,
  val iblGroundLift: Float? = null,
)

/** Partial distance fog override layered onto baseline fog (`mood.fog`). */
data class FogOverride(
  val type: FogType? = null,
  val color: String? = null,
  val near: Float? = null,
  val far: Float? = null,
  val density: Float? = null,
  val autoMatchHorizon: Boolean? = null,
)

/** Immutable baseline snapshot captured once per punctual light prior to mood modulation. */
data class LightBaseline(
  val intensity: Float,
  val color: FloatArray,
  val decay: Float? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is LightBaseline) return false
    return intensity == other.intensity && color.contentEquals(other.color) && decay == other.decay
  }

  override fun hashCode(): Int {
    var result = intensity.hashCode()
    result = 31 * result + color.contentHashCode()
    result = 31 * result + (decay?.hashCode() ?: 0)
    return result
  }
}

/** Resolved effective punctual light properties for an active mood (zero-drift over baseline). */
data class ResolvedLightState(
  val intensity: Float,
  val color: FloatArray,
  val decay: Float? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is ResolvedLightState) return false
    return intensity == other.intensity && color.contentEquals(other.color) && decay == other.decay
  }

  override fun hashCode(): Int {
    var result = intensity.hashCode()
    result = 31 * result + color.contentHashCode()
    result = 31 * result + (decay?.hashCode() ?: 0)
    return result
  }
}

/**
 * Declarative lighting mood preset overriding physical time-of-day defaults (custom dusk/twilight
 * sky & sun colors, punctual light decay, ground bounce toggle, glass reflection attenuation,
 * lamp/emissive scaling, exposure, per-role light overrides, and layered bloom/sky/fog overrides).
 */
data class MoodPreset(
  val name: String? = null,
  val timeOfDay: Double? = null,
  val sunAzimuth: Double? = null,
  val daylightLamps: DaylightLampsMode? = null,
  val sunColor: FloatArray? = null,
  val skyZenithColor: FloatArray? = null,
  val skyHorizonColor: FloatArray? = null,
  val groundColor: FloatArray? = null,
  val sunIntensity: Float? = null,
  val sunIntensityScale: Float? = null,
  val ambientIntensity: Float? = null,
  val ambientScale: Float? = null,
  val hemisphereIntensity: Float? = null,
  val bounceOff: Boolean? = null,
  val lightDecay: Float? = null,
  val lampIntensityScale: Float? = null,
  val emissiveScale: Float? = null,
  val glassEnvAttenuation: Float? = null,
  val exposure: Float? = null,
  val roleOverrides: Map<String, MoodLightOverride> = emptyMap(),
  /** When `true` and `bloom == null`, explicitly disables bloom for this mood (`bloom: null`). */
  val hasBloomOverride: Boolean = false,
  val bloom: MoodBloomOverride? = null,
  val sky: SkyOverride? = null,
  /** When `true` and `fog == null`, explicitly suppresses fog for this mood (`fog: null`). */
  val hasFogOverride: Boolean = false,
  val fog: FogOverride? = null,
  /** Optional symbolic solar event name (e.g. `"sunset"`) dynamically re-solved against [SolarOptions]. */
  val timeOfDayEvent: String? = null,
  /** Optional per-mood `MOZ_lightmap` intensity scale (`0..10`, default `1`). */
  val lightMapIntensityScale: Float? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is MoodPreset) return false
    fun arrEq(a: FloatArray?, b: FloatArray?) =
      (a == null && b == null) || (a != null && b != null && a.contentEquals(b))
    return name == other.name &&
      timeOfDay == other.timeOfDay &&
      sunAzimuth == other.sunAzimuth &&
      daylightLamps == other.daylightLamps &&
      arrEq(sunColor, other.sunColor) &&
      arrEq(skyZenithColor, other.skyZenithColor) &&
      arrEq(skyHorizonColor, other.skyHorizonColor) &&
      arrEq(groundColor, other.groundColor) &&
      sunIntensity == other.sunIntensity &&
      sunIntensityScale == other.sunIntensityScale &&
      ambientIntensity == other.ambientIntensity &&
      ambientScale == other.ambientScale &&
      hemisphereIntensity == other.hemisphereIntensity &&
      bounceOff == other.bounceOff &&
      lightDecay == other.lightDecay &&
      lampIntensityScale == other.lampIntensityScale &&
      emissiveScale == other.emissiveScale &&
      glassEnvAttenuation == other.glassEnvAttenuation &&
      exposure == other.exposure &&
      roleOverrides == other.roleOverrides &&
      (hasBloomOverride || bloom != null) == (other.hasBloomOverride || other.bloom != null) &&
      bloom == other.bloom &&
      sky == other.sky &&
      (hasFogOverride || fog != null) == (other.hasFogOverride || other.fog != null) &&
      fog == other.fog &&
      timeOfDayEvent == other.timeOfDayEvent &&
      lightMapIntensityScale == other.lightMapIntensityScale
  }

  override fun hashCode(): Int {
    var result = name?.hashCode() ?: 0
    result = 31 * result + (timeOfDay?.hashCode() ?: 0)
    result = 31 * result + (sunAzimuth?.hashCode() ?: 0)
    result = 31 * result + (daylightLamps?.hashCode() ?: 0)
    result = 31 * result + (sunColor?.contentHashCode() ?: 0)
    result = 31 * result + (skyZenithColor?.contentHashCode() ?: 0)
    result = 31 * result + (skyHorizonColor?.contentHashCode() ?: 0)
    result = 31 * result + (groundColor?.contentHashCode() ?: 0)
    result = 31 * result + (sunIntensity?.hashCode() ?: 0)
    result = 31 * result + (sunIntensityScale?.hashCode() ?: 0)
    result = 31 * result + (ambientIntensity?.hashCode() ?: 0)
    result = 31 * result + (ambientScale?.hashCode() ?: 0)
    result = 31 * result + (hemisphereIntensity?.hashCode() ?: 0)
    result = 31 * result + (bounceOff?.hashCode() ?: 0)
    result = 31 * result + (lightDecay?.hashCode() ?: 0)
    result = 31 * result + (lampIntensityScale?.hashCode() ?: 0)
    result = 31 * result + (emissiveScale?.hashCode() ?: 0)
    result = 31 * result + (glassEnvAttenuation?.hashCode() ?: 0)
    result = 31 * result + (exposure?.hashCode() ?: 0)
    result = 31 * result + roleOverrides.hashCode()
    result = 31 * result + (hasBloomOverride || bloom != null).hashCode()
    result = 31 * result + (bloom?.hashCode() ?: 0)
    result = 31 * result + (sky?.hashCode() ?: 0)
    result = 31 * result + (hasFogOverride || fog != null).hashCode()
    result = 31 * result + (fog?.hashCode() ?: 0)
    result = 31 * result + (timeOfDayEvent?.hashCode() ?: 0)
    result = 31 * result + (lightMapIntensityScale?.hashCode() ?: 0)
    return result
  }
}

/** Evaluated physical solar & sky lighting state for a given hour + azimuth + optional mood preset. */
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
  val hemisphereIntensity: Float = 0.9f * ambientIntensity,
  val bounceOff: Boolean = false,
  val lightDecay: Float? = null,
  val lampIntensityScale: Float = 1.0f,
  val emissiveScale: Float = 1.0f,
  val glassEnvAttenuation: Float = 1.0f,
  val exposure: Float? = null,
  val solarElevationDeg: Double = elevationDeg,
  val solarAzimuthDeg: Double = sunAzimuthDeg,
  val sunDirection: FloatArray = lightDirection,
  val sunColorTempK: Double = 5750.0,
  val sunsetGlow: Float = 0.0f,
  val fogHorizonColor: FloatArray = skyHorizonColor,
  val autoLampFactor: Float = 0.0f,
  val skyAmbientFactor: Float = 1.0f,
  val lightMapIntensityScale: Float = 1.0f,
)

/**
 * Cross-platform physical time-of-day solar model and daylight-dependent lamp
 * switching controller mirroring `three-live/src/daylight.ts` and
 * `DaylightController.swift`.
 */
class DaylightController {
  var timeOfDay: Double? = null
    private set
  /** Active symbolic solar event name (e.g. `"sunset"`), re-solved automatically on [setSolarOptions]. */
  var activeTimeOfDayEvent: String? = null
    private set
  var sunAzimuthDeg: Double = 145.0
    private set
  var daylightLamps: DaylightLampsMode = DaylightLampsMode.AUTO
    private set
  var sceneMoods: Map<String, MoodPreset> = emptyMap()
    private set
  var activeMood: MoodPreset? = null
    private set
  private var activeMoodRaw: String? = null
  private var timeOfDayRaw: String? = null
  private var _skyOptions: SkyOptions? = null
  val skyOptions: SkyOptions?
    get() = _skyOptions
  private var _solarOptions: SolarOptions? = null
  val solarOptions: SolarOptions?
    get() = _solarOptions
  private var _fogOptions: FogOptions? = null
  private var _sceneFogOptions: FogOptions? = null
  private var _hasExplicitFogOverride: Boolean = false
  private var _explicitFogOverride: FogOverride? = null
  val fogOptions: FogOptions?
    get() = _fogOptions

  /** True whenever daylight is active via `timeOfDay`, procedural `skyOptions`, or `solarOptions.timeOfDay`. */
  val isActive: Boolean
    get() =
      timeOfDay != null ||
        _skyOptions != null ||
        _solarOptions?.timeOfDay != null ||
        _solarOptions?.timeOfDayEvent != null

  private fun isExplicitOff(value: String?): Boolean {
    val lower = value?.trim()?.lowercase(Locale.ROOT) ?: return false
    return lower == "off" || lower == "none" || lower == "false"
  }

  fun setTimeOfDay(value: String?) {
    val evKey = isSolarEventName(value)
    timeOfDayRaw = value?.trim()?.takeIf { it.isNotEmpty() }
    timeOfDay = parseTimeOfDay(value, _solarOptions)
    if (timeOfDay == null) {
      activeTimeOfDayEvent = null
      activeMood = null
      activeMoodRaw = null
    } else {
      if (isExplicitOff(activeMoodRaw)) activeMoodRaw = null
      activeTimeOfDayEvent = evKey
      activeMood = activeMood?.copy(timeOfDay = null, timeOfDayEvent = null)
    }
  }

  /**
   * Sets a symbolic solar event shortcut (e.g. `"sunset"`, `"golden-hour"`, `"blue-hour"`),
   * dynamically re-solved whenever [setSolarOptions] updates latitude or date.
   */
  fun setTimeOfDayEvent(event: String?) {
    setTimeOfDay(event)
  }

  fun setTimeOfDay(hour: Double?) {
    activeTimeOfDayEvent = null
    timeOfDay = if (hour == null || !hour.isFinite()) null else wrap24(hour)
    timeOfDayRaw = timeOfDay?.toString()
    if (timeOfDay == null) {
      activeMood = null
      activeMoodRaw = null
    } else {
      if (isExplicitOff(activeMoodRaw)) activeMoodRaw = null
      activeMood = activeMood?.copy(timeOfDay = null, timeOfDayEvent = null)
    }
  }

  fun setSceneMoods(moods: Map<String, MoodPreset>) {
    val out = LinkedHashMap<String, MoodPreset>()
    for ((k, v) in moods) {
      if (out.size >= 32) break
      val key = normalizeMoodKey(k)
      if (key.isNotEmpty() && key != "off" && key != "none" && key != "false") {
        out[key] = v
      }
    }
    sceneMoods = out
    activeMoodRaw?.let { setMood(it) }
  }

  fun loadSceneMoodsFromGltfJson(gltfJson: String) {
    val root = MiniJson.asMap(MiniJson.parse(gltfJson))
    val merged = LinkedHashMap<String, MoodPreset>()
    val asset = MiniJson.asMap(root?.get("asset"))
    val extras = MiniJson.asMap(asset?.get("extras"))
    val xr = MiniJson.asMap(extras?.get("xr"))
    val moodsRaw = MiniJson.asMap(xr?.get("moods"))
    if (moodsRaw != null) {
      merged.putAll(parseMoodCatalog(moodsRaw))
    }
    val scenes = MiniJson.asList(root?.get("scenes"))
    if (!scenes.isNullOrEmpty()) {
      val rawIdx = (root?.get("scene") as? Number)?.toDouble()
      val sIdx =
        if (
          rawIdx != null &&
            rawIdx.isFinite() &&
            rawIdx == kotlin.math.floor(rawIdx) &&
            rawIdx >= 0.0 &&
            rawIdx < scenes.size.toDouble()
        ) {
          rawIdx.toInt()
        } else {
          0
        }
      val sXr = MiniJson.asMap(MiniJson.asMap(MiniJson.asMap(scenes[sIdx])?.get("extras"))?.get("xr"))
      val sMoodsRaw = MiniJson.asMap(sXr?.get("moods"))
      if (sMoodsRaw != null) {
        merged.putAll(parseMoodCatalog(sMoodsRaw))
      }
    }
    setSceneMoods(merged)
  }

  fun setMood(value: String?) {
    timeOfDayRaw = null
    activeMoodRaw = value
    if (value == null) {
      activeMood = null
      activeTimeOfDayEvent = null
      timeOfDay = null
      return
    }
    val lower = value.trim().lowercase(Locale.ROOT)
    if (lower.isEmpty() || lower == "off" || lower == "none" || lower == "false") {
      activeMoodRaw = if (lower.isEmpty()) null else lower
      activeMood = null
      activeTimeOfDayEvent = null
      timeOfDay = null
      return
    }
    val preset = parseMoodPreset(value, sceneMoods)
    activeMood = preset
    activeTimeOfDayEvent = preset?.timeOfDayEvent
    if (preset == null) {
      // Retain activeMoodRaw for deferred replay when setSceneMoods() runs after setMood();
      // resolvedActiveMoodName() gates on activeMood != null so unresolved names never take effect.
      timeOfDay = null
    } else {
      val resolved =
        preset.timeOfDayEvent?.let { resolveSolarEventTime(it, _solarOptions) } ?: preset.timeOfDay
      if (resolved != null) {
        timeOfDay = resolved
      } else if (timeOfDay == null) {
        timeOfDay = 12.0
      }
    }
  }

  fun setMood(preset: MoodPreset?) {
    timeOfDayRaw = null
    activeMoodRaw = null
    activeMood = preset
    activeTimeOfDayEvent = preset?.timeOfDayEvent
    if (preset == null) {
      timeOfDay = null
    } else {
      val resolved =
        preset.timeOfDayEvent?.let { resolveSolarEventTime(it, _solarOptions) } ?: preset.timeOfDay
      if (resolved != null) {
        timeOfDay = resolved
      } else if (timeOfDay == null) {
        timeOfDay = 12.0
      }
    }
  }

  val availableMoods: List<String>
    get() {
      val out =
        ArrayList<String>(
          listOf(
            "dawn",
            "sunrise",
            "morning",
            "day",
            "noon",
            "midday",
            "afternoon",
            "golden-hour",
            "sunset",
            "blue-hour",
            "dusk",
            "night",
            "midnight",
          ),
        )
      for (k in sceneMoods.keys.sorted()) {
        if (!out.contains(k)) out.add(k)
      }
      return out
    }

  fun setSunAzimuth(deg: Double) {
    sunAzimuthDeg = parseSunAzimuth(deg, 145.0)
    activeMood = activeMood?.copy(sunAzimuth = null)
  }

  fun setDaylightLamps(mode: DaylightLampsMode) {
    daylightLamps = mode
    activeMood = activeMood?.copy(daylightLamps = null)
  }

  fun setDaylightLamps(mode: String?) {
    setDaylightLamps(parseDaylightLampsMode(mode))
  }

  fun setSkyOptions(opts: SkyOptions?) {
    _skyOptions = opts
  }

  fun setSolarOptions(opts: SolarOptions?) {
    _solarOptions = opts
    val ev = activeTimeOfDayEvent ?: activeMood?.timeOfDayEvent
    if (ev != null) {
      resolveSolarEventTime(ev, opts)?.let { timeOfDay = it }
    }
  }

  fun setFogOptions(opts: FogOptions?) {
    _sceneFogOptions = opts
    _fogOptions =
      if (_hasExplicitFogOverride) {
        mergeMoodFog(_sceneFogOptions, true, _explicitFogOverride)
      } else {
        opts
      }
  }

  fun setFog(raw: String?) {
    val s = raw?.trim()
    if (s.isNullOrEmpty()) {
      _hasExplicitFogOverride = false
      _explicitFogOverride = null
      _fogOptions = _sceneFogOptions
      return
    }
    val parsed = parseMoodFogOverride(s, lenient = true)
    if (parsed.first) {
      _hasExplicitFogOverride = true
      _explicitFogOverride = parsed.second
      _fogOptions = mergeMoodFog(_sceneFogOptions, true, parsed.second)
    } else {
      _hasExplicitFogOverride = false
      _explicitFogOverride = null
      _fogOptions = _sceneFogOptions
    }
  }

  /**
   * Evaluates the current solar/sky state, or `null` when `timeOfDay` (and sky/solar) are off.
   * Supports live scrubbing and automatically re-solves any active symbolic solar event.
   */
  fun evaluate(): DaylightState? {
    val eventHour = (activeTimeOfDayEvent ?: activeMood?.timeOfDayEvent)?.let {
      resolveSolarEventTime(it, _solarOptions)
    }
    val sceneSolarHour =
      _solarOptions?.timeOfDayEvent?.let { resolveSolarEventTime(it, _solarOptions) }
        ?: _solarOptions?.timeOfDay
    val h =
      eventHour
        ?: timeOfDay
        ?: if (_skyOptions != null || sceneSolarHour != null) {
          sceneSolarHour ?: 12.0
        } else {
          return null
        }
    return evaluateDaylightState(h, sunAzimuthDeg, activeMood, _solarOptions)
  }

  /**
   * Computes effective decoupled `MOZ_lightmap` intensity for the active daylight state
   * (returns clamped unscaled [baseIntensity] when daylight is inactive).
   */
  fun effectiveLightmapIntensity(baseIntensity: Double, role: LightMapRole): Double {
    val base = if (baseIntensity.isFinite() && baseIntensity > 0.0) baseIntensity else 0.0
    val state = evaluate() ?: return base
    val mode = activeMood?.daylightLamps ?: daylightLamps
    return computeEffectiveLightmapIntensity(
      baseIntensity = base,
      role = role,
      skyAmbientFactor = state.skyAmbientFactor.toDouble(),
      autoLampFactor = state.autoLampFactor.toDouble(),
      daylightLampsMode = mode,
      moodScale = state.lightMapIntensityScale.toDouble(),
    )
  }

  /** Returns effective sky options with active `mood.sky` merged onto baseline `skyOptions`. */
  fun effectiveSkyOptions(): SkyOptions? = mergeMoodSky(_skyOptions, activeMood?.sky)

  /** Returns effective fog options with active `mood.fog` merged onto baseline `fogOptions` (`null` suppresses). */
  fun effectiveFogOptions(): FogOptions? {
    val mood = activeMood ?: return _fogOptions
    return mergeMoodFog(_fogOptions, mood.hasFogOverride || mood.fog != null, mood.fog)
  }

  /** Returns effective bloom options with active `mood.bloom` merged onto immutable `baseline`. */
  fun effectiveBloomOptions(baseline: XRBloomTrait?): XRBloomTrait? {
    val mood = activeMood ?: return resolveMoodBloom(baseline, false, null)
    return resolveMoodBloom(baseline, mood.hasBloomOverride || mood.bloom != null, mood.bloom)
  }

  /**
   * Effective mood selector for `MOZ_lightmap` (`lightMapMoods`) resolution when a caller omits an
   * explicit [override]: preserves explicit `"off"`/`"none"`/`"false"` across `setSceneMoods()` and
   * scene reloads, returns the active mood/time selector when set, or `null` to allow solar-phase
   * lightmap inference.
   */
  fun effectiveLightMapMood(override: String? = null): String? {
    if (override != null) return override
    val raw = timeOfDayRaw ?: activeMoodRaw?.trim()
    if (!raw.isNullOrEmpty() && !raw.startsWith("{")) return raw
    return activeMood?.name
  }

  private fun resolvedActiveMoodName(): String? {
    val mood = activeMood ?: return null
    return activeMoodRaw?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("{") } ?: mood.name
  }

  /** Resolves a punctual light's effective `{intensity, color, decay}` from its immutable baseline. */
  fun resolveLight(
    baseline: LightBaseline,
    role: String?,
    perLightMoods: Map<String, MoodLightOverride>?,
    trait: XRLightingTrait? = null,
    isLamp: Boolean = true,
  ): ResolvedLightState {
    val state =
      evaluate()
        ?: return ResolvedLightState(baseline.intensity, baseline.color.copyOf(), baseline.decay)
    val mode = activeMood?.daylightLamps ?: daylightLamps
    val effRole = role?.trim()?.takeIf { it.isNotEmpty() } ?: trait?.role
    val effTrait = trait ?: defaultLightingTraitForRole(effRole)
    val factor = evaluateLampFactor(state.elevationDeg, mode, effTrait)
    val isSun = effRole != null && normalizeRoleKey(effRole) == "sun"
    val globalFactor = if (isLamp && !isSun) factor * state.lampIntensityScale else factor
    val globalDecay = if (isSun) null else state.lightDecay
    return Companion.resolveLight(
      baseline = baseline,
      role = effRole,
      perLightMoods = perLightMoods,
      moodName = resolvedActiveMoodName(),
      preset = activeMood,
      globalLampFactor = globalFactor,
      globalDecay = globalDecay,
    )
  }

  /**
   * Returns `true` when an authored directional light acts as a fallback sun that should be muted
   * while physical daylight is active (untagged or `role: "sun"` with no explicit mood override).
   */
  fun shouldMuteAuthoredDirectional(
    lightType: String,
    role: String?,
    perLightMoods: Map<String, MoodLightOverride>?,
    trait: XRLightingTrait? = null,
  ): Boolean {
    if (!isActive) return false
    val effRole = role?.trim()?.takeIf { it.isNotEmpty() } ?: trait?.role
    return Companion.shouldMuteAuthoredDirectional(
      lightType = lightType,
      role = effRole,
      perLightMoods = perLightMoods,
      moodName = resolvedActiveMoodName(),
      preset = activeMood,
    )
  }

  /**
   * Computes the lamp intensity multiplier (`0..10`) for a punctual light node
   * given the current `timeOfDay`, `daylightLamps` mode, and active mood overrides.
   */
  fun lampFactorFor(trait: XRLightingTrait?): Float {
    val state = evaluate() ?: return 1.0f
    val mode = activeMood?.daylightLamps ?: daylightLamps
    val factor = evaluateLampFactor(state.elevationDeg, mode, trait)
    return if (trait?.role == "sun") factor else factor * state.lampIntensityScale
  }

  /**
   * Computes target `emissiveIntensity` per mesh name across all tagged lights/fixtures.
   * When multiple fixtures target the same mesh, the maximum emissive intensity wins.
   */
  fun computeTargetMeshEmissives(
    fixtures: Collection<Pair<String, XRLightingTrait>>,
  ): Map<String, Float> {
    val state = evaluate() ?: return emptyMap()
    val mode = activeMood?.daylightLamps ?: daylightLamps
    val out = LinkedHashMap<String, Float>()
    for ((nodeName, trait) in fixtures) {
      if (trait.role == "sun") continue
      val factor = evaluateLampFactor(state.elevationDeg, mode, trait)
      val emissive = (factor * trait.emissivePeak * state.emissiveScale).toFloat()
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
        "blue-hour-morning" to 5.75,
        "sunrise" to 6.0,
        "golden-hour-morning" to 6.5,
        "morning" to 9.0,
        "day" to 12.0,
        "noon" to 12.0,
        "midday" to 12.0,
        "afternoon" to 16.5,
        "golden-hour" to 17.5,
        "golden_hour" to 17.5,
        "goldenhour" to 17.5,
        "golden-hour-evening" to 17.5,
        "sunset" to 18.0,
        "blue-hour" to 18.2,
        "blue_hour" to 18.2,
        "bluehour" to 18.2,
        "blue-hour-evening" to 18.2,
        "dusk" to 18.25,
        "twilight" to 18.25,
        "night" to 22.5,
        "midnight" to 0.0,
      )

    private fun wrap24(x: Double): Double = ((x % 24.0) + 24.0) % 24.0

    /** Returns the canonical solar event key if [raw] matches a supported solar event name. */
    fun isSolarEventName(raw: String?): String? {
      if (raw == null) return null
      val key =
        when (val k = normalizeMoodKey(raw)) {
          "goldenhour" -> "golden-hour"
          "bluehour" -> "blue-hour"
          "goldenhour-morning" -> "golden-hour-morning"
          "goldenhour-evening" -> "golden-hour-evening"
          "bluehour-morning" -> "blue-hour-morning"
          "bluehour-evening" -> "blue-hour-evening"
          else -> k
        }
      return if (PRESETS.containsKey(key)) key else null
    }

    /**
     * Continuous C1 Tanner/Planckian correlated color temperature (`1000..40000 K`) to linear
     * sRGB `DoubleArray(3)` in `[0, 1]`. Mirrors `daylight.ts::kelvinToLinearRgb`.
     */
    fun kelvinToLinearRgb(kelvin: Double): DoubleArray {
      val k = if (kelvin.isFinite()) max(1000.0, min(40000.0, kelvin)) else 5750.0
      val t = k / 100.0
      val rLo = 1.0
      val gLo = clamp01((99.4708025861 * ln(t) - 161.1195681661) / 255.0)
      val bLo =
        if (t <= 19.0) {
          0.0
        } else {
          clamp01((138.5177312231 * ln(t - 10.0) - 305.0447927307) / 255.0) *
            smoothstep(19.0, 20.5, t)
        }
      fun lin(c: Double): Double {
        val x = clamp01(c)
        return if (x <= 0.04045) x / 12.92 else ((x + 0.055) / 1.055).pow(2.4)
      }
      if (t <= 64.0) {
        return doubleArrayOf(lin(rLo), lin(gLo), lin(bLo))
      }
      val rHi = clamp01((329.698727446 * (t - 60.0).pow(-0.1332047592)) / 255.0)
      val gHi = clamp01((288.1221695283 * (t - 60.0).pow(-0.0755148492)) / 255.0)
      val bHi = 1.0
      val w = smoothstep(64.0, 68.0, t)
      return doubleArrayOf(
        lin(rLo + (rHi - rLo) * w),
        lin(gLo + (gHi - gLo) * w),
        lin(bLo + (bHi - bLo) * w),
      )
    }

    // Physical solar-elevation knots (strictly ascending deg):
    // [elev, zR,zG,zB, hR,hG,hB, gR,gG,gB, sunCCT_K, sunIntensity, ambientIntensity]
    private val SOLAR_ELEVATION_KNOTS: Array<DoubleArray> =
      arrayOf(
        doubleArrayOf(-18.0, 0.02, 0.03, 0.08, 0.04, 0.06, 0.12, 0.03, 0.03, 0.05, 1850.0, 0.00, 0.10),
        doubleArrayOf(-12.0, 0.04, 0.07, 0.17, 0.09, 0.12, 0.24, 0.05, 0.05, 0.08, 1850.0, 0.00, 0.14),
        doubleArrayOf(-6.0, 0.09, 0.16, 0.36, 0.34, 0.28, 0.42, 0.08, 0.08, 0.11, 1850.0, 0.00, 0.24),
        doubleArrayOf(-2.0, 0.16, 0.25, 0.48, 0.78, 0.42, 0.28, 0.12, 0.11, 0.12, 1850.0, 0.00, 0.36),
        doubleArrayOf(0.0, 0.20, 0.32, 0.56, 0.92, 0.49, 0.28, 0.15, 0.13, 0.13, 1850.0, 0.18, 0.45),
        doubleArrayOf(3.0, 0.24, 0.41, 0.69, 0.94, 0.60, 0.36, 0.20, 0.18, 0.16, 2800.0, 0.78, 0.58),
        doubleArrayOf(6.0, 0.27, 0.48, 0.78, 0.91, 0.70, 0.49, 0.24, 0.22, 0.20, 3600.0, 1.38, 0.70),
        doubleArrayOf(15.0, 0.31, 0.56, 0.89, 0.81, 0.83, 0.88, 0.30, 0.28, 0.26, 4800.0, 2.25, 0.90),
        doubleArrayOf(35.0, 0.32, 0.58, 0.92, 0.76, 0.86, 0.96, 0.32, 0.30, 0.28, 5650.0, 2.72, 0.99),
        doubleArrayOf(65.0, 0.30, 0.57, 0.94, 0.74, 0.86, 0.97, 0.33, 0.31, 0.29, 6050.0, 2.80, 1.00),
        doubleArrayOf(90.0, 0.28, 0.56, 0.95, 0.73, 0.86, 0.98, 0.33, 0.31, 0.29, 6200.0, 2.82, 1.00),
      )

    /**
     * Evaluates pure, deterministic, C1-continuous physical solar & sky lighting solely from
     * solar elevation ([elevationDeg] clamped to `[-90, 90]`).
     * Mirrors `daylight.ts::evaluateSolarElevationLighting` 1:1.
     */
    fun evaluateSolarElevationLighting(elevationDeg: Double): SolarElevationLighting {
      val e = if (elevationDeg.isFinite()) max(-90.0, min(90.0, elevationDeg)) else 45.0
      val knots = SOLAR_ELEVATION_KNOTS
      val last = knots.size - 1
      var i = 0
      if (e >= knots[last][0]) {
        i = last - 1
      } else if (e > knots[0][0]) {
        while (i < last - 1 && e > knots[i + 1][0]) {
          i++
        }
      }
      val a = knots[i]
      val b = knots[i + 1]
      val u = smoothstep(a[0], b[0], e)
      fun mixK(k: Int): Double = a[k] + (b[k] - a[k]) * u
      val skyZenith = doubleArrayOf(mixK(1), mixK(2), mixK(3))
      val skyHorizon = doubleArrayOf(mixK(4), mixK(5), mixK(6))
      val groundColor = doubleArrayOf(mixK(7), mixK(8), mixK(9))
      val sunColorTempK = mixK(10)
      val sunColor = kelvinToLinearRgb(sunColorTempK)
      val sunIntensity =
        when {
          e <= -1.5 -> 0.0
          e < 0.0 -> 0.18 * smoothstep(-1.5, 0.0, e)
          else -> mixK(11)
        }
      val sunsetGlow = smoothstep(-14.0, -1.0, e) * (1.0 - smoothstep(4.0, 22.0, e))
      val ambientIntensity = mixK(12)
      val hemisphereIntensity = 0.9 * ambientIntensity
      val skyAmbientFactor = 0.06 + 0.94 * smoothstep(-12.0, 20.0, e)
      val autoLampFactor = smoothstep(10.0, -4.0, e)
      return SolarElevationLighting(
        elevationDeg = e,
        skyZenith = skyZenith,
        skyHorizon = skyHorizon,
        groundColor = groundColor,
        fogHorizonColor = skyHorizon.copyOf(),
        sunColorTempK = sunColorTempK,
        sunColor = sunColor,
        sunIntensity = sunIntensity,
        sunsetGlow = sunsetGlow,
        ambientIntensity = ambientIntensity,
        hemisphereIntensity = hemisphereIntensity,
        skyAmbientFactor = skyAmbientFactor,
        autoLampFactor = autoLampFactor,
      )
    }

    private fun spencerDeclEq(doy: Int, hour: Double): Pair<Double, Double> {
      val g = (2.0 * PI / 365.0) * ((doy - 1).toDouble() + (hour - 12.0) / 24.0)
      val eq =
        229.18 *
          (0.000075 +
            0.001868 * cos(g) -
            0.032077 * sin(g) -
            0.014615 * cos(2.0 * g) -
            0.040849 * sin(2.0 * g))
      val decl =
        0.006918 -
          0.399912 * cos(g) +
          0.070257 * sin(g) -
          0.006758 * cos(2.0 * g) +
          0.000907 * sin(2.0 * g) -
          0.002697 * cos(3.0 * g) +
          0.00148 * sin(3.0 * g)
      return eq to decl
    }

    /**
     * Analytically solves daily solar event clock hours in `[0, 24)` matching
     * [computeSolarPosition] (Spencer/NOAA ephemeris) with 1-step refinement and
     * polar-day/polar-night classification. Mirrors `daylight.ts::solveSolarEvents`.
     */
    fun solveSolarEvents(
      latitudeDeg: Double,
      date: String? = null,
      northYawDeg: Double = 0.0,
      longitudeDeg: Double = 0.0,
      tzOffsetHours: Double? = null,
    ): SolarEvents {
      val rad = PI / 180.0
      val lat = if (latitudeDeg.isFinite()) max(-90.0, min(90.0, latitudeDeg)) else 0.0
      val lon = if (longitudeDeg.isFinite()) max(-180.0, min(180.0, longitudeDeg)) else 0.0
      val tz =
        if (tzOffsetHours != null && tzOffsetHours.isFinite()) {
          max(-14.0, min(14.0, tzOffsetHours))
        } else {
          lon / 15.0
        }
      val ny = parseSunAzimuth(northYawDeg, 0.0)
      val doy = dayOfYear(date)
      val sinLat = sin(lat * rad)
      val cosLat = cos(lat * rad)

      val (eq0, _) = spencerDeclEq(doy, 12.0)
      val noon0 = wrap24((720.0 - 4.0 * lon - eq0 + 60.0 * tz) / 60.0)
      val (eqN, declN) = spencerDeclEq(doy, noon0)
      val solarNoonHours = wrap24((720.0 - 4.0 * lon - eqN + 60.0 * tz) / 60.0)
      val solarMidnightHours = wrap24(solarNoonHours + 12.0)
      val sinD = sin(declN)
      val cosD = cos(declN)
      val maxElevationDeg = asin(max(-1.0, min(1.0, sinLat * sinD + cosLat * cosD))) / rad
      val minElevationDeg = asin(max(-1.0, min(1.0, sinLat * sinD - cosLat * cosD))) / rad

      val sinRise = sin(-0.833 * rad)
      val denom = cosLat * cosD
      val cosRise =
        if (abs(denom) < 1e-12) {
          if (sinLat * sinD >= sinRise) -2.0 else 2.0
        } else {
          (sinRise - sinLat * sinD) / denom
        }
      val polarState =
        when {
          cosRise <= -1.0 -> PolarState.POLAR_DAY
          cosRise >= 1.0 -> PolarState.POLAR_NIGHT
          else -> PolarState.NORMAL
        }
      val dayLengthHours =
        when (polarState) {
          PolarState.POLAR_DAY -> 24.0
          PolarState.POLAR_NIGHT -> 0.0
          PolarState.NORMAL -> (2.0 * acos(cosRise) / rad) / 15.0
        }

      fun solveCrossing(targetDeg: Double, rising: Boolean): Double? {
        val sinT = sin(targetDeg * rad)
        fun at(eq: Double, decl: Double): Double? {
          val d = cosLat * cos(decl)
          if (abs(d) < 1e-12) return null
          val cosHa = (sinT - sinLat * sin(decl)) / d
          if (cosHa > 1.0 || cosHa < -1.0) return null
          val haDeg = (acos(cosHa) / rad) * if (rising) -1.0 else 1.0
          return wrap24((720.0 + 4.0 * haDeg - 4.0 * lon - eq + 60.0 * tz) / 60.0)
        }
        var h = at(eqN, declN) ?: return null
        for (iter in 0 until 6) {
          val (eqI, declI) = spencerDeclEq(doy, h)
          val next = at(eqI, declI) ?: return null
          val rawDiff = abs(next - h)
          val diff = if (rawDiff > 12.0) 24.0 - rawDiff else rawDiff
          h = next
          if (diff <= 1e-5) break
        }
        val (eqV, declV) = spencerDeclEq(doy, h)
        val tst = (((h * 60.0 + eqV + 4.0 * lon - 60.0 * tz) % 1440.0) + 1440.0) % 1440.0
        val ha = (tst / 4.0 - 180.0) * rad
        val ev =
          asin(max(-1.0, min(1.0, sinLat * sin(declV) + cosLat * cos(declV) * cos(ha)))) / rad
        return if (abs(ev - targetDeg) <= 0.05) h else null
      }

      return SolarEvents(
        polarState = polarState,
        dayLengthHours = dayLengthHours,
        minElevationDeg = minElevationDeg,
        maxElevationDeg = maxElevationDeg,
        solarNoonHours = solarNoonHours,
        solarMidnightHours = solarMidnightHours,
        declinationDeg = declN / rad,
        eqTimeMinutes = eqN,
        dayOfYear = doy,
        northYawDeg = ny,
        dawn = solveCrossing(-6.0, true),
        blueHourMorning = solveCrossing(-4.5, true),
        sunrise = solveCrossing(-0.833, true),
        goldenHourMorning = solveCrossing(6.0, true),
        morning = solveCrossing(15.0, true),
        midday = solarNoonHours,
        afternoon = solveCrossing(25.0, false),
        goldenHour = solveCrossing(6.0, false),
        sunset = solveCrossing(-0.833, false),
        blueHour = solveCrossing(-4.5, false),
        dusk = solveCrossing(-6.0, false),
        night = solveCrossing(-18.0, false),
      )
    }

    /**
     * Resolves a symbolic solar event name into a clock hour in `[0, 24)`.
     * Dynamically solves against [solar] when provided, clamping uncrossed polar/white-night
     * targets to `solarMidnightHours` or `solarNoonHours` (never returns `NaN`).
     */
    fun resolveSolarEventTime(name: String, solar: SolarOptions? = null): Double? {
      val key = isSolarEventName(name) ?: return null
      if (solar == null || !solar.latitude.isFinite()) return PRESETS[key]
      val ev =
        solveSolarEvents(
          latitudeDeg = solar.latitude,
          date = solar.date,
          northYawDeg = solar.northYawDeg ?: 0.0,
          longitudeDeg = solar.longitude ?: 0.0,
          tzOffsetHours = solar.tzOffsetHours,
        )
      fun pick(v: Double?, targetDeg: Double): Double =
        v ?: if (ev.minElevationDeg >= targetDeg) ev.solarMidnightHours else ev.solarNoonHours
      return when (key) {
        "dawn" -> pick(ev.dawn, -6.0)
        "blue-hour-morning" -> pick(ev.blueHourMorning, -4.5)
        "sunrise" -> pick(ev.sunrise, -0.833)
        "golden-hour-morning" -> pick(ev.goldenHourMorning, 6.0)
        "morning" -> pick(ev.morning, 15.0)
        "midday", "noon", "day" -> ev.midday
        "afternoon" -> pick(ev.afternoon, 25.0)
        "golden-hour", "golden-hour-evening" -> pick(ev.goldenHour, 6.0)
        "sunset" -> pick(ev.sunset, -0.833)
        "blue-hour", "blue-hour-evening" -> pick(ev.blueHour, -4.5)
        "dusk", "twilight" -> pick(ev.dusk, -6.0)
        "night" -> pick(ev.night, -18.0)
        "midnight" -> ev.solarMidnightHours
        else -> PRESETS[key]
      }
    }

    /**
     * Computes effective decoupled `MOZ_lightmap` intensity for continuous solar scrubbing.
     * Mirrors `daylight.ts::computeEffectiveLightmapIntensity`.
     */
    fun computeEffectiveLightmapIntensity(
      baseIntensity: Double,
      role: LightMapRole,
      skyAmbientFactor: Double,
      autoLampFactor: Double,
      daylightLampsMode: DaylightLampsMode = DaylightLampsMode.AUTO,
      moodScale: Double? = null,
    ): Double {
      val base = if (baseIntensity.isFinite() && baseIntensity > 0.0) baseIntensity else 0.0
      val ms =
        if (moodScale != null && moodScale.isFinite() && moodScale >= 0.0) min(10.0, moodScale)
        else 1.0
      return when (role) {
        LightMapRole.SKY_AMBIENT -> {
          val sf = if (skyAmbientFactor.isFinite()) clamp01(skyAmbientFactor) else 1.0
          base * sf * ms
        }
        LightMapRole.ELECTRIC -> {
          val af = if (autoLampFactor.isFinite()) clamp01(autoLampFactor) else 0.0
          val ef =
            when (daylightLampsMode) {
              DaylightLampsMode.OFF -> 0.0
              DaylightLampsMode.ON -> 1.0
              DaylightLampsMode.AUTO, DaylightLampsMode.ALL_PUNCTUAL -> af
            }
          base * ef * ms
        }
        LightMapRole.COMBINED -> base * ms
      }
    }

    /**
     * Returns prioritized `extras.xr.lightMapMoods` candidate keys for a continuous solar state
     * (`elevationDeg`, `hour`), or an empty list during full daylight (`> 8°`) so the base
     * `MOZ_lightmap` stays bound. Mirrors `daylight.ts::inferSolarLightMapMoods`.
     */
    fun inferSolarLightMapMoods(elevationDeg: Double, hour: Double): List<String> {
      if (!elevationDeg.isFinite() || elevationDeg > 8.0) return emptyList()
      val am = wrap24(if (hour.isFinite()) hour else 12.0) < 12.0
      return when {
        elevationDeg <= -10.0 -> listOf("night", "midnight", "dusk", "blue-hour")
        elevationDeg <= -4.0 ->
          if (am) listOf("dawn", "blue-hour-morning", "blue-hour", "dusk", "night")
          else listOf("dusk", "blue-hour-evening", "blue-hour", "twilight", "night")
        elevationDeg <= 1.0 ->
          if (am) listOf("sunrise", "dawn", "dusk") else listOf("sunset", "dusk")
        am -> listOf("golden-hour-morning", "golden-hour", "sunrise")
        else -> listOf("golden-hour-evening", "golden-hour", "sunset")
      }
    }

    fun parseTimeOfDay(raw: String?, solar: SolarOptions? = null): Double? {
      if (raw == null) return null
      val s = raw.trim().lowercase(Locale.ROOT)
      if (s.isEmpty() || s == "off" || s == "none" || s == "false") return null
      resolveSolarEventTime(s, solar)?.let { return wrap24(it) }
      val n = s.toDoubleOrNull() ?: return null
      if (!n.isFinite()) return null
      return wrap24(n)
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

    private fun srgbToLinear(c: Double): Float {
      val x = clamp01(c)
      val lin = if (x <= 0.04045) x / 12.92 else ((x + 0.055) / 1.055).pow(2.4)
      return lin.toFloat()
    }

    private fun isForbiddenKey(k: String): Boolean =
      k == "__proto__" || k == "constructor" || k == "prototype"

    private fun normalizeMoodKey(raw: String): String {
      val low = raw.trim().lowercase(Locale.ROOT)
      if (isForbiddenKey(low)) return ""
      val sb = StringBuilder()
      var prevDash = false
      for (ch in low) {
        if (ch.isWhitespace() || ch == '_' || ch == '-') {
          if (!prevDash && sb.isNotEmpty()) {
            sb.append('-')
            prevDash = true
          }
        } else {
          sb.append(ch)
          prevDash = false
        }
      }
      if (sb.endsWith('-')) sb.deleteCharAt(sb.length - 1)
      val capped = sb.toString().take(64)
      return if (isForbiddenKey(capped)) "" else capped
    }

    private fun normalizeRoleKey(raw: String): String {
      val k = raw.trim().lowercase(Locale.ROOT).take(64)
      return if (k.isEmpty() || isForbiddenKey(k)) "" else k
    }

    private fun normalizeLightingRoleAlias(raw: String): String? =
      when (raw.trim().lowercase(Locale.ROOT)) {
        "interior", "interior-lamp", "interior_lamp" -> "interior-lamp"
        "exterior", "exterior-night", "exterior_night", "exterior-lamp", "exterior_lamp" ->
          "exterior-lamp"
        "task" -> "task"
        "accent" -> "accent"
        "sun" -> "sun"
        else -> null
      }

    private fun defaultLightingTraitForRole(role: String?): XRLightingTrait? {
      val canon = role?.let { normalizeLightingRoleAlias(it) } ?: return null
      return when (canon) {
        "interior-lamp" -> XRLightingTrait(role = canon, duskThreshold = 10.0, fadeWidth = 12.0, emissivePeak = 2.5)
        "exterior-lamp" -> XRLightingTrait(role = canon, duskThreshold = 2.0, fadeWidth = 8.0, emissivePeak = 3.0)
        "task" -> XRLightingTrait(role = canon, duskThreshold = 16.0, fadeWidth = 10.0, emissivePeak = 2.0)
        "accent" -> XRLightingTrait(role = canon, duskThreshold = 6.0, fadeWidth = 12.0, emissivePeak = 1.8)
        "sun" -> XRLightingTrait(role = canon, duskThreshold = 0.0, fadeWidth = 12.0, emissivePeak = 0.0)
        else -> null
      }
    }

    private fun nonNegFloat(raw: Any?, hi: Double): Float? {
      val d = (raw as? Number)?.toDouble() ?: return null
      if (!d.isFinite() || d < 0.0) return null
      return min(hi, d).toFloat()
    }

    /** Parses a single [MoodLightOverride] (rejecting negative/non-finite numbers). */
    fun parseMoodLightOverride(raw: Any?): MoodLightOverride? {
      val map = MiniJson.asMap(raw) ?: return null
      val intensity = nonNegFloat(map["intensity"], 1e6)
      val intensityScale = nonNegFloat(map["intensityScale"] ?: map["intensity_scale"], 100.0)
      val color = parseMoodColor(map["color"])
      val decay = nonNegFloat(map["decay"], 4.0)
      if (intensity == null && intensityScale == null && color == null && decay == null) return null
      return MoodLightOverride(
        intensity = intensity,
        intensityScale = intensityScale,
        color = color,
        decay = decay,
      )
    }

    /** Parses `mood.roleOverrides` / `role_overrides` (capped at 64 lowercase safe keys). */
    fun parseRoleOverrides(raw: Any?): Map<String, MoodLightOverride> {
      val map = MiniJson.asMap(raw) ?: return emptyMap()
      val out = LinkedHashMap<String, MoodLightOverride>()
      for ((k, v) in map) {
        if (isForbiddenKey(k)) continue
        val key = normalizeRoleKey(k)
        if (key.isEmpty()) continue
        if (!out.containsKey(key) && out.size >= 64) break
        val ov = parseMoodLightOverride(v) ?: continue
        out[key] = ov
      }
      return out
    }

    /** Parses per-light `userData.xr.moods` (capped at 32 normalized mood keys). */
    fun parseLightMoodOverrides(raw: Any?): Map<String, MoodLightOverride> {
      val map = MiniJson.asMap(raw) ?: return emptyMap()
      val out = LinkedHashMap<String, MoodLightOverride>()
      for ((k, v) in map) {
        if (isForbiddenKey(k)) continue
        val key = normalizeMoodKey(k)
        if (key.isEmpty() || key == "off" || key == "none" || key == "false") continue
        if (!out.containsKey(key) && out.size >= 32) break
        val ov = parseMoodLightOverride(v) ?: continue
        out[key] = ov
      }
      return out
    }

    /** Extracts normalized per-light `moods` overrides from an `extras.xr` map. */
    fun parseLightMoodOverridesFromXR(xr: Map<String, Any?>?): Map<String, MoodLightOverride> =
      if (xr == null) emptyMap() else parseLightMoodOverrides(xr["moods"])

    /** Extracts a light's role string (preserving custom roles like `"pendant"` or `"sconce"`). */
    fun parseLightRoleFromXR(xr: Map<String, Any?>?): String? {
      if (xr == null) return null
      val lightingRole = MiniJson.asMap(xr["lighting"])?.get("role")
      for (cand in listOf(xr["role"], lightingRole, xr["lightRole"], xr["emissiveRole"])) {
        if (cand is String) {
          val k = normalizeRoleKey(cand)
          if (k.isNotEmpty()) return k
        }
      }
      return null
    }

    /**
     * Parses `mood.bloom`, distinguishing invalid `(false to null)` from explicit disable
     * `(true to null)`.
     */
    fun parseMoodBloomOverride(raw: Any?): Pair<Boolean, MoodBloomOverride?> {
      if (raw == null || raw == false) return true to null
      if (raw == true) return true to MoodBloomOverride(enabled = true)
      if (raw is Number) {
        val d = raw.toDouble()
        if (!d.isFinite() || d < 0.0) return false to null
        val s = min(5.0, d).toFloat()
        return true to MoodBloomOverride(enabled = s > 0f, strength = s)
      }
      val map = MiniJson.asMap(raw) ?: return false to null
      val enabled = map["enabled"] as? Boolean
      val strength = nonNegFloat(map["strength"] ?: map["intensity"], 5.0)
      val threshold = nonNegFloat(map["threshold"], 4.0)
      val radius = nonNegFloat(map["radius"], 2.0)
      if (enabled == null && strength == null && threshold == null && radius == null) {
        return false to null
      }
      return true to
        MoodBloomOverride(
          enabled = enabled,
          strength = strength,
          threshold = threshold,
          radius = radius,
        )
    }

    /** Parses partial `mood.sky` override without injecting a default `mode`. */
    fun parseMoodSkyOverride(raw: Any?): SkyOverride? {
      if (raw is String) return parseSkyMode(raw)?.let { SkyOverride(mode = it) }
      val map = MiniJson.asMap(raw) ?: return null
      val mode = (map["mode"] as? String)?.let { parseSkyMode(it) }
      val clouds = nonNegFloat(map["clouds"] ?: map["skyClouds"] ?: map["sky_clouds"], 1.0)
      val iblNeut = nonNegFloat(map["iblNeutrality"] ?: map["ibl_neutrality"], 1.0)
      val iblLift = nonNegFloat(map["iblGroundLift"] ?: map["ibl_ground_lift"], 0.5)
      if (mode == null && clouds == null && iblNeut == null && iblLift == null) return null
      return SkyOverride(
        mode = mode,
        clouds = clouds,
        iblNeutrality = iblNeut,
        iblGroundLift = iblLift,
      )
    }

    private fun parseFogNumber(raw: Any?, hi: Double, lenient: Boolean): Float? {
      if (!lenient) return nonNegFloat(raw, hi)
      val d =
        when (raw) {
          is Number -> raw.toDouble()
          is String -> raw.trim().takeIf { it.isNotEmpty() }?.toDoubleOrNull()
          else -> null
        } ?: return null
      if (!d.isFinite()) return null
      return max(0.0, min(hi, d)).toFloat()
    }

    private fun parseMoodFogMap(
      map: Map<String, Any?>,
      lenient: Boolean = false,
    ): Pair<Boolean, FogOverride?> {
      var fogType: FogType? = null
      if (map.containsKey("type")) {
        val s = (map["type"] as? String)?.trim()?.lowercase(Locale.ROOT) ?: return false to null
        if (s == "none" || s == "off" || s == "false") return true to null
        fogType =
          when (s) {
            "linear" -> FogType.LINEAR
            "exp2" -> FogType.EXP2
            else -> return false to null
          }
      }
      val autoCol = (map["color"] as? String)?.trim()?.lowercase(Locale.ROOT) == "auto"
      val color = if (autoCol) null else normalizeFogHex(map["color"])
      val rawAh = map["autoMatchHorizon"] ?: map["auto_match_horizon"]
      val autoMatch: Boolean? = if (autoCol) true else rawAh as? Boolean
      val near = parseFogNumber(map["near"], 1e6, lenient)
      val far = parseFogNumber(map["far"], 1e6, lenient)
      val density = parseFogNumber(map["density"], 10.0, lenient)
      if (
        fogType == null &&
          color == null &&
          autoMatch == null &&
          near == null &&
          far == null &&
          density == null
      ) {
        return false to null
      }
      return true to
        FogOverride(
          type = fogType,
          color = color,
          near = near,
          far = far,
          density = density,
          autoMatchHorizon = autoMatch,
        )
    }

    private fun parseFogStringOverride(s: String): FogOverride? {
      val parts = s.split(Regex("\\s+"))
      val kind = parts[0].lowercase(Locale.ROOT)
      if (kind != "linear" && kind != "exp2") return null
      var color: String? = null
      var autoMatch: Boolean? = null
      val nums = ArrayList<Double>()
      for (i in 1 until parts.size) {
        val tok = parts[i]
        val tl = tok.lowercase(Locale.ROOT)
        if (tl == "auto" || tl == "auto-horizon") {
          autoMatch = true
          continue
        }
        if (tok.startsWith("#") || tl.startsWith("0x")) {
          val h = normalizeFogHex(tok)
          if (h != null) {
            color = h
            continue
          }
        }
        val n = tok.toDoubleOrNull()
        if (n != null && n.isFinite()) {
          nums.add(n)
        } else {
          val h = normalizeFogHex(tok)
          if (h != null) color = h
        }
      }
      if (kind == "exp2") {
        val d = nums.firstOrNull()?.let { max(0.0, min(10.0, it)).toFloat() }
        return FogOverride(
          type = FogType.EXP2,
          color = color,
          near = null,
          far = null,
          density = d,
          autoMatchHorizon = autoMatch,
        )
      }
      val near = nums.firstOrNull()?.let { max(0.0, min(1e6, it)).toFloat() }
      val far = if (nums.size > 1) max(0.0, min(1e6, nums[1])).toFloat() else null
      return FogOverride(
        type = FogType.LINEAR,
        color = color,
        near = near,
        far = far,
        density = null,
        autoMatchHorizon = autoMatch,
      )
    }

    /**
     * Parses partial `mood.fog`, distinguishing invalid `(false to null)` from explicit suppress
     * `(true to null)`.
     */
    @JvmOverloads
    fun parseMoodFogOverride(
      raw: Any?,
      lenient: Boolean = false,
    ): Pair<Boolean, FogOverride?> {
      if (raw == null || raw == false) return true to null
      if (raw is Boolean) return false to null
      val asMap = MiniJson.asMap(raw)
      if (asMap != null) return parseMoodFogMap(asMap, lenient)
      val s = (raw as? String)?.trim() ?: return false to null
      if (s.isEmpty()) return false to null
      val low = s.lowercase(Locale.ROOT)
      if (low == "none" || low == "off" || low == "false") return true to null
      if (s.startsWith("{") && s.endsWith("}")) {
        val parsed =
          try {
            MiniJson.asMap(MiniJson.parse(s))
          } catch (_: Throwable) {
            null
          } ?: return false to null
        return parseMoodFogMap(parsed, lenient)
      }
      val ov = parseFogStringOverride(s) ?: return false to null
      return true to ov
    }

    /**
     * Resolves an explicit `<three-live fog="...">` override against baseline [base] fog,
     * preserving omitted numeric/color fields from [base] while honoring explicit overrides and `"off"`.
     */
    fun resolveFogOverride(raw: Any?, base: FogOptions?): FogOptions? {
      if (raw == null) return base?.copy()
      if (raw is String && raw.trim().isEmpty()) return base?.copy()
      val parsed = parseMoodFogOverride(raw, lenient = true)
      if (!parsed.first) return base?.copy()
      return mergeMoodFog(base, true, parsed.second)
    }

    /** Layers partial `mood.sky` override onto baseline sky options without mutating [base]. */
    fun mergeMoodSky(base: SkyOptions?, override: SkyOverride?): SkyOptions? {
      if (override == null) return base?.copy()
      return SkyOptions(
        mode = override.mode ?: base?.mode ?: SkyMode.ATMOSPHERIC,
        clouds = override.clouds ?: base?.clouds,
        iblNeutrality = override.iblNeutrality ?: base?.iblNeutrality,
        iblGroundLift = override.iblGroundLift ?: base?.iblGroundLift,
      )
    }

    /** Layers partial `mood.fog` override onto baseline fog (`hasOverride && override == null` suppresses). */
    fun mergeMoodFog(
      base: FogOptions?,
      hasOverride: Boolean,
      override: FogOverride?,
    ): FogOptions? {
      if (!hasOverride) return base?.copy()
      if (override == null) return null
      val fogType =
        when {
          override.type != null -> override.type
          override.density != null && override.near == null && override.far == null -> FogType.EXP2
          (override.near != null || override.far != null) && override.density == null ->
            FogType.LINEAR
          else -> base?.type ?: FogType.LINEAR
        }
      val color = override.color ?: base?.color ?: "#dbe8f2"
      val autoMatch =
        override.autoMatchHorizon ?: if (override.color != null) false else (base?.autoMatchHorizon ?: false)
      if (fogType == FogType.EXP2) {
        val d =
          (override.density ?: base?.density)
            ?.takeIf { it.isFinite() && it >= 0f }
            ?.toDouble()
            ?.coerceIn(0.0, 10.0) ?: 0.01
        return FogOptions(
          type = FogType.EXP2,
          color = color,
          density = d.toFloat(),
          autoMatchHorizon = autoMatch,
        )
      }
      val near =
        (override.near ?: base?.near)
          ?.takeIf { it.isFinite() && it >= 0f }
          ?.toDouble()
          ?.coerceIn(0.0, 1e6) ?: 10.0
      val far =
        (override.far ?: base?.far)
          ?.takeIf { it.isFinite() && it >= 0f }
          ?.toDouble()
          ?.coerceIn(0.0, 1e6)
          ?.let { max(near + 0.01, it) } ?: max(near + 1.0, 100.0)
      return FogOptions(
        type = FogType.LINEAR,
        color = color,
        near = near.toFloat(),
        far = far.toFloat(),
        autoMatchHorizon = autoMatch,
      )
    }

    /** Resolves effective bloom from immutable [baseline] and mood bloom override. */
    fun resolveMoodBloom(
      baseline: XRBloomTrait?,
      hasOverride: Boolean,
      override: MoodBloomOverride?,
    ): XRBloomTrait? {
      val normBase =
        if (baseline != null && baseline.enabled && baseline.strength.isFinite() && baseline.strength > 0.0) {
          XRBloomTrait(
            enabled = true,
            strength = baseline.strength.coerceAtMost(5.0),
            threshold =
              baseline.threshold.takeIf { it.isFinite() && it >= 0.0 }?.coerceAtMost(4.0) ?: 0.8,
            radius = baseline.radius.takeIf { it.isFinite() && it >= 0.0 }?.coerceAtMost(2.0) ?: 0.5,
          )
        } else {
          null
        }
      if (!hasOverride) return normBase
      if (override == null || override.enabled == false) return null
      val strength =
        override.strength
          ?.takeIf { it.isFinite() && it >= 0f }
          ?.toDouble()
          ?.coerceAtMost(5.0) ?: normBase?.strength ?: 0.35
      if (strength <= 0.0) return null
      val threshold =
        override.threshold
          ?.takeIf { it.isFinite() && it >= 0f }
          ?.toDouble()
          ?.coerceAtMost(4.0) ?: normBase?.threshold ?: 0.8
      val radius =
        override.radius
          ?.takeIf { it.isFinite() && it >= 0f }
          ?.toDouble()
          ?.coerceAtMost(2.0) ?: normBase?.radius ?: 0.5
      return XRBloomTrait(
        enabled = true,
        strength = strength,
        threshold = threshold,
        radius = radius,
      )
    }

    private fun lookupRoleOverride(
      map: Map<String, MoodLightOverride>,
      role: String,
    ): MoodLightOverride? {
      val key = normalizeRoleKey(role)
      if (key.isEmpty()) return null
      map[key]?.let { return it }
      for ((k, v) in map) {
        if (normalizeRoleKey(k) == key) return v
      }
      val canon = normalizeLightingRoleAlias(key) ?: return null
      map[canon]?.let { return it }
      for ((k, v) in map) {
        if (normalizeLightingRoleAlias(normalizeRoleKey(k)) == canon) return v
      }
      return null
    }

    private fun lookupMoodLightOverride(
      map: Map<String, MoodLightOverride>,
      moodKey: String,
    ): MoodLightOverride? {
      if (moodKey.isEmpty()) return null
      map[moodKey]?.let { return it }
      for ((k, v) in map) {
        if (normalizeMoodKey(k) == moodKey) return v
      }
      return null
    }

    /**
     * Returns `true` when the active mood supplies an explicit override for this light via
     * `preset.roleOverrides[role]` or `perLightMoods[mood]`.
     */
    fun hasExplicitLightMoodOverride(
      role: String?,
      perLightMoods: Map<String, MoodLightOverride>?,
      moodName: String?,
      preset: MoodPreset?,
    ): Boolean {
      if (preset != null && preset.roleOverrides.isNotEmpty() && role != null) {
        if (lookupRoleOverride(preset.roleOverrides, role) != null) return true
      }
      if (perLightMoods != null && perLightMoods.isNotEmpty()) {
        val reqKey = moodName?.let { normalizeMoodKey(it) } ?: ""
        val presetKey = preset?.name?.let { normalizeMoodKey(it) } ?: ""
        if (reqKey.isNotEmpty() && lookupMoodLightOverride(perLightMoods, reqKey) != null) {
          return true
        }
        if (
          presetKey.isNotEmpty() &&
            presetKey != reqKey &&
            lookupMoodLightOverride(perLightMoods, presetKey) != null
        ) {
          return true
        }
      }
      return false
    }

    /**
     * Returns `true` when an authored directional light acts as a fallback sun that should be muted
     * while physical daylight is active (matches Web, Rust, and iOS).
     */
    fun shouldMuteAuthoredDirectional(
      lightType: String,
      role: String?,
      perLightMoods: Map<String, MoodLightOverride>?,
      moodName: String?,
      preset: MoodPreset?,
    ): Boolean {
      if (lightType != "directional") return false
      val norm = role?.let { normalizeRoleKey(it) } ?: ""
      if (norm.isNotEmpty() && norm != "sun" && normalizeLightingRoleAlias(norm) != "sun") {
        return false
      }
      return !hasExplicitLightMoodOverride(role, perLightMoods, moodName, preset)
    }

    /**
     * Resolves a punctual light's effective `{intensity, color, decay}` from its immutable baseline
     * snapshot, mirroring `daylight.ts::resolveEffectiveLightForMood` 1:1.
     * Precedence: `perLightMoods[mood]` > `preset.roleOverrides[role]` > global > `baseline`.
     * `intensity` replaces; else `intensityScale` multiplies `baseline.intensity` directly.
     */
    fun resolveLight(
      baseline: LightBaseline,
      role: String?,
      perLightMoods: Map<String, MoodLightOverride>?,
      moodName: String?,
      preset: MoodPreset?,
      globalLampFactor: Float = 1.0f,
      globalDecay: Float? = null,
    ): ResolvedLightState {
      val baseInt =
        if (baseline.intensity.isFinite() && baseline.intensity >= 0f) baseline.intensity else 0f
      val gFactor =
        if (globalLampFactor.isFinite() && globalLampFactor >= 0f) globalLampFactor else 1f
      var intensity = baseInt * gFactor
      var color =
        if (baseline.color.size >= 3) {
          floatArrayOf(baseline.color[0], baseline.color[1], baseline.color[2])
        } else {
          floatArrayOf(1f, 1f, 1f)
        }
      var decay: Float? =
        if (globalDecay != null && globalDecay.isFinite() && globalDecay >= 0f) {
          min(4.0f, globalDecay)
        } else {
          baseline.decay
        }

      fun applyOv(ov: MoodLightOverride) {
        val absI = ov.intensity
        val sc = ov.intensityScale
        if (absI != null && absI.isFinite() && absI >= 0f) {
          intensity = min(1e6f, absI)
        } else if (sc != null && sc.isFinite() && sc >= 0f) {
          intensity = baseInt * min(100.0f, sc)
        }
        val c = ov.color
        if (c != null && c.size >= 3) {
          color = floatArrayOf(c[0], c[1], c[2])
        }
        val d = ov.decay
        if (d != null && d.isFinite() && d >= 0f) {
          decay = min(4.0f, d)
        }
      }

      if (preset != null && preset.roleOverrides.isNotEmpty() && role != null) {
        lookupRoleOverride(preset.roleOverrides, role)?.let { applyOv(it) }
      }
      if (perLightMoods != null) {
        val reqKey = moodName?.let { normalizeMoodKey(it) } ?: ""
        val presetKey = preset?.name?.let { normalizeMoodKey(it) } ?: ""
        val ov =
          (if (reqKey.isNotEmpty()) lookupMoodLightOverride(perLightMoods, reqKey) else null)
            ?: (if (presetKey.isNotEmpty() && presetKey != reqKey) {
              lookupMoodLightOverride(perLightMoods, presetKey)
            } else {
              null
            })
        if (ov != null) applyOv(ov)
      }
      return ResolvedLightState(intensity = intensity, color = color, decay = decay)
    }

    /** Parses `#rgb` / `#rrggbb` hex (sRGB -> linear) or 3-element linear RGB list. */
    fun parseMoodColor(raw: Any?): FloatArray? {
      if (raw is String) {
        val hex = raw.trim().removePrefix("#")
        if (hex.any { ch -> !(ch in '0'..'9' || ch in 'a'..'f' || ch in 'A'..'F') }) return null
        if (hex.length == 3) {
          val r = hex.substring(0, 1).repeat(2).toIntOrNull(16) ?: return null
          val g = hex.substring(1, 2).repeat(2).toIntOrNull(16) ?: return null
          val b = hex.substring(2, 3).repeat(2).toIntOrNull(16) ?: return null
          return floatArrayOf(
            srgbToLinear(r / 255.0),
            srgbToLinear(g / 255.0),
            srgbToLinear(b / 255.0),
          )
        }
        if (hex.length == 6) {
          val r = hex.substring(0, 2).toIntOrNull(16) ?: return null
          val g = hex.substring(2, 4).toIntOrNull(16) ?: return null
          val b = hex.substring(4, 6).toIntOrNull(16) ?: return null
          return floatArrayOf(
            srgbToLinear(r / 255.0),
            srgbToLinear(g / 255.0),
            srgbToLinear(b / 255.0),
          )
        }
        return null
      }
      val list = MiniJson.asList(raw) ?: return null
      if (list.size < 3) return null
      val r = (list[0] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val g = (list[1] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val b = (list[2] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      return floatArrayOf(
        max(0.0, min(10.0, r)).toFloat(),
        max(0.0, min(10.0, g)).toFloat(),
        max(0.0, min(10.0, b)).toFloat(),
      )
    }

    private fun parseMoodMap(map: Map<String, Any?>, fallbackName: String? = null): MoodPreset {
      fun num(a: String, b: String): Double? {
        val v = map[a] ?: map[b]
        return (v as? Number)?.toDouble()?.takeIf { it.isFinite() }
      }
      fun clampF(a: String, b: String, lo: Double, hi: Double): Float? =
        num(a, b)?.let { max(lo, min(hi, it)).toFloat() }

      val name =
        (map["name"] as? String)?.trim()?.takeIf { it.isNotEmpty() }?.take(64)
          ?: fallbackName?.trim()?.takeIf { it.isNotEmpty() }?.take(64)
      val explicitEvent =
        ((map["timeOfDayEvent"] ?: map["time_of_day_event"]) as? String)?.let {
          isSolarEventName(it)
        }
      val hasTodKey = map.containsKey("timeOfDay") || map.containsKey("time_of_day")
      val todRaw = map["timeOfDay"] ?: map["time_of_day"]
      val (timeOfDay, timeOfDayEvent) =
        if (hasTodKey) {
          when (todRaw) {
            is String -> parseTimeOfDay(todRaw) to (explicitEvent ?: isSolarEventName(todRaw))
            is Number ->
              (todRaw.toDouble().takeIf { it.isFinite() }?.let { wrap24(it) }) to explicitEvent
            else -> null to explicitEvent
          }
        } else if (explicitEvent != null) {
          PRESETS[explicitEvent] to explicitEvent
        } else {
          val ev = name?.let { isSolarEventName(normalizeMoodKey(it)) }
          (ev?.let { PRESETS[it] }) to ev
        }
      val lamps =
        ((map["daylightLamps"] ?: map["daylight_lamps"]) as? String)?.let {
          parseDaylightLampsMode(it)
        }
      val bounceOff = (map["bounceOff"] ?: map["bounce_off"]) as? Boolean
      val roleOverrides = parseRoleOverrides(map["roleOverrides"] ?: map["role_overrides"])
      val (hasBloomOv, bloomOv) =
        if (map.containsKey("bloom")) parseMoodBloomOverride(map["bloom"]) else (false to null)
      val skyOv = if (map.containsKey("sky")) parseMoodSkyOverride(map["sky"]) else null
      val (hasFogOv, fogOv) =
        if (map.containsKey("fog")) parseMoodFogOverride(map["fog"]) else (false to null)
      return MoodPreset(
        name = name,
        timeOfDay = timeOfDay,
        sunAzimuth = num("sunAzimuth", "sun_azimuth")?.let { parseSunAzimuth(it) },
        daylightLamps = lamps,
        sunColor = parseMoodColor(map["sunColor"] ?: map["sun_color"]),
        skyZenithColor = parseMoodColor(map["skyZenithColor"] ?: map["sky_zenith_color"]),
        skyHorizonColor = parseMoodColor(map["skyHorizonColor"] ?: map["sky_horizon_color"]),
        groundColor = parseMoodColor(map["groundColor"] ?: map["ground_color"]),
        sunIntensity = clampF("sunIntensity", "sun_intensity", 0.0, 20.0),
        sunIntensityScale = clampF("sunIntensityScale", "sun_intensity_scale", 0.0, 5.0),
        ambientIntensity = clampF("ambientIntensity", "ambient_intensity", 0.0, 5.0),
        ambientScale = clampF("ambientScale", "ambient_scale", 0.0, 5.0),
        hemisphereIntensity = clampF("hemisphereIntensity", "hemisphere_intensity", 0.0, 5.0),
        bounceOff = bounceOff,
        lightDecay = clampF("lightDecay", "light_decay", 0.0, 4.0),
        lampIntensityScale = clampF("lampIntensityScale", "lamp_intensity_scale", 0.0, 10.0),
        emissiveScale = clampF("emissiveScale", "emissive_scale", 0.0, 10.0),
        glassEnvAttenuation = clampF("glassEnvAttenuation", "glass_env_attenuation", 0.0, 2.0),
        exposure = clampF("exposure", "exposure", 0.1, 4.0),
        roleOverrides = roleOverrides,
        hasBloomOverride = hasBloomOv,
        bloom = bloomOv,
        sky = skyOv,
        hasFogOverride = hasFogOv,
        fog = fogOv,
        timeOfDayEvent = timeOfDayEvent,
        lightMapIntensityScale =
          nonNegFloat(map["lightMapIntensityScale"] ?: map["light_map_intensity_scale"], 10.0),
      )
    }

    fun parseMoodCatalog(raw: Map<String, Any?>): Map<String, MoodPreset> {
      val out = LinkedHashMap<String, MoodPreset>()
      for ((k, v) in raw) {
        val key = normalizeMoodKey(k)
        if (key.isEmpty() || key == "off" || key == "none" || key == "false") continue
        val m = MiniJson.asMap(v) ?: continue
        if (!out.containsKey(key) && out.size >= 32) continue
        out[key] = parseMoodMap(m, k)
      }
      return out
    }

    fun parseMoodPreset(raw: String?, catalog: Map<String, MoodPreset>? = null): MoodPreset? {
      if (raw == null) return null
      val trimmed = raw.trim()
      if (trimmed.isEmpty()) return null
      val lower = trimmed.lowercase()
      if (lower == "off" || lower == "none" || lower == "false") return null
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        val m = try {
          MiniJson.asMap(MiniJson.parse(trimmed))
        } catch (_: Throwable) {
          null
        } ?: return null
        val todStr = (m["timeOfDay"] ?: m["time_of_day"]) as? String
        if (todStr != null) {
          val t = todStr.trim().lowercase()
          if (t == "off" || t == "none" || t == "false") return null
        }
        return parseMoodMap(m)
      }
      val key = normalizeMoodKey(trimmed)
      catalog?.get(key)?.let { return it }
      val hour = parseTimeOfDay(trimmed) ?: return null
      return MoodPreset(name = key, timeOfDay = hour, timeOfDayEvent = isSolarEventName(trimmed))
    }

    fun evaluateDaylightState(
      rawHour: Double,
      rawAzimuthDeg: Double = 145.0,
      preset: MoodPreset? = null,
      solar: SolarOptions? = null,
    ): DaylightState {
      val validSolar = solar?.takeIf { it.latitude.isFinite() }
      val effectiveHour =
        (if (validSolar != null) {
          preset?.timeOfDayEvent?.let { resolveSolarEventTime(it, validSolar) }
        } else {
          null
        }) ?: preset?.timeOfDay ?: rawHour
      val hour = if (effectiveHour.isFinite()) wrap24(effectiveHour) else 12.0
      val sunAzimuthDeg: Double
      val elevationDeg: Double
      val sx: Double
      val sy: Double
      val sz: Double
      if (validSolar != null) {
        val pos = computeSolarPosition(validSolar, hour)
        sunAzimuthDeg = pos.azimuthDeg
        elevationDeg = pos.elevationDeg
        sx = pos.unitDir[0]
        sy = pos.unitDir[1]
        sz = pos.unitDir[2]
      } else {
        sunAzimuthDeg = parseSunAzimuth(preset?.sunAzimuth ?: rawAzimuthDeg)
        elevationDeg = 75.0 * sin(((hour - 6.0) / 12.0) * PI)
        val elRad = elevationDeg * PI / 180.0
        val azRad = sunAzimuthDeg * PI / 180.0
        val cosEl = cos(elRad)
        sx = cosEl * sin(azRad)
        sy = sin(elRad)
        sz = cosEl * cos(azRad)
      }

      val sLen = hypot(hypot(sx, sy), sz).let { if (it > 0.0) it else 1.0 }
      val sunDirection =
        floatArrayOf((sx / sLen).toFloat(), (sy / sLen).toFloat(), (sz / sLen).toFloat())
      val isNight = elevationDeg < -4.0
      val lightDirection =
        if (sunDirection[1] >= 0f) {
          sunDirection.copyOf()
        } else {
          // Project onto the horizon preserving true solar azimuth (no 180° flip, no underground
          // light, and no nadir singularity at -90°).
          val hx = sunDirection[0].toDouble()
          val hz = sunDirection[2].toDouble()
          val hLen = hypot(hx, hz)
          if (hLen > 1e-6) {
            floatArrayOf((hx / hLen).toFloat(), 0f, (hz / hLen).toFloat())
          } else {
            floatArrayOf(0f, 0f, 1f)
          }
        }

      val solarL = evaluateSolarElevationLighting(elevationDeg)
      val nightTintColor = floatArrayOf(0.55f, 0.68f, 0.92f)
      val solarSunCol =
        floatArrayOf(
          solarL.sunColor[0].toFloat(),
          solarL.sunColor[1].toFloat(),
          solarL.sunColor[2].toFloat(),
        )
      val baseSunColor = lerpRgb(nightTintColor, solarSunCol, smoothstep(-6.0, -1.0, elevationDeg))
      // No synthetic opposite-azimuth moonlight: solarL.sunIntensity smoothly reaches 0 at <= -1.5°.
      val baseSunIntensity = solarL.sunIntensity.toFloat()
      val baseSkyZenith =
        floatArrayOf(
          solarL.skyZenith[0].toFloat(),
          solarL.skyZenith[1].toFloat(),
          solarL.skyZenith[2].toFloat(),
        )
      val baseSkyHorizon =
        floatArrayOf(
          solarL.skyHorizon[0].toFloat(),
          solarL.skyHorizon[1].toFloat(),
          solarL.skyHorizon[2].toFloat(),
        )
      val baseGround =
        floatArrayOf(
          solarL.groundColor[0].toFloat(),
          solarL.groundColor[1].toFloat(),
          solarL.groundColor[2].toFloat(),
        )
      val baseAmbient = solarL.ambientIntensity.toFloat()

      val bounceOff = preset?.bounceOff ?: false
      val sunColor = preset?.sunColor?.copyOf() ?: baseSunColor
      val sunScale = (preset?.sunIntensityScale ?: 1.0f).takeIf { it.isFinite() }?.coerceAtLeast(0f) ?: 0f
      val sunIntensity =
        ((preset?.sunIntensity ?: baseSunIntensity).takeIf { it.isFinite() }?.coerceAtLeast(0f)
          ?: 0f) * sunScale
      val skyZenithColor = preset?.skyZenithColor?.copyOf() ?: baseSkyZenith
      val skyHorizonColor = preset?.skyHorizonColor?.copyOf() ?: baseSkyHorizon
      val groundColor =
        preset?.groundColor?.copyOf() ?: if (bounceOff) floatArrayOf(0f, 0f, 0f) else baseGround
      val ambientIntensity = (preset?.ambientIntensity ?: baseAmbient) * (preset?.ambientScale ?: 1.0f)
      val hemisphereIntensity =
        preset?.hemisphereIntensity ?: if (bounceOff) 0f else 0.9f * ambientIntensity
      val lightDecay = preset?.lightDecay
      val lampIntensityScale = preset?.lampIntensityScale ?: 1.0f
      val emissiveScale = preset?.emissiveScale ?: 1.0f
      val glassEnvAttenuation = preset?.glassEnvAttenuation ?: 1.0f
      val exposure = preset?.exposure
      val lightMapIntensityScale = preset?.lightMapIntensityScale ?: 1.0f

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
        hemisphereIntensity = hemisphereIntensity,
        bounceOff = bounceOff,
        lightDecay = lightDecay,
        lampIntensityScale = lampIntensityScale,
        emissiveScale = emissiveScale,
        glassEnvAttenuation = glassEnvAttenuation,
        exposure = exposure,
        solarElevationDeg = elevationDeg,
        solarAzimuthDeg = sunAzimuthDeg,
        sunDirection = sunDirection,
        sunColorTempK = solarL.sunColorTempK,
        sunsetGlow = solarL.sunsetGlow.toFloat(),
        fogHorizonColor = skyHorizonColor.copyOf(),
        autoLampFactor = solarL.autoLampFactor.toFloat(),
        skyAmbientFactor = solarL.skyAmbientFactor.toFloat(),
        lightMapIntensityScale = lightMapIntensityScale,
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

      if (trait != null) {
        val half = max(0.25, trait.fadeWidth * 0.5)
        return smoothstep(trait.duskThreshold + half, trait.duskThreshold - half, elevationDeg)
          .toFloat()
      }
      if (mode == DaylightLampsMode.ALL_PUNCTUAL) {
        return smoothstep(10.0, -4.0, elevationDeg).toFloat()
      }
      return 1.0f
    }

    private fun skyHash3(ix: Int, iy: Int, iz: Int): Double {
      var h = (ix * 374761393) + (iy * 668265263) + (iz * 2147483647)
      h = (h xor (h ushr 13)) * 1274126177
      val u = (h xor (h ushr 16)).toLong() and 0xffffffffL
      return u.toDouble() / 4294967295.0
    }

    private fun skyNoise3(x: Double, y: Double, z: Double): Double {
      val cx = if (x.isFinite()) floor(x).coerceIn(-1e6, 1e6) else 0.0
      val cy = if (y.isFinite()) floor(y).coerceIn(-1e6, 1e6) else 0.0
      val cz = if (z.isFinite()) floor(z).coerceIn(-1e6, 1e6) else 0.0
      val ix = cx.toInt()
      val iy = cy.toInt()
      val iz = cz.toInt()
      val fx = if (x.isFinite()) x - cx else 0.0
      val fy = if (y.isFinite()) y - cy else 0.0
      val fz = if (z.isFinite()) z - cz else 0.0
      val ux = fx * fx * (3.0 - 2.0 * fx)
      val uy = fy * fy * (3.0 - 2.0 * fy)
      val uz = fz * fz * (3.0 - 2.0 * fz)
      fun lx(dy: Int, dz: Int): Double {
        val a = skyHash3(ix, iy + dy, iz + dz)
        return a + (skyHash3(ix + 1, iy + dy, iz + dz) - a) * ux
      }
      val n0 = lx(0, 0) + (lx(1, 0) - lx(0, 0)) * uy
      val n1 = lx(0, 1) + (lx(1, 1) - lx(0, 1)) * uy
      return n0 + (n1 - n0) * uz
    }

    /**
     * Evaluates linear RGB procedural sky dome radiance along `(dx, dy, dz)` for a given
     * [DaylightState] and optional [SkyOptions] (`GRADIENT`/`ATMOSPHERIC`/`TWILIGHT` plus
     * seamless 3D fBM clouds). Mirrors `renderEquirectangularSkyRGBA` in `daylight.ts`.
     */
    fun evaluateSkyDomeColor(
      dx: Double,
      dy: Double,
      dz: Double,
      state: DaylightState,
      sky: SkyOptions? = null,
    ): FloatArray {
      val len = hypot(hypot(dx, dy), dz).let { if (it > 0.0) it else 1.0 }
      val nx = dx / len
      val ny = dy / len
      val nz = dz / len

      val mode = sky?.mode ?: SkyMode.GRADIENT
      val clouds = sky?.clouds?.takeIf { it.isFinite() }?.toDouble()?.coerceIn(0.0, 1.0) ?: 0.0
      val elev = state.elevationDeg
      val glow =
        if (state.sunsetGlow.isFinite()) clamp01(state.sunsetGlow.toDouble())
        else smoothstep(-14.0, -1.0, elev) * (1.0 - smoothstep(4.0, 22.0, elev))
      val dayW = smoothstep(-6.0, -1.0, elev)
      val dirVis = smoothstep(-2.0, 0.5, elev)
      val sDir = state.sunDirection
      val sHLen = hypot(sDir[0].toDouble(), sDir[2].toDouble())
      val hlx = if (sHLen > 1e-6) sDir[0].toDouble() / sHLen else 1.0
      val hlz = if (sHLen > 1e-6) sDir[2].toDouble() / sHLen else 0.0
      val nHLen = hypot(nx, nz)
      val cpx = if (nHLen > 1e-6) nx / nHLen else 1.0
      val spz = if (nHLen > 1e-6) nz / nHLen else 0.0
      val azAlign = if (nHLen > 1e-6) max(0.0, cpx * hlx + spz * hlz) else 0.0

      if (sky == null || (mode == SkyMode.GRADIENT && clouds <= 0.0)) {
        val ay = if (ny < 0.0) 0.0 else ny
        var base =
          if (ny < 0.0) state.skyHorizonColor.copyOf()
          else lerpRgb(state.skyHorizonColor, state.skyZenithColor, clamp01(ny).pow(0.55))
        if (glow > 1e-4) {
          val gw = (1.0 - ay).pow(4.0) * glow * (0.15 + 0.85 * azAlign.pow(1.5)) * 0.45
          base = lerpRgb(base, floatArrayOf(0.98f, 0.48f, 0.24f), gw)
        }
        if (ny < 0.0) {
          val g = smoothstep(0.0, 0.25, -ny)
          return lerpRgb(base, state.groundColor, g)
        }
        val ld = state.lightDirection
        val sunDot = nx * ld[0] + ny * ld[1] + nz * ld[2]
        val clampedDot = max(0.0, sunDot)
        val halo = clampedDot.pow(24.0 - 10.0 * dayW) * (0.25 + 0.20 * dayW)
        val disc = smoothstep(0.9992, 0.99985, sunDot) * (1.2 + 3.3 * dayW)
        val boost = ((halo + disc) * dirVis).toFloat()
        return floatArrayOf(
          base[0] + state.sunColor[0] * boost,
          base[1] + state.sunColor[1] * boost,
          base[2] + state.sunColor[2] * boost,
        )
      }

      fun mix(a: Double, b: Double, t: Double): Double = a + (b - a) * t

      val ld = state.lightDirection
      val lLen = hypot(hypot(ld[0].toDouble(), ld[1].toDouble()), ld[2].toDouble()).let {
        if (it > 0.0) it else 1.0
      }
      val ldx = ld[0].toDouble() / lLen
      val ldy = ld[1].toDouble() / lLen
      val ldz = ld[2].toDouble() / lLen
      val warmH = 1.0 - smoothstep(0.0, 32.0, max(0.0, elev))
      val twilightFade =
        if (elev.isFinite()) smoothstep(-12.0, -6.0, elev) else if (state.isNight) 0.0 else 1.0
      val twi =
        when (mode) {
          SkyMode.TWILIGHT -> twilightFade
          SkyMode.ATMOSPHERIC -> glow * 0.78
          SkyMode.GRADIENT -> glow
        }
      val gg = 0.78 - 0.06 * dayW

      val gnd = ny < 0.0
      val ay = if (gnd) 0.0 else ny
      val gb = if (gnd) smoothstep(0.0, 0.25, -ny) else 0.0
      val zt = if (gnd) 0.0 else ay.pow(if (mode == SkyMode.GRADIENT) 0.55 else 0.48)
      val hc = state.skyHorizonColor
      val zc = state.skyZenithColor
      val gc = state.groundColor
      val sc = state.sunColor
      var r = if (gnd) hc[0].toDouble() else mix(hc[0].toDouble(), zc[0].toDouble(), zt)
      var g = if (gnd) hc[1].toDouble() else mix(hc[1].toDouble(), zc[1].toDouble(), zt)
      var b = if (gnd) hc[2].toDouble() else mix(hc[2].toDouble(), zc[2].toDouble(), zt)
      val sd = nx * ldx + ny * ldy + nz * ldz
      val cd = max(0.0, sd)
      val belt = (1.0 - ay).pow(4.0) * twi
      if (mode != SkyMode.GRADIENT) {
        val mid =
          if (mode == SkyMode.TWILIGHT) {
            exp(-((ay - 0.24) / 0.16).pow(2.0)) * 0.45 * twilightFade
          } else {
            0.0
          }
        if (mid > 0.0) {
          r = mix(r, 0.36, mid)
          g = mix(g, 0.22, mid)
          b = mix(b, 0.48, mid)
        }
        if (!gnd && (mode != SkyMode.TWILIGHT || twilightFade < 1.0)) {
          val haze =
            exp(-ny * 3.4) * 0.22 * (if (mode == SkyMode.TWILIGHT) 1.0 - twilightFade else 1.0)
          r = mix(r, hc[0].toDouble(), haze)
          g = mix(g, hc[1].toDouble(), haze)
          b = mix(b, hc[2].toDouble(), haze)
        }
        if (belt > 1e-4) {
          val bw = belt * (0.35 + 0.65 * azAlign.pow(1.5)) * 0.65
          r = mix(r, if (mode == SkyMode.TWILIGHT) 0.98 else 0.96, bw)
          g = mix(g, if (mode == SkyMode.TWILIGHT) 0.44 else 0.58, bw)
          b = mix(b, if (mode == SkyMode.TWILIGHT) 0.24 else 0.32, bw)
        }
      } else if (belt > 1e-4) {
        val bw = belt * (0.15 + 0.85 * azAlign.pow(1.5)) * 0.45
        r = mix(r, 0.98, bw)
        g = mix(g, 0.48, bw)
        b = mix(b, 0.24, bw)
      }
      if (gnd) {
        r = mix(r, gc[0].toDouble(), gb)
        g = mix(g, gc[1].toDouble(), gb)
        b = mix(b, gc[2].toDouble(), gb)
      }
      val boostFade = smoothstep(-0.08, 0.04, ny) * dirVis
      if (boostFade > 0.0) {
        val boost =
          if (mode == SkyMode.GRADIENT) {
            cd.pow(24.0 - 10.0 * dayW) * (0.25 + 0.20 * dayW) +
              smoothstep(0.9992, 0.99985, sd) * (1.2 + 3.3 * dayW)
          } else {
            val dn = max(1e-6, 1.0 + gg * gg - 2.0 * gg * sd)
            ((1.0 - gg * gg) / (dn * sqrt(dn))) * (0.025 + (0.03 + 0.05 * warmH) * dayW) +
              cd.pow(48.0 - 16.0 * dayW) * (0.18 + 0.20 * dayW) +
              smoothstep(0.9985, 0.9996, sd) * (1.4 + 3.1 * dayW)
          }
        r += sc[0].toDouble() * boost * boostFade
        g += sc[1].toDouble() * boost * boostFade
        b += sc[2].toDouble() * boost * boostFade
      }
      if (!gnd && clouds > 0.0 && ny > 0.01) {
        val cf = smoothstep(0.03, 0.25, ny)
        if (cf > 0.0) {
          val cProj = 1.85 / (ny + 0.28)
          val px = nx * cProj + 4.2
          val py = ny * 1.4 - 1.7
          val pz = nz * cProj + 8.5
          val fv =
            0.57 * skyNoise3(px, py, pz) +
              0.29 * skyNoise3(px * 2.03 + 11.3, py * 2.03 - 5.7, pz * 2.03 + 3.1) +
              0.14 * skyNoise3(px * 4.07 - 7.9, py * 4.07 + 13.4, pz * 4.07 - 9.2)
          val lo = 0.74 - clouds * 0.48
          val mk = smoothstep(lo, lo + 0.26, fv) * cf * min(1.0, clouds * 1.15)
          if (mk > 1e-4) {
            val sv = cd.pow(6.0) * (0.12 + 0.30 * dayW)
            val lb = 0.16 + 0.70 * dayW
            r = mix(r, lb * (0.45 * hc[0] + 0.55 * sc[0]) + sc[0] * sv, mk)
            g = mix(g, lb * (0.45 * hc[1] + 0.55 * sc[1]) + sc[1] * sv, mk)
            b = mix(b, lb * (0.45 * hc[2] + 0.55 * sc[2]) + sc[2] * sv, mk)
          }
        }
      }
      return floatArrayOf(r.toFloat(), g.toFloat(), b.toFloat())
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
      glassEnvAttenuation: Float = 1.0f,
    ): Float? {
      val dlScale: Float? =
        daylightAmbientIntensity
          ?.takeIf { it.isFinite() }
          ?.let { max(0.0, min(5.0, it.toDouble())).toFloat() }
      val glassAtten: Float =
        if (glassEnvAttenuation.isFinite()) {
          max(0.0, min(2.0, glassEnvAttenuation.toDouble())).toFloat()
        } else {
          1.0f
        }
      val metal = if (metallic.isFinite()) clamp01(metallic.toDouble()).toFloat() else 0f
      if (explicitEnvMapIntensity != null && explicitEnvMapIntensity.isFinite()) {
        val base = max(0f, explicitEnvMapIntensity)
        val atten = if (!transparent && metal > 0.1f) 1.0f else glassAtten
        return if (dlScale != null) base * dlScale * atten else base
      }
      val orig = if (origEnvMapIntensity.isFinite()) max(0f, origEnvMapIntensity) else 1.0f
      val cc = if (clearcoat.isFinite()) clamp01(clearcoat.toDouble()).toFloat() else 0f
      val isGlass = isReflectiveClearcoatGlass(transparent, cc, roughness)
      if (dlScale != null) {
        return if (isGlass) orig * (1.0f + 0.35f * cc) * dlScale * glassAtten else null
      }
      if (dielecEnv != null && dielecEnv.isFinite()) {
        if (isGlass) {
          val factor = max(dielecEnv, 1.0f + 0.35f * cc)
          return orig * factor
        }
        if (!transparent && metal > 0.1f) {
          val factor = dielecEnv + (1.05f - dielecEnv) * metal.toDouble().pow(0.65).toFloat()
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
        daylightAmbientIntensity
          ?.takeIf { it.isFinite() }
          ?.let { max(0.0, min(5.0, it.toDouble())).toFloat() }
          ?: 1.0f
      val effClearcoat = clamp01((cc * min(1.0f, target)).toDouble()).toFloat()
      val ratio = min(2.0f, target / sceneEnv)
      val effSpecular = clamp01((0.5f * ratio * dlScale).toDouble()).toFloat()
      return floatArrayOf(effClearcoat, effSpecular)
    }

    /** Minimum directional `sunIntensity` considered active for lighting and shadow casting. */
    const val SUN_ACTIVE_EPS: Float = 1e-4f

    /** Returns true when a directional solar/mood light intensity is active (`> 1e-4f`). */
    fun isDirectionalSunActive(sunIntensity: Float): Boolean =
      sunIntensity.isFinite() && sunIntensity > SUN_ACTIVE_EPS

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

    // ---- Geographic Solar Position, Neutral IBL & Distance Fog (P3 Parity) ----

    /**
     * Converts an ISO `"YYYY-MM-DD"` date string or numeric day-of-year (`1..366`) into a
     * 1-based day of year. Defaults to `172` (June 21).
     */
    fun dayOfYear(date: String?): Int {
      val s = date?.trim() ?: return 172
      if (s.isEmpty()) return 172
      val parts = s.split('-')
      if (
        parts.size == 3 &&
          parts[0].length == 4 &&
          parts[1].length == 2 &&
          parts[2].length == 2 &&
          parts.all { p -> p.all { it in '0'..'9' } }
      ) {
        val y = parts[0].toIntOrNull() ?: return 172
        val m = parts[1].toIntOrNull() ?: return 172
        val d = parts[2].toIntOrNull() ?: return 172
        if (m !in 1..12) return 172
        val leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
        val lens = intArrayOf(31, if (leap) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
        if (d !in 1..lens[m - 1]) return 172
        var sum = d
        for (i in 0 until m - 1) sum += lens[i]
        return sum
      }
      val n = s.toDoubleOrNull()
      if (n != null && n.isFinite()) {
        return max(1.0, min(366.0, n)).roundToInt()
      }
      return 172
    }

    /**
     * Computes geographic solar position using Spencer (1971) / NOAA fractional-year ephemeris.
     * Matches TS `computeSolarPosition`, Rust `compute_solar_position`, and Swift to < 0.01°.
     */
    fun computeSolarPosition(opts: SolarOptions, rawTimeOfDay: Double): SolarPosition {
      val latDeg = if (opts.latitude.isFinite()) max(-90.0, min(90.0, opts.latitude)) else 0.0
      val lonDeg =
        opts.longitude?.takeIf { it.isFinite() }?.let { max(-180.0, min(180.0, it)) } ?: 0.0
      val doy = dayOfYear(opts.date)
      val hour = if (rawTimeOfDay.isFinite()) ((rawTimeOfDay % 24.0) + 24.0) % 24.0 else 12.0
      val tz =
        opts.tzOffsetHours?.takeIf { it.isFinite() }?.let { max(-14.0, min(14.0, it)) }
          ?: (lonDeg / 15.0)
      val northYaw =
        opts.northYawDeg?.takeIf { it.isFinite() }?.let { ((it % 360.0) + 360.0) % 360.0 } ?: 0.0

      val gamma = (2.0 * PI / 365.0) * ((doy - 1).toDouble() + (hour - 12.0) / 24.0)
      val cg = cos(gamma)
      val sg = sin(gamma)
      val c2 = cos(2.0 * gamma)
      val s2 = sin(2.0 * gamma)
      val c3 = cos(3.0 * gamma)
      val s3 = sin(3.0 * gamma)

      val eqTime =
        229.18 * (0.000075 + 0.001868 * cg - 0.032077 * sg - 0.014615 * c2 - 0.040849 * s2)
      val decl =
        0.006918 - 0.399912 * cg + 0.070257 * sg - 0.006758 * c2 + 0.000907 * s2 -
          0.002697 * c3 + 0.00148 * s3

      val tst = hour * 60.0 + eqTime + 4.0 * lonDeg - 60.0 * tz
      val ha = (tst / 4.0 - 180.0) * PI / 180.0
      val latR = latDeg * PI / 180.0
      val sinLat = sin(latR)
      val cosLat = cos(latR)
      val sinDecl = sin(decl)
      val cosDecl = cos(decl)

      val sinEl = max(-1.0, min(1.0, sinLat * sinDecl + cosLat * cosDecl * cos(ha)))
      val elR = asin(sinEl)
      val azR = atan2(-sin(ha) * cosDecl, cosLat * sinDecl - sinLat * cosDecl * cos(ha))
      val azimuthDeg = (((azR * 180.0 / PI) % 360.0) + 360.0) % 360.0
      val phi = (azimuthDeg + northYaw) * PI / 180.0
      val cosEl = cos(elR)
      val ux = cosEl * sin(phi)
      val uy = sinEl
      val uz = -cosEl * cos(phi)
      val len = sqrt(ux * ux + uy * uy + uz * uz).let { if (it > 0.0) it else 1.0 }

      return SolarPosition(
        elevationDeg = elR * 180.0 / PI,
        azimuthDeg = azimuthDeg,
        declinationDeg = decl * 180.0 / PI,
        eqTimeMinutes = eqTime,
        dayOfYear = doy,
        unitDir = doubleArrayOf(ux / len, uy / len, uz / len),
      )
    }

    /**
     * Desaturates linear RGB sky radiance toward Rec. 709 luma by [neutrality] (`0..1`) while
     * preserving ground-hemisphere hue (scaled by `1 - groundFactor` across the horizon blend when
     * [isGround] is true), and lifts dark ground samples by [groundLift] (`0..0.5`) without
     * stripping their hue.
     */
    fun neutralizeSkyRgb(
      r: Double,
      g: Double,
      b: Double,
      neutrality: Double,
      groundLift: Double = 0.0,
      isGround: Boolean = false,
      groundFactor: Double = 1.0,
    ): DoubleArray {
      val n = if (neutrality.isFinite()) clamp01(neutrality) else 0.0
      val gl = if (groundLift.isFinite()) max(0.0, min(0.5, groundLift)) else 0.0
      val gf = if (isGround && groundFactor.isFinite()) clamp01(groundFactor) else 0.0
      val sn = n * (1.0 - gf)
      val luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      var or = r + (luma - r) * sn
      var og = g + (luma - g) * sn
      var ob = b + (luma - b) * sn
      if (gf > 0.0 && gl > 0.0) {
        val amt = gl * gf
        val baseL = max(0.55, luma)
        if (luma > 1e-6) {
          val s = 1.0 + (baseL / luma - 1.0) * amt
          or *= s
          og *= s
          ob *= s
        } else {
          or += (baseL - or) * amt
          og += (baseL - og) * amt
          ob += (baseL - ob) * amt
        }
      }
      return doubleArrayOf(or, og, ob)
    }

    /** Parses a `<three-live sky="...">` mode string. */
    fun parseSkyMode(raw: String?): SkyMode? =
      when (raw?.trim()?.lowercase(Locale.ROOT)) {
        "gradient" -> SkyMode.GRADIENT
        "atmospheric" -> SkyMode.ATMOSPHERIC
        "twilight" -> SkyMode.TWILIGHT
        else -> null
      }

    private fun hexByte(v: Int): String {
      val digits = "0123456789abcdef"
      val c = v.coerceIn(0, 255)
      return "${digits[(c ushr 4) and 0xf]}${digits[c and 0xf]}"
    }

    private fun normalizeFogHex(raw: Any?): String? {
      if (raw is String) {
        val t = raw.trim().lowercase(Locale.ROOT)
        val h =
          when {
            t.startsWith("#") -> t.substring(1)
            t.startsWith("0x") -> t.substring(2)
            else -> t
          }
        if (h.any { ch -> !(ch in '0'..'9' || ch in 'a'..'f') }) return null
        if (h.length == 3) return "#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}"
        if (h.length == 6) return "#$h"
        return null
      }
      if (raw is Number) {
        val d = raw.toDouble()
        if (!d.isFinite()) return null
        val u = max(0.0, min(16_777_215.0, d)).roundToInt()
        return "#${hexByte((u ushr 16) and 0xff)}${hexByte((u ushr 8) and 0xff)}${hexByte(u and 0xff)}"
      }
      val list = MiniJson.asList(raw) ?: return null
      if (list.size < 3) return null
      val a = (list[0] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val b = (list[1] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val c = (list[2] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val scale = if (a > 1.0 || b > 1.0 || c > 1.0) 1.0 else 255.0
      return "#${hexByte(max(0.0, min(255.0, a * scale)).roundToInt())}" +
        "${hexByte(max(0.0, min(255.0, b * scale)).roundToInt())}" +
        "${hexByte(max(0.0, min(255.0, c * scale)).roundToInt())}"
    }

    private fun parseFogMap(map: Map<String, Any?>): FogOptions? {
      val rawType = (map["type"] as? String)?.trim()?.lowercase(Locale.ROOT) ?: ""
      if (rawType == "none" || rawType == "off" || rawType == "false") return null
      val fogType =
        when (rawType) {
          "linear" -> FogType.LINEAR
          "exp2" -> FogType.EXP2
          "" ->
            if (map.containsKey("density") && !map.containsKey("near") && !map.containsKey("far")) {
              FogType.EXP2
            } else {
              FogType.LINEAR
            }
          else -> return null
        }
      val autoCol = (map["color"] as? String)?.trim()?.lowercase(Locale.ROOT) == "auto"
      val color = normalizeFogHex(map["color"]) ?: "#dbe8f2"
      val autoMatch =
        autoCol || (map["autoMatchHorizon"] ?: map["auto_match_horizon"]) == true
      if (fogType == FogType.EXP2) {
        val d = (map["density"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: 0.01
        return FogOptions(
          type = FogType.EXP2,
          color = color,
          density = max(0.0, min(10.0, d)).toFloat(),
          autoMatchHorizon = autoMatch,
        )
      }
      val near =
        (map["near"] as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
          max(0.0, min(1e6, it))
        } ?: 10.0
      val far =
        (map["far"] as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
          max(near + 0.01, min(1e6, it))
        } ?: max(near + 1.0, 100.0)
      return FogOptions(
        type = FogType.LINEAR,
        color = color,
        near = near.toFloat(),
        far = far.toFloat(),
        autoMatchHorizon = autoMatch,
      )
    }

    /**
     * Parses `<three-live fog="...">` strings (`"linear #dbe8f2 65 240"`, `"exp2 #dbe8f2 0.008"`,
     * `"none"`, JSON object) or a parsed JSON map from `extras.xr.fog`.
     */
    fun parseFog(raw: Any?): FogOptions? {
      val asMap = MiniJson.asMap(raw)
      if (asMap != null) return parseFogMap(asMap)
      val s = (raw as? String)?.trim() ?: return null
      if (s.isEmpty()) return null
      val low = s.lowercase(Locale.ROOT)
      if (low == "none" || low == "off" || low == "false") return null
      if (s.startsWith("{") && s.endsWith("}")) {
        val parsed =
          try {
            MiniJson.asMap(MiniJson.parse(s))
          } catch (_: Throwable) {
            null
          } ?: return null
        return parseFogMap(parsed)
      }
      val parts = s.split(Regex("\\s+"))
      val kind = parts[0].lowercase(Locale.ROOT)
      if (kind != "linear" && kind != "exp2") return null
      var color = "#dbe8f2"
      var autoMatch = false
      val nums = ArrayList<Double>()
      for (i in 1 until parts.size) {
        val tok = parts[i]
        val tl = tok.lowercase(Locale.ROOT)
        if (tl == "auto" || tl == "auto-horizon") {
          autoMatch = true
          continue
        }
        if (tok.startsWith("#") || tl.startsWith("0x")) {
          val h = normalizeFogHex(tok)
          if (h != null) {
            color = h
            continue
          }
        }
        val n = tok.toDoubleOrNull()
        if (n != null && n.isFinite()) {
          nums.add(n)
        } else {
          val h = normalizeFogHex(tok)
          if (h != null) color = h
        }
      }
      if (kind == "exp2") {
        val d = max(0.0, min(10.0, nums.getOrElse(0) { 0.01 })).toFloat()
        return FogOptions(type = FogType.EXP2, color = color, density = d, autoMatchHorizon = autoMatch)
      }
      val near = max(0.0, min(1e6, nums.getOrElse(0) { 10.0 }))
      val far = if (nums.size > 1) max(near + 0.01, min(1e6, nums[1])) else max(near + 1.0, 100.0)
      return FogOptions(
        type = FogType.LINEAR,
        color = color,
        near = near.toFloat(),
        far = far.toFloat(),
        autoMatchHorizon = autoMatch,
      )
    }

    /** Parses scene-level `extras.xr.fog`. */
    fun parseFogFromXR(xr: Map<String, Any?>?): FogOptions? = parseFog(xr?.get("fog"))

    /** Parses scene-level `extras.xr.sky`. */
    fun parseSkyFromXR(xr: Map<String, Any?>?): SkyOptions? {
      val raw = xr?.get("sky") ?: return null
      if (raw is String) return parseSkyMode(raw)?.let { SkyOptions(mode = it) }
      val m = MiniJson.asMap(raw) ?: return null
      val mode =
        if (m.containsKey("mode")) {
          parseSkyMode(m["mode"] as? String) ?: return null
        } else {
          SkyMode.ATMOSPHERIC
        }
      fun clampOpt(lo: Double, hi: Double, vararg keys: String): Float? {
        for (k in keys) {
          val v = (m[k] as? Number)?.toDouble()
          if (v != null && v.isFinite()) return max(lo, min(hi, v)).toFloat()
        }
        return null
      }
      return SkyOptions(
        mode = mode,
        clouds = clampOpt(0.0, 1.0, "clouds", "skyClouds", "sky_clouds"),
        iblNeutrality = clampOpt(0.0, 1.0, "iblNeutrality", "ibl_neutrality"),
        iblGroundLift = clampOpt(0.0, 0.5, "iblGroundLift", "ibl_ground_lift"),
      )
    }

    /** Parses scene-level `extras.xr.solar`. */
    fun parseSolarFromXR(xr: Map<String, Any?>?): SolarOptions? {
      val m = MiniJson.asMap(xr?.get("solar")) ?: return null
      val lat = (m["latitude"] as? Number)?.toDouble()?.takeIf { it.isFinite() } ?: return null
      val lon =
        (m["longitude"] as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let {
          max(-180.0, min(180.0, it))
        }
      val dateRaw = m["date"]
      val date =
        when (dateRaw) {
          is String -> dateRaw.trim().takeIf { it.isNotEmpty() }
          is Number ->
            dateRaw.toDouble().takeIf { it.isFinite() }?.let {
              max(1.0, min(366.0, it)).roundToInt().toString()
            }
          else -> null
        }
      val tz =
        ((m["tzOffsetHours"] ?: m["tz_offset_hours"] ?: m["tzOffset"]) as? Number)
          ?.toDouble()
          ?.takeIf { it.isFinite() }
          ?.let { max(-14.0, min(14.0, it)) }
      val ny =
        ((m["northYawDeg"] ?: m["north_yaw_deg"] ?: m["northYaw"]) as? Number)
          ?.toDouble()
          ?.takeIf { it.isFinite() }
          ?.let { parseSunAzimuth(it, 0.0) }
      val baseSolar =
        SolarOptions(
          latitude = max(-90.0, min(90.0, lat)),
          longitude = lon,
          date = date,
          timeOfDay = null,
          tzOffsetHours = tz,
          northYawDeg = ny,
        )
      val todRaw = m["timeOfDay"] ?: m["time_of_day"]
      val (tod, todEvent) =
        when (todRaw) {
          is String -> parseTimeOfDay(todRaw, baseSolar) to isSolarEventName(todRaw)
          is Number -> (todRaw.toDouble().takeIf { it.isFinite() }?.let { wrap24(it) }) to null
          else -> null to null
        }
      return baseSolar.copy(timeOfDay = tod, timeOfDayEvent = todEvent)
    }

    /** Computes analytic distance fog blend factor in `[0, 1]`. */
    fun fogFactor(fog: FogOptions, distance: Float): Float {
      if (!distance.isFinite() || distance <= 0f) return 0f
      if (fog.type == FogType.EXP2) {
        val rawD = fog.density?.takeIf { it.isFinite() }?.toDouble() ?: 0.01
        val d = max(0.0, min(10.0, rawD))
        val x = d * distance.toDouble()
        return clamp01(1.0 - exp(-(x * x))).toFloat()
      }
      val near = max(0.0, min(1e6, fog.near?.takeIf { it.isFinite() }?.toDouble() ?: 10.0))
      val rawFar = fog.far?.takeIf { it.isFinite() }?.toDouble() ?: max(near + 1.0, 100.0)
      val far = max(near + 0.01, min(1e6, rawFar))
      return clamp01((distance.toDouble() - near) / max(0.01, far - near)).toFloat()
    }
  }
}
