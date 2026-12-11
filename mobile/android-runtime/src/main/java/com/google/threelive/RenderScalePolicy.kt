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
}
