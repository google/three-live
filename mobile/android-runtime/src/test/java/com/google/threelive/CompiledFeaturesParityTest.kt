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
 * Phase P1 cross-platform parity tests for compiled geometry and interactive rigs on Android:
 * - `THREE.Architecture.WallNetworkGeometry` & mitered `THREE.SweepGeometry`
 * - `THREE.Interior` kit (`TubGeometry`, `SinkGeometry`, `createCabinetGroup`)
 * - Interactive `KHR_interactivity` door, window, cabinet, and elevator rigs
 *
 * Loads the real compiler output fixture (`compiled_features_parity.gltf.json`) into
 * [XRLiveRuntimeSession] and verifies every node and interactive rig transform.
 */
class CompiledFeaturesParityTest {

  private fun loadCompiledParityGltf(): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("compiled_features_parity.gltf.json")) {
        "Missing compiled_features_parity.gltf.json test resource"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  private fun advance(session: XRLiveRuntimeSession, seconds: Double) {
    // XRLiveRuntimeSession clamps each VM tick to 0.25 s, so step in 0.1 s frames.
    var remaining = seconds
    while (remaining > 1e-6) {
      val dt = minOf(0.1, remaining)
      session.step(dt, XRPose())
      remaining -= dt
    }
  }

  @Test
  fun wallNetworkMiterSweepInteriorAndInteractiveRigs() {
    val session = XRLiveRuntimeSession(loadCompiledParityGltf())
    session.start()

    // 1. Verify WallNetworkGeometry, mitered SweepGeometry, and Interior kit nodes exist.
    assertTrue("WallNetworkGeometry node missing", session.nodeIndexOf("WallNet") >= 0)
    assertTrue("Mitered SweepGeometry node missing", session.nodeIndexOf("MiterSweep") >= 0)
    assertTrue("THREE.Interior.TubGeometry node missing", session.nodeIndexOf("Tub") >= 0)
    assertTrue("THREE.Interior.SinkGeometry node missing", session.nodeIndexOf("Sink") >= 0)

    // 2. Interactive door leaf rotates open when selected.
    val doorLeaf = session.nodeIndexOf("TestDoor_leaf0")
    assertTrue(doorLeaf >= 0)
    val doorBeforeY = session.nodeTransform(doorLeaf)!!.rotation[1]
    session.dispatchSelect(doorLeaf)
    advance(session, 0.7)
    val doorAfterY = session.nodeTransform(doorLeaf)!!.rotation[1]
    assertTrue(
      "Selecting TestDoor_leaf0 should rotate door leaf open",
      abs(doorAfterY - doorBeforeY) > 0.3f,
    )

    // 3. Interactive double-hung window sash slides open when selected.
    val winSash = session.nodeIndexOf("TestWindow_sash0")
    assertTrue(winSash >= 0)
    val winBeforeY = session.nodeTransform(winSash)!!.translation[1]
    session.dispatchSelect(winSash)
    advance(session, 0.6)
    val winAfterY = session.nodeTransform(winSash)!!.translation[1]
    assertTrue(
      "Selecting TestWindow_sash0 should slide window sash vertically",
      abs(winAfterY - winBeforeY) > 0.3f,
    )

    // 4. Interactive cabinet drawer slides out and door swings open when selected.
    val drawer = session.nodeIndexOf("TestCabinet_drawer0")
    assertTrue(drawer >= 0)
    val drawerBeforeZ = session.nodeTransform(drawer)!!.translation[2]
    session.dispatchSelect(drawer)
    advance(session, 0.5)
    val drawerAfterZ = session.nodeTransform(drawer)!!.translation[2]
    assertTrue(
      "Selecting TestCabinet_drawer0 should slide drawer outward",
      drawerAfterZ - drawerBeforeZ > 0.2f,
    )

    val cabDoor = session.nodeIndexOf("TestCabinet_door0")
    assertTrue(cabDoor >= 0)
    val cabDoorBeforeY = session.nodeTransform(cabDoor)!!.rotation[1]
    session.dispatchSelect(cabDoor)
    advance(session, 0.5)
    val cabDoorAfterY = session.nodeTransform(cabDoor)!!.rotation[1]
    assertTrue(
      "Selecting TestCabinet_door0 should swing cabinet door open",
      abs(cabDoorAfterY - cabDoorBeforeY) > 0.3f,
    )

    // 5. Interactive elevator button moves cab to floor 1 (y = 3.0).
    val elevBtn = session.nodeIndexOf("TestElevator_btn_1")
    val elevCab = session.nodeIndexOf("TestElevator_cab")
    assertTrue(elevBtn >= 0 && elevCab >= 0)
    val cabBefore = session.nodeTransform(elevCab)
    assertNotNull(cabBefore)
    val cabBeforeY = cabBefore!!.translation[1]
    session.dispatchSelect(elevBtn)
    advance(session, 2.2)
    val cabAfterY = session.nodeTransform(elevCab)!!.translation[1]
    assertEquals(
      "Selecting TestElevator_btn_1 should move elevator cab to floor 1",
      cabBeforeY + 3.0f,
      cabAfterY,
      0.05f,
    )
  }

  @Test
  fun nonMeshPivotPointerOnSelectNotifiesTransformListenerOnDescendantClick() {
    val gltf = """
      {
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_interactivity"],
        "extensions": {
          "KHR_interactivity": {
            "graphs": [{
              "declarations": [
                {"op": "pointer/onSelect"},
                {"op": "pointer/set"}
              ],
              "nodes": [
                {"declaration": 0, "configuration": {"nodeIndex": {"value": [0]}}, "flows": {"out": {"node": 1}}},
                {"declaration": 1, "configuration": {"pointer": {"value": ["/nodes/0/rotation"]}}, "values": {"value": {"value": [0.0, 0.70710678, 0.0, 0.70710678]}}}
              ],
              "variables": [],
              "events": []
            }],
            "graph": 0
          }
        },
        "nodes": [
          {"name": "NonMeshPivot", "children": [1]},
          {"name": "ChildLeaf", "mesh": 0}
        ],
        "meshes": [{"primitives": [{"material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]}}]
      }
    """.trimIndent()
    val session = XRLiveRuntimeSession(gltf)
    val changedNodes = mutableListOf<Int>()
    session.listener = object : XRLiveRuntimeSession.Listener {
      override fun onNodeTransformChanged(
        nodeIndex: Int,
        translation: FloatArray,
        rotation: FloatArray,
        scale: FloatArray,
      ) {
        changedNodes.add(nodeIndex)
      }
    }
    session.start()
    val leafIdx = session.nodeIndexOf("ChildLeaf")
    val pivotIdx = session.nodeIndexOf("NonMeshPivot")
    assertTrue(leafIdx >= 0 && pivotIdx >= 0)
    session.dispatchSelect(leafIdx)
    assertTrue("Clicking descendant ChildLeaf must notify transform listener for NonMeshPivot", changedNodes.contains(pivotIdx))
    val pivotRot = session.nodeTransform(pivotIdx)!!.rotation
    assertTrue("NonMeshPivot should rotate ~90 deg around Y", abs(pivotRot[1]) > 0.65f)
  }
}
