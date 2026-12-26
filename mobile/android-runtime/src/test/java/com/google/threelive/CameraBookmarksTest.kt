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
 * Phase P4 cross-platform parity tests for `scene.extras.bookmarks`, `getBookmarks`,
 * `setBookmarks`, and `goToBookmark` on Android.
 */
class CameraBookmarksTest {

  private val gltfWithBookmarks =
    """
    {
      "scene": 0,
      "scenes": [
        {
          "name": "Scene",
          "nodes": [0],
          "extras": {
            "bookmarks": [
              {"name": "Entry", "position": [0, 0, 5], "yawDeg": 0, "pitchDeg": -5},
              {"name": "Kitchen", "position": [4, 0, -2], "yaw": 90, "pitch": 10},
              {"name": "", "position": [1, 2, 3]},
              {"name": "BadPos", "position": [1]}
            ]
          }
        }
      ],
      "nodes": [{"name": "Floor"}]
    }
    """
      .trimIndent()

  @Test
  fun parsesBookmarksAndNavigatesInstantAndSmooth() {
    val session = XRLiveRuntimeSession(gltfWithBookmarks)

    assertEquals(2, session.cameraBookmarks.size)
    assertEquals("Entry", session.cameraBookmarks[0].name)
    assertEquals("Kitchen", session.cameraBookmarks[1].name)
    assertEquals(90.0, session.cameraBookmarks[1].yawDeg!!, 1e-6)
    assertEquals(10.0, session.cameraBookmarks[1].pitchDeg!!, 1e-6)

    val wt = WalkthroughController(session)
    assertEquals(2, wt.getBookmarks().size)

    // Instant jump by default by case-insensitive name.
    assertTrue(wt.goToBookmark("entry"))
    assertEquals(0, wt.activeBookmarkIndex)
    assertEquals(5.0, wt.pose.z, 1e-5)
    assertEquals(-5.0, wt.pose.pitchDeg, 1e-5)

    // Smooth glide by index interpolates position, yaw, and pitch.
    assertTrue(wt.goToBookmark(1, duration = 0.4))
    assertEquals(1, wt.activeBookmarkIndex)
    repeat(6) { wt.step(0.1) }
    assertEquals(4.0, wt.pose.x, 1e-3)
    assertEquals(-2.0, wt.pose.z, 1e-3)
    assertEquals(90.0, wt.pose.yawDeg, 1e-2)
    assertEquals(10.0, wt.pose.pitchDeg, 1e-2)

    // Unknown name or out-of-range index returns false.
    assertFalse(wt.goToBookmark("Missing"))
    assertFalse(wt.goToBookmark(99))

    // Programmatic setBookmarks replaces list.
    wt.setBookmarks(listOf(XRLiveRuntimeSession.CameraBookmark("Roof", 0.0, 6.0, 0.0, 180.0, null)))
    assertEquals(listOf("Roof"), wt.getBookmarks().map { it.name })
    assertTrue(wt.goToBookmark("Roof"))
    assertEquals(6.0, wt.pose.y, 1e-5)
  }

  @Test
  fun parsesTargetFallbackEyePositionAssetAndNodeBookmarks() {
    val gltfJson =
      """
      {
        "asset": {
          "version": "2.0",
          "extras": {
            "bookmarks": [
              {"name": "AssetEye", "eyePosition": [1, 2.65, 4], "target": [1, 2.65, -1]}
            ]
          }
        },
        "scene": 0,
        "scenes": [
          {
            "name": "Scene",
            "nodes": [0, 1],
            "extras": {
              "bookmarks": [
                {"name": "LookPosX", "position": [0, 0, 0], "target": [5, 1.65, 0]},
                {"name": "LookNegXDown", "position": [0, 0, 0], "target": [-2, -0.35, 0]},
                {"name": "PartialYaw", "position": [0, 0, 0], "yawDeg": 33, "target": [0, 3.65, -2]},
                {"name": "Coincident", "position": [1, 0, 2], "target": [1, 1.65, 2]},
                {"name": "Overhead", "position": [0, 0, 0], "target": [0, 10, 0]}
              ]
            }
          }
        ],
        "nodes": [
          {"name": "Floor"},
          {
            "name": "HallMarker",
            "translation": [0, 0, 4],
            "extras": {"bookmark": {"name": "NodeTarget", "target": [-4, 1.65, 4]}}
          }
        ]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    val byName = session.cameraBookmarks.associateBy { it.name }
    assertEquals(7, session.cameraBookmarks.size)

    val posX = byName["LookPosX"]!!
    assertEquals(-90.0, posX.yawDeg!!, 1e-5)
    assertEquals(0.0, posX.pitchDeg!!, 1e-5)

    val negXDown = byName["LookNegXDown"]!!
    assertEquals(90.0, negXDown.yawDeg!!, 1e-5)
    assertEquals(-45.0, negXDown.pitchDeg!!, 1e-4)

    val partial = byName["PartialYaw"]!!
    assertEquals(33.0, partial.yawDeg!!, 1e-5)
    assertEquals(45.0, partial.pitchDeg!!, 1e-4)

    val coin = byName["Coincident"]!!
    assertNull(coin.yawDeg)
    assertNull(coin.pitchDeg)

    val overhead = byName["Overhead"]!!
    assertNull(overhead.yawDeg)
    assertEquals(85.0, overhead.pitchDeg!!, 1e-5)

    val assetEye = byName["AssetEye"]!!
    assertEquals(1.0, assetEye.x, 1e-5)
    assertEquals(1.0, assetEye.y, 1e-5)
    assertEquals(4.0, assetEye.z, 1e-5)
    assertEquals(0.0, assetEye.yawDeg!!, 1e-5)
    assertEquals(0.0, assetEye.pitchDeg!!, 1e-5)

    val nodeBm = byName["NodeTarget"]!!
    assertEquals(4.0, nodeBm.z, 1e-5)
    assertEquals(90.0, nodeBm.yawDeg!!, 1e-5)
    assertEquals(0.0, nodeBm.pitchDeg!!, 1e-5)

    val customBm =
      XRLiveRuntimeSession.CameraBookmark.fromTarget(
        name = "CustomEye",
        x = 0.0,
        y = 3.8,
        z = 2.0,
        targetX = 0.0,
        targetY = 3.8,
        targetZ = -2.0,
        isEyePosition = true,
        eyeHeight = 1.8,
      )
    assertNotNull(customBm)
    assertEquals(2.0, customBm!!.y, 1e-5)
    assertEquals(0.0, customBm.yawDeg!!, 1e-5)
    assertEquals(0.0, customBm.pitchDeg!!, 1e-5)
  }

  @Test
  fun orbitToWalkAndFlyHandoffSeeding() {
    val orbit = OrbitCameraState()
    orbit.applyOptions(
      ThreeLiveCameraOptions(
        cameraOrbit = "120deg 60deg 6m",
        autoRotate = true,
        autoRotateDelayMs = 0L,
        rotationPerSecond = "30deg",
      )
    )
    orbit.snap()
    // Advance 1.0 s => turntable advances +30deg, so model-space yaw = 120 - 30 = 90deg.
    orbit.step(0.25, 1000L)
    orbit.step(0.25, 1250L)
    orbit.step(0.25, 1500L)
    orbit.step(0.25, 1750L)

    // 1. Explicit ORBIT -> WALKTHROUGH and ORBIT -> FLY seeding.
    val wtOrbitToWalk = WalkthroughController()
    wtOrbitToWalk.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtOrbitToWalk.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(90.0, wtOrbitToWalk.pose.yawDeg, 0.5)
    assertEquals(0.0, wtOrbitToWalk.pose.pitchDeg, 1e-5)

    val wtOrbitToFly = WalkthroughController()
    wtOrbitToFly.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtOrbitToFly.setNavigationMode(WalkthroughNavigationMode.FLY, fromOrbit = orbit)
    assertEquals(90.0, wtOrbitToFly.pose.yawDeg, 0.5)
    assertEquals(-30.0, wtOrbitToFly.pose.pitchDeg, 1e-3)

    // 2. Fresh controller (default WALKTHROUGH, uninitialized pose) seeds cleanly once.
    val wtFresh = WalkthroughController()
    wtFresh.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(90.0, wtFresh.pose.yawDeg, 0.5)
    assertEquals(0.0, wtFresh.pose.pitchDeg, 1e-5)

    // 3. WALKTHROUGH -> ORBIT -> WALKTHROUGH preserves walked/turned pose (no clobber).
    wtFresh.applyLookDelta(25.0, 5.0)
    val savedYaw = wtFresh.pose.yawDeg
    val savedPitch = wtFresh.pose.pitchDeg
    wtFresh.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    val otherOrbit = OrbitCameraState()
    otherOrbit.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "210deg 75deg 5m"))
    otherOrbit.snap()
    wtFresh.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = otherOrbit)
    assertEquals(savedYaw, wtFresh.pose.yawDeg, 1e-5)
    assertEquals(savedPitch, wtFresh.pose.pitchDeg, 1e-5)

    // 4. applyCameraStart, teleportTo, and goToBookmark are never overwritten by Orbit seeding.
    val wtStart = WalkthroughController()
    assertTrue(wtStart.applyCameraStart("1 0 2 180 -10"))
    wtStart.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(180.0, wtStart.pose.yawDeg, 1e-5)
    assertEquals(-10.0, wtStart.pose.pitchDeg, 1e-5)

    val wtTeleport = WalkthroughController()
    wtTeleport.teleportTo(2.0, 0.0, 3.0, -45.0, 12.0)
    wtTeleport.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtTeleport.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(-45.0, wtTeleport.pose.yawDeg, 1e-5)
    assertEquals(12.0, wtTeleport.pose.pitchDeg, 1e-5)

    val wtBookmark = WalkthroughController()
    wtBookmark.setBookmarks(
      listOf(XRLiveRuntimeSession.CameraBookmark("Spot", 0.0, 0.0, 5.0, 135.0, -8.0))
    )
    assertTrue(wtBookmark.goToBookmark("Spot"))
    wtBookmark.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtBookmark.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(135.0, wtBookmark.pose.yawDeg, 1e-5)
    assertEquals(-8.0, wtBookmark.pose.pitchDeg, 1e-5)

    // 5. ORBIT -> WALKTHROUGH seeds directly at bookmarks[0] when present; goToBookmark from ORBIT cuts immediately.
    val wtFirstBm = WalkthroughController()
    wtFirstBm.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtFirstBm.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("First", 2.0, 0.0, 4.0, 45.0, -5.0),
        XRLiveRuntimeSession.CameraBookmark("Second", 0.0, 0.0, 5.0, 90.0, 0.0),
      )
    )
    wtFirstBm.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(0, wtFirstBm.activeBookmarkIndex)
    assertEquals(2.0, wtFirstBm.pose.x, 1e-5)
    assertEquals(4.0, wtFirstBm.pose.z, 1e-5)
    assertEquals(45.0, wtFirstBm.pose.yawDeg, 1e-5)
    assertEquals(-5.0, wtFirstBm.pose.pitchDeg, 1e-5)

    val wtCut = WalkthroughController()
    wtCut.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtCut.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("First", 2.0, 0.0, 4.0, 45.0, -5.0),
        XRLiveRuntimeSession.CameraBookmark("Second", 0.0, 0.0, 5.0, 90.0, 0.0),
      )
    )
    assertTrue(wtCut.goToBookmark("Second", duration = 0.4))
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wtCut.mode)
    assertEquals(5.0, wtCut.pose.z, 1e-5)
    assertEquals(90.0, wtCut.pose.yawDeg, 1e-5)

    // 6. Calling seedFromOrbit after setNavigationMode already initialized bookmarks[0] must not
    // overwrite bookmarks[0]'s heading/pitch or start a glide on goToBookmark("First").
    val wtHostBridge = WalkthroughController()
    wtHostBridge.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wtHostBridge.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("First", 2.0, 0.0, 4.0, 45.0, -5.0),
        XRLiveRuntimeSession.CameraBookmark("Second", 0.0, 0.0, 5.0, 90.0, 0.0),
      )
    )
    wtHostBridge.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    wtHostBridge.seedFromOrbit(orbit, includePitch = false)
    assertEquals(45.0, wtHostBridge.pose.yawDeg, 1e-5)
    assertEquals(-5.0, wtHostBridge.pose.pitchDeg, 1e-5)
    assertTrue(wtHostBridge.goToBookmark("First", duration = 0.4))
    wtHostBridge.step(0.1)
    assertEquals(2.0, wtHostBridge.pose.x, 1e-5)
    assertEquals(4.0, wtHostBridge.pose.z, 1e-5)
    assertEquals(45.0, wtHostBridge.pose.yawDeg, 1e-5)
    assertEquals(-5.0, wtHostBridge.pose.pitchDeg, 1e-5)
  }

  @Test
  fun normalizedClampsOptionalFovDegAndLensShift() {
    val bm =
      XRLiveRuntimeSession.CameraBookmark.normalized(
        name = "Hero",
        position = doubleArrayOf(1.0, 0.0, 2.0),
        fovDeg = 180.0,
        lensShift = -0.9,
      )!!
    assertEquals(110.0, bm.fovDeg!!, 1e-9)
    assertEquals(-0.35, bm.lensShift!!, 1e-9)

    val wt = WalkthroughController()
    val shifts = mutableListOf<Double>()
    val fovs = mutableListOf<Double?>()
    wt.onLensShiftChanged = { shifts.add(it) }
    wt.onWalkFovChanged = { fovs.add(it) }
    wt.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark.normalized(
          name = "Shifted",
          position = doubleArrayOf(0.0, 0.0, 0.0),
          fovDeg = 27.0,
          lensShift = 0.18,
        )!!,
        XRLiveRuntimeSession.CameraBookmark.normalized(
          name = "Neutral",
          position = doubleArrayOf(2.0, 0.0, 0.0),
        )!!,
      )
    )
    assertEquals(true, wt.goToBookmark("Shifted"))
    assertEquals(27.0, wt.walkFov, 1e-6)
    assertEquals(0.18, wt.lensShift, 1e-6)
    assertEquals(0.18, shifts.last(), 1e-6)
    assertEquals(27.0, fovs.last()!!, 1e-6)
    assertEquals(true, wt.goToBookmark("Neutral"))
    assertEquals(0.0, wt.lensShift, 1e-6)
    assertEquals(0.0, shifts.last(), 1e-6)
  }

  @Test
  fun bookmarkDurationDefaultsToInstantAndClampsPositiveValues() {
    val wt = WalkthroughController()
    wt.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("A", 0.0, 0.0, 0.0, 0.0, 0.0),
        XRLiveRuntimeSession.CameraBookmark("B", 4.0, 0.0, 0.0, 0.0, 0.0),
      )
    )
    assertTrue(wt.goToBookmark("A"))
    // Already in walkthrough: omitted, <= 0, and non-finite durations cut immediately.
    assertTrue(wt.goToBookmark("B"))
    assertEquals(4.0, wt.pose.x, 1e-5)
    for (dur in listOf(0.0, -0.5, Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY)) {
      assertTrue(wt.goToBookmark("A"))
      assertTrue(wt.goToBookmark("B", duration = dur))
      assertEquals("duration=$dur should cut immediately", 4.0, wt.pose.x, 1e-5)
    }
    // Positive values clamp to [0.05, 4.0].
    assertTrue(wt.goToBookmark("A"))
    assertTrue(wt.goToBookmark("B", duration = 0.01))
    wt.step(0.025)
    assertTrue("tiny duration 0.01 should clamp to 0.05 (x=${wt.pose.x})", wt.pose.x > 0.0 && wt.pose.x < 4.0)
    wt.step(0.03)
    assertEquals(4.0, wt.pose.x, 1e-4)

    assertTrue(wt.goToBookmark("A"))
    assertTrue(wt.goToBookmark("B", duration = 10.0))
    repeat(40) { wt.step(0.05) }
    assertTrue("large duration 10 should clamp to 4.0 (2s ease-out x=${wt.pose.x})", wt.pose.x in 3.4..3.6)
    repeat(41) { wt.step(0.05) }
    assertEquals(4.0, wt.pose.x, 1e-4)
  }
}
