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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N11 cross-platform domain fixture tests (M2, I1, I2, S1, S2, E1, E2, N2)
 * loaded from real compiled glTF JSON outputs into Android [XRLiveRuntimeSession].
 */
class DomainFixturesN11ParityTest {

  private fun loadResource(name: String): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream(name)) {
        "Missing test resource $name"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  private fun verifyFixture(resourceName: String, expectedNodes: List<String>): XRLiveRuntimeSession {
    val session = XRLiveRuntimeSession(loadResource(resourceName))
    session.start()
    for (name in expectedNodes) {
      assertTrue("$resourceName missing expected node $name", session.nodeIndexOf(name) >= 0)
    }
    return session
  }

  private fun advance(session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while (remaining > 1e-6) {
      val dt = minOf(0.1, remaining)
      session.step(dt, XRPose())
      remaining -= dt
    }
  }

  /** Selects [owner] and asserts that [moving] rotates (quaternion x/y/z delta > 0.3). */
  private fun assertSelectRotates(session: XRLiveRuntimeSession, owner: String, moving: String) {
    val ownerIdx = session.nodeIndexOf(owner)
    val movingIdx = session.nodeIndexOf(moving)
    assertTrue(ownerIdx >= 0 && movingIdx >= 0)
    val before = session.nodeTransform(movingIdx)!!.rotation.copyOf()
    session.dispatchSelect(ownerIdx)
    advance(session, 0.6)
    val after = session.nodeTransform(movingIdx)!!.rotation
    val delta = abs(after[0] - before[0]) + abs(after[1] - before[1]) + abs(after[2] - before[2])
    assertTrue("Selecting $owner should rotate $moving", delta > 0.3f)
  }

  @Test
  fun m2CrankSliderFixtureLoadsAllNodes() {
    val session =
      verifyFixture(
        "n11_m2_crank_slider.gltf.json",
        listOf(
          "M2_BasePlate", "M2_BearingPedestal", "M2_MainBearing", "M2_CrankShaft", "M2_CrankArm",
          "M2_CrankPin", "M2_ConnectingRod", "M2_GuideRail", "M2_RailPost_0", "M2_PistonSlider",
        ),
      )
    assertTrue("M2 should parse baked crank-slider duration", session.animationDuration > 0.0)
  }

  @Test
  fun i1PumpSkidFixtureValveLeverToggles() {
    val session =
      verifyFixture(
        "n11_i1_pump_skid.gltf.json",
        listOf(
          "I1_SkidBase", "I1_ProcessTank", "I1_CentrifugalPump", "I1_SuctionLine",
          "I1_DischargeLine", "I1_IsolationValve", "I1_IsolationValve_Lever", "I1_ReturnLine",
          "I1_FlowArrow_Suction",
        ),
      )
    assertEquals("XV-101", session.nodeExtras(session.nodeIndexOf("I1_IsolationValve"))?.get("tag"))
    assertSelectRotates(session, "I1_IsolationValve", "I1_IsolationValve_Lever")
  }

  @Test
  fun i2ConveyorCellFixtureGuardGateSwings() {
    val session =
      verifyFixture(
        "n11_i2_conveyor_cell.gltf.json",
        listOf(
          "I2_MainConveyor", "I2_SafetyFence", "I2_GuardGate", "I2_BufferRack", "I2_RobotArm_URDF",
          "I2_MovingTote",
        ),
      )
    @Suppress("UNCHECKED_CAST")
    val asset = session.nodeExtras(session.nodeIndexOf("I2_RobotArm_URDF"))?.get("asset") as? Map<String, Any?>
    assertNotNull(asset)
    assertEquals("urdf-6dof-arm", asset?.get("id"))
    assertTrue("I2 should parse baked conveyor duration", session.animationDuration > 0.0)
    assertSelectRotates(session, "I2_GuardGate", "I2_GuardGate")
  }

  @Test
  fun s1ProteinLigandFixtureLoadsHetatmMetadata() {
    val session =
      verifyFixture(
        "n11_s1_protein_ligand.gltf.json",
        listOf("S1_ProteinRibbon", "S1_CalphaTrace", "S1_HetatmLigand"),
      )
    val ligIdx = session.nodeIndexOf("S1_HetatmLigand")
    val extras = session.nodeExtras(ligIdx)
    assertEquals("HETATM", extras?.get("recordType"))
    assertEquals(7, (extras?.get("atoms") as? List<*>)?.size)
    assertEquals("ligand", session.nodeExplicitLayer(ligIdx))
    assertTrue("S1 should parse baked thermal trajectory duration", session.animationDuration > 0.0)
  }

  @Test
  fun s2ScalarVectorFieldFixtureLoadsColormapMetadata() {
    val session =
      verifyFixture(
        "n11_s2_scalar_vector_field.gltf.json",
        listOf("S2_ScalarIsosurface", "S2_ColormapLegend", "S2_VectorField", "S2_Streamlines", "S2_Axes3D"),
      )
    assertEquals("viridis", session.nodeExtras(session.nodeIndexOf("S2_ScalarIsosurface"))?.get("colormap"))
  }

  @Test
  fun e1PcbEnclosureFixtureLoadsTscircuitPlaceholderAndPins() {
    val session =
      verifyFixture(
        "n11_e1_pcb_enclosure.gltf.json",
        listOf(
          "E1_EnclosureBase", "E1_EnclosureLid", "E1_Standoff_0", "E1_TscircuitBoard",
          "E1_Board_Substrate", "E1_Header_J1", "E1_Layer_B.Cu_GND",
        ),
      )
    @Suppress("UNCHECKED_CAST")
    val asset = session.nodeExtras(session.nodeIndexOf("E1_TscircuitBoard"))?.get("asset") as? Map<String, Any?>
    assertEquals("tscircuit-mcu-board", asset?.get("id"))
    assertEquals(8, (session.nodeExtras(session.nodeIndexOf("E1_Header_J1"))?.get("pins") as? List<*>)?.size)
  }

  @Test
  fun e2BreadboardCircuitFixtureLoadsIcMetadata() {
    val session =
      verifyFixture(
        "n11_e2_breadboard_circuit.gltf.json",
        listOf(
          "E2_Breadboard", "E2_TimerIC_U1", "E2_Resistor_R1", "E2_LED_D1", "E2_Jumper_VCC",
          "E2_Jumper_GND", "E2_Jumper_RESET",
        ),
      )
    assertEquals("NE555", session.nodeExtras(session.nodeIndexOf("E2_TimerIC_U1"))?.get("part"))
    assertTrue("E2 should parse baked assembly drop-in duration", session.animationDuration > 0.0)
  }

  @Test
  fun n2BathroomDressingFixtureBookmarksAndToiletLid() {
    val session =
      verifyFixture(
        "n11_n2_bathroom_dressing.gltf.json",
        listOf(
          "N2_Floor", "N2_BackWall", "N2_SoakingTub", "N2_WalkInShower", "N2_Toilet",
          "N2_DoubleVanity", "N2_DressingWardrobe", "N2_Washer", "N2_Dryer", "N2_CoveLightStrip",
          "N2_CoveLight",
        ),
      )
    assertEquals(3, session.cameraBookmarks.size)
    assertSelectRotates(session, "N2_Toilet_lid", "N2_Toilet_lid")
  }
}
