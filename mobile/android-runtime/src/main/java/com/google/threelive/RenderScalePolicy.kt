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

  /** Tight light-space orthographic bounds for a directional shadow frustum (Web & iOS parity). */
  data class TightDirectionalShadowBounds(
    val left: Float,
    val right: Float,
    val bottom: Float,
    val top: Float,
    val near: Float,
    val far: Float,
    val halfExtent: Float,
    val depthSpan: Float,
  )

  /** Cascade split fraction for Filament 2-cascade CSM on large architectural directional scenes. */
  const val FILAMENT_TWO_CASCADE_SPLIT: Float = 0.25f

  /**
   * Projects a world-space scene AABB ([boundsMin], [boundsMax]) into the directional light's
   * orthonormal basis to compute tight asymmetric shadow bounds (parity with Web
   * `computeTightDirectionalShadowBounds` and iOS).
   */
  @JvmStatic
  @JvmOverloads
  fun computeTightDirectionalShadowBounds(
    boundsMin: FloatArray,
    boundsMax: FloatArray,
    lightDirection: FloatArray,
    marginFraction: Float = 0.02f,
    minMargin: Float = 0.1f,
    minHalfExtent: Float = 0.25f,
  ): TightDirectionalShadowBounds {
    var zx = if (lightDirection.size > 0) lightDirection[0] else 0f
    var zy = if (lightDirection.size > 1) lightDirection[1] else 1f
    var zz = if (lightDirection.size > 2) lightDirection[2] else 0f
    val zLen = kotlin.math.sqrt(zx * zx + zy * zy + zz * zz)
    if (zLen.isFinite() && zLen > 1e-6f) {
      zx /= zLen
      zy /= zLen
      zz /= zLen
    } else {
      zx = 0f
      zy = 1f
      zz = 0f
    }
    val upX = 0f
    val upY = if (abs(zy) > 0.99f) 0f else 1f
    val upZ = if (abs(zy) > 0.99f) 1f else 0f
    var xx = upY * zz - upZ * zy
    var xy = upZ * zx - upX * zz
    var xz = upX * zy - upY * zx
    val xLen = kotlin.math.sqrt(xx * xx + xy * xy + xz * xz).takeIf { it.isFinite() && it > 1e-6f } ?: 1f
    xx /= xLen
    xy /= xLen
    xz /= xLen
    val yx = zy * xz - zz * xy
    val yy = zz * xx - zx * xz
    val yz = zx * xy - zy * xx

    val bMinX = if (boundsMin.size > 0) boundsMin[0] else -1f
    val bMinY = if (boundsMin.size > 1) boundsMin[1] else -1f
    val bMinZ = if (boundsMin.size > 2) boundsMin[2] else -1f
    val bMaxX = if (boundsMax.size > 0) boundsMax[0] else 1f
    val bMaxY = if (boundsMax.size > 1) boundsMax[1] else 1f
    val bMaxZ = if (boundsMax.size > 2) boundsMax[2] else 1f
    val cx = (bMinX + bMaxX) * 0.5f
    val cy = (bMinY + bMaxY) * 0.5f
    val cz = (bMinZ + bMaxZ) * 0.5f

    var minX = Float.POSITIVE_INFINITY
    var maxX = Float.NEGATIVE_INFINITY
    var minY = Float.POSITIVE_INFINITY
    var maxY = Float.NEGATIVE_INFINITY
    var minZ = Float.POSITIVE_INFINITY
    var maxZ = Float.NEGATIVE_INFINITY
    for (c in 0 until 8) {
      val px = (if ((c and 1) != 0) bMaxX else bMinX) - cx
      val py = (if ((c and 2) != 0) bMaxY else bMinY) - cy
      val pz = (if ((c and 4) != 0) bMaxZ else bMinZ) - cz
      val lx = px * xx + py * xy + pz * xz
      val ly = px * yx + py * yy + pz * yz
      val lz = px * zx + py * zy + pz * zz
      if (lx < minX) minX = lx
      if (lx > maxX) maxX = lx
      if (ly < minY) minY = ly
      if (ly > maxY) maxY = ly
      if (lz < minZ) minZ = lz
      if (lz > maxZ) maxZ = lz
    }
    if (!minX.isFinite()) {
      minX = -1f; maxX = 1f; minY = -1f; maxY = 1f; minZ = -1f; maxZ = 1f
    }
    val padX = max(minMargin, (maxX - minX) * marginFraction)
    val padY = max(minMargin, (maxY - minY) * marginFraction)
    val padZ = max(minMargin, (maxZ - minZ) * marginFraction)
    var left = minX - padX
    var right = maxX + padX
    var bottom = minY - padY
    var top = maxY + padY
    if (right - left < minHalfExtent * 2f) {
      val mid = (left + right) * 0.5f
      left = mid - minHalfExtent
      right = mid + minHalfExtent
    }
    if (top - bottom < minHalfExtent * 2f) {
      val mid = (bottom + top) * 0.5f
      bottom = mid - minHalfExtent
      top = mid + minHalfExtent
    }
    val nearZ = maxZ + padZ
    val farZ = minZ - padZ
    val depthSpan = max(0.5f, nearZ - farZ)
    val distance = max(nearZ + max(1f, depthSpan * 0.25f), 2f)
    val near = max(0.1f, distance - nearZ)
    val far = max(near + 0.5f, distance - farZ)
    val halfExtent = max(right - left, top - bottom) * 0.5f
    return TightDirectionalShadowBounds(
      left = left,
      right = right,
      bottom = bottom,
      top = top,
      near = near,
      far = far,
      halfExtent = halfExtent,
      depthSpan = depthSpan,
    )
  }

  /**
   * Computes hardware slope-scaled shadow depth bias (`polygonOffsetFactor`), matching Web & iOS.
   */
  @JvmStatic
  fun computeDirectionalShadowSlopeBias(
    filterRadius: Float,
    normalBiasMeters: Float,
    texelSizeMeters: Float,
  ): Float {
    val r = if (filterRadius.isFinite() && filterRadius > 0f) filterRadius else 2f
    val nbTexels =
      if (texelSizeMeters.isFinite() && texelSizeMeters > 1e-6f && normalBiasMeters.isFinite()) {
        max(0f, normalBiasMeters / texelSizeMeters)
      } else {
        0.85f
      }
    return (r + 0.75f - nbTexels).coerceIn(1f, 3.5f)
  }

  /**
   * Selects Filament CSM cascade count for a directional light: `2` cascades for large
   * architectural/outdoor scenes (`halfExtent > 8 m`) to tighten near/mid facade texels, and `1`
   * for object-scale scenes.
   */
  @JvmStatic
  fun computeFilamentShadowCascades(halfExtent: Float): Int =
    if (halfExtent.isFinite() && halfExtent > 8f) 2 else 1

  /** Tight `shadowFar` distance for Filament directional lights from tight light-space bounds. */
  @JvmStatic
  fun computeFilamentShadowFar(tight: TightDirectionalShadowBounds): Float =
    (tight.depthSpan * 1.5f + tight.halfExtent).coerceIn(12f, 250f)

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

  /** Default declarative quality preset (parity with `<three-live quality="auto">`). */
  @JvmField
  val DEFAULT_QUALITY_PRESET: QualityPreset = QualityPreset.AUTO

  /** Default cap on simultaneous active non-shadow local punctual lights (`auto` / `medium`). */
  const val DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS: Int = 16

  /** Hard upper clamp for numeric `max-active-local-lights` overrides (`null` = unlimited). */
  const val MAX_ACTIVE_LOCAL_LIGHTS_LIMIT: Int = 128

  /** Punctual lights at or below this intensity are culled without consuming an active slot. */
  const val LOCAL_LIGHT_MIN_INTENSITY: Double = 1e-3

  /** Score multiplier keeping currently active local lights sticky across midpoints. */
  const val LOCAL_LIGHT_HYSTERESIS_FACTOR: Double = 1.25

  /** Minimum camera-cone view weight applied to lights directly behind the camera. */
  const val LOCAL_LIGHT_REAR_WEIGHT: Double = 0.15

  /** Parses a declarative `quality` preset string (trimmed, lowercased; unknown → [QualityPreset.AUTO]). */
  @JvmStatic
  fun parseQualityPreset(raw: String?): QualityPreset =
    when (raw?.trim()?.lowercase(java.util.Locale.ROOT)) {
      "low" -> QualityPreset.LOW
      "medium" -> QualityPreset.MEDIUM
      "high" -> QualityPreset.HIGH
      "ultra" -> QualityPreset.ULTRA
      else -> DEFAULT_QUALITY_PRESET
    }

  /** Resolves the canonical [QualityPresetConfig] table (exact parity with Web, Rust, and iOS). */
  @JvmStatic
  fun resolveQualityPresetConfig(preset: QualityPreset): QualityPresetConfig =
    when (preset) {
      QualityPreset.AUTO ->
        QualityPresetConfig(
          preset = QualityPreset.AUTO,
          adaptive = true,
          maxDpr = null,
          shadowMapSize = null,
          aoQuality = null,
          bloom = null,
          mirrorResolutionScale = 1.0,
          mirrorMaxSamples = null,
          mirrorMaxBounces = null,
          textureAnisotropy = null,
          maxActiveLocalLights = 16,
          maxLocalShadowLights = null,
          transmissionScale = 1.0,
        )
      QualityPreset.LOW ->
        QualityPresetConfig(
          preset = QualityPreset.LOW,
          adaptive = false,
          maxDpr = 1.0,
          shadowMapSize = 1024,
          aoQuality = QualityPresetAoQuality.OFF,
          bloom = false,
          mirrorResolutionScale = 0.5,
          mirrorMaxSamples = 0,
          mirrorMaxBounces = 1,
          textureAnisotropy = 2,
          maxActiveLocalLights = 8,
          maxLocalShadowLights = 1,
          transmissionScale = 0.5,
        )
      QualityPreset.MEDIUM ->
        QualityPresetConfig(
          preset = QualityPreset.MEDIUM,
          adaptive = true,
          maxDpr = 1.5,
          shadowMapSize = 2048,
          aoQuality = QualityPresetAoQuality.LOW,
          bloom = true,
          mirrorResolutionScale = 0.75,
          mirrorMaxSamples = 2,
          mirrorMaxBounces = 1,
          textureAnisotropy = 4,
          maxActiveLocalLights = 16,
          maxLocalShadowLights = 2,
          transmissionScale = 0.75,
        )
      QualityPreset.HIGH ->
        QualityPresetConfig(
          preset = QualityPreset.HIGH,
          adaptive = false,
          maxDpr = 2.0,
          shadowMapSize = 2048,
          aoQuality = QualityPresetAoQuality.MEDIUM,
          bloom = true,
          mirrorResolutionScale = 1.0,
          mirrorMaxSamples = 4,
          mirrorMaxBounces = 2,
          textureAnisotropy = 8,
          maxActiveLocalLights = 24,
          maxLocalShadowLights = 4,
          transmissionScale = 1.0,
        )
      QualityPreset.ULTRA ->
        QualityPresetConfig(
          preset = QualityPreset.ULTRA,
          adaptive = false,
          maxDpr = null,
          shadowMapSize = 4096,
          aoQuality = QualityPresetAoQuality.HIGH,
          bloom = true,
          mirrorResolutionScale = 1.0,
          mirrorMaxSamples = 4,
          mirrorMaxBounces = 2,
          textureAnisotropy = 8,
          maxActiveLocalLights = null,
          maxLocalShadowLights = 8,
          transmissionScale = 1.0,
        )
    }

  /** Clamps an integer `max-active-local-lights` override (`null` or `< 0` → `null` unlimited, else `[0, 128]`). */
  @JvmStatic
  fun clampMaxActiveLocalLights(raw: Int?): Int? =
    if (raw == null || raw < 0) null else raw.coerceAtMost(MAX_ACTIVE_LOCAL_LIGHTS_LIMIT)

  /** Clamps a floating-point `max-active-local-lights` override (`NaN` → `16`, `< 0` or infinite → `null`, else `[0, 128]`). */
  @JvmStatic
  fun clampMaxActiveLocalLights(raw: Double): Int? {
    if (raw.isNaN()) return DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS
    if (raw < 0.0 || !raw.isFinite()) return null
    val clamped = raw.coerceIn(0.0, MAX_ACTIVE_LOCAL_LIGHTS_LIMIT.toDouble())
    return kotlin.math.floor(clamped + 0.5).toInt().coerceIn(0, MAX_ACTIVE_LOCAL_LIGHTS_LIMIT)
  }

  /**
   * Selects up to [maxCount] active local punctual lights by inverse-distance intensity
   * perceptual (`sqrt(intensity)`) lit-volume-aware proximity (`dEdge^2 + 0.25*d^2 + 0.5`
   * when bounded, `d^2 + 1` when unbounded) with `<= 1e-3` intensity culling, optional 6-plane
   * normalized frustum sphere / tight spotlight-cone culling, optional forward camera-cone
   * alignment weighting (`0.15 + 0.85 * (0.5 + 0.5 * dot)^2`), sticky hysteresis (`1.25x`
   * default), and deterministic ascending `id` tie-breaking.
   */
  @JvmStatic
  @JvmOverloads
  fun selectActiveLocalLights(
    candidates: List<LocalShadowLightCandidate>,
    camX: Double,
    camY: Double,
    camZ: Double,
    maxCount: Int,
    frustumPlanes: List<DoubleArray>? = null,
    hysteresis: Double = LOCAL_LIGHT_HYSTERESIS_FACTOR,
    cameraForward: DoubleArray? = null,
  ): List<Int> {
    if (maxCount <= 0 || candidates.isEmpty()) return emptyList()
    val hyst = if (hysteresis.isFinite() && hysteresis >= 1.0) hysteresis else 1.0
    val cx = if (camX.isFinite()) camX else 0.0
    val cy = if (camY.isFinite()) camY else 0.0
    val cz = if (camZ.isFinite()) camZ else 0.0
    var hasFwd = false
    var fx = 0.0
    var fy = 0.0
    var fz = 0.0
    if (cameraForward != null && cameraForward.size >= 3) {
      val rx = cameraForward[0]
      val ry = cameraForward[1]
      val rz = cameraForward[2]
      if (rx.isFinite() && ry.isFinite() && rz.isFinite()) {
        val fl = kotlin.math.sqrt(rx * rx + ry * ry + rz * rz)
        if (fl.isFinite() && fl > 1e-6) {
          hasFwd = true
          fx = rx / fl
          fy = ry / fl
          fz = rz / fl
        }
      }
    }
    val hasPlanes = frustumPlanes != null && frustumPlanes.size >= 6
    val halfPi = kotlin.math.PI * 0.5
    val quarterPi = kotlin.math.PI * 0.25
    val scored = ArrayList<ScoredLocalShadowLight>(candidates.size)
    for (c in candidates) {
      if (!c.intensity.isFinite() || c.intensity <= LOCAL_LIGHT_MIN_INTENSITY) continue
      if (!c.x.isFinite() || !c.y.isFinite() || !c.z.isFinite()) continue
      val range = if (c.range.isFinite() && c.range > 0.0) c.range else 0.0
      var sx = c.x
      var sy = c.y
      var sz = c.z
      var rad = range
      var hasCone = false
      val cDirX = c.dirX
      val cDirY = c.dirY
      val cDirZ = c.dirZ
      val cAngle = c.coneAngleRad
      if (
        range > 0.0 &&
        cDirX != null &&
        cDirY != null &&
        cDirZ != null &&
        cAngle != null &&
        cDirX.isFinite() &&
        cDirY.isFinite() &&
        cDirZ.isFinite() &&
        cAngle.isFinite() &&
        cAngle > 0.0 &&
        cAngle < halfPi
      ) {
        val dl = kotlin.math.sqrt(cDirX * cDirX + cDirY * cDirY + cDirZ * cDirZ)
        if (dl.isFinite() && dl > 1e-9) {
          val a = maxOf(0.01, cAngle)
          val ca = kotlin.math.cos(a)
          val h = if (a < quarterPi) range / (2.0 * ca) else range * ca
          rad = if (a < quarterPi) h else range * kotlin.math.sin(a)
          val inv = h / dl
          sx = c.x + cDirX * inv
          sy = c.y + cDirY * inv
          sz = c.z + cDirZ * inv
          hasCone = true
        }
      }
      if (hasPlanes && rad > 0.0) {
        var outside = false
        for (i in 0 until 6) {
          val p = frustumPlanes!![i]
          if (p.size >= 4 && p[0] * sx + p[1] * sy + p[2] * sz + p[3] < -rad) {
            outside = true
            break
          }
        }
        if (outside) continue
      }
      val vx = c.x - cx
      val vy = c.y - cy
      val vz = c.z - cz
      val rawDist = kotlin.math.sqrt(vx * vx + vy * vy + vz * vz)
      val dist = maxOf(0.1, rawDist)
      val svx = sx - cx
      val svy = sy - cy
      val svz = sz - cz
      val dCenter = if (hasCone) kotlin.math.sqrt(svx * svx + svy * svy + svz * svz) else rawDist
      var viewWeight = 1.0
      if (hasFwd) {
        var fDot =
          if (rawDist <= 1e-4) {
            1.0
          } else {
            ((fx * vx + fy * vy + fz * vz) / rawDist).coerceIn(-1.0, 1.0)
          }
        if (hasCone) {
          val cDot =
            if (dCenter <= 1e-4) {
              1.0
            } else {
              ((fx * svx + fy * svy + fz * svz) / dCenter).coerceIn(-1.0, 1.0)
            }
          if (cDot > fDot) fDot = cDot
        }
        val align = 0.5 + 0.5 * fDot
        viewWeight = LOCAL_LIGHT_REAR_WEIGHT + (1.0 - LOCAL_LIGHT_REAR_WEIGHT) * align * align
      }
      val denom =
        if (rad > 0.0) {
          val dEdge = maxOf(0.0, dCenter - rad)
          dEdge * dEdge + 0.25 * dist * dist + 0.5
        } else {
          dist * dist + 1.0
        }
      val base = (kotlin.math.sqrt(c.intensity) / denom) * viewWeight
      scored.add(ScoredLocalShadowLight(c.id, true, if (c.isCurrentlyActive) base * hyst else base))
    }
    return scored
      .sortedWith(
        Comparator { a, b ->
          val cmp = java.lang.Double.compare(b.score, a.score)
          if (cmp != 0) cmp else Integer.compare(a.id, b.id)
        },
      )
      .take(maxCount)
      .map { it.id }
  }
}

/** Declarative rendering quality preset (parity with `<three-live quality="auto|low|medium|high|ultra">`). */
enum class QualityPreset(val wireName: String) {
  AUTO("auto"),
  LOW("low"),
  MEDIUM("medium"),
  HIGH("high"),
  ULTRA("ultra"),
}

/** Screen-space AO quality specified by [QualityPresetConfig]. */
enum class QualityPresetAoQuality(val wireName: String) {
  OFF("off"),
  LOW("low"),
  MEDIUM("medium"),
  HIGH("high"),
}

/** Resolved declarative quality preset table (exact parity with Web, Rust, and iOS). */
data class QualityPresetConfig(
  val preset: QualityPreset,
  val adaptive: Boolean,
  val maxDpr: Double?,
  val shadowMapSize: Int?,
  val aoQuality: QualityPresetAoQuality?,
  val bloom: Boolean?,
  val mirrorResolutionScale: Double,
  val mirrorMaxSamples: Int?,
  val mirrorMaxBounces: Int?,
  val textureAnisotropy: Int?,
  val maxActiveLocalLights: Int?,
  val maxLocalShadowLights: Int?,
  val transmissionScale: Double,
)

private data class ScoredLocalShadowLight(
  val id: Int,
  val inRange: Boolean,
  val score: Double,
)

/** Input descriptor for deterministic nearest-N local shadow & active local light selection. */
data class LocalShadowLightCandidate(
  val id: Int,
  val x: Double,
  val y: Double,
  val z: Double,
  val intensity: Double,
  val range: Double = 0.0,
  val isCurrentlyActive: Boolean = false,
  val dirX: Double? = null,
  val dirY: Double? = null,
  val dirZ: Double? = null,
  val coneAngleRad: Double? = null,
)

/** Screen-space AO execution mode for the adaptive quality ladder (Web `AdaptiveAoMode` parity). */
enum class AdaptiveAoMode {
  FULL,
  HALF,
  QUARTER,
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
        aoMode = if (clamped >= 4) AdaptiveAoMode.SKIP else AdaptiveAoMode.QUARTER,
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
