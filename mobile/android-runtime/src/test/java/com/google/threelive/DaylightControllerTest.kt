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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DaylightControllerTest {

  @Test
  fun parseTimeOfDayAndPresets() {
    assertNull(DaylightController.parseTimeOfDay("off"))
    assertNull(DaylightController.parseTimeOfDay(""))
    assertNull(DaylightController.parseTimeOfDay(null))
    assertEquals(6.0, DaylightController.parseTimeOfDay("dawn")!!, 1e-6)
    assertEquals(12.0, DaylightController.parseTimeOfDay("noon")!!, 1e-6)
    assertEquals(17.5, DaylightController.parseTimeOfDay("golden-hour")!!, 1e-6)
    assertEquals(18.25, DaylightController.parseTimeOfDay("dusk")!!, 1e-6)
    assertEquals(22.5, DaylightController.parseTimeOfDay("night")!!, 1e-6)
    assertEquals(19.25, DaylightController.parseTimeOfDay("19.25")!!, 1e-6)
    assertEquals(1.0, DaylightController.parseTimeOfDay("25")!!, 1e-6)
    assertEquals(23.0, DaylightController.parseTimeOfDay("-1")!!, 1e-6)
  }

  @Test
  fun solarStateAcrossDayAndNight() {
    val noon = DaylightController.evaluateDaylightState(12.0, 145.0)
    assertEquals(75.0, noon.elevationDeg, 1e-2)
    assertFalse(noon.isNight)
    assertTrue(noon.sunIntensity > 2.5f)
    assertEquals(1.0f, noon.ambientIntensity, 1e-2f)

    val golden = DaylightController.evaluateDaylightState(17.5, 145.0)
    assertTrue(golden.sunColor[0] > golden.sunColor[2] + 0.25f)

    val night = DaylightController.evaluateDaylightState(22.5, 145.0)
    assertTrue(night.isNight)
    assertTrue(night.sunIntensity < 0.2f)
    assertTrue(night.sunColor[2] > night.sunColor[0])
    assertTrue(night.lightDirection[1] > 0.3f)
  }

  @Test
  fun lampFactorRespectsAutoAndAllPunctual() {
    val interior =
      XRLightingTrait(
        role = "interior-lamp",
        duskThreshold = 10.0,
        fadeWidth = 12.0,
        emissivePeak = 3.0,
        targetMesh = "PendantBulb",
      )
    assertEquals(0.0f, DaylightController.evaluateLampFactor(75.0, DaylightLampsMode.AUTO, interior), 1e-4f)
    assertEquals(0.5f, DaylightController.evaluateLampFactor(10.0, DaylightLampsMode.AUTO, interior), 1e-4f)
    assertEquals(1.0f, DaylightController.evaluateLampFactor(-10.0, DaylightLampsMode.AUTO, interior), 1e-4f)
    assertEquals(1.0f, DaylightController.evaluateLampFactor(75.0, DaylightLampsMode.AUTO, null), 1e-4f)
    assertEquals(0.0f, DaylightController.evaluateLampFactor(75.0, DaylightLampsMode.ALL_PUNCTUAL, null), 1e-4f)
    assertEquals(1.0f, DaylightController.evaluateLampFactor(-10.0, DaylightLampsMode.ALL_PUNCTUAL, null), 1e-4f)
    assertEquals(1.0f, DaylightController.evaluateLampFactor(75.0, DaylightLampsMode.ON, interior), 1e-4f)
    assertEquals(0.0f, DaylightController.evaluateLampFactor(-10.0, DaylightLampsMode.OFF, interior), 1e-4f)
  }

  @Test
  fun extractLightingTraitFromGltf() {
    val gltfJson =
      """
      {
        "asset": { "version": "2.0" },
        "nodes": [
          {
            "name": "KitchenPendant",
            "extras": {
              "xr": {
                "lighting": {
                  "role": "interior-lamp",
                  "duskThreshold": 8,
                  "fadeWidth": 10,
                  "emissivePeak": 3.5,
                  "targetMesh": "PendantBulb"
                }
              }
            }
          }
        ]
      }
      """.trimIndent()
    val traits = XRLiveSceneCoreHelper.parseNodeTraits(MiniJson.parseObjectOrNull(gltfJson)!!)
    assertEquals(1, traits.size)
    val lighting = traits[0].lighting
    assertNotNull(lighting)
    assertEquals("interior-lamp", lighting!!.role)
    assertEquals(8.0, lighting.duskThreshold, 1e-6)
    assertEquals(10.0, lighting.fadeWidth, 1e-6)
    assertEquals(3.5, lighting.emissivePeak, 1e-6)
    assertEquals("PendantBulb", lighting.targetMesh)

    val ctrl = DaylightController()
    ctrl.setTimeOfDay("night")
    val emissives = ctrl.computeTargetMeshEmissives(listOf("KitchenPendant" to lighting))
    assertEquals(3.5f, emissives["PendantBulb"]!!, 1e-4f)
  }

  @Test
  fun evaluateSkyDomeColorGradientAndSunDisc() {
    val noon = DaylightController.evaluateDaylightState(12.0, 145.0)
    val zenith = DaylightController.evaluateSkyDomeColor(0.0, 1.0, 0.0, noon)
    val horizon = DaylightController.evaluateSkyDomeColor(1.0, 0.0, 0.0, noon)
    val ground = DaylightController.evaluateSkyDomeColor(0.0, -1.0, 0.0, noon)
    val sunDisc =
      DaylightController.evaluateSkyDomeColor(
        noon.lightDirection[0].toDouble(),
        noon.lightDirection[1].toDouble(),
        noon.lightDirection[2].toDouble(),
        noon,
      )
    assertTrue(zenith[2] > zenith[0])
    assertTrue(horizon[0] > zenith[0])
    assertTrue(sunDisc[0] > 3.0f && sunDisc[1] > 3.0f)
    assertEquals(noon.groundColor[0], ground[0], 1e-4f)

    val golden = DaylightController.evaluateDaylightState(17.5, 145.0)
    val goldenHorizon = DaylightController.evaluateSkyDomeColor(1.0, 0.0, 0.0, golden)
    assertTrue(goldenHorizon[0] > goldenHorizon[2])
  }
}
