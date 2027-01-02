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

  @Test
  fun animationTransportControllerPlayPauseSeekSpeedLoopAndClipSwitch() {
    val ctrl = AnimationTransportController()
    assertEquals(-1, ctrl.snapshot().activeIndex)
    assertFalse(ctrl.step(0.5))

    ctrl.setClips(
      listOf(
        AnimationClipDescriptor("Standard Drive", 4.0),
        AnimationClipDescriptor("Slow Inspect", 10.0),
      ),
      defaultIndex = 0,
      autoPlay = false,
    )
    assertEquals("Standard Drive", ctrl.snapshot().activeName)
    assertFalse(ctrl.snapshot().playing)
    assertFalse(ctrl.step(0.5))

    // Play + speed + wrap on loop.
    ctrl.setPlaying(true)
    ctrl.setSpeed(2.0)
    assertTrue(ctrl.step(1.5))
    assertEquals(3.0, ctrl.currentTimeSec, 1e-6)
    assertTrue(ctrl.step(1.0))
    assertEquals(1.0, ctrl.currentTimeSec, 1e-6)

    // Pause preserves timestamp; paused seek clamps cleanly; resume continues from seeked time.
    ctrl.setPlaying(false)
    assertFalse(ctrl.step(0.5))
    assertEquals(1.0, ctrl.currentTimeSec, 1e-6)
    ctrl.seek(2.5)
    assertEquals(2.5, ctrl.currentTimeSec, 1e-6)
    ctrl.setPlaying(true)
    assertEquals(2.5, ctrl.currentTimeSec, 1e-6)

    // Non-looping clamps at duration and auto-pauses; re-playing from end restarts at 0.
    ctrl.setLoop(false)
    ctrl.setSpeed(1.0)
    assertTrue(ctrl.step(3.0))
    assertEquals(4.0, ctrl.currentTimeSec, 1e-6)
    assertFalse(ctrl.playing)
    ctrl.setPlaying(true)
    assertEquals(0.0, ctrl.currentTimeSec, 1e-6)
    assertTrue(ctrl.playing)

    // Clip switch resets time to 0 and preserves or overrides playing state.
    assertTrue(ctrl.selectClip("Slow Inspect", autoPlay = false))
    assertEquals(1, ctrl.activeIndex)
    assertEquals(10.0, ctrl.durationSec, 1e-6)
    assertEquals(0.0, ctrl.currentTimeSec, 1e-6)
    assertFalse(ctrl.playing)
    assertFalse(ctrl.selectClip("Missing"))

    // Speed clamps to [0.1, 4.0] and handles non-finite inputs safely.
    ctrl.setSpeed(99.0)
    assertEquals(4.0, ctrl.speed, 1e-6)
    ctrl.setSpeed(0.01)
    assertEquals(0.1, ctrl.speed, 1e-6)
    ctrl.setSpeed(Double.NaN)
    assertEquals(1.0, ctrl.speed, 1e-6)

    // Zero-duration & non-finite duration/overflow edge cases (m5).
    ctrl.setClips(listOf(AnimationClipDescriptor("Zero", Double.NaN)), defaultIndex = 0, autoPlay = true)
    assertEquals(0.0, ctrl.durationSec, 1e-6)
    ctrl.seek(5.0)
    assertEquals(0.0, ctrl.currentTimeSec, 1e-6)
    ctrl.setLoop(false)
    assertTrue(ctrl.step(0.5))
    assertEquals(0.0, ctrl.currentTimeSec, 1e-6)
    assertFalse(ctrl.playing)

    ctrl.setClips(listOf(AnimationClipDescriptor("Safe", 2.0)), defaultIndex = 0, autoPlay = true)
    ctrl.setSpeed(4.0)
    assertFalse(ctrl.step(Double.MAX_VALUE))
    assertEquals(0.0, ctrl.currentTimeSec, 1e-6)

    // externalAnimationTransportControlled gates session.step animationCurrentTime advance (M7).
    val session = makeSession()
    val pose = XRPose(floatArrayOf(0f, 0f, 0f), floatArrayOf(0f, 0f, 0f, 1f))
    session.setAnimationDuration(4.0)
    session.setAnimationCurrentTime(1.25)
    session.externalAnimationTransportControlled = true
    session.step(0.5, pose)
    assertEquals(1.25, session.animationCurrentTime, 1e-6)
    session.evaluatePointerAnimation(0, 2.75)
    assertEquals(2.75, session.animationCurrentTime, 1e-6)
  }
}
