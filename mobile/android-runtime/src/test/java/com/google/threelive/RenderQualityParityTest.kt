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

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Phase P5 cross-platform parity tests for `max-dpr` render-scale policy on Android.
 * (Filament `ambient-occlusion="gtao"` and `shadow-maps="pcss"` are wired in
 * `ThreeLiveFilamentRenderer.kt`.)
 */
class RenderQualityParityTest {

  @Test
  fun renderScalePolicyClampsAndComputesScaleRatio() {
    assertEquals(2.0, RenderScalePolicy.DEFAULT_MAX_DPR, 1e-6)
    assertEquals(1.5, RenderScalePolicy.clampMaxDpr(1.5), 1e-6)
    assertEquals(0.5, RenderScalePolicy.clampMaxDpr(0.1), 1e-6)
    assertEquals(4.0, RenderScalePolicy.clampMaxDpr(9.0), 1e-6)
    assertEquals(2.0, RenderScalePolicy.clampMaxDpr(Double.NaN), 1e-6)

    // 3x Android xxhdpi display capped at max-dpr=2.0 -> effective 2.0, scale 2/3.
    assertEquals(2.0, RenderScalePolicy.effectiveDpr(3.0, 2.0), 1e-6)
    assertEquals(2.0 / 3.0, RenderScalePolicy.renderScaleFactor(3.0, 2.0), 1e-6)
    // 2x display with max-dpr=2.0 -> unscaled (1.0).
    assertEquals(1.0, RenderScalePolicy.renderScaleFactor(2.0, 2.0), 1e-6)
  }
}
