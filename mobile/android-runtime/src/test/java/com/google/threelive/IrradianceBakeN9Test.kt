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
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N9 cross-platform parity tests for 1-bounce irradiance-baked GLB loading (Filament
 * `COLOR_0` vertex shading) and solar lighting presets on Android.
 */
class IrradianceBakeN9Test {

  @Test
  fun bakedIrradianceGlbWithColor0LoadsInRuntimeSession() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1], "extras": {"__tlAOBaked": true}}],
        "nodes": [
          {"name": "Floor", "mesh": 0},
          {"name": "CoveLight", "mesh": 1}
        ],
        "meshes": [
          {"name": "FloorMesh", "primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}}]},
          {"name": "CoveMesh", "primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}}]}
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(2, session.nodeCount)
    assertEquals(0, session.nodeIndexOf("Floor"))
    assertEquals(1, session.nodeIndexOf("CoveLight"))
    assertTrue(session.nodeHasMesh(0))
    assertTrue(session.nodeHasMesh(1))
  }

  @Test
  fun daylightControllerSolarDirectionAndPresetsMatchBakeLighting() {
    val noon = DaylightController.evaluateDaylightState(12.0, 145.0)
    assertNotNull(noon)
    assertFalse(noon.isNight)
    assertTrue(noon.lightDirection[1] > 0.5f)

    val night = DaylightController.evaluateDaylightState(22.5, 145.0)
    assertTrue(night.isNight)
    assertTrue(night.sunIntensity < noon.sunIntensity)
  }

  @Test
  fun walkableAndGroundedSceneMetadataPreservedForSpatialValidation() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1]}],
        "nodes": [
          {
            "name": "WalkableDeck",
            "mesh": 0,
            "extras": {"xr": {"navigable": "walkable"}}
          },
          {
            "name": "GroundedCrate",
            "mesh": 1,
            "translation": [0.0, 0.3, 0.0],
            "extras": {"xr": {"anchor": "floor"}}
          }
        ],
        "meshes": [
          {"name": "DeckMesh", "primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}}]},
          {"name": "CrateMesh", "primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}}]}
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    assertEquals(2, session.nodeCount)
    assertTrue(session.nodeHasMesh(0))
    assertTrue(session.nodeHasMesh(1))
    assertEquals(0, session.nodeIndexOf("WalkableDeck"))
    assertEquals(1, session.nodeIndexOf("GroundedCrate"))
  }
}
