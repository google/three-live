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

  @Test
  fun glassIblAndPerMaterialEnvMapIntensityParity() {
    assertTrue(DaylightController.isReflectiveClearcoatGlass(true, 1.0f, 0.03f))
    assertFalse(DaylightController.isReflectiveClearcoatGlass(true, 1.0f, 0.45f))
    assertFalse(DaylightController.isReflectiveClearcoatGlass(false, 1.0f, 0.03f))

    val explicitDay =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        dielecEnv = null,
        daylightAmbientIntensity = null,
      )
    assertEquals(1.45f, explicitDay!!, 1e-4f)

    val night = DaylightController.evaluateDaylightState(22.5, 145.0)
    val explicitNight =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        dielecEnv = null,
        daylightAmbientIntensity = night.ambientIntensity,
      )
    assertTrue(explicitNight!! < 0.25f)

    val autoGlass =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        dielecEnv = 0.32f,
      )
    assertTrue(autoGlass!! >= 1.34f)
    val autoFrosted =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.45f,
        clearcoat = 0.8f,
        dielecEnv = 0.32f,
      )
    assertNull(autoFrosted)

    val dayFactors =
      DaylightController.evaluateGlassReflectionFactors(
        clearcoat = 1.0f,
        targetEnvIntensity = 1.45f,
        sceneEnvIntensity = 0.20f,
        daylightAmbientIntensity = null,
      )
    val nightFactors =
      DaylightController.evaluateGlassReflectionFactors(
        clearcoat = 1.0f,
        targetEnvIntensity = explicitNight,
        sceneEnvIntensity = night.ambientIntensity,
        daylightAmbientIntensity = night.ambientIntensity,
      )
    assertEquals(1.0f, dayFactors[0], 1e-4f)
    assertEquals(1.0f, dayFactors[1], 1e-4f)
    assertTrue(nightFactors[0] < 0.25f)
    assertTrue(nightFactors[1] < 0.15f)

    val gltfJson =
      """
      {
        "asset": { "version": "2.0", "extras": { "environmentIntensity": 0.20 } },
        "materials": [
          {
            "name": "Cardinal_365_Glass",
            "alphaMode": "BLEND",
            "pbrMetallicRoughness": { "metallicFactor": 0.0, "roughnessFactor": 0.03 },
            "extensions": {
              "KHR_materials_clearcoat": {
                "clearcoatFactor": 1.0,
                "clearcoatRoughnessFactor": 0.02
              }
            },
            "extras": { "envMapIntensity": 1.45 }
          },
          {
            "name": "MatteDrywall",
            "pbrMetallicRoughness": { "metallicFactor": 0.0, "roughnessFactor": 0.94 }
          }
        ]
      }
      """.trimIndent()
    val index = GltfSceneIndex(gltfJson)
    assertEquals(0.20f, index.sceneEnvironmentIntensity!!, 1e-4f)
    assertTrue(index.materialAlphaBlend[0])
    assertEquals(1.0f, index.materialClearcoat[0], 1e-4f)
    assertEquals(0.02f, index.materialClearcoatRoughness[0], 1e-4f)
    assertEquals(1.45f, index.materialEnvMapIntensity[0]!!, 1e-4f)
    assertNull(index.materialEnvMapIntensity[1])

    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(0.20f, session.sceneEnvironmentIntensity!!, 1e-4f)
    assertTrue(session.materialAlphaBlend(0))
    assertEquals(1.0f, session.materialClearcoat(0), 1e-4f)
    assertEquals(0.02f, session.materialClearcoatRoughness(0), 1e-4f)
    assertEquals(1.45f, session.materialEnvMapIntensity(0)!!, 1e-4f)
    assertNull(session.materialEnvMapIntensity(1))
  }

  @Test
  fun phase3DeclarativeLightAndEmissiveRoles() {
    val gltfJson =
      """
      {
        "asset": { "version": "2.0" },
        "nodes": [
          { "name": "Pendant", "extras": { "xr": { "lightRole": "interior", "duskThreshold": 12 } } },
          { "name": "Sconce", "extras": { "xr": { "emissiveRole": "exterior-night", "emissivePeak": 2.8 } } },
          { "name": "DeskLamp", "extras": { "xr": { "lightRole": "task" } } }
        ]
      }
      """.trimIndent()
    val traits = XRLiveSceneCoreHelper.parseNodeTraits(MiniJson.parseObjectOrNull(gltfJson)!!)
    assertEquals(3, traits.size)
    assertEquals("interior-lamp", traits[0].lighting?.role)
    assertEquals(12.0, traits[0].lighting!!.duskThreshold, 1e-6)
    assertEquals("exterior-lamp", traits[1].lighting?.role)
    assertEquals(2.8, traits[1].lighting!!.emissivePeak, 1e-6)
    assertEquals("task", traits[2].lighting?.role)
    assertEquals(
      0.0f,
      DaylightController.evaluateLampFactor(75.0, DaylightLampsMode.AUTO, traits[2].lighting),
      1e-4f,
    )
    assertEquals(
      1.0f,
      DaylightController.evaluateLampFactor(-10.0, DaylightLampsMode.AUTO, traits[2].lighting),
      1e-4f,
    )
  }

  @Test
  fun declarativeMoodPresetsParity() {
    val gltfJson =
      """
      {
        "asset": {
          "version": "2.0",
          "extras": {
            "xr": {
              "moods": {
                "dusk": {
                  "timeOfDay": 18.4,
                  "skyHorizonColor": "#c46438",
                  "bounceOff": true,
                  "lightDecay": 1.5,
                  "lampIntensityScale": 1.8,
                  "emissiveScale": 1.5,
                  "glassEnvAttenuation": 0.25,
                  "exposure": 1.15
                }
              }
            }
          }
        }
      }
      """.trimIndent()
    val index = GltfSceneIndex(gltfJson)
    val session = XRLiveRuntimeSession(gltfJson)
    assertNotNull(index.sceneMoods["dusk"])
    assertNotNull(session.sceneMoods["dusk"])

    val ctrl = DaylightController()
    ctrl.setSceneMoods(index.sceneMoods)
    ctrl.setMood("dusk")
    val state = ctrl.evaluate()!!
    assertEquals(18.4, state.hour, 1e-6)
    assertTrue(state.bounceOff)
    assertEquals(0.0f, state.hemisphereIntensity, 1e-6f)
    assertEquals(0.0f, state.groundColor[0], 1e-6f)
    assertEquals(1.5f, state.lightDecay!!, 1e-5f)
    assertEquals(1.8f, state.lampIntensityScale, 1e-5f)
    assertEquals(1.5f, state.emissiveScale, 1e-5f)
    assertEquals(0.25f, state.glassEnvAttenuation, 1e-5f)
    assertEquals(1.15f, state.exposure!!, 1e-5f)
    assertTrue(state.skyHorizonColor[0] > 0.5f)

    val fullGlass =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        daylightAmbientIntensity = 0.6f,
        glassEnvAttenuation = 1.0f,
      )!!
    val attenGlass =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        daylightAmbientIntensity = 0.6f,
        glassEnvAttenuation = 0.25f,
      )!!
    assertEquals(fullGlass * 0.25f, attenGlass, 1e-5f)

    ctrl.setMood("""{"timeOfDay":"day","bounceOff":true,"glassEnvAttenuation":0.4}""")
    val jsonState = ctrl.evaluate()!!
    assertEquals(12.0, jsonState.hour, 1e-6)
    assertTrue(jsonState.bounceOff)
    assertEquals(0.4f, jsonState.glassEnvAttenuation, 1e-5f)

    ctrl.setMood("off")
    assertNull(ctrl.evaluate())
  }
}
