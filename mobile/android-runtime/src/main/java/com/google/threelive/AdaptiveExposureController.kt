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

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Cross-platform adaptive exposure (eye adaptation) controller mirroring
 * `three-live/src/adaptive-exposure.ts` and `AdaptiveExposureController.swift`.
 */
class AdaptiveExposureController {
  var enabled: Boolean = false
    private set
  var minExposure: Double = DEFAULT_MIN
    private set
  var maxExposure: Double = DEFAULT_MAX
    private set
  var speed: Double = DEFAULT_SPEED
    private set
  var currentExposure: Double = 1.0
    private set
  var targetExposure: Double = 1.0
    private set
  var isSettled: Boolean = true
    private set

  fun configure(minExp: Double? = null, maxExp: Double? = null, adaptSpeed: Double? = null) {
    if (minExp != null && minExp.isFinite()) {
      minExposure = clamp(minExp, 0.05, 10.0)
    }
    if (maxExp != null && maxExp.isFinite()) {
      maxExposure = clamp(maxExp, 0.05, 10.0)
    }
    if (maxExposure < minExposure) {
      maxExposure = minExposure
    }
    if (adaptSpeed != null && adaptSpeed.isFinite()) {
      speed = clamp(adaptSpeed, 0.1, 10.0)
    }
    if (enabled) {
      targetExposure = clamp(targetExposure, minExposure, maxExposure)
      isSettled = abs(targetExposure - currentExposure) < SETTLE_EPS
    }
  }

  fun setAuto(auto: Boolean) {
    enabled = auto
    if (auto) {
      targetExposure = clamp(targetExposure, minExposure, maxExposure)
      isSettled = false
    } else {
      targetExposure = currentExposure
      isSettled = true
    }
  }

  fun setFixedExposure(exposure: Double) {
    val fixed = if (exposure.isFinite()) max(0.0, exposure) else 1.0
    enabled = false
    currentExposure = fixed
    targetExposure = fixed
    isSettled = true
  }

  fun setExposureAttribute(raw: String?) {
    val s = raw?.trim()?.lowercase() ?: ""
    if (s == "auto") {
      setAuto(true)
      return
    }
    val n = s.toDoubleOrNull()
    if (n != null && n.isFinite()) {
      setFixedExposure(n)
    }
  }

  fun updateFromLuminance(keyLuminance: Double): Double {
    targetExposure = computeTargetExposure(keyLuminance, minExposure, maxExposure)
    if (abs(targetExposure - currentExposure) >= SETTLE_EPS) {
      isSettled = false
    }
    return targetExposure
  }

  fun updateFromRgbaBytes(rgba: ByteArray): Double? {
    val lum = computeTrimmedMeanLogLuminance(rgba) ?: return null
    return updateFromLuminance(lum)
  }

  fun updateAnalytic(ambientIntensity: Double, skyVisibility: Double = 1.0): Double {
    targetExposure =
      computeAnalyticTargetExposure(ambientIntensity, skyVisibility, minExposure, maxExposure)
    if (abs(targetExposure - currentExposure) >= SETTLE_EPS) {
      isSettled = false
    }
    return targetExposure
  }

  fun step(dtSec: Double): Double {
    if (!enabled) {
      isSettled = true
      return currentExposure
    }
    val diff = targetExposure - currentExposure
    if (abs(diff) < SETTLE_EPS) {
      currentExposure = targetExposure
      isSettled = true
      return currentExposure
    }
    val dt = if (dtSec.isFinite()) max(0.0, min(dtSec, 0.5)) else 0.0
    val rate = if (diff < 0.0) speed * 2.0 else speed
    val alpha = 1.0 - exp(-rate * dt)
    currentExposure += diff * alpha
    if (abs(targetExposure - currentExposure) < SETTLE_EPS) {
      currentExposure = targetExposure
      isSettled = true
    } else {
      isSettled = false
    }
    return currentExposure
  }

  companion object {
    const val DEFAULT_MIN = 0.35
    const val DEFAULT_MAX = 2.5
    const val DEFAULT_SPEED = 1.5
    const val TARGET_KEY = 0.18
    const val SETTLE_EPS = 0.002

    fun computeTrimmedMeanLogLuminance(rgba: ByteArray): Double? {
      val pixelCount = rgba.size / 4
      if (pixelCount <= 0) return null
      val lums = ArrayList<Double>(pixelCount)
      for (i in 0 until pixelCount) {
        val base = i * 4
        val a = (rgba[base + 3].toInt() and 0xFF) / 255.0
        if (a < 0.05) continue
        val r = srgbToLinear((rgba[base].toInt() and 0xFF) / 255.0)
        val g = srgbToLinear((rgba[base + 1].toInt() and 0xFF) / 255.0)
        val b = srgbToLinear((rgba[base + 2].toInt() and 0xFF) / 255.0)
        val y = max(1e-4, 0.2126 * r + 0.7152 * g + 0.0722 * b)
        lums.add(y)
      }
      if (lums.isEmpty()) return null
      lums.sort()
      val trim = (lums.size * 0.05).toInt()
      val start = trim
      val end = max(start + 1, lums.size - trim)
      var logSum = 0.0
      for (i in start until end) {
        logSum += ln(lums[i])
      }
      return exp(logSum / (end - start))
    }

    fun computeTargetExposure(
      keyLuminance: Double,
      minExposure: Double = DEFAULT_MIN,
      maxExposure: Double = DEFAULT_MAX,
    ): Double {
      val lo = clamp(minExposure, 0.05, 10.0)
      val hi = max(lo, clamp(maxExposure, 0.05, 10.0))
      val safeLum = if (keyLuminance.isFinite()) max(1e-4, keyLuminance) else TARGET_KEY
      return clamp(TARGET_KEY / safeLum, lo, hi)
    }

    fun computeAnalyticTargetExposure(
      ambientIntensity: Double,
      skyVisibility: Double = 1.0,
      minExposure: Double = DEFAULT_MIN,
      maxExposure: Double = DEFAULT_MAX,
    ): Double {
      val amb = clamp(ambientIntensity, 0.05, 4.0)
      val sky = clamp(skyVisibility, 0.1, 1.0)
      val estimatedLum = TARGET_KEY * amb * (0.35 + 0.65 * sky)
      return computeTargetExposure(estimatedLum, minExposure, maxExposure)
    }

    private fun clamp(v: Double, lo: Double, hi: Double): Double =
      if (!v.isFinite()) lo else max(lo, min(hi, v))

    private fun srgbToLinear(c: Double): Double =
      if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
  }
}
