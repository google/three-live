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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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

  @Test
  fun directionalShadowNormalBiasIsBoundedAndAvoidsVsm() {
    assertFalse(RenderScalePolicy.shadowModeUsesVsm("pcss"))
    assertFalse(RenderScalePolicy.shadowModeUsesVsm("auto"))
    assertTrue(RenderScalePolicy.shadowModePcfRadius("pcss") > RenderScalePolicy.shadowModePcfRadius("pcf"))

    // Large architectural lot (r = 28 m, half = 39.2 m): bias stays <= 20 mm (< 44 mm door).
    val bias4k = RenderScalePolicy.computeDirectionalShadowNormalBias(39.2f, 4096)
    assertEquals((2f * 39.2f / 4096f) * 0.85f, bias4k, 1e-5f)
    assertTrue(bias4k <= 0.02f)

    val bias2k = RenderScalePolicy.computeDirectionalShadowNormalBias(39.2f, 2048)
    assertEquals(0.02f, bias2k, 1e-6f)

    val biasSmall = RenderScalePolicy.computeDirectionalShadowNormalBias(0.35f, 2048)
    assertEquals(0.001f, biasSmall, 1e-6f)

    // Explicit authored normalBias is honored and clamped to [0, 0.2].
    assertEquals(0.035f, RenderScalePolicy.computeDirectionalShadowNormalBias(39.2f, 2048, 0.035f), 1e-6f)
    assertEquals(0.2f, RenderScalePolicy.computeDirectionalShadowNormalBias(39.2f, 2048, 0.9f), 1e-6f)

    // Filament texel normalBias converts 20 mm cap into ~0.52 texels on r = 28 m @ 2048^2.
    val texels2k = RenderScalePolicy.computeFilamentTexelNormalBias(39.2f, 2048, null)
    assertEquals(0.02f / (78.4f / 2048f), texels2k, 1e-4f)
    assertTrue(texels2k < 0.55f)
    assertEquals(0.85f, RenderScalePolicy.computeFilamentTexelNormalBias(39.2f, 4096, null), 1e-4f)
    assertTrue(RenderScalePolicy.computeFilamentTexelNormalBias(0.28f, 1024, null) <= 1.0f)
  }
}
