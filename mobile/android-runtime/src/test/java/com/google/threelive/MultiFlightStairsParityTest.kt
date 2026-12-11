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

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N1 cross-platform parity tests for multi-flight, winder, and spiral-top-landing
 * stair traversal on Android [WalkthroughController].
 */
class MultiFlightStairsParityTest {

  private fun addFloor(wt: WalkthroughController) {
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Floor",
        minX = -20.0, minY = -0.2, minZ = -20.0,
        maxX = 20.0, maxY = 0.0, maxZ = 20.0,
        walkable = true,
      )
    )
  }

  @Test
  fun walkthroughClimbsMultiFlightAndDescends() {
    val wt = WalkthroughController()
    addFloor(wt)

    // Flight 1 along -Z: 3 steps of 0.18m rise, 0.5m tread.
    for (i in 0 until 3) {
      val zMax = -i * 0.5
      val zMin = zMax - 0.5
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name = "F1_Step_$i",
          minX = -0.8, minY = 0.0, minZ = zMin,
          maxX = 0.8, maxY = (i + 1) * 0.18, maxZ = zMax,
          walkable = true,
        )
      )
    }
    // Mid landing at y = 0.54m.
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "MidLanding",
        minX = -0.8, minY = 0.0, minZ = -2.7,
        maxX = 0.8, maxY = 0.54, maxZ = -1.5,
        walkable = true,
      )
    )
    // Flight 2 turning 90° along +X: 3 steps of 0.18m rise + TopLanding at y = 1.08m.
    for (i in 0 until 3) {
      val xMin = 0.8 + i * 0.5
      val xMax = xMin + 0.5
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name = "F2_Step_$i",
          minX = xMin, minY = 0.0, minZ = -2.7,
          maxX = xMax, maxY = 0.54 + (i + 1) * 0.18, maxZ = -1.5,
          walkable = true,
        )
      )
    }
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "TopLanding",
        minX = 2.3, minY = 0.0, minZ = -2.7,
        maxX = 4.5, maxY = 1.08, maxZ = -1.5,
        walkable = true,
      )
    )

    // Climb Flight 1 along -Z onto MidLanding.
    wt.teleportTo(0.0, 0.0, 0.4, yawDeg = 0.0)
    wt.setKeyDown("w", true)
    repeat(45) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should reach MidLanding (y=${wt.pose.y})", wt.pose.y >= 0.50)

    // Turn 90° right (-90° yaw -> +X) and climb Flight 2 onto TopLanding.
    wt.teleportTo(0.2, 0.54, -2.1, yawDeg = -90.0)
    wt.setKeyDown("w", true)
    repeat(60) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should reach TopLanding (y=${wt.pose.y})", wt.pose.y >= 1.02)

    // Turn around and descend back to MidLanding.
    wt.applyLookDelta(180.0, 0.0)
    wt.setKeyDown("w", true)
    repeat(55) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should descend to MidLanding (y=${wt.pose.y})", wt.pose.y <= 0.60)
  }

  @Test
  fun walkthroughClimbsWinderAndSpiralTopLanding() {
    val wt = WalkthroughController()
    addFloor(wt)

    // 3 diagonal winder steps curving from -Z to +X + generous top landing at y = 0.54m.
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Winder_0",
        minX = -0.6, minY = 0.0, minZ = -0.8,
        maxX = 0.8, maxY = 0.18, maxZ = 0.1,
        walkable = true,
      )
    )
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Winder_1",
        minX = 0.1, minY = 0.0, minZ = -1.5,
        maxX = 1.2, maxY = 0.36, maxZ = -0.3,
        walkable = true,
      )
    )
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Winder_2",
        minX = 0.7, minY = 0.0, minZ = -2.2,
        maxX = 1.8, maxY = 0.54, maxZ = -0.7,
        walkable = true,
      )
    )
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "SpiralTopLanding",
        minX = 1.4, minY = 0.0, minZ = -4.5,
        maxX = 5.0, maxY = 0.54, maxZ = -0.5,
        walkable = true,
      )
    )

    // Walk diagonally (+X, -Z) through the winder corner onto the top landing.
    wt.teleportTo(0.0, 0.0, 0.3, yawDeg = -45.0)
    wt.setKeyDown("w", true)
    repeat(45) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should climb winder treads onto top landing (y=${wt.pose.y})", wt.pose.y >= 0.50)
  }
}
