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

  private fun packGlbWithEmbeddedRecording(jsonStr: String, tlrecBytes: ByteArray): ByteArray {
    val root = JSONObject(jsonStr)
    val binPad = (8 - (tlrecBytes.size % 8)) % 8
    val bin = ByteArray(tlrecBytes.size + binPad)
    tlrecBytes.copyInto(bin)
    root.put("buffers", JSONArray().put(JSONObject().put("byteLength", bin.size)))
    root.put(
      "bufferViews",
      JSONArray().put(
        JSONObject()
          .put("buffer", 0)
          .put("byteOffset", 0)
          .put("byteLength", tlrecBytes.size),
      ),
    )
    val scenes = root.optJSONArray("scenes")
    val sc = if (scenes != null && scenes.length() > 0) {
      scenes.getJSONObject(root.optInt("scene", 0))
    } else {
      val newSc = JSONObject().put("nodes", JSONArray().put(0))
      root.put("scene", 0)
      root.put("scenes", JSONArray().put(newSc))
      newSc
    }
    val ex = sc.optJSONObject("extras") ?: JSONObject().also { sc.put("extras", it) }
    val tl = ex.optJSONObject("threeLive") ?: JSONObject().also { ex.put("threeLive", it) }
    val rob = tl.optJSONObject("robotics") ?: JSONObject().also { tl.put("robotics", it) }
    rob.put(
      "recording",
      JSONObject().put("version", 1).put("bufferView", 0).put("byteLength", tlrecBytes.size),
    )

    val rawJson = root.toString().toByteArray(Charsets.UTF_8)
    var jsonLen = rawJson.size
    while (jsonLen % 8 != 4) jsonLen++
    val total = 20 + jsonLen + 8 + bin.size
    val bb = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    bb.put('g'.code.toByte()).put('l'.code.toByte()).put('T'.code.toByte()).put('F'.code.toByte())
    bb.putInt(2)
    bb.putInt(total)
    bb.putInt(jsonLen)
    bb.putInt(0x4E4F534A)
    bb.put(rawJson)
    repeat(jsonLen - rawJson.size) { bb.put(0x20.toByte()) }
    bb.putInt(bin.size)
    bb.putInt(0x004E4942)
    bb.put(bin)
    return bb.array()
  }

  @Test
  fun replayControllerSeekVsPlayEquivalenceAndEmbeddedGlb() {
    requireOrAssumeNative()
    val td = testdataDir()
    val goldens = JSONObject(File(td, "replay_goldens.json").readText())
    val jTol = goldens.getDouble("jointTolerance")
    val posTol = goldens.getDouble("positionToleranceMeters")
    val rotTol = goldens.getDouble("rotationToleranceRadians")
    val cases = goldens.getJSONArray("cases")

    val expectedOverall = mapOf(
      "valid" to RobotReplayOverallStatus.VALID,
      "partial_gap" to RobotReplayOverallStatus.PARTIAL_GAP,
      "all_gap" to RobotReplayOverallStatus.ALL_GAP,
      "no_data" to RobotReplayOverallStatus.NO_DATA,
    )

    for (ci in 0 until cases.length()) {
      val c = cases.getJSONObject(ci)
      val name = c.getString("name")
      val modelJson = File(td, c.getString("model")).readText()
      val tlrecBytes = File(td, c.getString("recording")).readBytes()
      val embGlbBytes = packGlbWithEmbeddedRecording(modelJson, tlrecBytes)

      val session = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(embGlbBytes))
      val ctrl = ThreeLiveRoboticsReplayController.fromEmbeddedGlbOrNull(session, embGlbBytes)
      assertNotNull("$name: expected embedded recording controller", ctrl)

      ctrl!!.use { replay ->
        assertEquals(c.getLong("durationNs"), replay.state.durationNs)

        // Collect all probe timestamps in ascending order and play forward to each.
        val samplesJson = c.getJSONArray("samples")
        val samplesList = List(samplesJson.length()) { samplesJson.getJSONObject(it) }
        val sorted = samplesList.sortedBy { it.getLong("queryTimeNs") }

        val playedStateByQuery = HashMap<Long, RobotReplayState>()
        val playedRootMatByQuery = HashMap<Long, DoubleArray>()
        val rootNodeIdx = replay.model.metadata.robots[0].nodeIndex

        replay.play()
        var prevT = 0L
        for (s in sorted) {
          val qT = s.getLong("queryTimeNs")
          val target = qT.coerceAtMost(replay.state.durationNs)
          val dt = (target - prevT).coerceAtLeast(0L)
          if (dt > 0L) {
            replay.advance(dt)
          }
          prevT = replay.state.currentTimeNs
          playedStateByQuery[qT] = replay.state
          val m = DoubleArray(16)
          assertTrue(session.nodeSceneMatrix(rootNodeIdx, m))
          playedRootMatByQuery[qT] = m
        }

        // Pause and seek in reverse order; assert exact equivalence with played state + goldens!
        replay.pause()
        for (s in samplesList.reversed()) {
          val qT = s.getLong("queryTimeNs")
          val sought = replay.seekTo(qT)
          val played = playedStateByQuery[qT]!!
          assertEquals("$name t=$qT overall", expectedOverall[s.getString("overallStatus")], sought.overallStatus)
          assertEquals("$name t=$qT seek vs play overall", played.overallStatus, sought.overallStatus)
          assertEquals("$name t=$qT seek vs play gapStart", played.activeGapStartNs, sought.activeGapStartNs)
          assertEquals("$name t=$qT seek vs play gapEnd", played.activeGapEndNs, sought.activeGapEndNs)
          assertEquals("$name t=$qT seek vs play jointStatuses", played.jointStatuses, sought.jointStatuses)
          assertEquals("$name t=$qT seek vs play baseStatuses", played.robotBaseStatuses, sought.robotBaseStatuses)

          val expResolved = s.getJSONArray("resolvedJoints")
          for (ji in 0 until expResolved.length()) {
            assertEquals(played.resolvedJoints[ji], sought.resolvedJoints[ji], 0.0)
            assertEquals(expResolved.getDouble(ji), sought.resolvedJoints[ji], jTol)
          }

          // Verify root scene matrix in XRLiveRuntimeSession matches played matrix bit-for-bit!
          val curMat = DoubleArray(16)
          assertTrue(session.nodeSceneMatrix(rootNodeIdx, curMat))
          val playMat = playedRootMatByQuery[qT]!!
          for (k in 0 until 16) {
            assertEquals("$name t=$qT rootMat[$k]", playMat[k], curMat[k], 1e-12)
          }

          // Verify frame world poses against golden!
          val expFrames = s.getJSONArray("frameWorldTrs")
          for (fi in 0 until expFrames.length()) {
            val ef = expFrames.getJSONObject(fi)
            val gf = replay.model.frameWorldPose(fi)
            assertTrue(vec3Err(gf.translation, ef.getJSONArray("translation")) <= posTol)
            assertTrue(quatAngleErr(gf.rotation, ef.getJSONArray("rotation")) <= rotTol)
          }
        }

        // Verify robot-space frame pose & close()-while-playing listener notification!
        if (replay.model.metadata.frames.isNotEmpty()) {
          val fid = replay.model.metadata.frames[0].id
          assertNotNull(replay.getFramePose(fid))
          assertNotNull(replay.getFramePoseInRobotSpace(fid))
        }
        var stoppedOnClose = false
        replay.addStateListener { st -> if (!st.playing) stoppedOnClose = true }
        replay.play()
        assertTrue(replay.state.playing)
        replay.close()
        assertTrue(replay.isClosed)
        assertTrue("close() while playing must notify listeners playing=false", stoppedOnClose)
      }
    }

    // Verify formatReplayTime centisecond rounding & gap bucketing DoS cap.
    assertEquals("00:10.00", formatReplayTime(9_999_000_000L))
    assertEquals("01:00.00", formatReplayTime(59_999_000_000L))
    val manyGaps = List(50_000) { i ->
      val start = i.toLong() * 20_000L
      RobotTimelineGap(
        startNs = start,
        endNs = start + 10_000L,
        kind = if (i == 25_000) RobotTimelineGapKind.ALL else RobotTimelineGapKind.PARTIAL,
      )
    }
    val bucketed = bucketTimelineGaps(manyGaps, 1_000_000_000L)
    assertTrue("bucketed gaps ${bucketed.size} must be <= 256", bucketed.size <= 256)
    assertTrue("ALL kind must be preserved when merged", bucketed.any { it.kind == RobotTimelineGapKind.ALL })
  }

  @Test
  fun objectTracksBindSampleGapAndReset() {
    requireOrAssumeNative()
    val gltfJson = """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1]}],
        "nodes": [
          {"name": "r0", "extras": {"semanticId": "r0", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
          {"name": "cube_raw", "translation": [0.1, 0.2, 0.3], "extras": {"semanticId": "cube_a"}}
        ]
      }
    """.trimIndent()
    val payload = ByteBuffer.allocate(24 + 3 * 56).order(ByteOrder.LITTLE_ENDIAN)
    payload.putLong(1_000_000_000L).putLong(2_000_000_000L).putLong(4_000_000_000L)
    for (p in listOf(
      doubleArrayOf(1.0, 2.0, 3.0, 0.0, 0.0, 0.0, 1.0),
      doubleArrayOf(3.0, 4.0, 5.0, 0.0, 0.0, 0.0, 1.0),
      doubleArrayOf(9.0, 9.0, 9.0, 0.0, 0.0, 0.0, 1.0),
    )) {
      for (v in p) payload.putDouble(v)
    }
    val payloadBytes = payload.array()
    val hdrRaw = """
      {
        "version": 1,
        "sourceFormat": "synthetic",
        "durationNs": 4000000000,
        "timeTables": [{"count": 3, "byteOffset": 0, "gaps": [[2000000000, 4000000000]]}],
        "jointTracks": [],
        "basePoseTracks": [],
        "objectTracks": [
          {"nodeId": "cube_a", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": 24},
          {"nodeId": "missing", "frame": "gltf", "timeTable": 0, "interpolation": "step", "byteOffset": 24}
        ]
      }
    """.trimIndent().toByteArray(Charsets.UTF_8)
    val hPad = (8 - (hdrRaw.size % 8)) % 8
    val tlrec = ByteArray(16 + hdrRaw.size + hPad + payloadBytes.size)
    "TLRC".toByteArray(Charsets.US_ASCII).copyInto(tlrec, 0)
    val tb = ByteBuffer.wrap(tlrec).order(ByteOrder.LITTLE_ENDIAN)
    tb.putShort(4, 1)
    tb.putInt(8, hdrRaw.size + hPad)
    tb.putInt(12, payloadBytes.size)
    hdrRaw.copyInto(tlrec, 16)
    for (i in 0 until hPad) tlrec[16 + hdrRaw.size + i] = 0x20
    payloadBytes.copyInto(tlrec, 16 + hdrRaw.size + hPad)

    val glbBytes = packGlb(gltfJson)
    val session = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(glbBytes))
    ThreeLiveRoboticsReplayController.fromTlrec(session, glbBytes, tlrec).use { replay ->
      assertEquals(listOf(1), replay.recording.metadata.boundObjectNodeIndices)
      assertEquals(listOf("cube_a"), replay.recording.metadata.boundObjectIds)
      assertEquals(listOf("missing"), replay.recording.metadata.unmatchedObjectIds)

      val mat = DoubleArray(16)
      val s0 = replay.seekTo(500_000_000L)
      assertEquals(listOf(RobotTrackStatus.NO_DATA), s0.objectStatuses)
      assertTrue(session.nodeSceneMatrix(1, mat))
      assertEquals(0.1, mat[12], 1e-6)

      val s1 = replay.seekTo(1_500_000_000L)
      assertEquals(listOf(RobotTrackStatus.VALID), s1.objectStatuses)
      assertTrue(session.nodeSceneMatrix(1, mat))
      assertEquals(2.0, mat[12], 1e-6)

      val sg = replay.seekTo(3_000_000_000L)
      assertEquals(listOf(RobotTrackStatus.GAP), sg.objectStatuses)
      assertTrue(session.nodeSceneMatrix(1, mat))
      assertEquals(3.0, mat[12], 1e-6)

      replay.resetBoundObjects()
      assertTrue(session.nodeSceneMatrix(1, mat))
      assertEquals(0.1, mat[12], 1e-6)
    }
  }
}
