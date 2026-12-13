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

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cross-platform `AssetResolver` multi-node splicing tests using the vendored glTF fixtures in
 * `evals/assets/` (articulated robot arm, multi-layer PCB), plus Science ribbon / instanced
 * HETATM picking, on Android (`XRLiveRuntimeSession` + `LayersController`).
 */
class AssetSplicingFixturesTest {

  private fun loadResource(name: String): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream(name)) {
        "Missing test resource $name"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  @Test
  fun robotArmGlbSplicedIntoFixtureI2() {
    val session = XRLiveRuntimeSession(loadResource("g7_urdf_resolved_i2.gltf.json"))
    session.start()

    val j1Idx = session.nodeIndexOf("j1_base_yaw")
    val j8Idx = session.nodeIndexOf("j8_gripper_right")
    assertTrue("Missing spliced j1_base_yaw joint", j1Idx >= 0)
    assertTrue("Missing spliced j8_gripper_right joint", j8Idx >= 0)
    assertTrue("Missing existing I2_GuardGate", session.nodeIndexOf("I2_GuardGate") >= 0)
    assertEquals("robotics", session.nodeExplicitLayer(j1Idx))

    val j1Hit = session.selectionDetail(j1Idx)
    assertNotNull(j1Hit)
    assertTrue(
      "Expected urdfJoint metadata on j1_base_yaw, got ${j1Hit!!.extrasJson}",
      j1Hit.extrasJson?.contains("urdfJoint") == true,
    )
  }

  @Test
  fun pcbGlbSplicedWithLayerIsolation() {
    val session = XRLiveRuntimeSession(loadResource("g7_tscircuit_resolved_e1.gltf.json"))
    session.start()

    val compU1 = session.nodeIndexOf("Comp_U1")
    val compJ1 = session.nodeIndexOf("Comp_J1")
    val traceSck = session.nodeIndexOf("Trace_SPI_SCK_0")
    val pourGnd = session.nodeIndexOf("Pour_B.Cu_GND")
    val silkJ1 = session.nodeIndexOf("Silk_J1_SPI")
    assertTrue("Missing Comp_U1", compU1 >= 0)
    assertTrue("Missing Comp_J1", compJ1 >= 0)
    assertTrue("Missing Trace_SPI_SCK_0", traceSck >= 0)
    assertTrue("Missing Pour_B.Cu_GND", pourGnd >= 0)
    assertTrue("Missing Silk_J1_SPI", silkJ1 >= 0)
    assertEquals("F.Cu", session.nodeExplicitLayer(traceSck))
    assertEquals("B.Cu", session.nodeExplicitLayer(pourGnd))
    assertEquals("F.SilkS", session.nodeExplicitLayer(silkJ1))

    val traceHit = session.selectionDetail(traceSck)
    assertNotNull(traceHit)
    assertTrue(traceHit!!.extrasJson?.contains("SPI_SCK") == true)

    val layers = LayersController(session)
    layers.soloLayer("F.Cu")
    assertTrue(session.isNodeVisible(traceSck))
    assertFalse(session.isNodeVisible(pourGnd))
    layers.soloLayer("B.Cu")
    assertTrue(session.isNodeVisible(pourGnd))
    assertFalse(session.isNodeVisible(traceSck))
    layers.soloLayer(null)
  }

  @Test
  fun scienceRibbonAndHetatmInstancedPicking() {
    val session = XRLiveRuntimeSession(loadResource("g7_pdb_scene.gltf.json"))
    session.start()

    assertTrue("Missing PDB_Ribbon_A", session.nodeIndexOf("PDB_Ribbon_A") >= 0)
    val atomsIdx = session.nodeIndexOf("PDB_Ligand_LIG_201_ball-and-stick_Atoms")
    assertTrue("Missing instanced PDB HETATM atoms node", atomsIdx >= 0)

    val hit0 = session.selectionDetail(atomsIdx, 0)
    assertNotNull(hit0)
    assertEquals(0, hit0!!.instanceId)
    assertEquals("A:LIG201:P1", hit0.instanceTag)

    val hit7 = session.selectionDetail(atomsIdx, 7)
    assertNotNull(hit7)
    assertEquals(7, hit7!!.instanceId)
    assertEquals("A:LIG201:N1", hit7.instanceTag)
  }

  private fun findAssetsDir(): File {
    val envDir = System.getenv("THREE_LIVE_ASSETS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    return listOfNotNull(envDir, File("evals/assets"), File("../../evals/assets"), File("../evals/assets"))
      .firstOrNull { File(it, "urdf-6dof-arm.glb").isFile }
      ?: error("evals/assets not found from ${File(".").absolutePath}")
  }

  private fun makePlaceholderBaseGlb(): ByteArray {
    val binBuf = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    for (f in floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f)) binBuf.putFloat(f)
    for (s in shortArrayOf(0, 1, 2)) binBuf.putShort(s)
    val bin = binBuf.array()
    val jsonObj =
      mapOf(
        "asset" to mapOf("version" to "2.0"),
        "scene" to 0,
        "scenes" to listOf(mapOf("nodes" to listOf(0, 1))),
        "nodes" to
          listOf(
            mapOf(
              "name" to "I2_RobotArm_URDF",
              "mesh" to 0,
              "extras" to mapOf("layer" to "robotics", "asset" to mapOf("id" to "urdf-6dof-arm")),
            ),
            mapOf(
              "name" to "E1_TscircuitBoard",
              "children" to listOf(2),
              "extras" to mapOf("layer" to "pcb", "asset" to mapOf("id" to "tscircuit-mcu-board")),
            ),
            mapOf("name" to "StaleStandin", "mesh" to 0, "extras" to mapOf("layer" to "pcb")),
          ),
        "meshes" to
          listOf(
            mapOf(
              "name" to "Mesh0",
              "primitives" to listOf(mapOf("attributes" to mapOf("POSITION" to 0), "indices" to 1)),
            )
          ),
        "buffers" to listOf(mapOf("byteLength" to bin.size)),
        "bufferViews" to
          listOf(
            mapOf("buffer" to 0, "byteOffset" to 0, "byteLength" to 36),
            mapOf("buffer" to 0, "byteOffset" to 36, "byteLength" to 6),
          ),
        "accessors" to
          listOf(
            mapOf(
              "bufferView" to 0,
              "componentType" to 5126,
              "count" to 3,
              "type" to "VEC3",
              "min" to listOf(0, 0, 0),
              "max" to listOf(1, 1, 0),
            ),
            mapOf("bufferView" to 1, "componentType" to 5123, "count" to 3, "type" to "SCALAR"),
          ),
      )
    var jsonBytes = MiniJson.stringify(jsonObj).toByteArray(Charsets.UTF_8)
    val pad = (4 - (jsonBytes.size % 4)) % 4
    if (pad > 0) jsonBytes += ByteArray(pad) { 0x20 }
    val total = 12 + 8 + jsonBytes.size + 8 + bin.size
    val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(0x46546C67)
    out.putInt(2)
    out.putInt(total)
    out.putInt(jsonBytes.size)
    out.putInt(0x4E4F534A)
    out.put(jsonBytes)
    out.putInt(bin.size)
    out.putInt(0x004E4942)
    out.put(bin)
    return out.array()
  }

  private fun extractGlbJson(glb: ByteArray): String {
    val bb = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN)
    val jsonLen = bb.getInt(12)
    return String(glb, 20, jsonLen, Charsets.UTF_8).trimEnd('\u0000', ' ')
  }

  @Test
  fun liveAssetResolverMultiNodeSplicing() {
    val assetsDir = findAssetsDir()
    val urdfBytes = File(assetsDir, "urdf-6dof-arm.glb").readBytes()
    val pcbBytes = File(assetsDir, "tscircuit-mcu-board.glb").readBytes()

    val res =
      AssetResolver.resolve(makePlaceholderBaseGlb()) { id, _ ->
        when (id) {
          "urdf-6dof-arm" -> urdfBytes
          "tscircuit-mcu-board" -> pcbBytes
          else -> null
        }
      }
    assertEquals(2, res.resolved.size)
    assertTrue("Unexpected diagnostics: ${res.diagnostics}", res.diagnostics.isEmpty())

    val session = XRLiveRuntimeSession(extractGlbJson(res.glb))
    session.start()

    val j1Idx = session.nodeIndexOf("j1_base_yaw")
    val compJ1 = session.nodeIndexOf("Comp_J1")
    val traceSck = session.nodeIndexOf("Trace_SPI_SCK_0")
    val pourGnd = session.nodeIndexOf("Pour_B.Cu_GND")
    assertTrue("Live spliced GLB missing j1_base_yaw", j1Idx >= 0)
    assertTrue("Live spliced GLB missing Comp_J1", compJ1 >= 0)
    assertTrue("Live spliced GLB missing Trace_SPI_SCK_0", traceSck >= 0)
    assertTrue("Live spliced GLB missing Pour_B.Cu_GND", pourGnd >= 0)
    assertEquals("robotics", session.nodeExplicitLayer(j1Idx))
    assertEquals("F.Cu", session.nodeExplicitLayer(traceSck))
    assertEquals("B.Cu", session.nodeExplicitLayer(pourGnd))

    // Verify Comp_J1 compact extras stays below Android's 64-value sanitization cap (pin 8 survives!)
    val j1CompHit = session.selectionDetail(compJ1)
    assertNotNull(j1CompHit)
    assertTrue(
      "Expected J1.8:VCC_3V3 to survive 64-value sanitization cap, got ${j1CompHit!!.extrasJson}",
      j1CompHit.extrasJson?.contains("J1.8:VCC_3V3") == true,
    )

    val layers = LayersController(session)
    layers.soloLayer("F.Cu")
    assertTrue(session.isNodeVisible(traceSck))
    assertFalse(session.isNodeVisible(pourGnd))
    layers.soloLayer(null)
  }
}
