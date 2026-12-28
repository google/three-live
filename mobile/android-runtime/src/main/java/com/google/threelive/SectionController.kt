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

/** Axis identifier for [SectionController] (mirrors `SectionAxis` in `three-live/src/plugins/section.ts`). */
enum class SectionAxis(val wireName: String, internal val axisIndex: Int) {
  NONE("none", 2),
  X("x", 0),
  Y("y", 1),
  Z("z", 2),
  NEG_X("-x", 0),
  NEG_Y("-y", 1),
  NEG_Z("-z", 2);

  companion object {
    @JvmStatic
    fun parse(raw: String?): SectionAxis? {
      val norm = (raw ?: "none").trim().lowercase(Locale.US).removePrefix("+")
      if (norm.isEmpty()) return NONE
      return entries.firstOrNull { it.wireName == norm }
    }
  }
}

/** Active section-plane state (mirrors `SectionState` in `three-live/src/plugins/section.ts`). */
data class SectionState(
  val axis: SectionAxis = SectionAxis.NONE,
  val offsetMeters: Double = 0.0,
  val normalized: Double = 0.5,
  val capMode: SectionCapMode = SectionCapMode.NONE,
  val capColor: String? = null,
) {
  /** Canonical `section-plane` attribute value (`"none"` or `"<axis>:<meters>"`). */
  val sectionPlaneAttribute: String
    get() =
      if (axis == SectionAxis.NONE) "none"
      else String.format(Locale.US, "%s:%.4f", axis.wireName, offsetMeters)

  /** Canonical `section-cap` attribute value (`"solid"` or `"none"`). */
  val sectionCapAttribute: String
    get() = capMode.wireName
}

/**
 * Ergonomic section-plane controller supporting explicit meters, physical units (`mm`, `cm`, `m`,
 * `ft`, `in`), and normalized `[0..1]` fractions of scene bounds (cross-platform parity with
 * `three-live/section`).
 */
class SectionController(
  private var boundsMin: DoubleArray = doubleArrayOf(-2.0, -2.0, -2.0),
  private var boundsMax: DoubleArray = doubleArrayOf(2.0, 2.0, 2.0),
) {
  private var state = SectionState()

  /** Optional callback invoked with both [SectionState] and renderer-ready [ExplodedView.SectionPlaneState]. */
  var onChange: ((SectionState, ExplodedView.SectionPlaneState) -> Unit)? = null

  /** Updates the scene bounds used to resolve normalized `[0..1]` section offsets. */
  fun updateBounds(min: DoubleArray, max: DoubleArray) {
    if (min.size >= 3 && max.size >= 3) {
      boundsMin = min.copyOf(3)
      boundsMax = max.copyOf(3)
    }
  }

  fun getSectionPlane(): SectionState = state

  /** Returns the renderer-ready [ExplodedView.SectionPlaneState]. */
  fun currentPlaneState(): ExplodedView.SectionPlaneState =
    ExplodedView.parseSectionPlane(state.sectionPlaneAttribute)

  /** Sets the active section plane using an explicit meter offset (or preserves current normalized fraction). */
  @JvmOverloads
  fun setSectionPlane(axis: SectionAxis, offsetMeters: Double? = null) {
    state =
      if (axis == SectionAxis.NONE) {
        state.copy(axis = SectionAxis.NONE, offsetMeters = 0.0)
      } else {
        val (lo, hi) = axisBounds(axis)
        val (m, n) =
          if (offsetMeters != null) resolveSectionOffset(offsetMeters, lo, hi)
          else resolveSectionOffset(String.format(Locale.US, "%.4f", state.normalized), lo, hi)
        state.copy(axis = axis, offsetMeters = m, normalized = n)
      }
    onChange?.invoke(state, currentPlaneState())
  }

  /** Sets the active section plane using a unit string (`"1.2m"`, `"120cm"`) or normalized fraction (`"0.5"`). */
  fun setSectionPlane(axis: SectionAxis, offset: String) {
    state =
      if (axis == SectionAxis.NONE) {
        state.copy(axis = SectionAxis.NONE, offsetMeters = 0.0)
      } else {
        val (lo, hi) = axisBounds(axis)
        val (m, n) = resolveSectionOffset(offset, lo, hi)
        state.copy(axis = axis, offsetMeters = m, normalized = n)
      }
    onChange?.invoke(state, currentPlaneState())
  }

  /** Disables section clipping. */
  fun clearSectionPlane() {
    setSectionPlane(SectionAxis.NONE)
  }

  /** Sets the active `section-cap` mode (`SOLID` or `NONE`) and optional hex `section-cap-color`. */
  @JvmOverloads
  fun setSectionCap(mode: SectionCapMode, color: String? = state.capColor) {
    state = state.copy(capMode = mode, capColor = color)
    onChange?.invoke(state, currentPlaneState())
  }

  /** Applies declarative `section-plane`, `section-axis`, `section-offset`, `section-cap`, and `section-cap-color` attributes. */
  @JvmOverloads
  fun syncAttributes(
    sectionPlane: String? = null,
    sectionAxis: String? = null,
    sectionOffset: String? = null,
    sectionCap: String? = null,
    sectionCapColor: String? = null,
  ) {
    if (sectionCap != null) {
      state = state.copy(capMode = SectionCapMode.parse(sectionCap))
    }
    if (sectionCapColor != null) {
      state =
        state.copy(
          capColor =
            if (SectionCapBuilder.parseSectionCapColor(sectionCapColor) != null) sectionCapColor.trim()
            else null,
        )
    }
    val rawPlane = sectionPlane?.trim()?.lowercase(Locale.US) ?: ""
    val rawAxis = sectionAxis?.trim()?.lowercase(Locale.US) ?: ""

    if (rawPlane.contains(":")) {
      val parts = rawPlane.split(":", limit = 2).map { it.trim() }
      val ax = SectionAxis.parse(parts[0])
      val meters = parts.getOrNull(1)?.toDoubleOrNull()
      if (ax != null && ax != SectionAxis.NONE && meters != null && meters.isFinite()) {
        setSectionPlane(ax, meters)
        return
      }
    }

    val bareRaw = rawAxis.ifEmpty { rawPlane }
    val ax = SectionAxis.parse(bareRaw)
    if (ax != null && ax != SectionAxis.NONE) {
      setSectionPlane(ax, sectionOffset ?: "0.5")
    } else if (rawPlane.isEmpty() || rawPlane == "none" || rawPlane == "false") {
      clearSectionPlane()
    }
  }

  private fun axisBounds(axis: SectionAxis): Pair<Double, Double> {
    val idx = axis.axisIndex
    val lo = boundsMin.getOrElse(idx) { -2.0 }
    val hi = boundsMax.getOrElse(idx) { 2.0 }
    return if (lo.isFinite() && hi.isFinite()) lo to hi else -2.0 to 2.0
  }

  companion object {
    private val UNIT_REGEX = Regex("^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))(mm|cm|m|ft|in)$")

    /**
     * Resolves an offset string (`"1.2m"`, `"120cm"`, `"500mm"`, `"4ft"`, `"24in"`, or `"0.5"`
     * normalized fraction) against `[min, max]`.
     */
    @JvmStatic
    fun resolveSectionOffset(raw: String?, min: Double, max: Double): Pair<Double, Double> {
      val span = Math.max(1e-4, max - min)
      val s = raw?.trim()?.lowercase(Locale.US) ?: ""
      if (s.isEmpty()) return (min + span * 0.5) to 0.5

      val m = UNIT_REGEX.matchEntire(s)
      if (m != null) {
        val base = m.groupValues[1].toDoubleOrNull()
        if (base != null && base.isFinite()) {
          val scale =
            when (m.groupValues[2]) {
              "cm" -> 0.01
              "mm" -> 0.001
              "ft" -> 0.3048
              "in" -> 0.0254
              else -> 1.0
            }
          val meters = base * scale
          val norm = Math.max(0.0, Math.min(1.0, (meters - min) / span))
          return meters to norm
        }
      }

      val num = s.toDoubleOrNull()
      if (num != null && num.isFinite()) {
        val norm = Math.max(0.0, Math.min(1.0, num))
        return (min + span * norm) to norm
      }
      return (min + span * 0.5) to 0.5
    }

    /** Resolves an explicit meter value against `[min, max]`. */
    @JvmStatic
    fun resolveSectionOffset(meters: Double, min: Double, max: Double): Pair<Double, Double> {
      val span = Math.max(1e-4, max - min)
      if (!meters.isFinite()) return (min + span * 0.5) to 0.5
      val norm = Math.max(0.0, Math.min(1.0, (meters - min) / span))
      return meters to norm
    }
  }
}
