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

    // Instant jump by case-insensitive name.
    assertTrue(wt.goToBookmark("entry", instant = true))
    assertEquals(0, wt.activeBookmarkIndex)
    assertEquals(5.0, wt.pose.z, 1e-5)
    assertEquals(-5.0, wt.pose.pitchDeg, 1e-5)

    // Smooth glide by index interpolates position, yaw, and pitch.
    assertTrue(wt.goToBookmark(1, instant = false, duration = 0.4))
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
    assertTrue(wt.goToBookmark("Roof", instant = true))
    assertEquals(6.0, wt.pose.y, 1e-5)
  }
}
