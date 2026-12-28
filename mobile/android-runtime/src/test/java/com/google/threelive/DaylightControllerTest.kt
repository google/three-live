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
    assertEquals(0.0f, night.sunIntensity, 1e-6f)
    assertTrue(night.sunColor[2] > night.sunColor[0])
    assertEquals(0.0f, night.lightDirection[1], 1e-6f)
    val nightLen =
      kotlin.math.sqrt(
        (night.lightDirection[0] * night.lightDirection[0] +
          night.lightDirection[1] * night.lightDirection[1] +
          night.lightDirection[2] * night.lightDirection[2]).toDouble()
      )
    assertEquals(1.0, nightLen, 1e-5)
    val nightHDot =
      night.lightDirection[0] * night.sunDirection[0] +
        night.lightDirection[2] * night.sunDirection[2]
    assertTrue(nightHDot > 0f)
  }

  @Test
  fun noSyntheticMoonlightOrDirectionalShadowsBelowHorizon() {
    val sfSolar = SolarOptions(latitude = 37.7749, date = "2026-06-21")
    for (ev in listOf("blue-hour", "dusk", "night")) {
      val h = DaylightController.resolveSolarEventTime(ev, sfSolar)!!
      val st = DaylightController.evaluateDaylightState(h, 145.0, null, sfSolar)
      assertEquals(0.0f, st.sunIntensity, 1e-6f)
      assertEquals(0.0f, st.lightDirection[1], 1e-6f)
      val len =
        kotlin.math.sqrt(
          (st.lightDirection[0] * st.lightDirection[0] +
            st.lightDirection[1] * st.lightDirection[1] +
            st.lightDirection[2] * st.lightDirection[2]).toDouble()
        )
      assertEquals(1.0, len, 1e-5)
      val hDot = st.lightDirection[0] * st.sunDirection[0] + st.lightDirection[2] * st.sunDirection[2]
      assertTrue("$ev must preserve true solar azimuth", hDot > 0f)
      assertFalse(DaylightController.isDirectionalSunActive(st.sunIntensity))
    }

    // Near-nadir (-90 deg): equinox equator midnight produces safe unit horizon vector.
    val eqSolar = SolarOptions(latitude = 0.0, date = "2026-03-20")
    val nadir = DaylightController.evaluateDaylightState(0.0, 145.0, null, eqSolar)
    assertTrue(nadir.elevationDeg < -85.0)
    assertTrue(nadir.lightDirection.all { it.isFinite() })
    assertEquals(0.0f, nadir.lightDirection[1], 1e-6f)
    val nadirLen =
      kotlin.math.sqrt(
        (nadir.lightDirection[0] * nadir.lightDirection[0] +
          nadir.lightDirection[1] * nadir.lightDirection[1] +
          nadir.lightDirection[2] * nadir.lightDirection[2]).toDouble()
      )
    assertEquals(1.0, nadirLen, 1e-5)

    // Midday & sunset (above -1.5 deg): directional sun active.
    for (ev in listOf("midday", "sunset")) {
      val h = DaylightController.resolveSolarEventTime(ev, sfSolar)!!
      val st = DaylightController.evaluateDaylightState(h, 145.0, null, sfSolar)
      assertTrue(st.sunIntensity > 0f)
      assertTrue(DaylightController.isDirectionalSunActive(st.sunIntensity))
    }

    // Explicit MoodPreset.sunIntensity > 0 at night activates sun with cool tint and true azimuth.
    val ov =
      DaylightController.evaluateDaylightState(22.5, 145.0, MoodPreset(sunIntensity = 0.25f), sfSolar)
    assertEquals(0.25f, ov.sunIntensity, 1e-6f)
    assertTrue(ov.sunColor[2] > ov.sunColor[0])
    assertEquals(0.0f, ov.lightDirection[1], 1e-6f)
    assertTrue(ov.lightDirection[0] * ov.sunDirection[0] + ov.lightDirection[2] * ov.sunDirection[2] > 0f)
    assertTrue(DaylightController.isDirectionalSunActive(ov.sunIntensity))
    assertFalse(DaylightController.isDirectionalSunActive(Float.NaN))
    assertFalse(DaylightController.isDirectionalSunActive(DaylightController.SUN_ACTIVE_EPS))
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
    val gKeep = DaylightController.neutralizeSkyRgb(0.33, 0.31, 0.29, 0.85, 0.0, true, 1.0)
    assertEquals(0.33, gKeep[0], 1e-6)
    assertEquals(0.31, gKeep[1], 1e-6)
    assertEquals(0.29, gKeep[2], 1e-6)
    val gLiftOut = DaylightController.neutralizeSkyRgb(0.33, 0.31, 0.29, 0.85, 0.35, true, 1.0)
    assertTrue(gLiftOut[1] > 0.31)
    assertEquals(0.33 / 0.29, gLiftOut[0] / gLiftOut[2], 1e-6)
    val gMid = DaylightController.neutralizeSkyRgb(0.32, 0.58, 0.92, 0.8, 0.0, true, 0.5)
    assertEquals(0.4, 1.0 - kotlin.math.abs(gMid[0] - gMid[2]) / kotlin.math.abs(0.32 - 0.92), 1e-6)
    val gBlack = DaylightController.neutralizeSkyRgb(0.0, 0.0, 0.0, 0.8, 0.4, true, 1.0)
    assertEquals(0.22, gBlack[0], 1e-6)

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

  @Test
  fun p7bRicherMoodsGoldenParityAndZeroDrift() {
    val gltfJson =
      """{
        "asset": {
          "version": "2.0",
          "extras": {
            "xr": {
              "moods": {
                "day": { "timeOfDay": 12.0 },
                "dusk": {
                  "time_of_day": 18.4,
                  "lamp_intensity_scale": 0.0,
                  "light_decay": 1.6,
                  "role_overrides": {
                    "  Pendant ": { "intensity_scale": 2.0, "color": "#ffd0a0", "decay": 1.4 },
                    "Sconce": { "intensity": 1.75, "intensity_scale": 9.0, "decay": 1.2 },
                    "interior-lamp": { "intensityScale": 0.5 }
                  },
                  "bloom": { "strength": 0.9, "threshold": 0.6 },
                  "sky": { "mode": "twilight", "clouds": 0.6, "ibl_neutrality": 0.4, "ibl_ground_lift": 0.15 },
                  "fog": { "color": "#222038", "far": 1800.0 }
                },
                "clean": { "timeOfDay": 14.0, "bloom": null, "fog": null },
                "fog_none": { "timeOfDay": 14.0, "bloom": false, "fog": { "type": "none" } }
              }
            }
          }
        },
        "scene": 0,
        "scenes": [{
          "nodes": [0],
          "extras": {
            "xr": {
              "bloom": { "strength": 0.4, "threshold": 0.85, "radius": 0.4 },
              "sky": { "mode": "atmospheric", "clouds": 0.1, "iblNeutrality": 0.8, "iblGroundLift": 0.05 },
              "fog": { "type": "linear", "color": "#dbe8f2", "near": 25.0, "far": 200.0, "autoMatchHorizon": true }
            }
          }
        }],
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [{
              "name": "PendantB",
              "type": "point",
              "color": [0.8, 0.85, 0.9],
              "intensity": 1.5,
              "extras": {
                "decay": 2.0,
                "xr": {
                  "role": "pendant",
                  "moods": {
                    "DAY": { "intensity": 0.0 },
                    "Dusk": { "intensity": 2.4, "color": "#ffca8a", "decay": 1.3 }
                  }
                }
              }
            }]
          }
        },
        "nodes": [{
          "name": "PendantB",
          "extensions": { "KHR_lights_punctual": { "light": 0 } }
        }]
      }"""

    val index = GltfSceneIndex(gltfJson)
    assertEquals(1, index.punctualLights.size)
    val pl = index.punctualLights[0]
    assertEquals("pendant", pl.role)
    assertEquals(2.0f, pl.decay!!, 1e-5f)
    assertEquals(0.0f, pl.moodOverrides["day"]!!.intensity!!, 1e-5f)
    assertEquals(2.4f, pl.moodOverrides["dusk"]!!.intensity!!, 1e-5f)

    val ctrl = DaylightController()
    ctrl.setSceneMoods(index.sceneMoods)
    ctrl.setSkyOptions(index.sceneSky)
    ctrl.setFogOptions(index.sceneFog)

    val baseBloom = index.sceneBloom
    val baseLight = LightBaseline(intensity = pl.intensity, color = pl.color.copyOf(), decay = pl.decay)
    val warmRole = DaylightController.parseMoodColor("#ffd0a0")!!
    val warmLight = DaylightController.parseMoodColor("#ffca8a")!!

    // -> dusk: precedence (per-light > roleOverrides > global)
    ctrl.setMood("dusk")
    val rRole = ctrl.resolveLight(baseLight, "PENDANT", null)
    assertEquals(3.0f, rRole.intensity, 1e-4f)
    assertEquals(warmRole[0], rRole.color[0], 1e-4f)
    assertEquals(1.4f, rRole.decay!!, 1e-4f)

    val rAbs = ctrl.resolveLight(baseLight, "sconce", null)
    assertEquals(1.75f, rAbs.intensity, 1e-4f)
    assertEquals(1.2f, rAbs.decay!!, 1e-4f)

    val rPer = ctrl.resolveLight(baseLight, pl.role, pl.moodOverrides)
    assertEquals(2.4f, rPer.intensity, 1e-4f)
    assertEquals(warmLight[0], rPer.color[0], 1e-4f)
    assertEquals(1.3f, rPer.decay!!, 1e-4f)

    val duskFog = ctrl.effectiveFogOptions()!!
    assertEquals("#222038", duskFog.color)
    assertEquals(25.0f, duskFog.near!!, 1e-4f)
    assertEquals(1800.0f, duskFog.far!!, 1e-4f)
    assertFalse(duskFog.autoMatchHorizon)
    assertEquals(SkyMode.TWILIGHT, ctrl.effectiveSkyOptions()!!.mode)
    assertEquals(0.6f, ctrl.effectiveSkyOptions()!!.clouds!!, 1e-4f)
    val duskBloom = ctrl.effectiveBloomOptions(baseBloom)!!
    assertEquals(0.9, duskBloom.strength, 1e-4)
    assertEquals(0.6, duskBloom.threshold, 1e-4)
    assertEquals(0.4, duskBloom.radius, 1e-4)

    // -> clean / fog-none: explicit null suppression
    ctrl.setMood("clean")
    assertNull(ctrl.effectiveFogOptions())
    assertNull(ctrl.effectiveBloomOptions(baseBloom))
    ctrl.setMood("fog-none")
    assertNull(ctrl.effectiveFogOptions())
    assertNull(ctrl.effectiveBloomOptions(baseBloom))

    // -> day -> null: exact zero-drift baseline restoration
    ctrl.setMood("day")
    val rDay = ctrl.resolveLight(baseLight, pl.role, pl.moodOverrides)
    assertEquals(0.0f, rDay.intensity, 0f)
    assertTrue(rDay.color.contentEquals(baseLight.color))
    assertEquals(baseLight.decay, rDay.decay)
    assertEquals(200.0f, ctrl.effectiveFogOptions()!!.far!!, 1e-4f)
    assertEquals(SkyMode.ATMOSPHERIC, ctrl.effectiveSkyOptions()!!.mode)
    assertEquals(0.4, ctrl.effectiveBloomOptions(baseBloom)!!.strength, 1e-4)

    ctrl.setMood(null as String?)
    val rOff = ctrl.resolveLight(baseLight, pl.role, pl.moodOverrides)
    assertEquals(baseLight.intensity, rOff.intensity, 0f)
    assertTrue(rOff.color.contentEquals(baseLight.color))
    assertEquals(baseLight.decay, rOff.decay)
    assertEquals(index.sceneFog, ctrl.effectiveFogOptions())
    assertEquals(index.sceneSky, ctrl.effectiveSkyOptions())
    assertEquals(0.4, ctrl.effectiveBloomOptions(baseBloom)!!.strength, 1e-4)

    // Audit regressions: P1-2 catalog key vs custom display name, P1-5 role=sun, P2 disabled bloom & fog type:null
    val namedCatalog =
      DaylightController.parseMoodCatalog(
        mapOf(
          "dusk" to
            mapOf(
              "name" to "Warm Evening",
              "timeOfDay" to 18.4,
              "lampIntensityScale" to 0.0,
              "lightDecay" to 1.1,
            )
        )
      )
    ctrl.setSceneMoods(namedCatalog)
    ctrl.setMood("dusk")
    val rCat =
      ctrl.resolveLight(
        baseLight,
        null,
        DaylightController.parseLightMoodOverrides(
          mapOf("dusk" to mapOf("intensity" to 2.2), "warm-evening" to mapOf("intensity" to 4.4))
        ),
      )
    assertEquals(2.2f, rCat.intensity, 1e-4f)
    val rDisp =
      ctrl.resolveLight(
        baseLight,
        null,
        DaylightController.parseLightMoodOverrides(mapOf("warm-evening" to mapOf("intensity" to 3.3))),
      )
    assertEquals(3.3f, rDisp.intensity, 1e-4f)
    val rSun = ctrl.resolveLight(baseLight, "sun", null)
    assertEquals(2.0f, rSun.decay!!, 1e-4f)
    val disBloom =
      DaylightController.resolveMoodBloom(
        XRBloomTrait(enabled = false, strength = 2.5, threshold = 0.2, radius = 1.5),
        hasOverride = true,
        override = MoodBloomOverride(enabled = true),
      )!!
    assertEquals(0.35, disBloom.strength, 1e-4)
    assertFalse(DaylightController.parseMoodFogOverride(mapOf("type" to null, "far" to 100.0)).first)
  }

  @Test
  fun f3ContinuousSolarCurvesAndGoldenParity() {
    // 1. Kelvin Planckian curve golden parity (< 1e-4 vs Web/Rust/iOS)
    val kelvinGoldens =
      listOf(
        1850.0 to doubleArrayOf(1.0, 0.219944, 0.0),
        2800.0 to doubleArrayOf(1.0, 0.403749, 0.115251),
        3600.0 to doubleArrayOf(1.0, 0.547832, 0.288560),
        4800.0 to doubleArrayOf(1.0, 0.745043, 0.570002),
        5750.0 to doubleArrayOf(1.0, 0.887214, 0.789235),
        6200.0 to doubleArrayOf(1.0, 0.950853, 0.890193),
        6600.0 to doubleArrayOf(1.0, 0.985168, 0.989052),
        10000.0 to doubleArrayOf(0.588681, 0.701615, 1.0),
      )
    for ((k, exp) in kelvinGoldens) {
      val c = DaylightController.kelvinToLinearRgb(k)
      assertEquals("K=$k R", exp[0], c[0], 1e-4)
      assertEquals("K=$k G", exp[1], c[1], 1e-4)
      assertEquals("K=$k B", exp[2], c[2], 1e-4)
    }

    // 2. Solar elevation curve golden parity
    val elevGoldens =
      listOf(
        doubleArrayOf(-18.0, 1850.0, 0.0, 0.0, 0.10, 0.06, 1.0),
        doubleArrayOf(-6.0, 1850.0, 0.0, 0.670005, 0.24, 0.146748, 1.0),
        doubleArrayOf(-1.5, 1850.0, 0.0, 0.995676, 0.374062, 0.297202, 0.915725),
        doubleArrayOf(0.0, 1850.0, 0.18, 1.0, 0.45, 0.357422, 0.801749),
        doubleArrayOf(3.0, 2800.0, 0.78, 1.0, 0.58, 0.485995, 0.5),
        doubleArrayOf(6.0, 3600.0, 1.38, 0.965706, 0.70, 0.617666, 0.198251),
        doubleArrayOf(15.0, 4800.0, 2.25, 0.336077, 0.90, 0.938324, 0.0),
        doubleArrayOf(45.0, 5753.703704, 2.740741, 0.0, 0.992593, 1.0, 0.0),
        doubleArrayOf(90.0, 6200.0, 2.82, 0.0, 1.0, 1.0, 0.0),
      )
    for (g in elevGoldens) {
      val s = DaylightController.evaluateSolarElevationLighting(g[0])
      assertEquals("e=${g[0]} K", g[1], s.sunColorTempK, 1e-3)
      assertEquals("e=${g[0]} sun", g[2], s.sunIntensity, 1e-4)
      assertEquals("e=${g[0]} glow", g[3], s.sunsetGlow, 1e-4)
      assertEquals("e=${g[0]} amb", g[4], s.ambientIntensity, 1e-4)
      assertEquals("e=${g[0]} skyF", g[5], s.skyAmbientFactor, 1e-4)
      assertEquals("e=${g[0]} lamp", g[6], s.autoLampFactor, 1e-4)
    }

    // 3. Continuity sweep across [-90, +90] in 0.25 deg steps + non-finite guard
    var prev = DaylightController.evaluateSolarElevationLighting(-90.0)
    for (step in 1..720) {
      val cur = DaylightController.evaluateSolarElevationLighting(-90.0 + step * 0.25)
      assertTrue(cur.sunIntensity.isFinite() && cur.sunsetGlow.isFinite())
      assertTrue(kotlin.math.abs(cur.sunIntensity - prev.sunIntensity) < 0.08)
      assertTrue(kotlin.math.abs(cur.sunsetGlow - prev.sunsetGlow) < 0.05)
      assertTrue(kotlin.math.abs(cur.autoLampFactor - prev.autoLampFactor) < 0.03)
      assertTrue(kotlin.math.abs(cur.skyAmbientFactor - prev.skyAmbientFactor) < 0.02)
      prev = cur
    }
    assertEquals(45.0, DaylightController.evaluateSolarElevationLighting(Double.NaN).elevationDeg, 1e-6)

    // 4. Analytical solar event solver: seasonal drift, timezone, southern hemisphere, polar
    val sfJun = DaylightController.solveSolarEvents(37.7749, "2026-06-21")
    val sfDec = DaylightController.solveSolarEvents(37.7749, "2026-12-21")
    assertEquals(PolarState.NORMAL, sfJun.polarState)
    assertEquals(14.782661, sfJun.dayLengthHours, 1e-4)
    assertEquals(12.022141, sfJun.solarNoonHours, 1e-4)
    assertEquals(4.629849, sfJun.sunrise!!, 1e-4)
    assertEquals(18.761419, sfJun.goldenHour!!, 1e-4)
    assertEquals(19.414717, sfJun.sunset!!, 1e-4)
    assertEquals(19.782453, sfJun.blueHour!!, 1e-4)
    assertEquals(19.937376, sfJun.dusk!!, 1e-4)
    assertEquals(21.335282, sfJun.night!!, 1e-4)
    assertEquals(16.738614, sfDec.sunset!!, 1e-4)
    assertTrue(sfJun.sunset!! - sfDec.sunset!! > 2.5)

    val sfPdt = DaylightController.solveSolarEvents(37.7749, "2026-06-21", 0.0, -122.4194, -7.0)
    assertEquals(20.576202, sfPdt.sunset!!, 1e-4)

    val sydDec = DaylightController.solveSolarEvents(-33.8688, "2026-12-21", 0.0, 151.2093, 10.0)
    assertEquals(14.406318, sydDec.dayLengthHours, 1e-4)
    assertEquals(19.088804, sydDec.sunset!!, 1e-4)

    val trJun = DaylightController.solveSolarEvents(71.0, "2026-06-21")
    assertEquals(PolarState.POLAR_DAY, trJun.polarState)
    assertEquals(24.0, trJun.dayLengthHours, 1e-6)
    assertNull(trJun.sunrise)
    assertNull(trJun.sunset)

    val trDec = DaylightController.solveSolarEvents(71.0, "2026-12-21")
    assertEquals(PolarState.POLAR_NIGHT, trDec.polarState)
    assertEquals(0.0, trDec.dayLengthHours, 1e-6)
    assertNull(trDec.sunrise)
    assertEquals(12.332748, trDec.blueHour!!, 1e-4)

    val osloOpts = SolarOptions(latitude = 60.0, date = "2026-06-21")
    val oslo = DaylightController.solveSolarEvents(60.0, "2026-06-21")
    assertNull(oslo.night)
    assertEquals(oslo.solarMidnightHours, DaylightController.resolveSolarEventTime("night", osloOpts)!!, 1e-4)

    // 5. Symbolic event retention & dynamic re-resolution on setSolarOptions
    val ctrl = DaylightController()
    ctrl.setSolarOptions(SolarOptions(latitude = 37.7749, date = "2026-06-21"))
    ctrl.setTimeOfDayEvent("sunset")
    val junState = ctrl.evaluate()!!
    assertEquals(19.414717, junState.hour, 1e-4)
    ctrl.setSolarOptions(SolarOptions(latitude = 37.7749, date = "2026-12-21"))
    val decState = ctrl.evaluate()!!
    assertEquals(16.738614, decState.hour, 1e-4)

    // 6. Azimuth-aligned twilight sunsetGlow at -4.5 deg (blue hour)
    val sfSolar = SolarOptions(latitude = 37.7749, date = "2026-06-21")
    val blueHr = DaylightController.resolveSolarEventTime("blue-hour", sfSolar)!!
    val blueState = DaylightController.evaluateDaylightState(blueHr, solar = sfSolar)
    val sd = blueState.sunDirection
    val toward = DaylightController.evaluateSkyDomeColor(sd[0].toDouble(), 0.05, sd[2].toDouble(), blueState)
    val away = DaylightController.evaluateSkyDomeColor(-sd[0].toDouble(), 0.05, -sd[2].toDouble(), blueState)
    assertTrue(toward[0] > away[0] + 0.05f)

    // 7. Decoupled MOZ_lightmap roles + computeEffectiveLightmapIntensity
    assertEquals(
      0.6,
      DaylightController.computeEffectiveLightmapIntensity(
        1.2, LightMapRole.SKY_AMBIENT, 0.5, 0.8, DaylightLampsMode.AUTO),
      1e-6,
    )
    assertEquals(
      0.96,
      DaylightController.computeEffectiveLightmapIntensity(
        1.2, LightMapRole.ELECTRIC, 0.5, 0.8, DaylightLampsMode.AUTO),
      1e-6,
    )
    assertEquals(
      0.0,
      DaylightController.computeEffectiveLightmapIntensity(
        1.2, LightMapRole.ELECTRIC, 0.5, 0.8, DaylightLampsMode.OFF),
      1e-6,
    )
    assertEquals(
      0.6,
      DaylightController.computeEffectiveLightmapIntensity(
        1.2, LightMapRole.COMBINED, 0.06, 1.0, DaylightLampsMode.AUTO, 0.5),
      1e-6,
    )

    val gltf =
      mapOf<String, Any?>(
        "images" to listOf(mapOf("uri" to "data:image/png;base64,AA==")),
        "textures" to listOf(mapOf("source" to 0)),
        "materials" to
          listOf(
            mapOf(
              "extensions" to mapOf("MOZ_lightmap" to mapOf("index" to 0, "texCoord" to 1, "intensity" to 1.5)),
              "extras" to mapOf("xr" to mapOf("lightMapRole" to "sky-ambient")),
            ),
            mapOf(
              "extensions" to mapOf("MOZ_lightmap" to mapOf("index" to 0, "texCoord" to 1, "intensity" to 1.2)),
              "extras" to mapOf("xr" to mapOf("light_map_role" to "electric")),
            ),
          ),
      )
    val mats = MaterialTextureSlots.parseFromGltf(gltf)
    assertEquals(LightMapRole.SKY_AMBIENT, mats[0].lightMapRole)
    assertEquals(LightMapRole.ELECTRIC, mats[1].lightMapRole)
    val nightState = DaylightController.evaluateDaylightState(22.5)
    val skyNight = mats[0].effectiveLightMap(null, nightState, DaylightLampsMode.AUTO)!!
    val elecNight = mats[1].effectiveLightMap(null, nightState, DaylightLampsMode.AUTO)!!
    assertEquals(1.5 * 0.06, skyNight.intensity, 1e-4)
    assertEquals(1.2, elecNight.intensity, 1e-4)

    // 7b. Solar lightMapMoods inference on numeric/empty mood with active DaylightState
    assertEquals(emptyList<String>(), DaylightController.inferSolarLightMapMoods(Double.NaN, 23.0))
    assertEquals(emptyList<String>(), DaylightController.inferSolarLightMapMoods(8.01, 18.0))
    assertEquals(
      listOf("golden-hour-morning", "golden-hour", "sunrise"),
      DaylightController.inferSolarLightMapMoods(8.0, 7.0),
    )
    assertEquals(
      listOf("golden-hour-evening", "golden-hour", "sunset"),
      DaylightController.inferSolarLightMapMoods(8.0, 17.0),
    )
    assertEquals(listOf("sunrise", "dawn", "dusk"), DaylightController.inferSolarLightMapMoods(1.0, 25.0))
    assertEquals(listOf("sunset", "dusk"), DaylightController.inferSolarLightMapMoods(1.0, -1.0))
    assertEquals(
      listOf("dawn", "blue-hour-morning", "blue-hour", "dusk", "night"),
      DaylightController.inferSolarLightMapMoods(-4.0, 6.0),
    )
    assertEquals(
      listOf("dusk", "blue-hour-evening", "blue-hour", "twilight", "night"),
      DaylightController.inferSolarLightMapMoods(-4.0, 18.0),
    )
    assertEquals(
      listOf("night", "midnight", "dusk", "blue-hour"),
      DaylightController.inferSolarLightMapMoods(-10.0, 23.0),
    )
    val moodGltf =
      mapOf<String, Any?>(
        "images" to listOf(mapOf("uri" to "data:image/png;base64,AA==")),
        "textures" to listOf(mapOf("name" to "dayLm", "source" to 0), mapOf("name" to "duskLm", "source" to 0), mapOf("name" to "nightLm", "source" to 0)),
        "materials" to
          listOf(
            mapOf(
              "extensions" to mapOf("MOZ_lightmap" to mapOf("index" to 0, "texCoord" to 1, "intensity" to 3.88)),
              "extras" to mapOf(
                "xr" to mapOf(
                  "lightMapRole" to "combined",
                  "lightMapMoods" to mapOf(
                    "dusk" to mapOf("index" to 1, "texCoord" to 1, "intensity" to 3.76),
                    "night" to mapOf("index" to 2, "texCoord" to 1, "intensity" to 3.57),
                  ),
                ),
              ),
            ),
            mapOf(
              "extensions" to mapOf("MOZ_lightmap" to mapOf("index" to 0, "texCoord" to 1, "intensity" to 1.0)),
              "extras" to mapOf(
                "xr" to mapOf(
                  "lightMapRole" to "combined",
                  "lightMapMoods" to mapOf("Dusk" to mapOf("index" to 1, "texCoord" to 1, "intensity" to 2.5)),
                ),
              ),
            ),
          ),
      )
    val moodMats = MaterialTextureSlots.parseFromGltf(moodGltf)
    val noonState = DaylightController.evaluateDaylightState(12.0)
    assertEquals("nightLm", moodMats[0].effectiveLightMap("23", nightState)?.texture?.name)
    assertEquals(3.57, moodMats[0].effectiveLightMap("23", nightState)!!.intensity, 1e-4)
    assertEquals("nightLm", moodMats[0].effectiveLightMap(null, nightState)?.texture?.name)
    assertEquals("duskLm", moodMats[1].effectiveLightMap("23", nightState)?.texture?.name)
    assertEquals("dayLm", moodMats[0].effectiveLightMap("12", noonState)?.texture?.name)
    assertEquals("dayLm", moodMats[0].effectiveLightMap("off", nightState)?.texture?.name)
    assertEquals("dayLm", moodMats[0].effectiveLightMap("unlisted", nightState)?.texture?.name)
    assertEquals("duskLm", moodMats[0].effectiveLightMap("dusk", noonState)?.texture?.name)

    // Explicit mood="off" / timeOfDay="off" survives pre-load, setSceneMoods, and scene reloads.
    val offCtrl = DaylightController()
    val embeddedNightSolar =
      SolarOptions(
        latitude = 37.846,
        longitude = -122.248,
        date = "2026-12-28",
        timeOfDay = 23.0,
        tzOffsetHours = -8.0,
      )
    offCtrl.setMood("off")
    offCtrl.setSceneMoods(DaylightController.parseMoodCatalog(mapOf("dusk" to mapOf("timeOfDay" to 18.25))))
    offCtrl.setSolarOptions(embeddedNightSolar)
    assertEquals("off", offCtrl.effectiveLightMapMood())
    assertEquals(
      "dayLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    // Scene reload (new setSceneMoods + setSolarOptions) keeps mood="off".
    offCtrl.setSceneMoods(emptyMap())
    offCtrl.setSolarOptions(embeddedNightSolar)
    assertEquals(
      "dayLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    // Clearing mood with null/"" re-enables embedded solar inference.
    offCtrl.setMood(null as String?)
    assertNull(offCtrl.effectiveLightMapMood())
    assertEquals(
      "nightLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    // setTimeOfDay("off") also suppresses inference; setTimeOfDay("23") then setTimeOfDay(null) re-enables it.
    offCtrl.setTimeOfDay("off")
    assertEquals(
      "dayLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    offCtrl.setMood("off")
    offCtrl.setTimeOfDay("23")
    assertEquals(
      "nightLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    offCtrl.setTimeOfDay(null as String?)
    assertNull(offCtrl.effectiveLightMapMood())
    assertEquals(
      "nightLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    // Named mood and subsequent numeric time-of-day override match Web parity.
    offCtrl.setMood("dusk")
    assertEquals(
      "duskLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    offCtrl.setTimeOfDay("12")
    assertEquals(
      "dayLm",
      moodMats[0].effectiveLightMap(offCtrl.effectiveLightMapMood(), offCtrl.evaluate())?.texture?.name,
    )
    assertEquals("dusk", offCtrl.effectiveLightMapMood("dusk"))

    // 8. P1-6a: Equinox grazing-tangent phantom crossings return null & converged rise is < 0.05 deg
    assertNull(DaylightController.solveSolarEvents(72.4, "2026-03-20").night)
    assertNull(DaylightController.solveSolarEvents(62.4, "2026-04-15").night)
    assertNull(DaylightController.solveSolarEvents(84.4, "2026-03-20").dusk)
    val poleEq = DaylightController.solveSolarEvents(89.6, "2026-03-20")
    assertNull(poleEq.sunset)
    poleEq.sunrise?.let { rise ->
      val pos =
        DaylightController.computeSolarPosition(
          SolarOptions(latitude = 89.6, date = "2026-03-20"),
          rise,
        )
      assertEquals(-0.833, pos.elevationDeg, 0.05)
    }

    // 9. solar-longitude & solar-tz parity (Oakland Jun 21: PDT -7 vs PST -8 + clamping)
    val oakPdt =
      SolarOptions(
        latitude = 37.8044,
        longitude = -122.2711,
        date = "2026-06-21",
        tzOffsetHours = -7.0,
      )
    val oakPst = oakPdt.copy(tzOffsetHours = -8.0)
    val evPdt =
      DaylightController.solveSolarEvents(
        latitudeDeg = 37.8044,
        date = "2026-06-21",
        longitudeDeg = -122.2711,
        tzOffsetHours = -7.0,
      )
    val evPst =
      DaylightController.solveSolarEvents(
        latitudeDeg = 37.8044,
        date = "2026-06-21",
        longitudeDeg = -122.2711,
        tzOffsetHours = -8.0,
      )
    assertEquals(13.173723, evPdt.solarNoonHours, 1e-4)
    assertEquals(12.173570, evPst.solarNoonHours, 1e-4)
    assertEquals(1.0, evPdt.solarNoonHours - evPst.solarNoonHours, 1e-3)
    val solarCtrl = DaylightController()
    solarCtrl.setSolarOptions(oakPdt)
    solarCtrl.setTimeOfDay("sunset")
    val sunsetPdt = solarCtrl.timeOfDay!!
    solarCtrl.setSolarOptions(oakPst)
    val sunsetPst = solarCtrl.timeOfDay!!
    assertEquals(20.567810, sunsetPdt, 1e-4)
    assertEquals(19.567644, sunsetPst, 1e-4)
    val clampedLo =
      DaylightController.computeSolarPosition(
        SolarOptions(
          latitude = 37.8044,
          longitude = -250.0,
          date = "2026-06-21",
          tzOffsetHours = -20.0,
        ),
        12.0,
      )
    val edgeLo =
      DaylightController.computeSolarPosition(
        SolarOptions(
          latitude = 37.8044,
          longitude = -180.0,
          date = "2026-06-21",
          tzOffsetHours = -14.0,
        ),
        12.0,
      )
    assertEquals(edgeLo.elevationDeg, clampedLo.elevationDeg, 1e-6)
    assertEquals(edgeLo.azimuthDeg, clampedLo.azimuthDeg, 1e-6)

    // 10. F3b: authored directional fallback sun muting & sky-fill neutralization parity
    val muteCtrl = DaylightController()
    val perLightOv =
      DaylightController.parseLightMoodOverrides(mapOf("per-ov" to mapOf("intensity" to 2.25)))
    assertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType = "directional",
        role = null,
        perLightMoods = null,
      )
    )
    muteCtrl.setSceneMoods(
      DaylightController.parseMoodCatalog(
        mapOf(
          "sun-ov" to
            mapOf("timeOfDay" to 15.0, "roleOverrides" to mapOf("sun" to mapOf("intensity" to 1.5))),
          "per-ov" to mapOf("timeOfDay" to 15.0),
        )
      )
    )
    muteCtrl.setTimeOfDay("12")
    assertTrue(muteCtrl.shouldMuteAuthoredDirectional("directional", null, null))
    assertTrue(muteCtrl.shouldMuteAuthoredDirectional("directional", "sun", null))
    assertTrue(muteCtrl.shouldMuteAuthoredDirectional("directional", null, perLightOv))
    assertFalse(muteCtrl.shouldMuteAuthoredDirectional("directional", "interior-lamp", null))
    assertFalse(muteCtrl.shouldMuteAuthoredDirectional("directional", "rim-light", null))
    assertFalse(muteCtrl.shouldMuteAuthoredDirectional("point", "sun", null))
    muteCtrl.setMood("sun-ov")
    assertFalse(muteCtrl.shouldMuteAuthoredDirectional("directional", "sun", null))
    assertTrue(muteCtrl.shouldMuteAuthoredDirectional("directional", null, null))
    muteCtrl.setMood("per-ov")
    assertFalse(muteCtrl.shouldMuteAuthoredDirectional("directional", null, perLightOv))
    val sunResolved =
      muteCtrl.resolveLight(
        LightBaseline(intensity = 2.0f, color = floatArrayOf(1f, 1f, 1f), decay = 2.0f),
        role = "sun",
        perLightMoods = null,
        isLamp = false,
      )
    assertEquals(2.0f, sunResolved.intensity, 1e-5f)
    // P1-2: unknown mood must NOT leave stale activeMoodRaw that unmutes fallback directional or leaks into resolveLight.
    val unknownOv =
      DaylightController.parseLightMoodOverrides(mapOf("unknown-mood" to mapOf("intensity" to 3.5)))
    muteCtrl.setMood("unknown-mood")
    muteCtrl.setTimeOfDay("12")
    assertTrue(muteCtrl.shouldMuteAuthoredDirectional("directional", null, unknownOv))
    val unknownResolved =
      muteCtrl.resolveLight(
        LightBaseline(intensity = 1.0f, color = floatArrayOf(1f, 1f, 1f), decay = null),
        role = null,
        perLightMoods = unknownOv,
        isLamp = false,
      )
    assertEquals(1.0f, unknownResolved.intensity, 1e-5f)
    // P2-3: whitespace-only role falls back to trait.role (not treated as untagged sun).
    assertFalse(
      muteCtrl.shouldMuteAuthoredDirectional(
        lightType = "directional",
        role = "  ",
        perLightMoods = null,
        trait = XRLightingTrait(role = "interior-lamp"),
      )
    )
    muteCtrl.setSkyOptions(SkyOptions(mode = SkyMode.ATMOSPHERIC, iblNeutrality = 1.0f))
    val noonSky = DaylightController.evaluateDaylightState(12.0).skyZenithColor
    val neutSky =
      DaylightController.neutralizeSkyRgb(
        noonSky[0].toDouble(),
        noonSky[1].toDouble(),
        noonSky[2].toDouble(),
        muteCtrl.effectiveSkyOptions()?.iblNeutrality?.toDouble() ?: 0.0,
      )
    assertEquals(neutSky[0], neutSky[1], 1e-6)
    assertEquals(neutSky[1], neutSky[2], 1e-6)
  }

  @Test
  fun midnightTwilightSkyFadeAndFogDensityInheritance() {
    val twiSky = SkyOptions(mode = SkyMode.TWILIGHT, clouds = 0.0f)
    val atmSky = SkyOptions(mode = SkyMode.ATMOSPHERIC, clouds = 0.0f)

    // Midnight (timeOfDay = 0 -> elev <= -12 deg): twilight fades cleanly to dark atmospheric night sky.
    val midnight = DaylightController.evaluateDaylightState(0.0, 145.0)
    assertTrue(midnight.elevationDeg <= -12.0)
    val sx = midnight.sunDirection[0].toDouble()
    val sz = midnight.sunDirection[2].toDouble()
    val midTwiH = DaylightController.evaluateSkyDomeColor(sx, 0.05, sz, midnight, twiSky)
    val midAtmH = DaylightController.evaluateSkyDomeColor(sx, 0.05, sz, midnight, atmSky)
    val midTwiM = DaylightController.evaluateSkyDomeColor(sx, 0.24, sz, midnight, twiSky)
    val midAtmM = DaylightController.evaluateSkyDomeColor(sx, 0.24, sz, midnight, atmSky)
    for (c in 0..2) {
      assertEquals(midAtmH[c], midTwiH[c], 1e-5f)
      assertEquals(midAtmM[c], midTwiM[c], 1e-5f)
    }
    assertTrue(midTwiH[0] < 0.12f && midTwiM[0] < 0.12f)

    // Real dusk (18.25h -> civil twilight around -4.25 deg): warm sunset horizon belt remains vivid.
    val realDusk = DaylightController.evaluateDaylightState(18.25, 145.0)
    assertTrue(realDusk.elevationDeg > -6.0 && realDusk.elevationDeg < 0.0)
    val realDuskH =
      DaylightController.evaluateSkyDomeColor(
        realDusk.sunDirection[0].toDouble(),
        0.05,
        realDusk.sunDirection[2].toDouble(),
        realDusk,
        twiSky,
      )
    assertTrue(realDuskH[0] > 0.5f && realDuskH[0] - realDuskH[2] > 0.25f)

    // Synthetic -4 deg and -9 deg elevation sweep isolating twilightFade = smoothstep(-12, -6, elev).
    val dusk = midnight.copy(elevationDeg = -4.0, solarElevationDeg = -4.0, isNight = false)
    val duskH = DaylightController.evaluateSkyDomeColor(sx, 0.05, sz, dusk, twiSky)
    assertTrue(duskH[0] > 0.35f && duskH[0] - duskH[2] > 0.10f && duskH[0] > midTwiH[0] + 0.25f)

    val naut = midnight.copy(elevationDeg = -9.0, solarElevationDeg = -9.0, isNight = true)
    val nautH = DaylightController.evaluateSkyDomeColor(sx, 0.05, sz, naut, twiSky)
    assertTrue(nautH[0] > midTwiH[0] + 0.08f && nautH[0] < duskH[0] - 0.08f)

    // Fog density inheritance when <three-live fog="exp2"> omits numeric params.
    val ctrl = DaylightController()
    val sceneFog =
      FogOptions(type = FogType.EXP2, color = "#1a2b3c", density = 0.0025f, autoMatchHorizon = true)
    ctrl.setFogOptions(sceneFog)
    ctrl.setFog("exp2")
    val fMode = ctrl.effectiveFogOptions()!!
    assertEquals(FogType.EXP2, fMode.type)
    assertEquals("#1a2b3c", fMode.color)
    assertEquals(0.0025f, fMode.density!!, 1e-6f)
    assertTrue(fMode.autoMatchHorizon)

    ctrl.setFog("""{"type":"exp2"}""")
    assertEquals(0.0025f, ctrl.effectiveFogOptions()!!.density!!, 1e-6f)
    assertEquals("#1a2b3c", ctrl.effectiveFogOptions()!!.color)

    ctrl.setFog("exp2 0.008")
    assertEquals(0.008f, ctrl.effectiveFogOptions()!!.density!!, 1e-6f)
    assertEquals("#1a2b3c", ctrl.effectiveFogOptions()!!.color)

    ctrl.setFog("off")
    assertNull(ctrl.effectiveFogOptions())

    ctrl.setFog(null)
    assertEquals(0.0025f, ctrl.effectiveFogOptions()!!.density!!, 1e-6f)

    ctrl.setFog("linear")
    val fLin = ctrl.effectiveFogOptions()!!
    assertEquals(FogType.LINEAR, fLin.type)
    assertEquals(10.0f, fLin.near!!, 1e-4f)
    assertEquals(100.0f, fLin.far!!, 1e-4f)
    assertEquals("#1a2b3c", fLin.color)

    // P2-2: JSON numeric strings and negative clamping in explicit fog override.
    ctrl.setFog("""{"type":"exp2","density":"0.005"}""")
    assertEquals(0.005f, ctrl.effectiveFogOptions()!!.density!!, 1e-6f)
    ctrl.setFog("""{"type":"exp2","density":-0.5}""")
    assertEquals(0.0f, ctrl.effectiveFogOptions()!!.density!!, 1e-6f)

    // P2-1: Explicit setFog("exp2") and setFog("off") persist across subsequent setFogOptions(sceneFog).
    val preLoad = DaylightController()
    preLoad.setFog("exp2")
    preLoad.setFogOptions(sceneFog)
    assertEquals(FogType.EXP2, preLoad.effectiveFogOptions()!!.type)
    assertEquals(0.0025f, preLoad.effectiveFogOptions()!!.density!!, 1e-6f)
    assertEquals("#1a2b3c", preLoad.effectiveFogOptions()!!.color)

    val preOff = DaylightController()
    preOff.setFog("off")
    preOff.setFogOptions(sceneFog)
    assertNull(preOff.effectiveFogOptions())
  }

  @Test
  fun clearSkyMiddayOutdoorContrastRatioParity() {
    fun luma(c: FloatArray): Float = 0.2126f * c[0] + 0.7152f * c[1] + 0.0722f * c[2]
    // Mirrors ThreeLiveFilamentRenderer.applyDaylight: SUN_LUX = 90_000, FILL_LUX = 28_000,
    // AMBIENT_LUX = 38_400 with STUDIO_IRRADIANCE_SH (SH0 ~0.21, SH1 ~0.085).
    val sunLuxBase = 90_000f
    val fillLuxBase = 28_000f
    val ambientLuxBase = 38_400f

    val noon = DaylightController.evaluateDaylightState(12.0, 145.0)
    val sunUp =
      sunLuxBase * (noon.sunIntensity / 2.8f) * luma(noon.sunColor) * noon.lightDirection[1].coerceAtLeast(0f)
    val fillUp = fillLuxBase * (noon.hemisphereIntensity / 0.9f) * luma(noon.skyZenithColor) * 0.438f
    val ambUp = ambientLuxBase * noon.ambientIntensity * 0.295f
    val groundContrast = (ambUp + fillUp + sunUp) / (ambUp + fillUp)
    assertTrue("midday Filament ground contrast >= 3.0:1 (got $groundContrast)", groundContrast >= 3.0f)

    val aft = DaylightController.evaluateDaylightState(16.0, 145.0)
    val horizCos =
      Math.sqrt((aft.lightDirection[0] * aft.lightDirection[0] + aft.lightDirection[2] * aft.lightDirection[2]).toDouble())
        .toFloat()
    val sunWall = sunLuxBase * (aft.sunIntensity / 2.8f) * luma(aft.sunColor) * horizCos
    val fillWallWorst = fillLuxBase * (aft.hemisphereIntensity / 0.9f) * luma(aft.skyZenithColor) * 0.828f
    val ambWall = ambientLuxBase * aft.ambientIntensity * 0.21f
    val wallContrast = (ambWall + sunWall) / (ambWall + fillWallWorst)
    assertTrue("afternoon Filament wall contrast >= 3.0:1 (got $wallContrast)", wallContrast >= 3.0f)

    val bounceOffPreset = DaylightController.parseMoodPreset("""{"timeOfDay":"dusk","bounceOff":true}""")
    val bounceOffState = DaylightController.evaluateDaylightState(12.0, 145.0, bounceOffPreset)
    assertEquals(0f, bounceOffState.hemisphereIntensity, 1e-6f)

    // During daylight, opaque metals (brushed stainless & bare metal) inherit calibrated scene
    // ambient IBL across all platforms (never decoupled even if a non-null dielecEnv is passed).
    assertNull(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = false,
        metallic = 0.85f,
        roughness = 0.27f,
        clearcoat = 0.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = null,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 1.0f,
      )
    )
    assertNull(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = false,
        metallic = 1.0f,
        roughness = 0.15f,
        clearcoat = 0.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = null,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 1.0f,
      )
    )
    assertNull(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = false,
        metallic = 0.0f,
        roughness = 0.9f,
        clearcoat = 0.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = null,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 1.0f,
      )
    )
    assertNull(
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = false,
        metallic = 1.0f,
        roughness = 0.15f,
        clearcoat = 0.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = null,
        dielecEnv = null,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 1.0f,
      )
    )

    // Studio mode (daylightAmbientIntensity = null) still boosts opaque metals.
    for (de in floatArrayOf(0.32f, 0.56f)) {
      val expectedStainless = de + (1.05f - de) * Math.pow(0.85, 0.65).toFloat()
      val studioStainless =
        DaylightController.evaluateMaterialEnvIntensity(
          transparent = false,
          metallic = 0.85f,
          roughness = 0.27f,
          clearcoat = 0.0f,
          origEnvMapIntensity = 1.0f,
          explicitEnvMapIntensity = null,
          dielecEnv = de,
          daylightAmbientIntensity = null,
          glassEnvAttenuation = 1.0f,
        )
      assertNotNull(studioStainless)
      assertEquals(expectedStainless, studioStainless!!, 1e-5f)

      val studioBare =
        DaylightController.evaluateMaterialEnvIntensity(
          transparent = false,
          metallic = 1.0f,
          roughness = 0.15f,
          clearcoat = 0.0f,
          origEnvMapIntensity = 1.0f,
          explicitEnvMapIntensity = null,
          dielecEnv = de,
          daylightAmbientIntensity = null,
          glassEnvAttenuation = 1.0f,
        )
      assertNotNull(studioBare)
      assertEquals(1.05f, studioBare!!, 1e-5f)
    }

    // Clearcoat glass and explicit envMapIntensity still decouple during daylight and scale by dl * glassAtten.
    val glassDay =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0.0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = null,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 0.5f,
      )
    assertNotNull(glassDay)
    assertEquals(1.35f * noon.ambientIntensity * 0.5f, glassDay!!, 1e-5f)

    val explicitMetalDay =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = false,
        metallic = 0.85f,
        roughness = 0.27f,
        clearcoat = 0.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 0.5f,
      )
    assertNotNull(explicitMetalDay)
    assertEquals(1.45f * noon.ambientIntensity, explicitMetalDay!!, 1e-5f)

    val explicitGlassDay =
      DaylightController.evaluateMaterialEnvIntensity(
        transparent = true,
        metallic = 0.0f,
        roughness = 0.03f,
        clearcoat = 1.0f,
        origEnvMapIntensity = 1.0f,
        explicitEnvMapIntensity = 1.45f,
        dielecEnv = 0.45f,
        daylightAmbientIntensity = noon.ambientIntensity,
        glassEnvAttenuation = 0.5f,
      )
    assertNotNull(explicitGlassDay)
    assertEquals(1.45f * noon.ambientIntensity * 0.5f, explicitGlassDay!!, 1e-5f)
  }

  @Test
  fun parseMoodCatalogPreservesExplicitTimeOfDayEventWithNumericTimeOfDay() {
    val oaklandSolar =
      SolarOptions(
        latitude = 37.846,
        longitude = -122.248,
        date = "2026-06-21",
        tzOffsetHours = -7.0,
        northYawDeg = 116.15,
      )
    val cat =
      DaylightController.parseMoodCatalog(
        mapOf(
          "sunset" to mapOf("timeOfDay" to 18.0, "timeOfDayEvent" to "sunset"),
          "dusk" to mapOf("time_of_day" to 18.3333, "time_of_day_event" to "dusk"),
          "eventOnly" to mapOf("timeOfDayEvent" to "dusk"),
          "invalidEvent" to mapOf("timeOfDay" to 18.0, "timeOfDayEvent" to "not-a-solar-event"),
          "pinnedNumeric" to mapOf("name" to "dusk", "timeOfDay" to 18.3333),
        )
      )
    val sunset = cat["sunset"]!!
    assertEquals(18.0, sunset.timeOfDay!!, 1e-6)
    assertEquals("sunset", sunset.timeOfDayEvent)

    val dusk = cat["dusk"]!!
    assertEquals(18.3333, dusk.timeOfDay!!, 1e-4)
    assertEquals("dusk", dusk.timeOfDayEvent)

    val eventOnly = cat["eventonly"]!!
    assertEquals("dusk", eventOnly.timeOfDayEvent)
    assertNotNull(eventOnly.timeOfDay)

    val invalid = cat["invalidevent"]!!
    assertEquals(18.0, invalid.timeOfDay!!, 1e-6)
    assertNull(invalid.timeOfDayEvent)

    val pinned = cat["pinnednumeric"]!!
    assertEquals(18.3333, pinned.timeOfDay!!, 1e-4)
    assertNull(pinned.timeOfDayEvent)

    val sunsetState = DaylightController.evaluateDaylightState(12.0, 145.0, sunset, oaklandSolar)
    assertEquals(20.57, sunsetState.hour, 0.08)
    assertEquals(-0.833, sunsetState.elevationDeg, 0.5)

    val duskState = DaylightController.evaluateDaylightState(12.0, 145.0, dusk, oaklandSolar)
    assertEquals(21.09, duskState.hour, 0.08)
    assertEquals(-6.0, duskState.elevationDeg, 0.5)

    val sunsetNoSolar = DaylightController.evaluateDaylightState(12.0, 145.0, sunset, null)
    assertEquals(18.0, sunsetNoSolar.hour, 1e-4)

    val pinnedState = DaylightController.evaluateDaylightState(12.0, 145.0, pinned, oaklandSolar)
    assertEquals(18.3333, pinnedState.hour, 1e-4)
  }
}
