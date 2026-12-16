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
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Cross-platform `max-dpr` render-scale cap policy (parity with `<three-live max-dpr>`). */
object RenderScalePolicy {
  const val DEFAULT_MAX_DPR: Double = 2.0
  const val MIN_MAX_DPR: Double = 0.5
  const val MAX_MAX_DPR: Double = 4.0

  /** Clamps a requested `max-dpr` value to `[0.5, 4.0]`, falling back to `2.0` for non-finite input. */
  @JvmStatic
  fun clampMaxDpr(raw: Double): Double {
    if (!raw.isFinite() || raw <= 0.0) return DEFAULT_MAX_DPR
    return max(MIN_MAX_DPR, min(MAX_MAX_DPR, raw))
  }

  /** Effective device pixel ratio given the display's native density and [maxDpr]. */
  @JvmStatic
  @JvmOverloads
  fun effectiveDpr(deviceDpr: Double, maxDpr: Double = DEFAULT_MAX_DPR): Double {
    val native = if (deviceDpr.isFinite() && deviceDpr > 0.0) deviceDpr else 1.0
    return min(native, clampMaxDpr(maxDpr))
  }

  /** Normalized `[0.25, 1.0]` resolution scale ratio relative to native display density. */
  @JvmStatic
  @JvmOverloads
  fun renderScaleFactor(deviceDpr: Double, maxDpr: Double = DEFAULT_MAX_DPR): Double {
    val native = if (deviceDpr.isFinite() && deviceDpr > 0.0) deviceDpr else 1.0
    val ratio = effectiveDpr(native, maxDpr) / native
    return max(0.25, min(1.0, ratio))
  }

  /** Minimum automatic directional shadow normal bias (meters). */
  const val MIN_AUTO_SHADOW_NORMAL_BIAS: Float = 0.001f

  /**
   * Maximum automatic directional shadow normal bias (meters). Capped at 20 mm so large
   * architectural/outdoor lots stay well below standard 44 mm exterior doors.
   */
  const val MAX_AUTO_SHADOW_NORMAL_BIAS: Float = 0.02f

  /** Maximum explicit authored `extras.shadow.normalBias` (meters). */
  const val MAX_EXPLICIT_SHADOW_NORMAL_BIAS: Float = 0.2f

  /**
   * Computes a texel-scaled, bounded directional shadow `normalBias` in meters (parity with Web
   * `computeDirectionalShadowNormalBias`, Rust, and iOS).
   */
  @JvmStatic
  @JvmOverloads
  fun computeDirectionalShadowNormalBias(
    frustumHalfExtent: Float,
    mapSize: Int,
    explicitNormalBias: Float? = null,
  ): Float {
    if (explicitNormalBias != null && explicitNormalBias.isFinite()) {
      return explicitNormalBias.coerceIn(0f, MAX_EXPLICIT_SHADOW_NORMAL_BIAS)
    }
    val half = if (frustumHalfExtent.isFinite() && frustumHalfExtent > 0f) frustumHalfExtent else 1f
    val size = (if (mapSize > 0) mapSize.coerceIn(256, 4096) else 1024).toFloat()
    val texelSize = (2f * half) / size
    return (texelSize * 0.85f).coerceIn(MIN_AUTO_SHADOW_NORMAL_BIAS, MAX_AUTO_SHADOW_NORMAL_BIAS)
  }

  /**
   * Converts the bounded world-space directional shadow normal bias (meters) into Filament's
   * texel-space `LightManager.ShadowOptions.normalBias` so large outdoor lots cannot leak sunlight
   * through thin doors/walls via a hardcoded 1-texel offset.
   */
  @JvmStatic
  @JvmOverloads
  fun computeFilamentTexelNormalBias(
    frustumHalfExtent: Float,
    mapSize: Int,
    explicitNormalBias: Float? = null,
  ): Float {
    val half = if (frustumHalfExtent.isFinite() && frustumHalfExtent > 0f) frustumHalfExtent else 1f
    val clampedSize = if (mapSize > 0) mapSize.coerceIn(256, 4096) else 1024
    val texelSize = (2f * half) / clampedSize.toFloat()
    val hasExplicit = explicitNormalBias != null && explicitNormalBias.isFinite()
    val worldBias = computeDirectionalShadowNormalBias(half, clampedSize, explicitNormalBias)
    val maxTexels = if (hasExplicit) 2.0f else 1.0f
    return (worldBias / texelSize).coerceIn(0f, maxTexels)
  }

  /**
   * Always `false`: Filament uses `ShadowType.PCF` or `ShadowType.PCSS` (never VSM) to avoid
   * Chebyshev light bleeding from distant occluders through closed doors and interior walls.
   */
  @JvmStatic
  fun shadowModeUsesVsm(mode: String?): Boolean = false

  /** Soft PCF filter radius in texels (parity with Web `resolveShadowFilterConfig`). */
  @JvmStatic
  fun shadowModePcfRadius(mode: String?): Float =
    when (mode?.trim()?.lowercase(Locale.US)) {
      "off" -> 0f
      "pcf" -> 1f
      "pcss" -> 3.5f
      else -> 2f
    }

  /** Default anisotropic texture filtering cap (parity with `<three-live texture-anisotropy="8">`). */
  const val DEFAULT_TEXTURE_ANISOTROPY: Int = 8
  /** Minimum anisotropic texture filtering cap (`1` disables anisotropic filtering). */
  const val MIN_TEXTURE_ANISOTROPY: Int = 1
  /** Maximum anisotropic texture filtering cap across platforms. */
  const val MAX_TEXTURE_ANISOTROPY: Int = 16

  /** Clamps a requested `texture-anisotropy` integer to `[1, 16]`, falling back to `8` for `<= 0`. */
  @JvmStatic
  fun clampTextureAnisotropy(raw: Int): Int {
    if (raw <= 0) return DEFAULT_TEXTURE_ANISOTROPY
    return raw.coerceIn(MIN_TEXTURE_ANISOTROPY, MAX_TEXTURE_ANISOTROPY)
  }

  /** Clamps a floating-point `texture-anisotropy` to `[1, 16]`, defaulting to `8` for non-finite/`<= 0`. */
  @JvmStatic
  fun clampTextureAnisotropy(raw: Double): Int {
    if (!raw.isFinite() || raw <= 0.0) return DEFAULT_TEXTURE_ANISOTROPY
    val clamped = raw.coerceIn(MIN_TEXTURE_ANISOTROPY.toDouble(), MAX_TEXTURE_ANISOTROPY.toDouble())
    return Math.round(clamped).toInt()
  }

  /** Effective sampler anisotropy capped by [deviceMax] (clamped to `[1, 16]`). */
  @JvmStatic
  @JvmOverloads
  fun effectiveTextureAnisotropy(
    requested: Int = DEFAULT_TEXTURE_ANISOTROPY,
    deviceMax: Int = MAX_TEXTURE_ANISOTROPY,
  ): Int {
    val cap = deviceMax.coerceIn(MIN_TEXTURE_ANISOTROPY, MAX_TEXTURE_ANISOTROPY)
    return min(clampTextureAnisotropy(requested), cap)
  }

  /** True when glTF 2.0 sampler filter codes are mipmapped linear (anisotropy-eligible). */
  @JvmStatic
  fun isAnisotropyEligibleSampler(minFilter: Int, magFilter: Int): Boolean =
    magFilter == 9729 && (minFilter == 9985 || minFilter == 9986 || minFilter == 9987)

  /** Resolves Filament `TextureSampler.anisotropy` (`1f` when ineligible, else effective `[1f, 16f]`). */
  @JvmStatic
  @JvmOverloads
  fun filamentAnisotropy(
    requested: Int,
    minFilter: Int,
    magFilter: Int,
    deviceMax: Int = MAX_TEXTURE_ANISOTROPY,
  ): Float =
    if (isAnisotropyEligibleSampler(minFilter, magFilter)) {
      effectiveTextureAnisotropy(requested, deviceMax).toFloat()
    } else {
      1f
    }

  /** Default maximum simultaneous shadow-casting local punctual lights (`point` / `spot`). */
  const val DEFAULT_MAX_LOCAL_SHADOW_LIGHTS: Int = 4

  /** Hard upper cap for `max-local-shadow-lights`. */
  const val MAX_LOCAL_SHADOW_LIGHTS_LIMIT: Int = 16

  /** Score multiplier keeping currently active local shadow lights sticky across midpoints. */
  const val LOCAL_SHADOW_HYSTERESIS_FACTOR: Double = 1.25

  /** Clamps an integer `max-local-shadow-lights` count into `[0, 16]`. */
  @JvmStatic
  fun clampMaxLocalShadowLights(raw: Int): Int = raw.coerceIn(0, MAX_LOCAL_SHADOW_LIGHTS_LIMIT)

  /** Clamps a floating-point `max-local-shadow-lights` count into `[0, 16]` (non-finite -> `4`). */
  @JvmStatic
  fun clampMaxLocalShadowLights(raw: Double): Int {
    if (!raw.isFinite()) return DEFAULT_MAX_LOCAL_SHADOW_LIGHTS
    if (raw <= 0.0) return 0
    val clamped = raw.coerceIn(0.0, MAX_LOCAL_SHADOW_LIGHTS_LIMIT.toDouble())
    return kotlin.math.floor(clamped + 0.5).toInt().coerceIn(0, MAX_LOCAL_SHADOW_LIGHTS_LIMIT)
  }

  /**
   * Selects up to `maxCount` local punctual lights (`point` / `spot`) to cast dynamic shadows using
   * inverse-distance intensity weighting with hysteresis (`1.25x` default) and deterministic
   * ascending `id` tie-breaking (parity with Web, Rust, and iOS).
   */
  @JvmStatic
  @JvmOverloads
  fun selectNearestLocalShadowLights(
    candidates: List<LocalShadowLightCandidate>,
    camX: Double,
    camY: Double,
    camZ: Double,
    maxCount: Int = DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
    hysteresis: Double = LOCAL_SHADOW_HYSTERESIS_FACTOR,
  ): List<Int> {
    val cap = clampMaxLocalShadowLights(maxCount)
    if (cap == 0 || candidates.isEmpty()) return emptyList()
    if (candidates.size <= cap) {
      return candidates.map { it.id }.sorted()
    }
    val hyst = if (hysteresis.isFinite() && hysteresis >= 1.0) hysteresis else 1.0
    val cx = if (camX.isFinite()) camX else 0.0
    val cy = if (camY.isFinite()) camY else 0.0
    val cz = if (camZ.isFinite()) camZ else 0.0
    val scored =
      candidates.map { c ->
        val validPos = c.x.isFinite() && c.y.isFinite() && c.z.isFinite()
        val rawDist =
          if (validPos) {
            val dx = c.x - cx
            val dy = c.y - cy
            val dz = c.z - cz
            kotlin.math.sqrt(dx * dx + dy * dy + dz * dz)
          } else {
            Double.POSITIVE_INFINITY
          }
        val dist = maxOf(0.1, rawDist)
        val effRange = if (c.range.isFinite() && c.range > 0.0) c.range else 0.0
        val inRange = validPos && !(effRange > 0.0 && rawDist > effRange * 2.5)
        val effInt = maxOf(1e-3, if (c.intensity.isFinite()) c.intensity else 0.0)
        val base = if (validPos) effInt / (dist * dist + 1.0) else 0.0
        val score = if (c.isCurrentlyActive) base * hyst else base
        ScoredLocalShadowLight(c.id, inRange, score)
      }
    return scored
      .sortedWith(
        Comparator { a, b ->
          if (a.inRange != b.inRange) {
            if (a.inRange) -1 else 1
          } else {
            val cmp = java.lang.Double.compare(b.score, a.score)
            if (cmp != 0) cmp else Integer.compare(a.id, b.id)
          }
        },
      )
      .take(cap)
      .map { it.id }
  }
}

private data class ScoredLocalShadowLight(
  val id: Int,
  val inRange: Boolean,
  val score: Double,
)

/** Input descriptor for deterministic nearest-N local shadow light selection. */
data class LocalShadowLightCandidate(
  val id: Int,
  val x: Double,
  val y: Double,
  val z: Double,
  val intensity: Double,
  val range: Double = 0.0,
  val isCurrentlyActive: Boolean = false,
)

/** Screen-space AO execution mode for the adaptive quality ladder (Web `AdaptiveAoMode` parity). */
enum class AdaptiveAoMode {
  FULL,
  HALF,
  SKIP,
}

/** Planar mirror execution mode for the adaptive quality ladder (Web `AdaptiveMirrorMode` parity). */
enum class AdaptiveMirrorMode {
  FULL,
  THROTTLE,
  SKIP,
}

/** Cheap per-frame hints indicating whether Tier 1 / Tier 2 have active work. */
data class AdaptiveEffectHints(
  val hasThrottleable: Boolean = false,
  val hasSkippable: Boolean = false,
)

/** Resolved rendering knobs for a given adaptive quality tier (`0..4`). */
data class AdaptiveQualityState(
  val tier: Int,
  val dprScale: Double,
  val aoMode: AdaptiveAoMode,
  val mirrorMode: AdaptiveMirrorMode,
  val skipBloom: Boolean,
  val pauseExposureMeter: Boolean,
  val transmissionScale: Double,
) {
  companion object {
    @JvmField
    val FULL =
      AdaptiveQualityState(
        tier = 0,
        dprScale = 1.0,
        aoMode = AdaptiveAoMode.FULL,
        mirrorMode = AdaptiveMirrorMode.FULL,
        skipBloom = false,
        pauseExposureMeter = false,
        transmissionScale = 1.0,
      )
  }
}

/** Result returned from [AdaptiveQualityController] transitions (mirrors Web `quality-change`). */
data class AdaptiveQualityStepResult(
  val changed: Boolean,
  val dprChanged: Boolean,
  val previousTier: Int,
  val state: AdaptiveQualityState,
  val emaMs: Double,
  val settled: Boolean,
  val reason: String,
)

/**
 * Deterministic GPU-paced adaptive quality ladder (tiers 0–4, parity with Web
 * `AdaptiveQualityController` and iOS `AdaptiveQualityController`).
 *
 * Applies zero-realloc cuts (Tier 1 throttle, Tier 2 skip heavy post/mirrors) before scaling DPR
 * (Tier 3 -> Tier 4), skips empty no-op tiers, fast-tracks severe stalls (`> 55 ms`) from 0 -> 2,
 * grants a 1-frame grace period after DPR resize, and debounces crisp Tier 0 idle settle (`0.25 s`).
 */
class AdaptiveQualityController {
  var tier: Int = 0
    private set

  var dprScale: Double = 1.0
    private set

  var enabled: Boolean = true
    private set

  var emaMs: Double = 0.0
    private set

  var fastStreakThreshold: Int = FAST_STREAK_REQUIRED
    private set

  private var slowStreak: Int = 0
  private var fastStreak: Int = 0
  private var lastStepUpSec: Double? = null
  private var graceFrames: Int = 0
  private var lastInteractiveSec: Double? = null
  private var baseDpr: Double = 1.0
  private var minRenderScale: Double = 0.5

  val state: AdaptiveQualityState
    get() = stateForTier(tier, baseDpr, minRenderScale)

  /** Returns Tier 0 while [capturing] is `true`, otherwise the live adaptive state. */
  fun effectiveState(capturing: Boolean): AdaptiveQualityState =
    if (capturing) AdaptiveQualityState.FULL else state

  fun setEnabled(enabled: Boolean): AdaptiveQualityStepResult {
    this.enabled = enabled
    if (!enabled) {
      return resetToFull(settled = false, reason = "disabled")
    }
    return AdaptiveQualityStepResult(
      changed = false,
      dprChanged = false,
      previousTier = tier,
      state = state,
      emaMs = emaMs,
      settled = false,
      reason = "",
    )
  }

  fun setTier(
    newTier: Int,
    baseDpr: Double? = null,
    minRenderScale: Double? = null,
  ): AdaptiveQualityStepResult {
    if (baseDpr != null) this.baseDpr = clampBaseDpr(baseDpr)
    if (minRenderScale != null) this.minRenderScale = clampMinScale(minRenderScale)
    if (!enabled) {
      return resetToFull(settled = false, reason = "disabled")
    }
    val clamped = newTier.coerceIn(0, 4)
    val prevTier = tier
    val prevDpr = dprScale
    val reportEma = emaMs
    val next = stateForTier(clamped, this.baseDpr, this.minRenderScale)
    val changed = clamped != prevTier
    tier = clamped
    dprScale = next.dprScale
    slowStreak = 0
    fastStreak = 0
    if (changed) emaMs = 0.0
    val dprChanged = abs(next.dprScale - prevDpr) > 1e-4
    if (dprChanged) graceFrames = 1
    val reason =
      when {
        changed -> if (clamped > prevTier) "gpu-throttling" else "gpu-recovery"
        dprChanged -> if (next.dprScale < prevDpr) "gpu-throttling" else "gpu-recovery"
        else -> ""
      }
    return AdaptiveQualityStepResult(
      changed = changed,
      dprChanged = dprChanged,
      previousTier = prevTier,
      state = next,
      emaMs = reportEma,
      settled = false,
      reason = reason,
    )
  }

  fun resetToFull(settled: Boolean = false, reason: String? = null): AdaptiveQualityStepResult {
    val prevTier = tier
    val prevDpr = dprScale
    tier = 0
    dprScale = 1.0
    emaMs = 0.0
    slowStreak = 0
    fastStreak = 0
    fastStreakThreshold = FAST_STREAK_REQUIRED
    lastStepUpSec = null
    lastInteractiveSec = null
    graceFrames = 0
    val changed = prevTier != 0
    val dprChanged = abs(1.0 - prevDpr) > 1e-4
    val isSettled = settled && changed
    val resolvedReason = reason ?: if (isSettled) "idle-settle" else if (changed) "reset" else ""
    return AdaptiveQualityStepResult(
      changed = changed,
      dprChanged = dprChanged,
      previousTier = prevTier,
      state = AdaptiveQualityState.FULL,
      emaMs = 0.0,
      settled = isSettled,
      reason = resolvedReason,
    )
  }

  fun recordFrame(
    sampleMs: Double,
    interactive: Boolean,
    nowSec: Double,
    baseDpr: Double = 2.0,
    minRenderScale: Double = 0.5,
    hints: AdaptiveEffectHints = AdaptiveEffectHints(),
  ): AdaptiveQualityStepResult {
    val b = clampBaseDpr(baseDpr)
    val minS = clampMinScale(minRenderScale)
    this.baseDpr = b
    this.minRenderScale = minS
    if (interactive && nowSec.isFinite()) {
      lastInteractiveSec = nowSec
    }
    if (!enabled) {
      return resetToFull(settled = false, reason = "disabled")
    }
    val prevTier = tier
    val prevDpr = dprScale
    if (!sampleMs.isFinite() || sampleMs < 0.0 || sampleMs > MAX_SAMPLE_MS) {
      val cur = stateForTier(tier, b, minS)
      dprScale = cur.dprScale
      return AdaptiveQualityStepResult(
        changed = false,
        dprChanged = abs(cur.dprScale - prevDpr) > 1e-4,
        previousTier = prevTier,
        state = cur,
        emaMs = emaMs,
        settled = false,
        reason = "",
      )
    }
    if (graceFrames > 0) {
      graceFrames -= 1
      val cur = stateForTier(tier, b, minS)
      dprScale = cur.dprScale
      return AdaptiveQualityStepResult(
        changed = false,
        dprChanged = abs(cur.dprScale - prevDpr) > 1e-4,
        previousTier = prevTier,
        state = cur,
        emaMs = emaMs,
        settled = false,
        reason = "",
      )
    }

    emaMs = if (emaMs == 0.0) sampleMs else emaMs * (1.0 - EMA_ALPHA) + sampleMs * EMA_ALPHA
    var nextTier = tier
    if (interactive && emaMs > STEP_DOWN_MS) {
      slowStreak += 1
      fastStreak = 0
      if (slowStreak >= SLOW_STREAK_REQUIRED) {
        slowStreak = 0
        val cand = nextDownTier(tier, b, minS, hints, emaMs > FAST_TRACK_MS)
        if (cand != tier) {
          val lastUp = lastStepUpSec
          if (
            lastUp != null &&
              nowSec.isFinite() &&
              nowSec >= lastUp &&
              nowSec - lastUp <= OSCILLATION_WINDOW_SEC
          ) {
            fastStreakThreshold = min(MAX_FAST_STREAK_REQUIRED, fastStreakThreshold * 2)
          }
          nextTier = cand
        }
      }
    } else if (emaMs < STEP_UP_MS && tier > 0) {
      fastStreak += 1
      slowStreak = 0
      if (fastStreak >= fastStreakThreshold) {
        fastStreak = 0
        val cand = nextUpTier(tier, b, minS, hints)
        if (cand != tier) {
          if (nowSec.isFinite()) lastStepUpSec = nowSec
          nextTier = cand
        }
      }
    } else {
      slowStreak = 0
      fastStreak = 0
    }

    val nextState = stateForTier(nextTier, b, minS)
    val changed = nextTier != prevTier
    val dprChanged = abs(nextState.dprScale - prevDpr) > 1e-4
    val reportEma = emaMs
    tier = nextTier
    dprScale = nextState.dprScale
    if (changed) emaMs = 0.0
    if (dprChanged) graceFrames = 1
    val reason =
      when {
        changed -> if (nextTier > prevTier) "gpu-throttling" else "gpu-recovery"
        dprChanged -> if (nextState.dprScale < prevDpr) "gpu-throttling" else "gpu-recovery"
        else -> ""
      }
    return AdaptiveQualityStepResult(
      changed = changed,
      dprChanged = dprChanged,
      previousTier = prevTier,
      state = nextState,
      emaMs = reportEma,
      settled = false,
      reason = reason,
    )
  }

  fun settleIfDue(
    nowSec: Double,
    interactive: Boolean = false,
    debounceSec: Double = SETTLE_DEBOUNCE_SEC,
  ): AdaptiveQualityStepResult {
    if (interactive) {
      if (nowSec.isFinite()) lastInteractiveSec = nowSec
    } else if (tier > 0 && nowSec.isFinite()) {
      val last = lastInteractiveSec
      if (last == null || nowSec - last >= debounceSec) {
        return resetToFull(settled = true)
      }
    }
    return AdaptiveQualityStepResult(
      changed = false,
      dprChanged = false,
      previousTier = tier,
      state = state,
      emaMs = emaMs,
      settled = false,
      reason = "",
    )
  }

  companion object {
    const val STEP_DOWN_MS: Double = 28.0
    const val FAST_TRACK_MS: Double = 55.0
    const val STEP_UP_MS: Double = 18.0
    const val SLOW_STREAK_REQUIRED: Int = 4
    const val FAST_STREAK_REQUIRED: Int = 24
    const val MAX_FAST_STREAK_REQUIRED: Int = 96
    const val OSCILLATION_WINDOW_SEC: Double = 2.0
    const val SETTLE_DEBOUNCE_SEC: Double = 0.25
    const val MAX_SAMPLE_MS: Double = 2000.0
    const val EMA_ALPHA: Double = 0.25

    private fun clampMinScale(raw: Double): Double =
      if (raw.isFinite()) max(0.5, min(1.0, raw)) else 0.5

    private fun clampBaseDpr(raw: Double): Double =
      if (raw.isFinite() && raw > 0.0) raw else 1.0

    @JvmStatic
    fun resolveTierDprScale(tier: Int, baseDpr: Double, minRenderScale: Double): Double {
      if (tier <= 2) return 1.0
      val minS = clampMinScale(minRenderScale)
      if (tier == 3) {
        val b = clampBaseDpr(baseDpr)
        return max(minS, if (b > 1.5) min(0.75, 1.5 / b) else 0.75)
      }
      return max(minS, 0.5)
    }

    @JvmStatic
    @JvmOverloads
    fun stateForTier(
      tier: Int,
      baseDpr: Double = 1.0,
      minRenderScale: Double = 0.5,
    ): AdaptiveQualityState {
      val clamped = tier.coerceIn(0, 4)
      if (clamped == 0) return AdaptiveQualityState.FULL
      if (clamped == 1) {
        return AdaptiveQualityState(
          tier = 1,
          dprScale = 1.0,
          aoMode = AdaptiveAoMode.HALF,
          mirrorMode = AdaptiveMirrorMode.THROTTLE,
          skipBloom = false,
          pauseExposureMeter = true,
          transmissionScale = 0.5,
        )
      }
      return AdaptiveQualityState(
        tier = clamped,
        dprScale = resolveTierDprScale(clamped, baseDpr, minRenderScale),
        aoMode = AdaptiveAoMode.SKIP,
        mirrorMode = AdaptiveMirrorMode.SKIP,
        skipBloom = true,
        pauseExposureMeter = true,
        transmissionScale = 0.5,
      )
    }

    private fun nextDownTier(
      cur: Int,
      baseDpr: Double,
      minS: Double,
      hints: AdaptiveEffectHints,
      fastTrack: Boolean,
    ): Int {
      if (cur == 0 && fastTrack && hints.hasSkippable) return 2
      if (cur >= 4) return cur
      val curDpr = resolveTierDprScale(cur, baseDpr, minS)
      for (cand in (cur + 1)..4) {
        if (cand == 1 && hints.hasThrottleable) return 1
        if (cand == 2 && hints.hasSkippable) return 2
        if (cand >= 3 && resolveTierDprScale(cand, baseDpr, minS) < curDpr - 1e-4) return cand
      }
      return cur
    }

    private fun nextUpTier(
      cur: Int,
      baseDpr: Double,
      minS: Double,
      hints: AdaptiveEffectHints,
    ): Int {
      if (cur <= 1) return 0
      val curDpr = resolveTierDprScale(cur, baseDpr, minS)
      for (cand in (cur - 1) downTo 1) {
        if (cand == 3) {
          val s3 = resolveTierDprScale(3, baseDpr, minS)
          if (s3 > curDpr + 1e-4 && s3 < 1.0 - 1e-4) return 3
        } else if (cand == 2 && hints.hasSkippable) {
          return 2
        } else if (cand == 1 && hints.hasThrottleable) {
          return 1
        }
      }
      return 0
    }
  }
}
