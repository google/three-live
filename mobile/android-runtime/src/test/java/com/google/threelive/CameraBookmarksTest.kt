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
 * Cross-platform parity tests for `scenes[activeScene].extras.threeLive.bookmarks`,
 * [BookmarkController], [XRLiveRuntimeSession.CameraBookmark.toOrbitPose], and
 * [WalkthroughController.goToPose].
 */
class CameraBookmarksTest {

  private val gltfWithBookmarks =
    """
    {
      "asset": {
        "version": "2.0",
        "extras": {
          "bookmarks": [
            {"name": "LegacyAsset", "eye": [9, 9, 9]}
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
              {"name": "LegacyScene", "eye": [8, 8, 8]}
            ],
            "xr": {
              "bookmarks": [
                {"name": "LegacyXr", "eye": [7, 7, 7]}
              ]
            },
            "threeLive": {
              "bookmarks": [
                {"name": "  Hero  ", "eye": [0, 2, 5], "target": [0, 1, 0], "fovDeg": 35, "lensShift": 0.1},
                {"name": "Entry", "mode": "walk", "eye": [0, 1.65, 5], "yawDeg": 0, "pitchDeg": -5, "eyeHeight": 1.65},
                {"name": "Aerial", "mode": "FLY", "eye": [4, 10, -2], "yawDeg": 90, "pitchDeg": -30},
                {"name": "hero", "eye": [1, 1, 1]},
                {"name": "BadMode", "mode": "teleport", "eye": [0, 1, 2]},
                {"name": "BadModeType", "mode": 42, "eye": [0, 1, 2]},
                {"name": "", "eye": [1, 2, 3]},
                {"name": "   ", "eye": [1, 2, 3]},
                {"name": "BadEyeShort", "eye": [1, 2]},
                {"name": "BadEyeLong", "eye": [1, 2, 3, 4]},
                {"name": "LegacyPosAlias", "position": [0, 0, 5]},
                {"name": "LegacyEyePosAlias", "eyePosition": [0, 1.65, 5]},
                {"name": "LegacyYawPitch", "eye": [0, 2, 2], "yaw": 45, "pitch": 15}
              ]
            }
          }
        }
      ],
      "nodes": [
        {"name": "Floor"},
        {"name": "NodeMarker", "translation": [1, 2, 3], "extras": {"bookmark": {"name": "LegacyNode", "eye": [1, 2, 3]}}}
      ]
    }
    """
      .trimIndent()

  @Test
  fun parsesStrictlyThreeLiveBookmarksAndRejectsLegacyAndInvalid() {
    val session = XRLiveRuntimeSession(gltfWithBookmarks)
    assertEquals(4, session.cameraBookmarks.size)

    val hero = session.cameraBookmarks[0]
    assertEquals("Hero", hero.name)
    assertEquals(BookmarkMode.ORBIT, hero.mode)
    assertEquals(0.0, hero.eyeX, 1e-9)
    assertEquals(2.0, hero.eyeY, 1e-9)
    assertEquals(5.0, hero.eyeZ, 1e-9)
    assertEquals(0.0, hero.targetX!!, 1e-9)
    assertEquals(1.0, hero.targetY!!, 1e-9)
    assertEquals(0.0, hero.targetZ!!, 1e-9)
    assertEquals(35.0, hero.fovDeg!!, 1e-9)
    assertEquals(0.1, hero.lensShift!!, 1e-9)

    val entry = session.cameraBookmarks[1]
    assertEquals("Entry", entry.name)
    assertEquals(BookmarkMode.WALK, entry.mode)
    // Eye position must NOT subtract 1.65 during parsing.
    assertEquals(1.65, entry.eyeY, 1e-9)
    assertEquals(1.65, entry.eyeHeight!!, 1e-9)
    assertEquals(0.0, entry.yawDeg!!, 1e-9)
    assertEquals(-5.0, entry.pitchDeg!!, 1e-9)

    val aerial = session.cameraBookmarks[2]
    assertEquals("Aerial", aerial.name)
    assertEquals(BookmarkMode.FLY, aerial.mode)
    assertEquals(10.0, aerial.eyeY, 1e-9)

    val legacyYawPitch = session.cameraBookmarks[3]
    assertEquals("LegacyYawPitch", legacyYawPitch.name)
    assertNull(legacyYawPitch.yawDeg)
    assertNull(legacyYawPitch.pitchDeg)
  }

  @Test
  fun parsesActiveSceneOnlyAndClipsNameAndClampsFields() {
    val longName = "A".repeat(150)
    val gltf =
      """
      {
        "scene": 1,
        "scenes": [
          {"extras": {"threeLive": {"bookmarks": [{"name": "Scene0", "eye": [0, 0, 0]}]}}},
          {
            "extras": {
              "threeLive": {
                "bookmarks": [
                  {
                    "name": "  $longName  ",
                    "eye": [1, 2, 3],
                    "pitchDeg": -120,
                    "eyeHeight": 9.5,
                    "fovDeg": 180,
                    "lensShift": -0.9
                  },
                  {
                    "name": "LowClamp",
                    "eye": [0, 0, 0],
                    "pitchDeg": 95,
                    "eyeHeight": 0.01,
                    "fovDeg": 5,
                    "lensShift": 0.8
                  }
                ]
              }
            }
          }
        ]
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession(gltf)
    assertEquals(2, session.cameraBookmarks.size)
    val first = session.cameraBookmarks[0]
    assertEquals(120, first.name.length)
    assertEquals(-85.0, first.pitchDeg!!, 1e-9)
    assertEquals(4.0, first.eyeHeight!!, 1e-9)
    assertEquals(110.0, first.fovDeg!!, 1e-9)
    assertEquals(-0.35, first.lensShift!!, 1e-9)

    val second = session.cameraBookmarks[1]
    assertEquals(85.0, second.pitchDeg!!, 1e-9)
    assertEquals(0.2, second.eyeHeight!!, 1e-9)
    assertEquals(12.0, second.fovDeg!!, 1e-9)
    assertEquals(0.35, second.lensShift!!, 1e-9)
  }

  @Test
  fun deduplicatesCaseInsensitivelyAndCapsAt64() {
    val controller = BookmarkController()
    val raw =
      listOf(
        XRLiveRuntimeSession.CameraBookmark("Alpha", BookmarkMode.ORBIT, 1.0, 2.0, 3.0),
        XRLiveRuntimeSession.CameraBookmark("ALPHA", BookmarkMode.WALK, 9.0, 9.0, 9.0),
      ) + (1..80).map { i -> XRLiveRuntimeSession.CameraBookmark("View$i", BookmarkMode.ORBIT, i.toDouble(), 0.0, 0.0) }
    controller.setBookmarks(raw)
    assertEquals(64, controller.getBookmarks().size)
    assertEquals("Alpha", controller.getBookmarks()[0].name)
    assertEquals(BookmarkMode.ORBIT, controller.getBookmarks()[0].mode)
    assertEquals("View1", controller.getBookmarks()[1].name)
    assertEquals("View63", controller.getBookmarks()[63].name)
  }

  @Test
  fun toOrbitPoseHandlesExplicitTargetYawPitchAndDefaultOrigin() {
    // Explicit target
    val explicit =
      XRLiveRuntimeSession.CameraBookmark(
        name = "Front",
        mode = BookmarkMode.ORBIT,
        eyeX = 0.0,
        eyeY = 1.0,
        eyeZ = 5.0,
        targetX = 0.0,
        targetY = 1.0,
        targetZ = 1.0,
      )
    val p1 = explicit.toOrbitPose()
    assertEquals(0.0, p1.targetX, 1e-9)
    assertEquals(1.0, p1.targetY, 1e-9)
    assertEquals(1.0, p1.targetZ, 1e-9)
    assertEquals(0.0, p1.thetaDeg, 1e-9)
    assertFalse(p1.thetaDeg.toBits() == (-0.0).toBits())
    assertEquals(90.0, p1.phiDeg, 1e-9)
    assertEquals(4.0, p1.distance, 1e-9)

    // Derived from yawDeg/pitchDeg at distance 1.0 (yaw=90 -> looking -X -> eye is +X from target)
    val fromAngles =
      XRLiveRuntimeSession.CameraBookmark(
        name = "Yaw90",
        mode = BookmarkMode.ORBIT,
        eyeX = 2.0,
        eyeY = 3.0,
        eyeZ = 4.0,
        yawDeg = 90.0,
        pitchDeg = 0.0,
      )
    val p2 = fromAngles.toOrbitPose()
    assertEquals(1.0, p2.targetX, 1e-6)
    assertEquals(3.0, p2.targetY, 1e-6)
    assertEquals(4.0, p2.targetZ, 1e-6)
    assertEquals(90.0, p2.thetaDeg, 1e-6)
    assertEquals(90.0, p2.phiDeg, 1e-6)
    assertEquals(1.0, p2.distance, 1e-6)

    // Default origin when neither target nor yaw/pitch is set; coincident clamps distance to 0.05
    val atOrigin = XRLiveRuntimeSession.CameraBookmark("Origin", BookmarkMode.ORBIT, 0.0, 0.0, 0.0)
    val p3 = atOrigin.toOrbitPose()
    assertEquals(0.0, p3.targetX, 1e-9)
    assertEquals(0.0, p3.targetY, 1e-9)
    assertEquals(0.0, p3.targetZ, 1e-9)
    assertEquals(0.05, p3.distance, 1e-9)
    assertEquals(90.0, p3.phiDeg, 1e-9)
  }

  @Test
  fun bookmarkControllerDispatchesOrbitWalkFlyAndOrdersCrossModeTransitions() {
    val wt = WalkthroughController()
    wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)

    val events = mutableListOf<String>()
    wt.onWalkFovChanged = { fov -> events.add("fov:$fov") }

    val bc = BookmarkController(walkthroughController = wt)
    var lastOrbitPose: OrbitBookmarkPose? = null
    var lastOrbitDuration = -1.0
    var lastOrbitFov: Double? = null
    var lastOrbitShift = -99.0
    bc.onApplyOrbitPose = { pose, fov, shift, duration ->
      events.add("orbit:mode=${wt.mode}:dur=$duration")
      lastOrbitPose = pose
      lastOrbitFov = fov
      lastOrbitShift = shift
      lastOrbitDuration = duration
    }
    val changed = mutableListOf<Pair<Int, String>>()
    bc.onBookmarkChanged = { idx, bm -> changed.add(idx to bm.name) }

    bc.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("OrbitA", BookmarkMode.ORBIT, 0.0, 2.0, 4.0, 0.0, 0.0, 0.0, fovDeg = 40.0, lensShift = 0.15),
        XRLiveRuntimeSession.CameraBookmark("WalkB", BookmarkMode.WALK, 1.0, 2.0, 3.0, targetX = 1.0, targetY = 2.0, targetZ = -2.0, eyeHeight = 1.6),
        XRLiveRuntimeSession.CameraBookmark("FlyC", BookmarkMode.FLY, 5.0, 12.0, 5.0, yawDeg = 180.0, pitchDeg = -20.0),
      )
    )
    assertNull(bc.activeBookmarkIndex)
    assertNull(bc.activeBookmark)

    // Orbit -> Orbit preserves clamped duration.
    assertTrue(bc.goToBookmark("orbita", duration = 0.5))
    assertEquals(0, bc.activeBookmarkIndex)
    assertEquals("OrbitA", bc.activeBookmark?.name)
    assertNotNull(lastOrbitPose)
    assertEquals(40.0, lastOrbitFov!!, 1e-9)
    assertEquals(0.15, lastOrbitShift, 1e-9)
    assertEquals(0.5, lastOrbitDuration, 1e-9)

    // Orbit -> Walk switches to WALKTHROUGH, cuts immediately, applies eyeHeight & target look.
    assertTrue(bc.goToBookmark("WalkB", duration = 1.0))
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wt.mode)
    assertEquals(1.0, wt.pose.x, 1e-6)
    assertEquals(0.4, wt.pose.y, 1e-6) // 2.0 - 1.6
    assertEquals(3.0, wt.pose.z, 1e-6)
    assertEquals(1.6, wt.config.eyeHeight, 1e-6)
    assertEquals(0.0, wt.pose.yawDeg, 1e-5)
    assertEquals(0.0, wt.pose.pitchDeg, 1e-5)

    // Walk -> Fly switches to FLY and cuts immediately.
    assertTrue(bc.goToBookmark(2, duration = 0.8))
    assertEquals(WalkthroughNavigationMode.FLY, wt.mode)
    assertEquals(5.0, wt.pose.x, 1e-6)
    assertEquals(12.0 - wt.config.eyeHeight, wt.pose.y, 1e-6)
    assertEquals(180.0, wt.pose.yawDeg, 1e-5)
    assertEquals(-20.0, wt.pose.pitchDeg, 1e-5)

    // Fly -> Orbit must exit walkthrough to ORBIT *before* invoking onApplyOrbitPose, and force duration 0.0.
    events.clear()
    assertTrue(bc.goToBookmark(0, duration = 1.2))
    assertEquals(WalkthroughNavigationMode.ORBIT, wt.mode)
    assertEquals(0.0, lastOrbitDuration, 1e-9)
    val fovIdx = events.indexOf("fov:null")
    val orbitIdx = events.indexOf("orbit:mode=ORBIT:dur=0.0")
    assertTrue("Expected walkthrough exit before orbit apply: $events", fovIdx in 0 until orbitIdx)
    assertEquals(listOf(0 to "OrbitA", 1 to "WalkB", 2 to "FlyC", 0 to "OrbitA"), changed)
  }

  @Test
  fun nextAndPrevWrapAndMissingWalkthroughControllerReturnsFalseWithoutMutation() {
    val bcNoWt = BookmarkController()
    bcNoWt.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("Orbit0", BookmarkMode.ORBIT, 0.0, 1.0, 3.0),
        XRLiveRuntimeSession.CameraBookmark("Walk1", BookmarkMode.WALK, 0.0, 1.65, 3.0),
        XRLiveRuntimeSession.CameraBookmark("Fly2", BookmarkMode.FLY, 0.0, 5.0, 3.0),
      )
    )
    assertFalse(bcNoWt.goToBookmark("Walk1"))
    assertFalse(bcNoWt.goToBookmark("Fly2"))
    assertNull(bcNoWt.activeBookmarkIndex)
    assertTrue(bcNoWt.goToBookmark("Orbit0"))
    assertEquals(0, bcNoWt.activeBookmarkIndex)
    // Failing walk transition keeps previous activeBookmarkIndex intact.
    assertFalse(bcNoWt.goToBookmark("Walk1"))
    assertEquals(0, bcNoWt.activeBookmarkIndex)

    // Wrapping with prevBookmark / nextBookmark
    val bc = BookmarkController()
    assertFalse(bc.nextBookmark())
    assertFalse(bc.prevBookmark())
    bc.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark("A", BookmarkMode.ORBIT, 0.0, 0.0, 1.0),
        XRLiveRuntimeSession.CameraBookmark("B", BookmarkMode.ORBIT, 0.0, 0.0, 2.0),
        XRLiveRuntimeSession.CameraBookmark("C", BookmarkMode.ORBIT, 0.0, 0.0, 3.0),
      )
    )
    // prevBookmark from null starts at n - 1
    assertTrue(bc.prevBookmark())
    assertEquals(2, bc.activeBookmarkIndex)
    // nextBookmark wraps 2 -> 0
    assertTrue(bc.nextBookmark())
    assertEquals(0, bc.activeBookmarkIndex)
    assertTrue(bc.nextBookmark())
    assertEquals(1, bc.activeBookmarkIndex)
    assertTrue(bc.prevBookmark())
    assertEquals(0, bc.activeBookmarkIndex)
    assertTrue(bc.prevBookmark())
    assertEquals(2, bc.activeBookmarkIndex)

    // nextBookmark from null starts at 0
    bc.clear()
    assertNull(bc.activeBookmarkIndex)
    assertTrue(bc.getBookmarks().isEmpty())
    bc.setBookmarks(listOf(XRLiveRuntimeSession.CameraBookmark("Only", BookmarkMode.ORBIT, 0.0, 0.0, 1.0)))
    assertTrue(bc.nextBookmark())
    assertEquals(0, bc.activeBookmarkIndex)
    assertFalse(bc.goToBookmark("Missing"))
    assertFalse(bc.goToBookmark(99))
  }

  @Test
  fun walkthroughGoToPoseValidationTargetDerivationFovLensShiftAndDurationClamping() {
    val wt = WalkthroughController()
    // Reject ORBIT mode.
    assertFalse(wt.goToPose(0.0, 1.68, 0.0, mode = WalkthroughNavigationMode.ORBIT))

    val shifts = mutableListOf<Double>()
    val fovs = mutableListOf<Double?>()
    wt.onLensShiftChanged = { shifts.add(it) }
    wt.onWalkFovChanged = { fovs.add(it) }

    // Target derivation (+X -> yaw -90, pitch 0).
    assertTrue(
      wt.goToPose(
        eyeX = 0.0,
        eyeY = 1.68,
        eyeZ = 0.0,
        targetX = 5.0,
        targetY = 1.68,
        targetZ = 0.0,
        fovDeg = 27.0,
        lensShift = 0.18,
      )
    )
    assertEquals(-90.0, wt.pose.yawDeg, 1e-5)
    assertEquals(0.0, wt.pose.pitchDeg, 1e-5)
    assertEquals(27.0, wt.walkFov, 1e-6)
    assertEquals(0.18, wt.lensShift, 1e-6)
    assertEquals(0.18, shifts.last(), 1e-6)
    assertEquals(27.0, fovs.last()!!, 1e-6)

    // Omitting lensShift resets to 0.0.
    assertTrue(wt.goToPose(eyeX = 4.0, eyeY = 1.68, eyeZ = 0.0, yawDeg = 0.0, pitchDeg = 0.0))
    assertEquals(4.0, wt.pose.x, 1e-5)
    assertEquals(0.0, wt.lensShift, 1e-6)
    assertEquals(0.0, shifts.last(), 1e-6)

    // <= 0 and non-finite durations cut immediately.
    for (dur in listOf(0.0, -0.5, Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY)) {
      assertTrue(wt.goToPose(0.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0))
      assertTrue(wt.goToPose(4.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0, duration = dur))
      assertEquals("duration=$dur should cut immediately", 4.0, wt.pose.x, 1e-5)
    }

    // Positive values clamp to [0.05, 4.0].
    assertTrue(wt.goToPose(0.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0))
    assertTrue(wt.goToPose(4.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0, duration = 0.01))
    wt.step(0.025)
    assertTrue("tiny duration 0.01 should clamp to 0.05 (x=${wt.pose.x})", wt.pose.x > 0.0 && wt.pose.x < 4.0)
    wt.step(0.03)
    assertEquals(4.0, wt.pose.x, 1e-4)

    assertTrue(wt.goToPose(0.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0))
    assertTrue(wt.goToPose(4.0, 1.68, 0.0, yawDeg = 0.0, pitchDeg = 0.0, duration = 10.0))
    repeat(40) { wt.step(0.05) }
    assertTrue("large duration 10 should clamp to 4.0 (x=${wt.pose.x})", wt.pose.x in 3.4..3.6)
    repeat(41) { wt.step(0.05) }
    assertEquals(4.0, wt.pose.x, 1e-4)
  }

  @Test
  fun orbitToWalkAndFlyHandoffSeedingDoesNotSeedFromSessionBookmarks() {
    val session = XRLiveRuntimeSession(gltfWithBookmarks)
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
    repeat(4) { i -> orbit.step(0.25, 1000L + i * 250L) }

    val wt = WalkthroughController(session)
    wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(90.0, wt.pose.yawDeg, 0.5)
    assertEquals(0.0, wt.pose.pitchDeg, 1e-5)

    // goToPose initializes pose so subsequent ORBIT -> WALKTHROUGH does not overwrite it.
    assertTrue(wt.goToPose(0.0, 1.68, 5.0, yawDeg = 135.0, pitchDeg = -8.0))
    wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH, fromOrbit = orbit)
    assertEquals(135.0, wt.pose.yawDeg, 1e-5)
    assertEquals(-8.0, wt.pose.pitchDeg, 1e-5)
  }

  @Test
  fun auditEdgeCasesNullModeTargetNonPositiveRangesCrouchGroundedAndOrbitPhi() {
    // HM1: explicit null mode, null target, or malformed target are rejected.
    val gltf =
      """
      {
        "scene": 0,
        "scenes": [{
          "extras": {
            "threeLive": {
              "bookmarks": [
                {"name": "NullMode", "mode": null, "eye": [0, 1, 2]},
                {"name": "NullTarget", "eye": [0, 1, 2], "target": null},
                {"name": "ShortTarget", "eye": [0, 1, 2], "target": [0, 1]},
                {"name": "Valid", "eye": [0, 1, 2], "eyeHeight": 0, "fovDeg": -10, "lensShift": -0.0}
              ]
            }
          }
        }]
      }
      """.trimIndent()
    val session = XRLiveRuntimeSession(gltf)
    assertEquals(listOf("Valid"), session.cameraBookmarks.map { it.name })
    val valid = session.cameraBookmarks[0]
    // HM3: non-positive eyeHeight/fovDeg are ignored (null), not clamped.
    assertNull(valid.eyeHeight)
    assertNull(valid.fovDeg)
    // HM10: -0.0 lensShift normalized to +0.0.
    assertEquals(0.0.toBits(), valid.lensShift!!.toBits())

    // HM1 in CameraBookmark.normalized: malformed non-null target returns null.
    assertNull(
      XRLiveRuntimeSession.CameraBookmark.normalized("Bad", doubleArrayOf(0.0, 0.0, 0.0), target = doubleArrayOf(1.0, 2.0))
    )
    assertNull(
      XRLiveRuntimeSession.CameraBookmark.normalized("BadNaN", doubleArrayOf(0.0, 0.0, 0.0), target = doubleArrayOf(1.0, Double.NaN, 0.0))
    )
    val negShiftBm =
      XRLiveRuntimeSession.CameraBookmark.normalized("NegZero", doubleArrayOf(0.0, 0.0, 0.0), eyeHeight = -1.0, fovDeg = 0.0, lensShift = -0.0)!!
    assertNull(negShiftBm.eyeHeight)
    assertNull(negShiftBm.fovDeg)
    assertEquals(0.0.toBits(), negShiftBm.lensShift!!.toBits())

    // HM5: toOrbitPose uses rawDist for phiDeg when rawDist < 0.05 (e.g. directly above target).
    val aboveClose =
      XRLiveRuntimeSession.CameraBookmark("Above", BookmarkMode.ORBIT, 0.0, 1.02, 0.0, 0.0, 1.0, 0.0).toOrbitPose()
    assertEquals(0.05, aboveClose.distance, 1e-9)
    assertEquals(0.0, aboveClose.phiDeg, 1e-6)
    assertEquals(0.0, aboveClose.thetaDeg, 1e-6)

    // Blocker: NaN / -0.0 lensShift in goToPose never produces NaN or -0.0.
    val wt = WalkthroughController()
    assertTrue(wt.goToPose(0.0, 1.68, 0.0, lensShift = 0.2))
    assertEquals(0.2, wt.lensShift, 1e-9)
    assertTrue(wt.goToPose(0.0, 1.68, 0.0, lensShift = Double.NaN))
    assertEquals(0.0.toBits(), wt.lensShift.toBits())
    assertTrue(wt.goToPose(0.0, 1.68, 0.0, lensShift = -0.0))
    assertEquals(0.0.toBits(), wt.lensShift.toBits())

    // HM3: eyeHeight <= 0 ignored in goToPose.
    val origEyeH = wt.config.eyeHeight
    assertTrue(wt.goToPose(0.0, 2.0, 0.0, eyeHeight = 0.0))
    assertEquals(origEyeH, wt.config.eyeHeight, 1e-9)
    assertTrue(wt.goToPose(0.0, 2.0, 0.0, eyeHeight = -2.0))
    assertEquals(origEyeH, wt.config.eyeHeight, 1e-9)

    // HM4: crouching uses crouchHeight in WALKTHROUGH, standing eyeHeight when transitioning WALK -> FLY.
    wt.pose.crouching = true
    assertTrue(wt.goToPose(0.0, 1.5, 0.0, mode = WalkthroughNavigationMode.WALKTHROUGH))
    assertEquals(1.5 - wt.config.crouchHeight, wt.pose.y, 1e-9)
    assertEquals(1.5, wt.pose.eyePosition()[1], 1e-9)
    assertTrue(wt.goToPose(0.0, 3.0, 0.0, mode = WalkthroughNavigationMode.FLY))
    assertEquals(3.0 - wt.config.eyeHeight, wt.pose.y, 1e-9)
    assertEquals(3.0, wt.pose.eyePosition()[1], 1e-9)
    // HM9: grounded is false in FLY and true when jumping FLY -> WALKTHROUGH.
    assertFalse(wt.pose.grounded)
    assertTrue(wt.goToPose(0.0, 1.68, 0.0, mode = WalkthroughNavigationMode.WALKTHROUGH))
    assertTrue(wt.pose.grounded)
  }
}
