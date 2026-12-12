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
 * Phase G5 cross-platform verification of `THREE.Mechanical.motion` helpers and
 * `THREE.Electronics` breadboard / axial-resistor / wire-harness primitives on Android.
 */
class MotionBreadboardG5Test {

  private fun loadResource(name: String): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream(name)) {
        "Missing test resource $name"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  @Test
  fun g5MotionHelpersAndBreadboardPrimitives() {
    val session = XRLiveRuntimeSession(loadResource("g5_motion_breadboard.gltf.json"))
    session.start()

    for (expected in listOf(
      "G5_Gear1", "G5_Gear2", "G5_Crank", "G5_Rod", "G5_Slider",
      "G5_Breadboard", "G5_AxialResistor", "G5_JumperWire",
    )) {
      assertTrue("Missing expected G5 node $expected", session.nodeIndexOf(expected) >= 0)
    }
    assertTrue("G5 composed motion should bake animation clip", session.animationCount > 0)
    assertEquals(2.0, session.animationDuration, 0.05)
  }
}
