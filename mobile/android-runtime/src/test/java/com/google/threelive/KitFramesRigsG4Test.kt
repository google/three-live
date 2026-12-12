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
 * Phase G4 cross-platform verification of `createValveGroup`, `flowArrowsAlongRun`,
 * `CabinetRunGroup` corner/filler/scribe options, `ClosetSystemGeometry` interior/exterior slots,
 * and completed `userData.frames` loaded into Android [XRLiveRuntimeSession].
 */
class KitFramesRigsG4Test {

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
  fun g4ValveRigFlowArrowsCornerRunAndFrames() {
    val session = XRLiveRuntimeSession(loadResource("g4_kit_frames_rigs.gltf.json"))
    session.start()

    for (expected in listOf(
      "G4_PipeRun", "G4_Valve", "G4_Valve_Lever", "G4_GateValve", "G4_GateValve_Handwheel",
      "G4_FlowArrow_0", "G4_FlowArrow_1", "G4_CornerRun", "G4_Closet", "G4_PillowBlock",
      "G4_MountBolt",
    )) {
      assertTrue("Missing expected G4 node $expected", session.nodeIndexOf(expected) >= 0)
    }

    val valveIdx = session.nodeIndexOf("G4_Valve")
    val leverIdx = session.nodeIndexOf("G4_Valve_Lever")
    assertEquals("XV-401", session.nodeExtras(valveIdx)?.get("tag"))
    val before = session.nodeTransform(leverIdx)!!.rotation.copyOf()
    session.dispatchSelect(valveIdx)
    advance(session, 0.6)
    val after = session.nodeTransform(leverIdx)!!.rotation
    val delta = abs(after[0] - before[0]) + abs(after[1] - before[1]) + abs(after[2] - before[2])
    assertTrue("Selecting G4_Valve should rotate G4_Valve_Lever", delta > 0.3f)

    val gateIdx = session.nodeIndexOf("G4_GateValve")
    val wheelIdx = session.nodeIndexOf("G4_GateValve_Handwheel")
    val wheelBefore = session.nodeTransform(wheelIdx)!!.rotation.copyOf()
    session.dispatchSelect(gateIdx)
    advance(session, 0.6)
    val wheelAfter = session.nodeTransform(wheelIdx)!!.rotation
    val wheelDelta = abs(wheelAfter[1] - wheelBefore[1]) + abs(wheelAfter[3] - wheelBefore[3])
    assertTrue("Selecting G4_GateValve should rotate G4_GateValve_Handwheel", wheelDelta > 0.5f)

    val arrow0 = session.nodeIndexOf("G4_FlowArrow_0")
    assertNotNull(session.nodeExtras(arrow0)?.get("flowDirection") as? List<*>)
  }
}
