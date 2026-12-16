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

  @Test
  fun p7aDoorAndWindowFramingOptionsParity() {
    val gltfJson = loadResource("p7a_door_window_framing.gltf.json")
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    val sashIdx = session.nodeIndexOf("P7a_FlushCasement_sash0")
    assertTrue("Missing P7a_FlushCasement_sash0", sashIdx >= 0)
    val sashZ = session.nodeTransform(sashIdx)!!.translation[2].toDouble()
    assertTrue("recess=-0.06 must shift casement sash pivot toward +Z (got $sashZ)", sashZ > 0.06)

    // Verify recessed bypass panel still slides cleanly on selection.
    val byLeaf = session.nodeIndexOf("P7a_BypassRec_leaf0")
    val byBefore = session.nodeTransform(byLeaf)!!.translation.copyOf()
    session.dispatchSelect(byLeaf)
    advance(session, 0.8)
    val byAfter = session.nodeTransform(byLeaf)!!.translation
    assertTrue("recessedTrack bypass leaf must slide on select", abs(byAfter[0] - byBefore[0]) > 0.5f)

    val gltf = requireNotNull(MiniJson.parseObjectOrNull(gltfJson))
    val nodes = (MiniJson.asList(gltf["nodes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val meshes = (MiniJson.asList(gltf["meshes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val accs = (MiniJson.asList(gltf["accessors"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    fun posAcc(name: String): Map<String, Any?> {
      val n = requireNotNull(nodes.firstOrNull { it["name"] == name }) { "Missing node $name" }
      val mi = (n["mesh"] as Number).toInt()
      val prim = MiniJson.asMap((MiniJson.asList(meshes[mi]["primitives"])!!)[0])!!
      val ai = (MiniJson.asMap(prim["attributes"])!!["POSITION"] as Number).toInt()
      return accs[ai]
    }
    val byMaxY = ((MiniJson.asList(posAcc("P7a_BypassRec_leaf0_mesh")["max"])!!)[1] as Number).toDouble()
    val pkMaxY = ((MiniJson.asList(posAcc("P7a_Pocket_leaf0_mesh")["max"])!!)[1] as Number).toDouble()
    assertEquals("recessedTrack bypass leaf maxY must match pocket leaf maxY", pkMaxY, byMaxY, 1e-4)

    val buttCnt = (posAcc("P7a_CornerButt")["count"] as Number).toInt()
    val postCnt = (posAcc("P7a_CornerPost")["count"] as Number).toInt()
    assertTrue("cornerPostWidth must add corner post vertices ($postCnt > $buttCnt)", postCnt > buttCnt)

    val flushMinZ = ((MiniJson.asList(posAcc("P7a_FlushCasement_frame")["min"])!!)[2] as Number).toDouble()
    assertTrue("flush-return must omit interior frame/casing/sill overhang (got $flushMinZ)", flushMinZ >= 0.01 - 1e-4)
  }

  @Test
  fun p8aWallNetworkCoreUsabilityParity() {
    val gltfJson = loadResource("p8a_wall_network_core.gltf.json")
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    val doorIdx = session.nodeIndexOf("P8a_EntryDoor")
    assertTrue("Missing P8a_EntryDoor", doorIdx >= 0)
    val doorPos = session.nodeTransform(doorIdx)!!.translation
    assertEquals(2.5, doorPos[0].toDouble(), 1e-4)
    assertEquals("T-junction face snap + clear-start entry frame", 1.15, doorPos[2].toDouble(), 1e-4)

    val ocIdx = session.nodeIndexOf("P8a_OculusWin")
    assertTrue("Missing P8a_OculusWin", ocIdx >= 0)
    val ocPos = session.nodeTransform(ocIdx)!!.translation
    assertEquals(1.4, ocPos[0].toDouble(), 1e-4)
    assertEquals(1.0, ocPos[1].toDouble(), 1e-4)
    assertEquals(0.15, ocPos[2].toDouble(), 1e-4)

    val ribIdx = session.nodeIndexOf("P8a_RibbonWin")
    assertTrue("Missing P8a_RibbonWin", ribIdx >= 0)
    val ribPos = session.nodeTransform(ribIdx)!!.translation
    assertEquals(4.9, ribPos[0].toDouble(), 1e-4)
    assertEquals("fill-clear ribbon window centered in aligned clear span", 2.15, ribPos[2].toDouble(), 1e-4)

    val gltf = requireNotNull(MiniJson.parseObjectOrNull(gltfJson))
    val nodes = (MiniJson.asList(gltf["nodes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val meshes = (MiniJson.asList(gltf["meshes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val accs = (MiniJson.asList(gltf["accessors"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val wnNode = requireNotNull(nodes.firstOrNull { it["name"] == "P8a_WallNet" }) { "Missing P8a_WallNet" }
    val wnMi = (wnNode["mesh"] as Number).toInt()
    val wnPrims = (MiniJson.asList(meshes[wnMi]["primitives"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    assertEquals("named material map must emit 5 distinct primitives", 5, wnPrims.size)

    var minZ = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var totalVerts = 0
    val seenAcc = mutableSetOf<Int>()
    for (pr in wnPrims) {
      val ai = (MiniJson.asMap(pr["attributes"])!!["POSITION"] as Number).toInt()
      val acc = accs[ai]
      val lo = MiniJson.asList(acc["min"])!!
      val hi = MiniJson.asList(acc["max"])!!
      minZ = minOf(minZ, (lo[2] as Number).toDouble())
      maxX = maxOf(maxX, (hi[0] as Number).toDouble())
      if (seenAcc.add(ai)) {
        totalVerts += (acc["count"] as Number).toInt()
      }
    }
    assertEquals("align:left north outer face sits at z=0", 0.0, minZ, 1e-4)
    assertEquals("align:left east outer face sits at x=5", 5.0, maxX, 1e-4)
    assertTrue("64-segment circular opening with returnSplit barrel ($totalVerts > 600)", totalVerts > 600)
  }

  @Test
  fun p8bWallNetworkHubsAndProfilesParity() {
    val gltfJson = loadResource("p8b_wall_network_hubs.gltf.json")
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    val cwIdx = session.nodeIndexOf("P8b_CornerWin")
    assertTrue("Missing P8b_CornerWin", cwIdx >= 0)
    val cwPos = session.nodeTransform(cwIdx)!!.translation
    assertEquals(5.2, cwPos[0].toDouble(), 1e-4)
    assertEquals(0.9, cwPos[1].toDouble(), 1e-4)
    assertEquals("corner-90 window aligned to wrapped L-hub", 4.0, cwPos[2].toDouble(), 1e-4)

    val ocIdx = session.nodeIndexOf("P8b_GableOculus")
    assertTrue("Missing P8b_GableOculus", ocIdx >= 0)
    val ocPos = session.nodeTransform(ocIdx)!!.translation
    assertEquals(3.0, ocPos[0].toDouble(), 1e-4)
    assertEquals(2.8, ocPos[1].toDouble(), 1e-4)
    assertEquals("circular oculus centered under gable apex", 0.0, ocPos[2].toDouble(), 1e-4)

    val gltf = requireNotNull(MiniJson.parseObjectOrNull(gltfJson))
    val nodes = (MiniJson.asList(gltf["nodes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val meshes = (MiniJson.asList(gltf["meshes"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val accs = (MiniJson.asList(gltf["accessors"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    val wnNode = requireNotNull(nodes.firstOrNull { it["name"] == "P8b_WallNet" }) { "Missing P8b_WallNet" }
    val wnMi = (wnNode["mesh"] as Number).toInt()
    val wnPrims = (MiniJson.asList(meshes[wnMi]["primitives"]) ?: emptyList()).mapNotNull { MiniJson.asMap(it) }
    assertEquals("named material map must emit 5 distinct primitives", 5, wnPrims.size)

    var minX = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var minY = Double.POSITIVE_INFINITY
    var maxY = Double.NEGATIVE_INFINITY
    var minZ = Double.POSITIVE_INFINITY
    var maxZ = Double.NEGATIVE_INFINITY
    var totalVerts = 0
    val seenAcc = mutableSetOf<Int>()
    for (pr in wnPrims) {
      val ai = (MiniJson.asMap(pr["attributes"])!!["POSITION"] as Number).toInt()
      val acc = accs[ai]
      val lo = MiniJson.asList(acc["min"])!!
      val hi = MiniJson.asList(acc["max"])!!
      minX = minOf(minX, (lo[0] as Number).toDouble())
      minY = minOf(minY, (lo[1] as Number).toDouble())
      minZ = minOf(minZ, (lo[2] as Number).toDouble())
      maxX = maxOf(maxX, (hi[0] as Number).toDouble())
      maxY = maxOf(maxY, (hi[1] as Number).toDouble())
      maxZ = maxOf(maxZ, (hi[2] as Number).toDouble())
      if (seenAcc.add(ai)) {
        totalVerts += (acc["count"] as Number).toInt()
      }
    }
    assertEquals("sloped baseYProfile retaining leg reaches y=-1.5", -1.5, minY, 1e-4)
    assertEquals("gable topYProfile apex reaches y=4.4", 4.4, maxY, 1e-4)
    assertEquals(-4.0, minX, 1e-4)
    assertEquals(6.1, maxX, 1e-4)
    assertEquals(-0.1, minZ, 1e-4)
    assertEquals(4.12, maxZ, 1e-4)
    assertTrue("gable oculus + wrapCorner + sloped retaining unique verts ($totalVerts > 800)", totalVerts > 800)
  }
}
