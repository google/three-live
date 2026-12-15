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
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase G3 cross-platform parity tests verifying Android [XRLiveRuntimeSession]
 * automatically parses baked glTF `animations[]` clip count and durations from
 * sampler input accessors and wraps playback time cleanly.
 */
class BakeAnimationsG3Test {

  @Test
  fun bakedGltfAnimationsPopulateAnimationCountAndDuration() {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "Spinner"}],
        "accessors": [
          {"componentType": 5126, "count": 31, "type": "SCALAR", "min": [0], "max": [2.5]},
          {"componentType": 5126, "count": 31, "type": "VEC4"},
          {"componentType": 5126, "count": 61, "type": "SCALAR", "min": [0], "max": [4.0]}
        ],
        "animations": [
          {
            "name": "Spin",
            "samplers": [{"input": 0, "output": 1, "interpolation": "LINEAR"}],
            "channels": [{"sampler": 0, "target": {"node": 0, "path": "rotation"}}]
          },
          {
            "name": "SlowSpin",
            "samplers": [{"input": 2, "output": 1, "interpolation": "LINEAR"}],
            "channels": [{"sampler": 0, "target": {"node": 0, "path": "rotation"}}]
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    session.start()
    assertEquals(2, session.animationCount)
    assertEquals(2.5, session.animationDuration, 1e-6)
    assertEquals(2.5, session.animationDurationAt(0), 1e-6)
    assertEquals(4.0, session.animationDurationAt(1), 1e-6)

    repeat(4) { session.step(0.25, XRPose()) }
    assertEquals(1.0, session.animationCurrentTime, 1e-6)
    repeat(8) { session.step(0.25, XRPose()) }
    assertEquals(0.5, session.animationCurrentTime, 1e-6)
    assertTrue(session.animationDuration > 0.0)

    // Explicit setAnimationDuration(0) overrides the auto-parsed duration.
    session.setAnimationDuration(0.0)
    assertEquals(0.0, session.animationDuration, 1e-6)
  }

  @Test
  fun bakedRafAndMixerAnimationsParseDurationAndLoopCleanly() {
    // Mirrors the glTF payload produced by Phase C1 for rAF / setAnimationLoop + Clock
    // and AnimationMixer.clipAction(clip).play() auto-export.
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "LoopCube"}],
        "accessors": [
          {"componentType": 5126, "count": 21, "type": "SCALAR", "min": [0], "max": [2.0]},
          {"componentType": 5126, "count": 21, "type": "VEC4"},
          {"componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1.5]},
          {"componentType": 5126, "count": 2, "type": "VEC3"}
        ],
        "animations": [
          {
            "name": "ProceduralLoop",
            "samplers": [{"input": 0, "output": 1, "interpolation": "LINEAR"}],
            "channels": [{"sampler": 0, "target": {"node": 0, "path": "rotation"}}]
          },
          {
            "name": "MixerSlide",
            "samplers": [{"input": 2, "output": 3, "interpolation": "LINEAR"}],
            "channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}]
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    session.start()
    assertEquals(2, session.animationCount)
    assertEquals(2.0, session.animationDurationAt(0), 1e-6)
    assertEquals(1.5, session.animationDurationAt(1), 1e-6)
    repeat(3) { session.step(0.25, XRPose()) }
    assertEquals(0.75, session.animationCurrentTime, 1e-6)
    repeat(6) { session.step(0.25, XRPose()) }
    assertEquals(0.25, session.animationCurrentTime, 1e-6)
  }
}
