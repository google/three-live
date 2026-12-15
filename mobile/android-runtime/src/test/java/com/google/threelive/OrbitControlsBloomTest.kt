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
}
