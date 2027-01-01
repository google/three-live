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

package com.google.threelive.filament

import com.google.threelive.GltfSceneIndex
import com.google.threelive.OrbitCameraState
import com.google.threelive.ThreeLiveCameraOptions
import com.google.threelive.ThreeLiveRenderers
import com.google.threelive.ThreeLiveSceneCameraOptions
import com.google.threelive.XRLiveSceneCoreHelper
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** JVM tests for the Filament module's pure helpers (no native Filament needed). */
class ThreeLiveFilamentTest {

  @Test
  fun composeTrsMatchesGltfConvention() {
    val out = FloatArray(16)
    // 90° about +Y, translate (1, 2, 3), scale 2.
    val s = Math.sqrt(0.5).toFloat()
    ThreeLiveFilamentRenderer.composeTrs(
      floatArrayOf(1f, 2f, 3f),
      floatArrayOf(0f, s, 0f, s),
      floatArrayOf(2f, 2f, 2f),
      out,
    )
    // +X maps to -Z (scaled by 2); translation in the last column.
    assertEquals(0f, out[0], 1e-6f)
    assertEquals(-2f, out[2], 1e-6f)
    assertEquals(2f, out[5], 1e-6f)
    assertEquals(2f, out[8], 1e-6f)
    assertArrayEquals(floatArrayOf(1f, 2f, 3f, 1f), out.copyOfRange(12, 16), 1e-6f)
  }

  @Test
  fun cameraRayFollowsTheCameraPoseAndProjection() {
    // Camera at (1, 2, 3) turned 90 degrees to look along -X; 90 degree vertical field of view on
    // a portrait screen, with the lens center shifted as AR cameras do.
    val world = floatArrayOf(0f, 0f, -1f, 0f, 0f, 1f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 2f, 3f, 1f)
    val projection = DoubleArray(16)
    projection[0] = 2.0
    projection[5] = 1.0
    projection[8] = 0.1
    projection[10] = -1.0
    projection[11] = -1.0
    val origin = DoubleArray(3)
    val dir = DoubleArray(3)
    // Project a known world point, then check the ray through that pixel reaches it.
    val target = doubleArrayOf(-3.0, 2.5, 2.2)
    val camX = -(target[2] - 3.0)
    val camY = target[1] - 2.0
    val camZ = target[0] - 1.0
    val ndcX = (projection[0] * camX + projection[8] * camZ) / -camZ
    val ndcY = (projection[5] * camY) / -camZ
    ThreeLiveFilamentRenderer.cameraRay(ndcX, ndcY, world, projection, origin, dir)
    assertArrayEquals(doubleArrayOf(1.0, 2.0, 3.0), origin, 1e-6)
    val t = (target[0] - origin[0]) / dir[0]
    assertTrue(t > 0)
    for (k in 0 until 3) assertEquals(target[k], origin[k] + dir[k] * t, 1e-6)
  }

  @Test
  fun rayBoxEntryHitsMissesAndStartsInside() {
    val box = doubleArrayOf(-1.0, -1.0, -1.0, 1.0, 1.0, 1.0)
    val hit =
      ThreeLiveFilamentRenderer.rayBoxEntry(
        doubleArrayOf(0.0, 0.0, 5.0),
        doubleArrayOf(0.0, 0.0, -1.0),
        box,
      )
    assertEquals(4.0, hit!!, 1e-9)
    assertNull(
      ThreeLiveFilamentRenderer.rayBoxEntry(
        doubleArrayOf(0.0, 3.0, 5.0),
        doubleArrayOf(0.0, 0.0, -1.0),
        box,
      )
    )
    assertNull(
      ThreeLiveFilamentRenderer.rayBoxEntry(
        doubleArrayOf(0.0, 0.0, 5.0),
        doubleArrayOf(0.0, 0.0, 1.0),
        box,
      )
    )
    assertEquals(
      0.0,
      ThreeLiveFilamentRenderer.rayBoxEntry(
        doubleArrayOf(0.0, 0.0, 0.0),
        doubleArrayOf(1.0, 0.0, 0.0),
        box,
      )!!,
      1e-9,
    )
  }

  @Test
  fun dynamicMeshTemplateIsAValidUnlitGlb() {
    for (glb in listOf(DynamicMeshTemplate.glb(), DynamicMeshTemplate.splatGlb())) {
      val json = XRLiveSceneCoreHelper.extractGlbJsonChunk(glb)
      assertNotNull(json)
      val index = GltfSceneIndex(json!!)
      assertEquals(1, index.nodeCount)
      assertArrayEquals(intArrayOf(0), index.materialsOfNode(0))
      assertEquals(
        glb.capacity(),
        glb.duplicate().order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt(8),
      )
    }
  }

  @Test
  fun installRegistersFactory() {
    ThreeLiveRenderers.clear()
    ThreeLiveFilament.install()
    assertNotNull(ThreeLiveRenderers.current())
    ThreeLiveRenderers.clear()
  }

  @Test
  fun srgbToLinearAndStudioHelpersMatchCrossPlatformCalibration() {
    // Boundary and Ruby Torus Knot (0xf43f5e = 244/255, 63/255, 94/255) checks.
    assertEquals(0f, ThreeLiveFilamentRenderer.srgbToLinear(0f), 1e-6f)
    assertEquals(1f, ThreeLiveFilamentRenderer.srgbToLinear(1f), 1e-6f)
    assertEquals(0.9046f, ThreeLiveFilamentRenderer.srgbToLinear(244f / 255f), 1e-3f)
    assertEquals(0.0497f, ThreeLiveFilamentRenderer.srgbToLinear(63f / 255f), 1e-3f)
    assertEquals(0.1119f, ThreeLiveFilamentRenderer.srgbToLinear(94f / 255f), 1e-3f)

    // Calibrated metallic keeps diffuse body color while preserving specular reflection.
    assertEquals(0.361f, ThreeLiveFilamentRenderer.effectiveMetallic(0.95f), 1e-3f)
    assertEquals(0.038f, ThreeLiveFilamentRenderer.effectiveMetallic(0.10f), 1e-3f)

    // IEEE 754 binary16 encoding for 0.0, 0.5, 1.0, and 2.0.
    assertEquals(0.toShort(), ThreeLiveFilamentRenderer.floatToHalf(0f))
    assertEquals(0x3800.toShort(), ThreeLiveFilamentRenderer.floatToHalf(0.5f))
    assertEquals(0x3C00.toShort(), ThreeLiveFilamentRenderer.floatToHalf(1.0f))
    assertEquals(0x4000.toShort(), ThreeLiveFilamentRenderer.floatToHalf(2.0f))

    // Studio cubemap buffer and contiguous face offsets across all 5 mip levels (32..2).
    for (level in 0 until 5) {
      val size = 32 shr level
      val faceBytes = size * size * 8
      val buf = ThreeLiveFilamentRenderer.buildStudioCubemapLevelBuffer(size, level / 4f)
      assertEquals(6 * faceBytes, buf.remaining())
      assertArrayEquals(
        intArrayOf(0, faceBytes, 2 * faceBytes, 3 * faceBytes, 4 * faceBytes, 5 * faceBytes),
        ThreeLiveFilamentRenderer.studioCubemapFaceOffsets(size),
      )
    }

    // GltfSceneIndex parses material baseColorFactor, metallicFactor, and roughnessFactor.
    val index =
      GltfSceneIndex(
        """
        {
          "materials": [
            {
              "name": "RubyMat",
              "pbrMetallicRoughness": {
                "baseColorFactor": [0.95686, 0.24706, 0.36863, 1.0],
                "metallicFactor": 0.95,
                "roughnessFactor": 0.15
              },
              "emissiveFactor": [0.1, 0.2, 0.3]
            }
          ]
        }
        """
          .trimIndent()
      )
    assertEquals(1, index.materialBaseColors.size)
    assertArrayEquals(
      floatArrayOf(0.95686f, 0.24706f, 0.36863f, 1.0f),
      index.materialBaseColors[0],
      1e-4f,
    )
    assertArrayEquals(floatArrayOf(0.1f, 0.2f, 0.3f), index.materialEmissive[0], 1e-4f)
    assertEquals(0.95f, index.materialMetallic[0], 1e-4f)
    assertEquals(0.15f, index.materialRoughness[0], 1e-4f)
  }

  @Test
  fun srgbToPbrNeutralClearLinearRoundTripsThroughPbrNeutralToneMapper() {
    val palette =
      listOf(
        floatArrayOf(0f, 0f, 0f), // #000000 pure black
        floatArrayOf(11f / 255f, 18f / 255f, 32f / 255f), // #0b1220 default dark studio backdrop
        floatArrayOf(
          248f / 255f,
          250f / 255f,
          252f / 255f,
        ), // #f8fafc Lesson 7 vector canvas backdrop
        floatArrayOf(1f, 1f, 1f), // #ffffff pure white
        floatArrayOf(244f / 255f, 63f / 255f, 94f / 255f), // #f43f5e ruby
        floatArrayOf(59f / 255f, 130f / 255f, 246f / 255f), // #3b82f6 blue
        floatArrayOf(16f / 255f, 185f / 255f, 129f / 255f), // #10b981 emerald
      )
    for (targetSrgb in palette) {
      val clearLinear =
        ThreeLiveFilamentRenderer.srgbToPbrNeutralClearLinear(
          targetSrgb[0],
          targetSrgb[1],
          targetSrgb[2],
        )
      val postTonemapLinear =
        ThreeLiveFilamentRenderer.pbrNeutralToneMap(clearLinear[0], clearLinear[1], clearLinear[2])
      val actualSrgb =
        floatArrayOf(
          ThreeLiveFilamentRenderer.linearToSrgb(postTonemapLinear[0]),
          ThreeLiveFilamentRenderer.linearToSrgb(postTonemapLinear[1]),
          ThreeLiveFilamentRenderer.linearToSrgb(postTonemapLinear[2]),
        )
      assertArrayEquals(targetSrgb, actualSrgb, 1e-3f)
    }
  }

  /**
   * Reference copy of Filament's `GenericToneMapper` (`ToneMapper.cpp`: `setParameters` and
   * `operator()`), in double precision. Returns `[a - midGrayOut * b, toneMapped(x)]`.
   */
  private fun genericToneMap(x: Double, params: FloatArray): DoubleArray {
    val contrast = maxOf(params[0].toDouble(), 1e-5)
    val midGrayIn = params[1].toDouble().coerceIn(1e-5, 1.0)
    val midGrayOut = params[2].toDouble().coerceIn(1e-5, 1.0)
    val hdrMax = maxOf(params[3].toDouble(), 1.0)
    val a = Math.pow(midGrayIn, contrast)
    val b = Math.pow(hdrMax, contrast)
    val c = a - midGrayOut * b
    val inputScale = (a * b * (midGrayOut - 1.0)) / c
    val outputScale = midGrayOut * (a - b) / c
    val xc = Math.pow(x, contrast)
    return doubleArrayOf(c, outputScale * xc / (xc + inputScale))
  }

  @Test
  fun reinhardGenericParamsAreFiniteAndMatchReinhard() {
    val params = ThreeLiveFilamentRenderer.REINHARD_GENERIC_PARAMS
    assertNotEquals(0.0, genericToneMap(1.0, params)[0], 1e-6)
    for (x in listOf(0.0, 0.18, 1.0, 4.0, 16.0)) {
      val y = genericToneMap(x, params)[1]
      assertTrue("reinhard($x) must be finite, got $y", y.isFinite())
      assertEquals(x / (1.0 + x), y, 2e-3)
    }
    // The previous parameters (1.5, 1, 1, 1) divide 0 by 0 in Filament and render NaN.
    assertTrue(genericToneMap(1.0, floatArrayOf(1.5f, 1f, 1f, 1f))[1].isNaN())
  }

  @Test
  fun toneMapperKindForMatchesWebModes() {
    assertEquals(ToneMapperKind.ACES, ThreeLiveFilamentRenderer.toneMapperKindFor("aces"))
    assertEquals(ToneMapperKind.AGX, ThreeLiveFilamentRenderer.toneMapperKindFor("AGX "))
    assertEquals(
      ToneMapperKind.GENERIC_REINHARD,
      ThreeLiveFilamentRenderer.toneMapperKindFor("reinhard"),
    )
    assertEquals(ToneMapperKind.LINEAR, ThreeLiveFilamentRenderer.toneMapperKindFor("none"))
    assertEquals(ToneMapperKind.PBR_NEUTRAL, ThreeLiveFilamentRenderer.toneMapperKindFor("neutral"))
    assertEquals(ToneMapperKind.PBR_NEUTRAL, ThreeLiveFilamentRenderer.toneMapperKindFor("bogus"))
    assertEquals("agx", ThreeLiveFilamentRenderer.normalizeToneMappingMode(" AgX"))
    assertEquals("neutral", ThreeLiveFilamentRenderer.normalizeToneMappingMode(""))
  }

  @Test
  fun clearLinearForInvertsTheActiveToneMapper() {
    val srgb = floatArrayOf(59f / 255f, 130f / 255f, 246f / 255f)
    assertArrayEquals(
      ThreeLiveFilamentRenderer.srgbToPbrNeutralClearLinear(srgb[0], srgb[1], srgb[2]),
      ThreeLiveFilamentRenderer.clearLinearFor("neutral", srgb[0], srgb[1], srgb[2]),
      1e-6f,
    )
    val none = ThreeLiveFilamentRenderer.clearLinearFor("none", srgb[0], srgb[1], srgb[2])
    for (i in 0 until 3) {
      assertEquals(ThreeLiveFilamentRenderer.srgbToLinear(srgb[i]), none[i], 1e-6f)
    }
    // Reinhard round-trips through x / (1 + x) back to the display color.
    val reinhard = ThreeLiveFilamentRenderer.clearLinearFor("reinhard", srgb[0], srgb[1], srgb[2])
    for (i in 0 until 3) {
      val y = reinhard[i] / (1f + reinhard[i])
      assertEquals(srgb[i], ThreeLiveFilamentRenderer.linearToSrgb(y), 1e-3f)
    }
  }

  @Test
  fun ambientOcclusionGtaoUsesFilamentNativeGtao() {
    val gtaoType =
      com.google.android.filament.View.AmbientOcclusionOptions.AmbientOcclusionType.GTAO
    val gtao = ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("gtao", 1f, 0.4f, "medium")
    assertTrue(gtao.enabled)
    assertEquals(gtaoType, gtao.aoType)
    assertEquals(0.4f, gtao.radius, 1e-6f)
    assertEquals(4, gtao.gtaoSampleSliceCount)
    assertEquals(3, gtao.gtaoSampleStepsPerSlice)
    assertEquals(0.5f, gtao.resolution, 1e-6f)

    val auto = ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("auto", 1f, 0.3f, "high")
    assertTrue(auto.enabled)
    assertEquals(gtaoType, auto.aoType)
    assertEquals(6, auto.gtaoSampleSliceCount)
    assertEquals(1.0f, auto.resolution, 1e-6f)

    val low = ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("gtao", 5f, 99f, "low")
    assertEquals(2, low.gtaoSampleSliceCount)
    assertEquals(2f, low.intensity, 1e-6f) // clamps like Web (0..2)
    assertEquals(1.5f, low.radius, 1e-6f)

    assertFalse(ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("off", 1f, 0.3f, "medium").enabled)
    assertFalse(ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("bake", 1f, 0.3f, "medium").enabled)
    assertFalse(ThreeLiveFilamentRenderer.buildAmbientOcclusionOptions("gtao", 0f, 0.3f, "medium").enabled)
  }

  @Test
  fun shadowMapsAndAmbientOcclusionHelpersMatchWebModes() {
    assertEquals("auto", ThreeLiveFilamentRenderer.normalizeShadowMapsMode("auto"))
    assertEquals("pcf", ThreeLiveFilamentRenderer.normalizeShadowMapsMode(" PCF "))
    assertEquals("pcss", ThreeLiveFilamentRenderer.normalizeShadowMapsMode("PCSS"))
    assertEquals("off", ThreeLiveFilamentRenderer.normalizeShadowMapsMode("off"))
    assertEquals("auto", ThreeLiveFilamentRenderer.normalizeShadowMapsMode("unknown"))

    assertEquals("off", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionMode("off"))
    assertEquals("gtao", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionMode(" GTAO "))
    assertEquals("bake", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionMode("bake"))
    assertEquals("auto", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionMode("auto"))
    assertEquals("off", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionMode("bogus"))

    assertEquals("low", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionQuality("LOW"))
    assertEquals("medium", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionQuality("medium"))
    assertEquals("high", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionQuality(" high "))
    assertEquals("medium", ThreeLiveFilamentRenderer.normalizeAmbientOcclusionQuality("bogus"))

    assertEquals("off", ThreeLiveFilamentRenderer.normalizeScreenSpaceContactShadowsMode(null))
    assertEquals("on", ThreeLiveFilamentRenderer.normalizeScreenSpaceContactShadowsMode(""))
    assertEquals("on", ThreeLiveFilamentRenderer.normalizeScreenSpaceContactShadowsMode(" ON "))
    assertEquals("auto", ThreeLiveFilamentRenderer.normalizeScreenSpaceContactShadowsMode("auto"))
    assertEquals("off", ThreeLiveFilamentRenderer.normalizeScreenSpaceContactShadowsMode("bogus"))

    val csOff =
      ThreeLiveFilamentRenderer.buildLightShadowOptions(
        mapSize = 2048,
        constantBias = 0.001f,
        normalBias = 0.5f,
        lightSize = 0.15f,
      )
    assertFalse(csOff.screenSpaceContactShadows)

    val csOn =
      ThreeLiveFilamentRenderer.buildLightShadowOptions(
        mapSize = 4096,
        constantBias = 0.001f,
        normalBias = 0.5f,
        lightSize = 0.15f,
        screenSpaceContactShadows = true,
        contactShadowDistance = 0.45f,
        contactShadowSteps = 12,
      )
    assertTrue(csOn.screenSpaceContactShadows)
    assertEquals(2048, csOn.mapSize)
    assertEquals(0.45f, csOn.maxShadowDistance, 1e-6f)
    assertEquals(12, csOn.stepCount)

    val csClamped =
      ThreeLiveFilamentRenderer.buildLightShadowOptions(
        mapSize = 1024,
        constantBias = 0.001f,
        normalBias = 0.5f,
        lightSize = 0.15f,
        screenSpaceContactShadows = true,
        contactShadowDistance = 99f,
        contactShadowSteps = 1,
      )
    assertEquals(2.0f, csClamped.maxShadowDistance, 1e-6f)
    assertEquals(4, csClamped.stepCount)

    // 2-cascade stabilized CSM for large directional scenes (grazing shadow acne parity).
    val csm =
      ThreeLiveFilamentRenderer.buildLightShadowOptions(
        mapSize = 2048,
        constantBias = 0.001f,
        normalBias = 0.85f,
        lightSize = 0.15f,
        shadowCascades = 2,
        cascadeSplitPositions = floatArrayOf(0.25f),
        shadowFar = 72f,
        stable = true,
      )
    assertEquals(2, csm.shadowCascades)
    assertEquals(3, csm.cascadeSplitPositions.size)
    assertEquals(0.25f, csm.cascadeSplitPositions[0], 1e-6f)
    assertEquals(72f, csm.shadowFar, 1e-6f)
    assertTrue(csm.stable)
    val csmClamped =
      ThreeLiveFilamentRenderer.buildLightShadowOptions(
        mapSize = 1024,
        constantBias = 0.001f,
        normalBias = 0.5f,
        lightSize = 0.15f,
        shadowCascades = 9,
      )
    assertEquals(4, csmClamped.shadowCascades)

    // lightSize -> Filament shadowBulbRadius (meters), matching USDZ inputs:radius = lightSize * 0.5.
    assertEquals(0.075f, ThreeLiveFilamentRenderer.shadowBulbRadiusFor(0.15f), 1e-6f)
    assertEquals(0.225f, ThreeLiveFilamentRenderer.shadowBulbRadiusFor(0.45f), 1e-6f)
    assertEquals(0.005f, ThreeLiveFilamentRenderer.shadowBulbRadiusFor(0f), 1e-6f)
    assertEquals(2.5f, ThreeLiveFilamentRenderer.shadowBulbRadiusFor(99f), 1e-6f)
    assertEquals(0.075f, ThreeLiveFilamentRenderer.shadowBulbRadiusFor(Float.NaN), 1e-6f)

    // GltfSceneIndex parses camelCase lightSize, snake_case light_size, clamping, and default 0.15.
    val index =
      GltfSceneIndex(
        """
        {
          "extensions": {
            "KHR_lights_punctual": {
              "lights": [
                {"type": "directional", "intensity": 2.0, "extras": {"shadow": {"cast": true, "lightSize": 0.45}}},
                {"type": "spot", "intensity": 1.5, "extras": {"shadow": {"cast": true, "light_size": 10.0}}},
                {"type": "directional", "intensity": 1.0, "extras": {"shadow": {"cast": true, "lightSize": 0.0001}}},
                {"type": "spot", "intensity": 1.0, "extras": {"shadow": {"cast": true}}}
              ]
            }
          },
          "nodes": [
            {"name": "L0", "extensions": {"KHR_lights_punctual": {"light": 0}}},
            {"name": "L1", "extensions": {"KHR_lights_punctual": {"light": 1}}},
            {"name": "L2", "extensions": {"KHR_lights_punctual": {"light": 2}}},
            {"name": "L3", "extensions": {"KHR_lights_punctual": {"light": 3}}}
          ]
        }
        """
          .trimIndent()
      )
    assertEquals(4, index.punctualLights.size)
    assertEquals(0.45f, index.punctualLights[0].shadow!!.lightSize, 1e-6f)
    assertEquals(5.0f, index.punctualLights[1].shadow!!.lightSize, 1e-6f)
    assertEquals(0.01f, index.punctualLights[2].shadow!!.lightSize, 1e-6f)
    assertEquals(0.15f, index.punctualLights[3].shadow!!.lightSize, 1e-6f)
  }

  @Test
  fun unconditionalKhrLightsAndStudioLightCoordination() {
    // Studio lights are active only when neither scene punctual lights nor daylight are active.
    assertTrue(ThreeLiveFilamentRenderer.studioLightsEnabled(false, false))
    assertFalse(ThreeLiveFilamentRenderer.studioLightsEnabled(true, false))
    assertFalse(ThreeLiveFilamentRenderer.studioLightsEnabled(false, true))
    assertFalse(ThreeLiveFilamentRenderer.studioLightsEnabled(true, true))

    // Sun shadow casting stays active during daytime even when scene punctual lights exist,
    // and stays OFF during dusk/night (daylightSunActive = false) even with 0 punctual lights
    // (no studio fallback leak!).
    assertTrue(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, true, true, true, true))
    assertTrue(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, true, false, false, true))
    assertFalse(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, true, false, false, false))
    assertFalse(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, true, true, true, false))
    assertFalse(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(true, true, false, false, true))
    assertTrue(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, false, false, false))
    assertFalse(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(false, false, true, false))
    assertFalse(ThreeLiveFilamentRenderer.sunShadowCasterEnabled(true, true, false, false))

    // Filament Sunny-16 intensity calibration scales Three.js units and preserves physical lux.
    assertEquals(90_000f, ThreeLiveFilamentRenderer.filamentLightIntensity("directional", 1.8f), 1f)
    assertEquals(50_000f, ThreeLiveFilamentRenderer.filamentLightIntensity("point", 2.0f), 1f)
    assertEquals(120_000f, ThreeLiveFilamentRenderer.filamentLightIntensity("directional", 120_000f), 1f)
    assertEquals(0f, ThreeLiveFilamentRenderer.filamentLightIntensity("point", 0f), 1e-6f)
    assertEquals(0f, ThreeLiveFilamentRenderer.filamentLightIntensity("point", Float.NaN), 1e-6f)

    // Unshadowed PointLight, SpotLight, and DirectionalLight parse with shadow == null.
    val index =
      GltfSceneIndex(
        """
        {
          "extensions": {
            "KHR_lights_punctual": {
              "lights": [
                {"name": "PlainPoint", "type": "point", "intensity": 2.5, "range": 6.0},
                {"name": "PlainSpot", "type": "spot", "intensity": 3.0, "range": 10.0, "spot": {"innerConeAngle": 0.4, "outerConeAngle": 0.6}},
                {"name": "PlainDir", "type": "directional", "intensity": 1.8}
              ]
            }
          },
          "nodes": [
            {"name": "PlainPoint", "translation": [1, 2, 1], "extensions": {"KHR_lights_punctual": {"light": 0}}},
            {"name": "PlainSpot", "translation": [-2, 4, 2], "extensions": {"KHR_lights_punctual": {"light": 1}}},
            {"name": "PlainDir", "translation": [3, 5, 4], "extensions": {"KHR_lights_punctual": {"light": 2}}}
          ]
        }
        """
          .trimIndent()
      )
    assertEquals(3, index.punctualLights.size)
    assertEquals(listOf("point", "spot", "directional"), index.punctualLights.map { it.type })
    assertTrue(index.punctualLights.all { it.shadow == null })
  }

  @Test
  fun daylightSkyCubemapReusesTextureAndBuildsDistinctAsyncBuffers() {
    assertTrue(ThreeLiveFilamentRenderer.shouldReuseDaylightSkyCubemap(true, true))
    assertFalse(ThreeLiveFilamentRenderer.shouldReuseDaylightSkyCubemap(false, true))
    assertFalse(ThreeLiveFilamentRenderer.shouldReuseDaylightSkyCubemap(true, false))
    assertFalse(ThreeLiveFilamentRenderer.shouldReuseDaylightSkyCubemap(false, false))

    val noon = com.google.threelive.DaylightController.evaluateDaylightState(12.0, 145.0)
    val night = com.google.threelive.DaylightController.evaluateDaylightState(22.5, 145.0)
    val sky = com.google.threelive.SkyOptions(mode = com.google.threelive.SkyMode.ATMOSPHERIC)
    val size = 8
    val expectedBytes = 6 * size * size * 8

    val noonBufA = ThreeLiveFilamentRenderer.buildDaylightSkyCubemapBuffer(size, noon, sky)
    val noonBufB = ThreeLiveFilamentRenderer.buildDaylightSkyCubemapBuffer(size, noon, sky)
    val nightBuf = ThreeLiveFilamentRenderer.buildDaylightSkyCubemapBuffer(size, night, sky)

    assertEquals(expectedBytes, noonBufA.remaining())
    assertEquals(expectedBytes, nightBuf.remaining())
    // Fresh direct ByteBuffer per upload ensures async Filament JNI uploads never race.
    assertTrue(noonBufA !== noonBufB)
    assertEquals(noonBufA, noonBufB)
    assertNotEquals(noonBufA, nightBuf)
  }

  @Test
  fun effectiveExposureCombinesHostAndMoodExposure() {
    assertEquals(1.0f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(1.0f, null), 1e-6f)
    assertEquals(1.6f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(1.6f, null), 1e-6f)
    assertEquals(1.2f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(1.5f, 0.8f), 1e-6f)
    assertEquals(0.05f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(0.0f, null), 1e-6f)
    assertEquals(4.0f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(10.0f, 2.0f), 1e-6f)
    assertEquals(1.0f, ThreeLiveFilamentRenderer.resolveEffectiveExposure(Float.NaN, null), 1e-6f)
  }

  @Test
  fun sceneSwitchAndHostClearRestoreDefaultOrbitAndFov() {
    val orbit = OrbitCameraState()
    val pinnedHost =
      ThreeLiveCameraOptions(
        cameraOrbit = "45deg 60deg 5m",
        cameraTarget = "1m 2m 0m",
        minCameraOrbit = "-30deg 30deg 2m",
        maxCameraOrbit = "60deg 120deg 8m",
        fieldOfView = "55deg",
        minFieldOfView = "20deg",
        maxFieldOfView = "70deg",
      )
    ThreeLiveFilamentRenderer.applySceneLoadCamera(orbit, pinnedHost, null)
    orbit.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(Math.toRadians(45.0), orbit.theta, 1e-9)
    assertEquals(Math.toRadians(30.0), orbit.phi, 1e-9)
    assertEquals(5.0, orbit.distance, 1e-9)
    assertEquals(55.0, orbit.fieldOfViewDeg, 1e-9)

    // Host clears pinned camera state on the same scene (e.g. Reset after pinned options).
    val clearedHost = ThreeLiveCameraOptions()
    ThreeLiveFilamentRenderer.applyHostCameraOptionsUpdate(orbit, pinnedHost, clearedHost, null)
    orbit.snap()
    val defaultIdeal = 1.0 / Math.sin(Math.toRadians(15.0))
    assertEquals(0.0, orbit.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), orbit.phi, 1e-9)
    assertEquals(1.05 * defaultIdeal, orbit.distance, 1e-9)
    assertEquals(30.0, orbit.fieldOfViewDeg, 1e-9)
    assertEquals(30.0, orbit.framedFieldOfViewDeg, 1e-9)
    assertEquals(12.0, orbit.minimumFieldOfViewDeg, 1e-9)
    assertEquals(30.0, orbit.maximumFieldOfViewDeg, 1e-9)
    assertFalse(orbit.hasCustomTarget)

    // Scene switch after pinned scene + manual drag/pan restores fresh auto-framing on load.
    ThreeLiveFilamentRenderer.applySceneLoadCamera(
      orbit,
      pinnedHost,
      ThreeLiveSceneCameraOptions(cameraTarget = "0m 1m 0m"),
    )
    orbit.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    orbit.drag(-80.0, 20.0, 100L)
    orbit.snap()

    ThreeLiveFilamentRenderer.applySceneLoadCamera(orbit, clearedHost, null)
    orbit.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(0.0, orbit.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), orbit.phi, 1e-9)
    assertEquals(1.05 * defaultIdeal, orbit.distance, 1e-9)
    assertEquals(30.0, orbit.fieldOfViewDeg, 1e-9)
    assertEquals(30.0, orbit.framedFieldOfViewDeg, 1e-9)
    assertFalse(orbit.hasCustomTarget)
  }

  @Test
  fun resolveSceneRootMatrixUsesArPlacementWhenActiveAndPlaced() {
    val arMatrix =
      floatArrayOf(
        0f, 0f, -2f, 0f,
        0f, 2f, 0f, 0f,
        2f, 0f, 0f, 0f,
        1f, 0.25f, -3f, 1f,
      )
    val orbitMatrix =
      floatArrayOf(
        1f, 0f, 0f, 0f,
        0f, 1f, 0f, 0f,
        0f, 0f, 1f, 0f,
        0f, 5f, 0f, 1f,
      )
    val out = FloatArray(16)

    // No asset or undersized buffer returns false.
    assertFalse(
      ThreeLiveFilamentRenderer.resolveSceneRootMatrix(
        hasAsset = false,
        isArActive = true,
        arPlaced = true,
        arModelMatrix = arMatrix,
        modelScale = 1f,
        out = out,
      ) { System.arraycopy(orbitMatrix, 0, it, 0, 16) }
    )
    assertFalse(
      ThreeLiveFilamentRenderer.resolveSceneRootMatrix(
        hasAsset = true,
        isArActive = false,
        arPlaced = false,
        arModelMatrix = arMatrix,
        modelScale = 1f,
        out = FloatArray(8),
      ) { System.arraycopy(orbitMatrix, 0, it, 0, 16) }
    )

    // Active AR before placement returns false instead of orbit or hidden (-1000y) matrix.
    assertFalse(
      ThreeLiveFilamentRenderer.resolveSceneRootMatrix(
        hasAsset = true,
        isArActive = true,
        arPlaced = false,
        arModelMatrix = arMatrix,
        modelScale = 3f,
        out = out,
      ) { System.arraycopy(orbitMatrix, 0, it, 0, 16) }
    )

    // Active AR once placed returns arModelMatrix directly (ignoring orbit and modelScale).
    assertTrue(
      ThreeLiveFilamentRenderer.resolveSceneRootMatrix(
        hasAsset = true,
        isArActive = true,
        arPlaced = true,
        arModelMatrix = arMatrix,
        modelScale = 3f,
        out = out,
      ) { System.arraycopy(orbitMatrix, 0, it, 0, 16) }
    )
    assertArrayEquals(arMatrix, out, 1e-6f)

    // Exiting AR restores orbit root matrix scaled by modelScale.
    assertTrue(
      ThreeLiveFilamentRenderer.resolveSceneRootMatrix(
        hasAsset = true,
        isArActive = false,
        arPlaced = false,
        arModelMatrix = arMatrix,
        modelScale = 3f,
        out = out,
      ) { System.arraycopy(orbitMatrix, 0, it, 0, 16) }
    )
    val expectedOrbit = orbitMatrix.copyOf()
    for (i in intArrayOf(0, 1, 2, 4, 5, 6, 8, 9, 10)) expectedOrbit[i] *= 3f
    assertArrayEquals(expectedOrbit, out, 1e-6f)
  }
}
