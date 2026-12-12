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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase N10 cross-platform runtime batch tests on Android:
 * orthographic camera projection, lifecycle auto-pause, animation timeline
 * (`currentTime`, `duration`, `timeScale`), and instance picking (`instanceId`/`instanceTag`).
 */
class RuntimeBatchN10Test {

  private fun makeSession(): XRLiveRuntimeSession {
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [
          {
            "name": "BoltArray",
            "mesh": 0,
            "extras": {
              "part": "fastener",
              "instanceIds": ["M6_Bolt_A", "M6_Bolt_B"]
            }
          }
        ],
        "meshes": [{"name": "BoltMesh", "primitives": []}]
      }
      """
        .trimIndent()
    return XRLiveRuntimeSession(gltfJson)
  }

  @Test
  fun orthographicProjectionAndHalfHeight() {
    val session = makeSession()
    assertEquals(XRLiveRuntimeSession.CameraProjection.PERSPECTIVE, session.cameraProjection)
    session.setCameraProjection(XRLiveRuntimeSession.CameraProjection.ORTHOGRAPHIC)
    assertEquals(XRLiveRuntimeSession.CameraProjection.ORTHOGRAPHIC, session.cameraProjection)

    val halfH = session.orthographicHalfHeight(4.0, 45.0)
    val expected = 4.0 * Math.tan((45.0 * Math.PI) / 360.0)
    assertEquals(expected, halfH, 1e-6)
  }

  @Test
  fun lifecyclePauseGatesStepAndAnimationTimeline() {
    val session = makeSession()
    val pose = XRPose(floatArrayOf(0f, 0f, 0f), floatArrayOf(0f, 0f, 0f, 1f))
    session.setAnimationDuration(2.0)
    session.setAnimationTimeScale(2.0)
    session.setAnimationCurrentTime(0.5)
    assertEquals(0.5, session.animationCurrentTime, 1e-6)

    // Stepping advances timeline by dt * timeScale.
    session.step(0.25, pose)
    assertEquals(1.0, session.animationCurrentTime, 1e-6)

    // Pausing lifecycle stops stepping completely.
    session.setLifecyclePaused(true)
    assertTrue(session.isLifecyclePaused)
    session.step(0.25, pose)
    assertEquals(1.0, session.animationCurrentTime, 1e-6)

    // Resuming restores stepping; negative timeScale reverses cleanly.
    session.setLifecyclePaused(false)
    assertFalse(session.isLifecyclePaused)
    session.setAnimationTimeScale(-2.0)
    session.step(0.25, pose)
    assertEquals(0.5, session.animationCurrentTime, 1e-6)

    // Out-of-bounds values clamp cleanly.
    session.setAnimationTimeScale(99.0)
    assertEquals(10.0, session.animationTimeScale, 1e-6)
    session.setAnimationCurrentTime(99.0)
    assertEquals(2.0, session.animationCurrentTime, 1e-6)
  }

  @Test
  fun selectionDetailIncludesInstanceIdAndInstanceTag() {
    val session = makeSession()
    val detail = session.selectionDetail(0, 1)
    assertNotNull(detail)
    assertEquals("BoltArray", detail!!.nodeName)
    assertEquals(1, detail.instanceId)
    assertEquals("M6_Bolt_B", detail.instanceTag)

    // Negative instanceId is ignored cleanly.
    val noInst = session.selectionDetail(0, -1)
    assertNotNull(noInst)
    assertNull(noInst!!.instanceId)
    assertNull(noInst.instanceTag)
  }
}
