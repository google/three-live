// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package com.google.threelive

import org.junit.Assert.assertEquals
import org.junit.Test

class ReflectionProbeControllerTest {

  @Test
  fun parsesAndResolvesWithBoundedPrecedence() {
    val json =
      """
      {
        "scene": 0,
        "scenes": [{
          "extras": {
            "xr": {
              "reflectionProbes": [
                {"id": "hall", "position": [0, 1.5, 0], "radius": 8, "resolution": 1000, "priority": 10},
                {"id": "bath", "position": [1, 1.5, 1], "bounds": {"min": [2, 0, 2], "max": [0, 3, 0]}, "resolution": 50, "update": "once"},
                {"id": "bath_hi", "position": [1, 1.5, 1], "bounds": {"min": [0, 0, 0], "max": [2, 3, 2]}, "priority": 2},
                {"id": "bad"}
              ]
            }
          }
        }]
      }
      """.trimIndent()
    val root = MiniJson.asMap(MiniJson.parse(json))
    val probes = ReflectionProbeController.parseFromGltf(root)
    assertEquals(3, probes.size)
    assertEquals(256, probes[0].resolution)
    assertEquals(64, probes[1].resolution)
    assertEquals(ReflectionProbeUpdate.ONCE, probes[1].update)
    assertEquals(2, ReflectionProbeController.resolveActiveIndex(probes, floatArrayOf(1.5f, 1.5f, 1.5f)))
    assertEquals(0, ReflectionProbeController.resolveActiveIndex(probes, floatArrayOf(-2f, 1.5f, 0f)))
    assertEquals(-1, ReflectionProbeController.resolveActiveIndex(probes, floatArrayOf(50f, 1.5f, 0f)))
    assertEquals(-1, ReflectionProbeController.resolveActiveIndex(probes, floatArrayOf(Float.NaN, 0f, 0f)))
  }

  @Test
  fun autoModeDerivesStrictlyFromThreeLiveBookmarks() {
    val json =
      """
      {
        "asset": {
          "extras": {
            "bookmarks": [{"name": "LegacyAsset", "eye": [9, 9, 9]}]
          }
        },
        "scenes": [{
          "extras": {
            "xr": {
              "reflectionProbes": "AUTO",
              "bookmarks": [{"name": "LegacyXr", "eye": [8, 8, 8]}]
            },
            "bookmarks": [{"name": "LegacyScene", "eye": [7, 7, 7]}],
            "threeLive": {
              "bookmarks": [
                {"name": "Kitchen", "eye": [2, 1.3, -1]},
                {"name": "Living", "eye": [0, 1.65, 4]},
                {"name": "LegacyPosOnly", "position": [0, 0, 4]},
                {"name": "LegacyEyePosOnly", "eyePosition": [0, 1.65, 4]}
              ]
            }
          }
        }]
      }
      """.trimIndent()
    val probes = ReflectionProbeController.parseFromGltf(MiniJson.asMap(MiniJson.parse(json)))
    assertEquals(2, probes.size)
    assertEquals("Kitchen", probes[0].id)
    assertEquals(1.3, probes[0].y, 1e-6)
    assertEquals(64, probes[0].resolution)
    assertEquals("Living", probes[1].id)
    assertEquals(1.65, probes[1].y, 1e-6)
  }
}
