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

/**
 * Cross-platform parity tests for Phase C5:
 * - `scenes[0].extras.threeLive.cameraOptions` parsing & host override precedence
 * - `OrbitCameraState` `disableZoom` / `disablePan` / `rotationPerSecond` / orbit limits
 * - `scenes[0].extras.xr.bloom` parsing
 */
class OrbitControlsBloomTest {

  private val sampleGltfJson =
    """
    {
      "asset": { "version": "2.0", "generator": "ThreeLiveConvert" },
      "scene": 0,
      "scenes": [
        {
          "name": "Scene",
          "nodes": [0],
          "extras": {
            "threeLive": {
              "cameraOptions": {
                "cameraTarget": "0m 1m 0m",
                "minCameraOrbit": "-1.25rad 0.25rad 2m",
                "maxCameraOrbit": "1.25rad 1.5rad 10m",
                "autoRotate": true,
                "rotationPerSecond": "12deg",
                "cameraControls": true,
                "disablePan": true,
                "disableZoom": true
              }
            },
            "xr": {
              "bloom": {
                "enabled": true,
                "strength": 1.35,
                "threshold": 0.72,
                "radius": 0.65
              }
            }
          }
        }
      ],
      "nodes": [{ "name": "Cube", "mesh": 0 }],
      "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] }],
      "materials": [{ "name": "Mat", "pbrMetallicRoughness": { "baseColorFactor": [1, 1, 1, 1] } }],
      "accessors": [{ "type": "VEC3", "componentType": 5126, "count": 3, "min": [-1, -1, -1], "max": [1, 1, 1] }]
    }
    """.trimIndent()

  @Test
  fun parsesSceneCameraOptionsAndBloomFromSceneExtras() {
    val index = GltfSceneIndex(sampleGltfJson)
    val camOpts = index.sceneCameraOptions
    assertNotNull("sceneCameraOptions must be parsed", camOpts)
    assertEquals("0m 1m 0m", camOpts!!.cameraTarget)
    assertEquals("-1.25rad 0.25rad 2m", camOpts.minCameraOrbit)
    assertEquals("1.25rad 1.5rad 10m", camOpts.maxCameraOrbit)
    assertEquals(true, camOpts.autoRotate)
    assertEquals("12deg", camOpts.rotationPerSecond)
    assertEquals(true, camOpts.cameraControls)
    assertEquals(true, camOpts.disablePan)
    assertEquals(true, camOpts.disableZoom)

    val bloom = index.sceneBloom
    assertNotNull("sceneBloom must be parsed", bloom)
    assertTrue(bloom!!.enabled)
    assertEquals(1.35, bloom.strength, 1e-6)
    assertEquals(0.72, bloom.threshold, 1e-6)
    assertEquals(0.65, bloom.radius, 1e-6)
  }

  @Test
  fun orbitCameraStateEnforcesSceneDefaultsAndDisableZoom() {
    val index = GltfSceneIndex(sampleGltfJson)
    val camOpts = index.sceneCameraOptions!!.applyAsDefaults(null)
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    cam.applyOptions(camOpts)
    cam.snap()

    assertTrue(cam.disablePan)
    assertTrue(cam.disableZoom)
    assertTrue(cam.hasCustomTarget)
    assertEquals(1.0, cam.turntablePivot[1], 1e-6)

    // disableZoom blocks pinch() and zoom()
    val distBefore = cam.distance
    cam.pinch(2.0, nowMs = 1000L)
    cam.zoom(3.0, nowMs = 1000L)
    cam.step(0.1, nowMs = 1100L)
    assertEquals(distBefore, cam.distance, 1e-6)

    // disablePan blocks pan()
    val pivotBefore = cam.turntablePivot.copyOf()
    cam.pan(50.0, 25.0, 600.0, nowMs = 1200L)
    assertEquals(pivotBefore[0], cam.turntablePivot[0], 1e-6)
    assertEquals(pivotBefore[1], cam.turntablePivot[1], 1e-6)
    assertEquals(pivotBefore[2], cam.turntablePivot[2], 1e-6)

    // autoRotateSpeed = 12deg/s advances turntable after delay
    val rotBefore = cam.turntableRad
    cam.step(0.25, nowMs = 10_000L)
    assertEquals(Math.toRadians(12.0) * 0.25, cam.turntableRad - rotBefore, 1e-4)
  }

  @Test
  fun explicitHostCameraOptionsOverrideSceneDefaults() {
    val index = GltfSceneIndex(sampleGltfJson)
    // Partial host override (only cameraOrbit set) inherits scene booleans & limits
    val partialHost = ThreeLiveCameraOptions(cameraOrbit = "30deg 75deg 3m")
    val mergedPartial = index.sceneCameraOptions!!.applyAsDefaults(partialHost)
    assertEquals("30deg 75deg 3m", mergedPartial.cameraOrbit)
    assertEquals("0m 1m 0m", mergedPartial.cameraTarget)
    assertTrue("unset host autoRotate inherits scene true", mergedPartial.autoRotate)
    assertTrue("unset host disablePan inherits scene true", mergedPartial.disablePan)
    assertTrue("unset host disableZoom inherits scene true", mergedPartial.disableZoom)

    // Explicit host override wins on both strings and booleans
    val host = ThreeLiveCameraOptions(
      cameraTarget = "2m 0m 0m",
      autoRotate = false,
      disablePan = false,
      disableZoom = false,
    )
    val merged = index.sceneCameraOptions!!.applyAsDefaults(host)
    assertEquals("2m 0m 0m", merged.cameraTarget)
    // Unset host string limits still inherit scene defaults
    assertEquals("-1.25rad 0.25rad 2m", merged.minCameraOrbit)
    assertEquals("1.25rad 1.5rad 10m", merged.maxCameraOrbit)
    // Explicit host booleans win
    assertFalse(merged.autoRotate)
    assertFalse(merged.disablePan)
    assertFalse(merged.disableZoom)

    // Verify zoom works again when host enables it
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    cam.applyOptions(merged)
    cam.snap()
    val distBefore = cam.distance
    cam.zoom(2.0, nowMs = 100L)
    cam.snap()
    assertTrue("zoom moves closer when disableZoom=false", cam.distance < distBefore)
  }

  @Test
  fun sceneWithoutExtrasReturnsNullCameraOptionsAndBloom() {
    val plain = """{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}],"nodes":[]}"""
    val index = GltfSceneIndex(plain)
    assertNull(index.sceneCameraOptions)
    assertNull(index.sceneBloom)
  }

  @Test
  fun orbitKeyboardPanDollyAndModifierGuard() {
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 10.0)
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 6m", cameraControls = true))
    cam.snap()

    val kb = OrbitKeyboardController()

    // W dollies closer, S dollies farther via Android KEYCODE_*
    val dist0 = cam.distance
    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_W,
        down = true,
        orbit = cam,
        viewHeightPx = 600.0,
        nowMs = 1000L,
      )
    )
    assertTrue(kb.step(0.1, cam, 600.0, nowMs = 1100L))
    cam.snap()
    val distAfterW = cam.distance
    assertTrue("W dollies camera closer ($dist0 -> $distAfterW)", distAfterW < dist0 - 0.1)
    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_W,
        down = false,
        orbit = cam,
        viewHeightPx = 600.0,
        nowMs = 1200L,
      )
    )
    assertFalse(kb.hasHeldKeys)

    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_S,
        down = true,
        orbit = cam,
        viewHeightPx = 600.0,
        nowMs = 1300L,
      )
    )
    assertTrue(kb.step(0.1, cam, 600.0, nowMs = 1400L))
    cam.snap()
    assertTrue("S dollies camera farther", cam.distance > distAfterW + 0.1)
    kb.handleAndroidKeyCode(
      OrbitKeyboardController.KEYCODE_S,
      down = false,
      orbit = cam,
      nowMs = 1500L,
    )

    // D/A pan +X/-X, E/Q pan +Y/-Y
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_D, down = true, orbit = cam, nowMs = 2000L)
    kb.step(0.1, cam, 600.0, nowMs = 2100L)
    val xAfterD = cam.target()[0]
    assertTrue("D pans target +X (got $xAfterD)", xAfterD > 0.05)
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_D, down = false, orbit = cam, nowMs = 2200L)

    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_A, down = true, orbit = cam, nowMs = 2300L)
    kb.step(0.1, cam, 600.0, nowMs = 2400L)
    kb.step(0.1, cam, 600.0, nowMs = 2500L)
    assertTrue("A pans target -X", cam.target()[0] < xAfterD - 0.05)
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_A, down = false, orbit = cam, nowMs = 2600L)

    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_E, down = true, orbit = cam, nowMs = 2700L)
    kb.step(0.1, cam, 600.0, nowMs = 2800L)
    val yAfterE = cam.target()[1]
    assertTrue("E pans target +Y (got $yAfterE)", yAfterE > 0.05)
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_E, down = false, orbit = cam, nowMs = 2900L)

    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_Q, down = true, orbit = cam, nowMs = 3000L)
    kb.step(0.1, cam, 600.0, nowMs = 3100L)
    kb.step(0.1, cam, 600.0, nowMs = 3200L)
    assertTrue("Q pans target -Y", cam.target()[1] < yAfterE - 0.05)
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_Q, down = false, orbit = cam, nowMs = 3300L)

    // Shift boosts speed (2.5x) and Alt slows precision (0.35x)
    cam.resetCamera()
    cam.snap()
    val baseDist = cam.distance
    kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_W, down = true, orbit = cam, nowMs = 4000L)
    kb.step(0.05, cam, 600.0, nowMs = 4050L)
    cam.snap()
    val normalRatio = cam.distance / baseDist
    kb.clearKeys()

    cam.resetCamera()
    cam.snap()
    kb.handleAndroidKeyCode(
      OrbitKeyboardController.KEYCODE_W,
      down = true,
      shift = true,
      orbit = cam,
      nowMs = 4100L,
    )
    kb.step(0.05, cam, 600.0, nowMs = 4150L)
    cam.snap()
    val shiftRatio = cam.distance / baseDist
    kb.clearKeys()
    assertTrue("Shift+W dollies faster than bare W", shiftRatio < normalRatio)

    cam.resetCamera()
    cam.snap()
    kb.handleAndroidKeyCode(
      OrbitKeyboardController.KEYCODE_W,
      down = true,
      alt = true,
      orbit = cam,
      nowMs = 4200L,
    )
    kb.step(0.05, cam, 600.0, nowMs = 4250L)
    cam.snap()
    val altRatio = cam.distance / baseDist
    kb.clearKeys()
    assertTrue("Alt+W dollies slower than bare W", altRatio > normalRatio && altRatio < 1.0)

    // DPAD arrows orbit (+/-15 deg), Alt+DPAD fine-orbits (+/-5 deg), Shift+DPAD pans
    cam.resetCamera()
    cam.snap()
    val th0 = cam.theta
    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_DPAD_RIGHT,
        down = true,
        orbit = cam,
        nowMs = 5000L,
      )
    )
    cam.snap()
    assertEquals(15.0, Math.toDegrees(cam.theta - th0), 0.1)

    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_DPAD_LEFT,
        down = true,
        alt = true,
        orbit = cam,
        nowMs = 5100L,
      )
    )
    cam.snap()
    assertEquals(10.0, Math.toDegrees(cam.theta - th0), 0.1)

    val thBeforeShift = cam.theta
    val txBeforeShift = cam.target()[0]
    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_DPAD_RIGHT,
        down = true,
        shift = true,
        orbit = cam,
        nowMs = 5200L,
      )
    )
    cam.snap()
    assertEquals(thBeforeShift, cam.theta, 1e-6)
    assertTrue("Shift+DPAD_RIGHT pans target", cam.target()[0] != txBeforeShift)

    // Meta / Ctrl / Alt+R combos are strictly ignored (e.g. Meta+Shift+R)
    val thSnap = cam.theta
    val distSnap = cam.distance
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_R,
        down = true,
        shift = true,
        meta = true,
        orbit = cam,
        nowMs = 6000L,
      )
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_R,
        down = true,
        ctrl = true,
        orbit = cam,
        nowMs = 6100L,
      )
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_R,
        down = true,
        alt = true,
        orbit = cam,
        nowMs = 6200L,
      )
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_EQUALS,
        down = true,
        meta = true,
        orbit = cam,
        nowMs = 6300L,
      )
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_W,
        down = true,
        meta = true,
        orbit = cam,
        nowMs = 6400L,
      )
    )
    cam.snap()
    assertEquals(thSnap, cam.theta, 1e-6)
    assertEquals(distSnap, cam.distance, 1e-6)
    assertFalse(kb.hasHeldKeys)

    // Bare R resets camera
    assertTrue(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_R,
        down = true,
        orbit = cam,
        nowMs = 6500L,
      )
    )
    cam.snap()
    assertEquals(0.0, cam.theta, 1e-4)

    // disablePan & disableZoom enforcement
    cam.applyOptions(
      ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 6m", cameraControls = true, disablePan = true)
    )
    assertFalse(
      kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_D, down = true, orbit = cam, nowMs = 7000L)
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_DPAD_RIGHT,
        down = true,
        shift = true,
        orbit = cam,
        nowMs = 7100L,
      )
    )

    cam.applyOptions(
      ThreeLiveCameraOptions(
        cameraOrbit = "0deg 90deg 6m",
        cameraControls = true,
        disablePan = false,
        disableZoom = true,
      )
    )
    cam.snap()
    val distLocked = cam.distance
    assertFalse(
      kb.handleAndroidKeyCode(OrbitKeyboardController.KEYCODE_W, down = true, orbit = cam, nowMs = 7200L)
    )
    assertFalse(
      kb.handleAndroidKeyCode(
        OrbitKeyboardController.KEYCODE_EQUALS,
        down = true,
        orbit = cam,
        nowMs = 7300L,
      )
    )
    cam.nudgeOrbit(0.0, 0.0, 0.5, nowMs = 7400L)
    cam.snap()
    assertEquals(distLocked, cam.distance, 1e-6)
  }

  @Test
  fun parsesSceneThreeLiveDefaultsSanitizesAndPreservesFovOnReset() {
    val json =
      """
      {
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{
          "nodes": [],
          "extras": {
            "threeLive": {
              "title": "  Modern Residence  ",
              "subtitle": "San Francisco, CA",
              "buildCmd": "rm -rf /",
              "photorealApiKey": "sk-secret",
              "__proto__": { "polluted": true },
              "cameraOptions": {
                "cameraOrbit": "30deg 88.5deg 23.1m",
                "cameraTarget": "-0.5m 3.2m 3.5m",
                "fieldOfView": "38deg",
                "minFieldOfView": "12deg",
                "maxFieldOfView": "60deg"
              },
              "viewer": {
                "toneMapping": "aces",
                "exposure": "auto",
                "ambientOcclusion": "gtao",
                "maxActiveLocalLights": 44,
                "evilKey": "drop"
              }
            }
          }
        }],
        "nodes": []
      }
      """.trimIndent()
    val index = GltfSceneIndex(json)
    val tl = index.sceneThreeLive
    assertNotNull(tl)
    assertEquals("Modern Residence", tl!!.title)
    assertEquals("San Francisco, CA", tl.subtitle)
    assertEquals("aces", tl.viewer?.get("toneMapping"))
    assertEquals("auto", tl.viewer?.get("exposure"))
    assertEquals("gtao", tl.viewer?.get("ambientOcclusion"))
    assertEquals(44.0, tl.viewer?.get("maxActiveLocalLights"))
    assertNull(tl.viewer?.get("evilKey"))

    val camOpts = index.sceneCameraOptions
    assertNotNull(camOpts)
    assertEquals("30deg 88.5deg 23.1m", camOpts!!.cameraOrbit)
    assertEquals("38deg", camOpts.fieldOfView)
    assertEquals("12deg", camOpts.minFieldOfView)
    assertEquals("60deg", camOpts.maxFieldOfView)

    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 5.0)
    cam.applyOptions(camOpts.applyAsDefaults(null))
    cam.snap()
    assertEquals(38.0, cam.fieldOfViewDeg, 1e-6)
    assertEquals(60.0, cam.maximumFieldOfViewDeg, 1e-6)
    cam.zoom(2.0, nowMs = 100L)
    cam.resetCamera()
    assertEquals(38.0, cam.fieldOfViewDeg, 1e-6)
    assertEquals(60.0, cam.maximumFieldOfViewDeg, 1e-6)

    // Without maxFieldOfView, explicit 38deg FOV is not clamped to 30deg.
    val noMax = OrbitCameraState()
    noMax.applyOptions(
      ThreeLiveSceneCameraOptions(fieldOfView = "38deg").applyAsDefaults(null)
    )
    assertEquals(38.0, noMax.fieldOfViewDeg, 1e-6)
    assertEquals(38.0, noMax.maximumFieldOfViewDeg, 1e-6)

    // Host override wins while inheriting unset scene defaults.
    val merged = camOpts.applyAsDefaults(ThreeLiveCameraOptions(fieldOfView = "45deg"))
    assertEquals("45deg", merged.fieldOfView)
    assertEquals("30deg 88.5deg 23.1m", merged.cameraOrbit)
    assertEquals("60deg", merged.maxFieldOfView)
  }
}
