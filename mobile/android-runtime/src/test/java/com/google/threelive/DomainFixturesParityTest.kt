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

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N2 cross-platform domain fixture tests (M1 gearbox, N1 kitchen, A1 house)
 * loaded from real compiled glTF JSON outputs into Android [XRLiveRuntimeSession].
 */
class DomainFixturesParityTest {

  private fun loadResource(name: String): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream(name)) {
        "Missing test resource $name"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  private fun advance(session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while (remaining > 1e-6) {
      val dt = minOf(0.1, remaining)
      session.step(dt, XRPose())
      remaining -= dt
    }
  }

  @Test
  fun m1GearboxFixtureLoadsAllNodes() {
    val session = XRLiveRuntimeSession(loadResource("n2_m1_gearbox.gltf.json"))
    session.start()
    assertTrue(session.nodeIndexOf("M1_Gear_Input_16T") >= 0)
    assertTrue(session.nodeIndexOf("M1_Gear_Idler_24T") >= 0)
    assertTrue(session.nodeIndexOf("M1_Gear_Output_32T") >= 0)
    assertTrue(session.nodeIndexOf("M1_HousingPlate") >= 0)
    assertTrue(session.nodeIndexOf("M1_Bolt_0") >= 0)
  }

  @Test
  fun n1KitchenFixtureLoadsBookmarksAndInteractiveIsland() {
    val session = XRLiveRuntimeSession(loadResource("n2_n1_kitchen.gltf.json"))
    session.start()
    assertTrue(session.nodeIndexOf("N1_WallCabinetRun") >= 0)
    assertTrue(session.nodeIndexOf("N1_TallPantry") >= 0)
    assertTrue(session.nodeIndexOf("N1_KitchenSink") >= 0)
    assertEquals(3, session.cameraBookmarks.size)

    val drawer = session.nodeIndexOf("N1_IslandCab_drawer0")
    assertTrue(drawer >= 0)
    val beforeZ = session.nodeTransform(drawer)!!.translation[2]
    session.dispatchSelect(drawer)
    advance(session, 0.6)
    val afterZ = session.nodeTransform(drawer)!!.translation[2]
    assertTrue(
      "Selecting N1_IslandCab_drawer0 should slide drawer open",
      abs(afterZ - beforeZ) > 0.15f,
    )
  }

  @Test
  fun a1HouseFixtureLoadsAllStairsBookmarksAndRigs() {
    val session = XRLiveRuntimeSession(loadResource("n2_a1_house.gltf.json"))
    session.start()
    assertTrue(session.nodeIndexOf("A1_GroundWalls") >= 0)
    assertTrue(session.nodeIndexOf("A1_UpperSlab") >= 0)
    assertTrue(session.nodeIndexOf("A1_Roof") >= 0)
    assertTrue(session.nodeIndexOf("A1_Stair_U") >= 0)
    assertTrue(session.nodeIndexOf("A1_Stair_L") >= 0)
    assertTrue(session.nodeIndexOf("A1_Stair_Winder") >= 0)
    assertTrue(session.nodeIndexOf("A1_Stair_Spiral") >= 0)
    assertTrue(session.nodeIndexOf("A1_StairwellCableRail") >= 0)
    assertEquals(4, session.cameraBookmarks.size)

    val closetPanel = session.nodeIndexOf("A1_UpperCloset_leaf1")
    assertTrue(closetPanel >= 0)
    val closetBeforeX = session.nodeTransform(closetPanel)!!.translation[0]
    session.dispatchSelect(closetPanel)
    advance(session, 0.8)
    val closetAfterX = session.nodeTransform(closetPanel)!!.translation[0]
    assertTrue(
      "Selecting A1_UpperCloset_leaf1 should slide the bypass panel",
      abs(closetAfterX - closetBeforeX) > 0.5f,
    )

    val doorLeaf = session.nodeIndexOf("A1_EntryDoor_leaf0")
    assertTrue(doorLeaf >= 0)
    val doorBeforeY = session.nodeTransform(doorLeaf)!!.rotation[1]
    session.dispatchSelect(doorLeaf)
    advance(session, 0.7)
    val doorAfterY = session.nodeTransform(doorLeaf)!!.rotation[1]
    assertTrue(
      "Selecting A1_EntryDoor_leaf0 should swing door open",
      abs(doorAfterY - doorBeforeY) > 0.3f,
    )
  }
}
