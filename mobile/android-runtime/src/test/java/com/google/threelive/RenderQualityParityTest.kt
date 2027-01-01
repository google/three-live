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

    // Tight light-space AABB directional shadow fitting (Web & iOS parity) shrinks
    // open-reach.glb's 75.3 m loose sphere frustum and selects 2-cascade CSM for large scenes.
    val winterTight =
      RenderScalePolicy.computeTightDirectionalShadowBounds(
        boundsMin = floatArrayOf(-12.02f, -7.01f, -18.0f),
        boundsMax = floatArrayOf(8.68f, 16.29f, 19.59f),
        lightDirection = floatArrayOf(-0.925f, 0.358f, 0.124f),
        minHalfExtent = 0.5f,
      )
    val oldSpan = 23.52f * 1.6f
    assertTrue(winterTight.halfExtent < oldSpan * 0.65f)
    assertTrue(winterTight.depthSpan < oldSpan * 1.2f)
    assertEquals(2, RenderScalePolicy.computeFilamentShadowCascades(winterTight.halfExtent))
    assertEquals(1, RenderScalePolicy.computeFilamentShadowCascades(2.5f))
    assertTrue(RenderScalePolicy.computeFilamentShadowFar(winterTight) > winterTight.depthSpan)

    val zenithTight =
      RenderScalePolicy.computeTightDirectionalShadowBounds(
        boundsMin = floatArrayOf(-5f, 0f, -5f),
        boundsMax = floatArrayOf(5f, 8f, 5f),
        lightDirection = floatArrayOf(0f, 1f, 0f),
      )
    assertTrue(zenithTight.halfExtent.isFinite() && zenithTight.halfExtent > 5f)

    val slope1k =
      RenderScalePolicy.computeDirectionalShadowSlopeBias(
        2f,
        0.02f,
        (2f * winterTight.halfExtent) / 1024f,
      )
    val slope2k =
      RenderScalePolicy.computeDirectionalShadowSlopeBias(
        2f,
        RenderScalePolicy.computeDirectionalShadowNormalBias(winterTight.halfExtent, 2048),
        (2f * winterTight.halfExtent) / 2048f,
      )
    assertTrue(slope1k > slope2k && slope1k in 2.0f..3.5f)
  }

  @Test
  fun textureAnisotropyPolicyAndSessionSamplers() {
    assertEquals(8, RenderScalePolicy.DEFAULT_TEXTURE_ANISOTROPY)
    assertEquals(8, RenderScalePolicy.clampTextureAnisotropy(8))
    assertEquals(1, RenderScalePolicy.clampTextureAnisotropy(1))
    assertEquals(16, RenderScalePolicy.clampTextureAnisotropy(64))
    assertEquals(8, RenderScalePolicy.clampTextureAnisotropy(0))
    assertEquals(8, RenderScalePolicy.clampTextureAnisotropy(-3))
    assertEquals(1, RenderScalePolicy.clampTextureAnisotropy(0.2))
    assertEquals(16, RenderScalePolicy.clampTextureAnisotropy(1e20))
    assertEquals(8, RenderScalePolicy.clampTextureAnisotropy(Double.NaN))
    assertEquals(8, RenderScalePolicy.clampTextureAnisotropy(Double.POSITIVE_INFINITY))

    assertEquals(8, RenderScalePolicy.effectiveTextureAnisotropy(8, 16))
    assertEquals(4, RenderScalePolicy.effectiveTextureAnisotropy(8, 4))
    assertEquals(1, RenderScalePolicy.effectiveTextureAnisotropy(1, 16))
    assertEquals(1, RenderScalePolicy.effectiveTextureAnisotropy(8, 0))

    assertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(9987, 9729))
    assertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(9985, 9729))
    assertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(9986, 9729))
    assertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(9728, 9729))
    assertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(9729, 9729))
    assertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(9984, 9729))
    assertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(9987, 9728))
    assertEquals(8f, RenderScalePolicy.filamentAnisotropy(8, 9987, 9729, 16), 1e-6f)
    assertEquals(1f, RenderScalePolicy.filamentAnisotropy(8, 9728, 9728, 16), 1e-6f)

    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "images": [{"uri": "a.png", "mimeType": "image/png"}],
        "samplers": [
          {"minFilter": 9987, "magFilter": 9729},
          {"minFilter": 9728, "magFilter": 9728}
        ],
        "textures": [
          {"source": 0, "sampler": 0},
          {"source": 0, "sampler": 1}
        ],
        "materials": [
          {"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}},
          {"pbrMetallicRoughness": {"baseColorTexture": {"index": 1}}}
        ]
      }"""
    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(8, session.textureAnisotropy)
    assertEquals(8, session.materialTextureSlots(0)?.texture(TextureSlot.BASE_COLOR)?.sampler?.effectiveAnisotropy(16))
    assertEquals(4, session.materialTextureSlots(0)?.texture(TextureSlot.BASE_COLOR)?.sampler?.effectiveAnisotropy(4))
    assertEquals(1, session.materialTextureSlots(1)?.texture(TextureSlot.BASE_COLOR)?.sampler?.effectiveAnisotropy(16))
    session.setTextureAnisotropy(1)
    assertEquals(1, session.textureAnisotropy)
    assertEquals(1, session.materialTextureSlots(0)?.texture(TextureSlot.BASE_COLOR)?.sampler?.effectiveAnisotropy(16))
    session.setTextureAnisotropy(32)
    assertEquals(16, session.textureAnisotropy)
    assertEquals(16, session.materialTextureSlots(0)?.texture(TextureSlot.BASE_COLOR)?.sampler?.effectiveAnisotropy(16))
  }
}
