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

  @Test
  fun testP3SolarPositionNeutralIblAndFogParity() {
    assertEquals(172, DaylightController.dayOfYear(null))
    assertEquals(172, DaylightController.dayOfYear("2026-06-21"))
    assertEquals(355, DaylightController.dayOfYear("2026-12-21"))
    assertEquals(61, DaylightController.dayOfYear("2024-03-01"))
    assertEquals(60, DaylightController.dayOfYear("2026-03-01"))

    // Golden NOAA/Spencer solar ephemeris (matches TS/Rust/Swift within < 0.01°)
    val sf =
      SolarOptions(
        latitude = 37.7749,
        longitude = -122.4194,
        date = "2026-06-21",
        timeOfDay = 12.0,
        tzOffsetHours = -7.0,
        northYawDeg = 0.0,
      )
    val p1 = DaylightController.computeSolarPosition(sf, 12.0)
    assertEquals(69.130188, p1.elevationDeg, 1e-4)
    assertEquals(128.266373, p1.azimuthDeg, 1e-4)
    assertEquals(23.452046, p1.declinationDeg, 1e-4)
    assertEquals(-1.328237, p1.eqTimeMinutes, 1e-4)

    val p2 = DaylightController.computeSolarPosition(sf, 19.5)
    assertEquals(10.602515, p2.elevationDeg, 1e-4)
    assertEquals(291.544214, p2.azimuthDeg, 1e-4)
    assertEquals(-0.914255, p2.unitDir[0], 1e-4)
    assertEquals(0.183994, p2.unitDir[1], 1e-4)
    assertEquals(-0.360950, p2.unitDir[2], 1e-4)

    val p2b = DaylightController.computeSolarPosition(sf, 20.0)
    assertEquals(5.174933, p2b.elevationDeg, 1e-4)
    assertEquals(295.811867, p2b.azimuthDeg, 1e-4)

    val syd =
      SolarOptions(
        latitude = -33.8688,
        longitude = 151.2093,
        date = "2026-12-21",
        timeOfDay = 12.0,
        tzOffsetHours = 10.0,
        northYawDeg = 0.0,
      )
    val p3 = DaylightController.computeSolarPosition(syd, 12.0)
    assertEquals(79.439167, p3.elevationDeg, 1e-4)
    assertEquals(351.195438, p3.azimuthDeg, 1e-4)
    assertTrue(p3.unitDir[2] < 0.0)

    val p4 = DaylightController.computeSolarPosition(sf.copy(northYawDeg = 90.0), 19.5)
    assertEquals(0.360950, p4.unitDir[0], 1e-4)
    assertEquals(-0.914255, p4.unitDir[2], 1e-4)

    // Neutral IBL desaturation (80% >= 70% |R-B| reduction) & ground lift
    val nRgb = DaylightController.neutralizeSkyRgb(0.32, 0.58, 0.92, 0.8)
    val reduction = 1.0 - kotlin.math.abs(nRgb[0] - nRgb[2]) / kotlin.math.abs(0.32 - 0.92)
    assertEquals(0.8, reduction, 1e-6)
    val lifted = DaylightController.neutralizeSkyRgb(0.1, 0.1, 0.12, 0.5, 0.4, true, 1.0)
    assertTrue(lifted[0] > 0.25)

    // Distance fog parsing & factor
    assertNull(DaylightController.parseFog("none"))
    assertNull(DaylightController.parseFog("off"))
    val lin = DaylightController.parseFog("linear #DBE8F2 65 240 auto")!!
    assertEquals(FogType.LINEAR, lin.type)
    assertEquals("#dbe8f2", lin.color)
    assertEquals(65f, lin.near!!, 1e-4f)
    assertEquals(240f, lin.far!!, 1e-4f)
    assertTrue(lin.autoMatchHorizon)
    assertEquals(0.5f, DaylightController.fogFactor(lin, 152.5f), 1e-4f)

    val exp2 = DaylightController.parseFog("exp2 #abc 0.008")!!
    assertEquals(FogType.EXP2, exp2.type)
    assertEquals("#aabbcc", exp2.color)
    assertEquals(0.008f, exp2.density!!, 1e-5f)

    val jsonFog = DaylightController.parseFog("""{"type":"linear","color":"#dbe8f2","near":10,"far":50}""")!!
    assertEquals(10f, jsonFog.near!!, 1e-4f)
    assertEquals(50f, jsonFog.far!!, 1e-4f)

    // SceneEnvironmentState parsing from glTF root JSON
    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{
          "extras": {
            "xr": {
              "fog": {"type": "linear", "color": "#dbe8f2", "near": 20, "far": 120},
              "sky": {"mode": "atmospheric", "clouds": 0.4, "iblNeutrality": 0.8, "iblGroundLift": 0.2},
              "solar": {"latitude": 37.7749, "longitude": -122.4194, "date": "2026-06-21", "timeOfDay": 19.5, "tzOffsetHours": -7, "northYawDeg": 15}
            }
          }
        }]
      }"""
    val root = MiniJson.asMap(MiniJson.parse(gltfJson))!!
    val env = SceneEnvironmentState.parseFromGltf(root)
    assertEquals(120f, env.fog!!.far!!, 1e-4f)
    assertEquals(SkyMode.ATMOSPHERIC, env.sky!!.mode)
    assertEquals(0.4f, env.sky!!.clouds!!, 1e-4f)
    assertEquals(0.8f, env.sky!!.iblNeutrality!!, 1e-4f)
    assertEquals(37.7749, env.solar!!.latitude, 1e-4)
    assertEquals(15.0, env.solar!!.northYawDeg!!, 1e-4)

    val c = DaylightController()
    assertFalse(c.isActive)
    c.setSkyOptions(env.sky)
    assertTrue(c.isActive)
    c.setSolarOptions(env.solar)
    c.setFogOptions(env.fog)
    val eval = c.evaluate()!!
    assertEquals(10.602515, eval.elevationDeg, 1e-4)
    assertEquals(291.544214, eval.sunAzimuthDeg, 1e-4)
    c.setSkyOptions(null)
    assertTrue(c.isActive)
    c.setSolarOptions(null)
    assertFalse(c.isActive)

    // Strict ASCII digit dayOfYear, finite fogFactor at large near, and seamless twilight sky + clouds
    assertEquals(172, DaylightController.dayOfYear("+202-06-21"))
    assertEquals(172, DaylightController.dayOfYear("2026-+6-21"))
    val hugeFog = FogOptions(type = FogType.LINEAR, color = "#ffffff", near = 300_000f, far = 300_000f)
    val ff = DaylightController.fogFactor(hugeFog, 300_000f)
    assertTrue(ff.isFinite() && ff in 0f..1f)
    val twiSky = SkyOptions(mode = SkyMode.TWILIGHT, clouds = 0.6f)
    val belowH = DaylightController.evaluateSkyDomeColor(1.0, -0.001, 0.0, eval, twiSky)
    val aboveH = DaylightController.evaluateSkyDomeColor(1.0, 0.001, 0.0, eval, twiSky)
    assertEquals(belowH[0], aboveH[0], 0.05f)
    assertEquals(belowH[1], aboveH[1], 0.05f)
    assertEquals(belowH[2], aboveH[2], 0.05f)
  }
}
