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
 * Android parity for the `kit-architecture` additions: 3-panel `bypass` closet rig (per-panel
 * `KHR_interactivity` slides), trimless pocket door with return grille, clad two-finish casement
 * rig, `round` / `corner-90` windows, polyline `cable` railing, and recessed cove / linear channel
 * housings with their ceiling `cutout` rect, loaded into [XRLiveRuntimeSession].
 */
class ArchitectureDoorsWindowsRailingsTest {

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
  fun bypassClosetTrimlessCladWindowsCableRailAndCoves() {
    val gltfJson = loadResource("pr2_architecture_doors_windows_railings.gltf.json")
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    for (expected in listOf(
      "PR2_Closet", "PR2_Closet_frame", "PR2_Closet_leaf0", "PR2_Closet_leaf1", "PR2_Closet_leaf2",
      "PR2_TrimlessPocket", "PR2_CladCasement_frame", "PR2_CladCasement_sash0", "PR2_Oculus",
      "PR2_CornerWindow", "PR2_CableRail", "PR2_Cove", "PR2_LinearChannel",
      "PR2_FlushPocket", "PR2_FlushPocket_frame", "PR2_FlushPocket_leaf0", "PR2_GolaCab",
    )) {
      assertTrue("Missing expected node $expected", session.nodeIndexOf(expected) >= 0)
    }

    // Flush pocket door slides the full leaf width (~0.9104m) rather than 88% proud (~0.801m).
    val fpLeaf = session.nodeIndexOf("PR2_FlushPocket_leaf0")
    val fpBefore = session.nodeTransform(fpLeaf)!!.translation.copyOf()
    session.dispatchSelect(fpLeaf)
    advance(session, 0.8)
    val fpAfter = session.nodeTransform(fpLeaf)!!.translation
    assertTrue(
      "Flush pocket leaf should retract full width (>0.89m), got ${abs(fpAfter[0] - fpBefore[0])}",
      abs(fpAfter[0] - fpBefore[0]) > 0.89f,
    )

    // Verify PR2_Closet_frame emits 2 primitives (frame + satin clear-aluminum track), PR2_FlushPocket_frame emits 2 (frame + reveal), and PR2_GolaCab has no matte-black bleed
    val gltf = requireNotNull(MiniJson.parseObjectOrNull(gltfJson))
    val nodes = MiniJson.asList(gltf["nodes"]) ?: emptyList()
    val meshes = MiniJson.asList(gltf["meshes"]) ?: emptyList()
    val mats = MiniJson.asList(gltf["materials"]) ?: emptyList()
    fun primsOf(nodeName: String): List<Map<String, Any?>> {
      val n = nodes.mapNotNull { MiniJson.asMap(it) }.firstOrNull { it["name"] == nodeName }
      val mIdx = (n?.get("mesh") as? Number)?.toInt() ?: -1
      val m = if (mIdx in meshes.indices) MiniJson.asMap(meshes[mIdx]) else null
      return (MiniJson.asList(m?.get("primitives")) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    }
    val cfPrims = primsOf("PR2_Closet_frame")
    val fpPrims = primsOf("PR2_FlushPocket_frame")
    val golaPrims = primsOf("PR2_GolaCab")
    assertEquals("PR2_Closet_frame should emit 2 primitives (frame + satin track)", 2, cfPrims.size)
    assertEquals("PR2_FlushPocket_frame should emit 2 primitives (frame + trimless reveal)", 2, fpPrims.size)
    val trackMatIdx = (cfPrims[1]["material"] as? Number)?.toInt() ?: -1
    val trackPbr = MiniJson.asMap(MiniJson.asMap(mats[trackMatIdx])?.get("pbrMetallicRoughness"))
    val trackMet = (trackPbr?.get("metallicFactor") as? Number)?.toDouble() ?: 1.0
    val trackR = ((MiniJson.asList(trackPbr?.get("baseColorFactor"))?.firstOrNull()) as? Number)?.toDouble() ?: 0.0
    assertTrue("Bypass track must default to bright low-metalness satin aluminum (met=$trackMet, r=$trackR)", trackMet <= 0.35 && trackR > 0.45)
    for (prim in golaPrims) {
      val mi = (prim["material"] as? Number)?.toInt() ?: continue
      val pbr = MiniJson.asMap(MiniJson.asMap(mats[mi])?.get("pbrMetallicRoughness"))
      val r = ((MiniJson.asList(pbr?.get("baseColorFactor"))?.firstOrNull()) as? Number)?.toDouble() ?: 1.0
      assertTrue("PR2_GolaCab reveal channel must not inherit matte-black hardware (r=$r)", r > 0.12)
    }

    // Every bypass panel slides on its own track when selected.
    for (i in 0..2) {
      val panel = session.nodeIndexOf("PR2_Closet_leaf$i")
      val before = session.nodeTransform(panel)!!.translation.copyOf()
      session.dispatchSelect(panel)
      advance(session, 0.8)
      val after = session.nodeTransform(panel)!!.translation
      assertTrue(
        "Selecting PR2_Closet_leaf$i should slide the bypass panel",
        abs(after[0] - before[0]) > 0.5f && abs(after[2] - before[2]) < 1e-4f,
      )
    }

    // Recessed housings carry their ceiling cutout rect.
    val cutout = session.nodeExtras(session.nodeIndexOf("PR2_Cove"))?.get("cutout") as? Map<*, *>
    assertEquals("rect", cutout?.get("shape"))
    assertEquals(2.0, (cutout?.get("width") as Number).toDouble(), 1e-6)
  }
}
