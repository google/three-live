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

package com.google.threelive.robotics

import com.google.threelive.XRLiveRuntimeSession
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.sqrt
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

class ThreeLiveRoboticsTest {
  private fun testdataDir(): File {
    val prop = System.getProperty("three.live.robotics.testdata")
    if (!prop.isNullOrBlank()) return File(prop)
    return File("../testdata")
  }

  private fun requireOrAssumeNative() {
    val required = System.getenv("THREE_LIVE_REQUIRE_ROBOTICS_NATIVE") == "1"
    if (required) {
      assertTrue(
        "libthree_live_robotics.so must be loaded when THREE_LIVE_REQUIRE_ROBOTICS_NATIVE=1: " +
          "${ThreeLiveRoboticsNative.unavailableReason}",
        ThreeLiveRoboticsNative.isAvailable,
      )
    } else {
      assumeTrue(
        "libthree_live_robotics.so not built; run robotics/build.sh host",
        ThreeLiveRoboticsNative.isAvailable,
      )
    }
  }

  private fun packGlb(jsonStr: String): ByteArray {
    val raw = jsonStr.toByteArray(Charsets.UTF_8)
    val pad = (4 - (raw.size % 4)) % 4
    val total = 12 + 8 + raw.size + pad
    val bb = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    bb.put('g'.code.toByte()).put('l'.code.toByte()).put('T'.code.toByte()).put('F'.code.toByte())
    bb.putInt(2)
    bb.putInt(total)
    bb.putInt(raw.size + pad)
    bb.putInt(0x4E4F534A)
    bb.put(raw)
    repeat(pad) { bb.put(0x20.toByte()) }
    return bb.array()
  }

  private fun vec3Err(a: DoubleArray, b: JSONArray): Double {
    val dx = a[0] - b.getDouble(0)
    val dy = a[1] - b.getDouble(1)
    val dz = a[2] - b.getDouble(2)
    return sqrt(dx * dx + dy * dy + dz * dz)
  }

  private fun quatAngleErr(a: DoubleArray, b: JSONArray): Double {
    val ax = -a[0]; val ay = -a[1]; val az = -a[2]; val aw = a[3]
    val bx = b.getDouble(0); val by = b.getDouble(1); val bz = b.getDouble(2); val bw = b.getDouble(3)
    val rx = aw * bx + ax * bw + ay * bz - az * by
    val ry = aw * by - ax * bz + ay * bw + az * bx
    val rz = aw * bz + ax * by - ay * bx + az * bw
    val rw = aw * bw - ax * bx - ay * by - az * bz
    return 2.0 * atan2(sqrt(rx * rx + ry * ry + rz * rz), abs(rw))
  }

  @Test
  fun sharedFkGoldensMatchViaJni() {
    requireOrAssumeNative()
    assertEquals(ThreeLiveRoboticsNative.EXPECTED_ABI_VERSION, ThreeLiveRoboticsNative.nativeAbiVersion())

    val td = testdataDir()
    val goldens = JSONObject(File(td, "fk_goldens.json").readText())
    val defaultPosTol = goldens.getDouble("positionToleranceMeters")
    val defaultRotTol = goldens.getDouble("rotationToleranceRadians")
    val cases = goldens.getJSONArray("cases")
    var totalPoses = 0

    for (ci in 0 until cases.length()) {
      val c = cases.getJSONObject(ci)
      val modelRel = c.getString("model")
      val posTol = if (c.has("positionToleranceMeters")) c.getDouble("positionToleranceMeters") else defaultPosTol
      val rotTol = if (c.has("rotationToleranceRadians")) c.getDouble("rotationToleranceRadians") else defaultRotTol
      val glbBytes = packGlb(File(td, modelRel).readText())

      ThreeLiveRoboticsModel.fromBytes(glbBytes).use { model ->
        val linkIdx = HashMap<String, Int>()
        model.metadata.links.forEachIndexed { idx, l -> linkIdx["${l.robotId}/${l.semanticId}"] = idx }
        val frameIdx = HashMap<String, Int>()
        model.metadata.frames.forEachIndexed { idx, f -> frameIdx["${f.robotId}/${f.id}"] = idx }

        val poses = c.getJSONArray("poses")
        for (pi in 0 until poses.length()) {
          totalPoses++
          val pose = poses.getJSONObject(pi)
          val pname = pose.getString("name")
          val inArr = pose.getJSONArray("input")
          val input = DoubleArray(inArr.length()) { inArr.getDouble(it) }
          model.solve(input)

          val expRes = pose.getJSONArray("resolvedJoints")
          for (j in 0 until expRes.length()) {
            assertEquals("$modelRel/$pname joint[$j]", expRes.getDouble(j), model.resolvedJoint(j), 1e-12)
          }

          val expLinks = pose.getJSONObject("linksWorld")
          for (key in expLinks.keys()) {
            val li = linkIdx[key]!!
            val ev = expLinks.getJSONObject(key)
            val got = model.linkWorldPose(li)
            assertTrue(
              "$modelRel/$pname link $key pos err",
              vec3Err(got.translation, ev.getJSONArray("translation")) <= posTol,
            )
            assertTrue(
              "$modelRel/$pname link $key rot err",
              quatAngleErr(got.rotation, ev.getJSONArray("rotation")) <= rotTol,
            )
          }

          val expFrames = pose.getJSONObject("framesWorld")
          for (key in expFrames.keys()) {
            val fi = frameIdx[key]!!
            val ev = expFrames.getJSONObject(key)
            val got = model.frameWorldPose(fi)
            assertTrue(
              "$modelRel/$pname frame $key pos err",
              vec3Err(got.translation, ev.getJSONArray("translation")) <= posTol,
            )
            assertTrue(
              "$modelRel/$pname frame $key rot err",
              quatAngleErr(got.rotation, ev.getJSONArray("rotation")) <= rotTol,
            )
          }
        }
      }
    }
    assertTrue("Expected >= 30 golden poses, ran $totalPoses", totalPoses >= 30)
  }

  @Test
  fun controllerDrivesXRLiveRuntimeSessionAndNotifiesListener() {
    requireOrAssumeNative()
    val td = testdataDir()
    val root = JSONObject(File(td, "synthetic/two_link_arm.gltf.json").readText())
    // Add a visual child under forearm (node 3) to test ancestor link resolution.
    val nodes = root.getJSONArray("nodes")
    val visualIdx = nodes.length()
    nodes.put(JSONObject().put("name", "forearm__visual_0"))
    nodes.getJSONObject(3).getJSONArray("children").put(visualIdx)

    val glbBytes = packGlb(root.toString())
    val session = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(glbBytes))

    val updatedNodes = ArrayList<Int>()
    session.listener = object : XRLiveRuntimeSession.Listener {
      override fun onNodeTransformChanged(
        nodeIndex: Int,
        translation: FloatArray,
        rotation: FloatArray,
        scale: FloatArray,
      ) {
        updatedNodes.add(nodeIndex)
      }
    }

    ThreeLiveRoboticsController(session, glbBytes).use { ctrl ->
      assertEquals(2, ctrl.joints.size)
      assertTrue(updatedNodes.containsAll(listOf(2, 3)))

      updatedNodes.clear()
      assertTrue(ctrl.setJoint("shoulder", Math.PI / 2.0))
      assertFalse(ctrl.setJoint("unknown_joint", 0.5))
      assertTrue(updatedNodes.containsAll(listOf(2, 3)))

      val toolPose = ctrl.getFramePose("tool0")
      assertNotNull(toolPose)
      // In glTF Y-up scene space, rotating ROS +Z shoulder by +90 deg maps arm (+2m ROS +Y) to glTF +X (+2, 0, 0).
      assertEquals(2.0, toolPose!!.translation[0], 1e-9)
      assertEquals(0.0, toolPose.translation[1], 1e-9)
      assertEquals(0.0, toolPose.translation[2], 1e-9)

      // Robot-base space (ROS Z-up): rotating shoulder +90 deg around Z puts arm along +Y (0, 2, 0).
      val toolRobotPose = ctrl.getFramePoseInRobotSpace("tool0")
      assertNotNull(toolRobotPose)
      assertEquals(0.0, toolRobotPose!!.translation[0], 1e-9)
      assertEquals(2.0, toolRobotPose.translation[1], 1e-9)
      assertEquals(0.0, toolRobotPose.translation[2], 1e-9)

      // Value equality on RobotPose (array contents, not reference identity).
      assertEquals(toolPose, RobotPose(toolPose.translation.copyOf(), toolPose.rotation.copyOf()))

      // Overflow-safe bounds check in XRLiveRuntimeSession.applyNodeLocalTransforms.
      assertEquals(0, session.applyNodeLocalTransforms(intArrayOf(2), DoubleArray(7), offset = Int.MAX_VALUE, count = 1))

      // Link selection walks from child visual node up to parent `forearm` link!
      val sel = ctrl.resolveLinkForNode(visualIdx)
      assertNotNull(sel)
      assertEquals("forearm", sel!!.link.semanticId)
      assertEquals("elbow", sel.joint?.id)
      assertTrue(sel.frames.any { it.id == "tool0" })

      ctrl.resetPose()
      val resetPose = ctrl.getFramePose("tool0")!!
      assertEquals(0.0, resetPose.translation[0], 1e-9)
      assertEquals(0.0, resetPose.translation[1], 1e-9)
      assertEquals(2.0, resetPose.translation[2], 1e-9)
      val resetRobotPose = ctrl.getFramePoseInRobotSpace("tool0")!!
      assertEquals(2.0, resetRobotPose.translation[0], 1e-9)
      assertEquals(0.0, resetRobotPose.translation[1], 1e-9)
      assertEquals(0.0, resetRobotPose.translation[2], 1e-9)
    }
  }

  @Test
  fun replayGoldensAndEmbeddedGlbMatchViaJni() {
    requireOrAssumeNative()
    val td = testdataDir()
    val goldens = JSONObject(File(td, "replay_goldens.json").readText())
    val jTol = goldens.getDouble("jointTolerance")
    val posTol = goldens.getDouble("positionToleranceMeters")
    val rotTol = goldens.getDouble("rotationToleranceRadians")
    val cases = goldens.getJSONArray("cases")

    val statusCode = mapOf("valid" to 0, "gap" to 1, "no_data" to 2, "untracked" to 3)
    val overallCode = mapOf("valid" to 0L, "partial_gap" to 1L, "all_gap" to 2L, "no_data" to 3L)

    for (ci in 0 until cases.length()) {
      val c = cases.getJSONObject(ci)
      val name = c.getString("name")
      val glbBytes = packGlb(File(td, c.getString("model")).readText())
      val tlrecBytes = File(td, c.getString("recording")).readBytes()
      val errOut = arrayOfNulls<String>(1)

      val mHandle = ThreeLiveRoboticsNative.nativeCreate(glbBytes, errOut)
      assertTrue("$name create model failed: ${errOut[0]}", mHandle > 0)
      try {
        // Unembedded GLB must return 0 (no recording) rather than an error.
        assertEquals(0L, ThreeLiveRoboticsNative.nativeRecordingCreateFromGlb(mHandle, glbBytes, errOut))

        val rHandle = ThreeLiveRoboticsNative.nativeRecordingCreate(mHandle, tlrecBytes, errOut)
        assertTrue("$name create recording failed: ${errOut[0]}", rHandle > 0)
        try {
          val metaStr = ThreeLiveRoboticsNative.nativeRecordingMetadataJson(rHandle)
          assertNotNull(metaStr)
          val meta = JSONObject(metaStr!!)
          assertEquals(c.getLong("durationNs"), meta.getLong("durationNs"))

          val layout = IntArray(8)
          val v1Doubles = ThreeLiveRoboticsNative.nativeLayout(mHandle, layout)
          val modelMeta = JSONObject(ThreeLiveRoboticsNative.nativeMetadataJson(mHandle)!!)
          val jc = layout[0]
          val rc = modelMeta.getJSONArray("robots").length()
          val totalDoubles = v1Doubles + rc * ThreeLiveRoboticsNative.TRS_STRIDE
          val buf = ByteBuffer.allocateDirect(totalDoubles * 8).order(ByteOrder.nativeOrder())
          val dbl = buf.asDoubleBuffer()
          val trackStatus = ByteArray(jc + rc)
          val gapInfo = LongArray(3)

          val samples = c.getJSONArray("samples")
          for (si in 0 until samples.length()) {
            val s = samples.getJSONObject(si)
            val tNs = s.getLong("queryTimeNs")
            assertEquals(
              ThreeLiveRoboticsNative.OK,
              ThreeLiveRoboticsNative.nativeRecordingSample(
                mHandle, rHandle, tNs, buf, totalDoubles, trackStatus, gapInfo,
              ),
            )
            assertEquals("$name t=$tNs overall", overallCode[s.getString("overallStatus")], gapInfo[0])
            if (s.isNull("activeGap")) {
              assertEquals(-1L, gapInfo[1])
              assertEquals(-1L, gapInfo[2])
            } else {
              val ag = s.getJSONArray("activeGap")
              assertEquals(ag.getLong(0), gapInfo[1])
              assertEquals(ag.getLong(1), gapInfo[2])
            }

            val expJs = s.getJSONArray("jointStatuses")
            for (ji in 0 until jc) {
              assertEquals("$name t=$tNs js[$ji]", statusCode[expJs.getString(ji)], trackStatus[ji].toInt())
            }
            val expResolved = s.getJSONArray("resolvedJoints")
            val resOff = layout[4]
            for (ji in 0 until jc) {
              assertEquals(expResolved.getDouble(ji), dbl.get(resOff + ji), jTol)
            }
            val expRoots = s.getJSONArray("rootLocalTrs")
            for (ri in 0 until rc) {
              val off = v1Doubles + ri * 7
              val tArr = doubleArrayOf(dbl.get(off), dbl.get(off + 1), dbl.get(off + 2))
              val qArr = doubleArrayOf(dbl.get(off + 3), dbl.get(off + 4), dbl.get(off + 5), dbl.get(off + 6))
              val expR = expRoots.getJSONObject(ri)
              assertTrue(vec3Err(tArr, expR.getJSONArray("translation")) <= posTol)
              assertTrue(quatAngleErr(qArr, expR.getJSONArray("rotation")) <= rotTol)
            }
          }
        } finally {
          assertEquals(ThreeLiveRoboticsNative.OK, ThreeLiveRoboticsNative.nativeRecordingDestroy(rHandle))
        }
      } finally {
        assertEquals(ThreeLiveRoboticsNative.OK, ThreeLiveRoboticsNative.nativeDestroy(mHandle))
      }
      // Destroyed model handle must return negative error (not 0) on nativeRecordingCreateFromGlb.
      assertTrue(ThreeLiveRoboticsNative.nativeRecordingCreateFromGlb(mHandle, glbBytes, errOut) < 0)
    }
  }
}
