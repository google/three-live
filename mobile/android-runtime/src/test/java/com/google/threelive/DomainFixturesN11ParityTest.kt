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

  @Test
  fun m2CrankSliderFixtureLoadsAllNodes() {
    verifyFixture(
      "n11_m2_crank_slider.gltf.json",
      listOf(
        "M2_BasePlate",
        "M2_MainBearing",
        "M2_CrankShaft",
        "M2_CrankArm",
        "M2_ConnectingRod",
        "M2_PistonSlider",
        "M2_GuideRail",
      ),
    )
  }

  @Test
  fun i1PumpSkidFixtureLoadsNodesAndValveTag() {
    val session =
      verifyFixture(
        "n11_i1_pump_skid.gltf.json",
        listOf(
          "I1_SkidBase",
          "I1_ProcessTank",
          "I1_CentrifugalPump",
          "I1_SuctionLine",
          "I1_DischargeLoop",
          "I1_IsolationValve",
          "I1_FlowDirectionArrow",
        ),
      )
    val valveIdx = session.nodeIndexOf("I1_IsolationValve")
    assertEquals("XV-101", session.nodeExtras(valveIdx)?.get("tag"))
  }

  @Test
  fun i2ConveyorCellFixtureLoadsUrdfPlaceholder() {
    val session =
      verifyFixture(
        "n11_i2_conveyor_cell.gltf.json",
        listOf(
          "I2_MainConveyor",
          "I2_SafetyGuard",
          "I2_BufferRack",
          "I2_RobotArm_URDF",
          "I2_MovingTote",
        ),
      )
    val robotIdx = session.nodeIndexOf("I2_RobotArm_URDF")
    @Suppress("UNCHECKED_CAST")
    val asset = session.nodeExtras(robotIdx)?.get("asset") as? Map<String, Any?>
    assertNotNull(asset)
    assertEquals("urdf-6dof-arm", asset?.get("id"))
  }

  @Test
  fun s1ProteinLigandFixtureLoadsHetatmMetadata() {
    val session =
      verifyFixture(
        "n11_s1_protein_ligand.gltf.json",
        listOf("S1_ProteinRibbon", "S1_HetatmLigand"),
      )
    val ligIdx = session.nodeIndexOf("S1_HetatmLigand")
    val extras = session.nodeExtras(ligIdx)
    assertEquals("HETATM", extras?.get("recordType"))
    assertEquals("LIG", extras?.get("resName"))
  }

  @Test
  fun s2ScalarVectorFieldFixtureLoadsColormapMetadata() {
    val session =
      verifyFixture(
        "n11_s2_scalar_vector_field.gltf.json",
        listOf("S2_ScalarIsosurface", "S2_VectorField", "S2_Streamlines", "S2_Axes3D"),
      )
    val isoIdx = session.nodeIndexOf("S2_ScalarIsosurface")
    assertEquals("viridis", session.nodeExtras(isoIdx)?.get("colormap"))
  }

  @Test
  fun e1PcbEnclosureFixtureLoadsTscircuitPlaceholder() {
    val session =
      verifyFixture(
        "n11_e1_pcb_enclosure.gltf.json",
        listOf(
          "E1_EnclosureBase",
          "E1_Standoff_0",
          "E1_TscircuitBoard",
          "E1_GpioHeader_J1",
          "E1_McuHeatsink",
        ),
      )
    val boardIdx = session.nodeIndexOf("E1_TscircuitBoard")
    @Suppress("UNCHECKED_CAST")
    val asset = session.nodeExtras(boardIdx)?.get("asset") as? Map<String, Any?>
    assertEquals("tscircuit-mcu-board", asset?.get("id"))
  }

  @Test
  fun e2BreadboardCircuitFixtureLoadsIcMetadata() {
    val session =
      verifyFixture(
        "n11_e2_breadboard_circuit.gltf.json",
        listOf(
          "E2_Breadboard",
          "E2_TimerIC_U1",
          "E2_Resistor_R1",
          "E2_Jumper_VCC",
          "E2_Jumper_GND",
        ),
      )
    val icIdx = session.nodeIndexOf("E2_TimerIC_U1")
    assertEquals("NE555", session.nodeExtras(icIdx)?.get("part"))
  }

  @Test
  fun n2BathroomDressingFixtureLoadsBookmarks() {
    val session =
      verifyFixture(
        "n11_n2_bathroom_dressing.gltf.json",
        listOf(
          "N2_SoakingTub",
          "N2_WalkInShower",
          "N2_Toilet",
          "N2_DressingWardrobe",
          "N2_CoveLightStrip",
        ),
      )
    assertEquals(3, session.cameraBookmarks.size)
  }
}
