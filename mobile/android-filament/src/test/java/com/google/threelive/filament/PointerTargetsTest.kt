// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package com.google.threelive.filament

import com.google.threelive.XRLiveSceneCoreHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PointerTargetsTest {
  private val origin = doubleArrayOf(0.0, 0.0, 5.0)
  private val dir = doubleArrayOf(0.0, 0.0, -1.0)

  /** A pane at z = 2, a ball at z = 0, and a wall at z = -3, all on the ray, keyed by entity. */
  private val entityToNode = mapOf(12 to 2, 10 to 0, 11 to 1)
  private val boxes =
    mapOf(
      10 to doubleArrayOf(-1.0, -1.0, 1.95, 1.0, 1.0, 2.05),
      11 to doubleArrayOf(-0.1, -0.1, -0.1, 0.1, 0.1, 0.1),
      12 to doubleArrayOf(-2.0, -2.0, -3.1, 2.0, 2.0, -3.0),
    )

  private fun targets(paneXr: String) =
    PointerTargets(
      XRLiveSceneCoreHelper.parseNodeTraitsFromGltfJson(
        """{"nodes": [
          {"name": "Pane", "extras": {"xr": $paneXr}},
          {"name": "Ball", "extras": {"xr": {"physics": "dynamic"}}},
          {"name": "Wall"}
        ]}"""
      )
    )

  private fun hit(targets: PointerTargets) =
    targets.nearest(entityToNode) { entity, _, _ ->
      ThreeLiveFilamentRenderer.rayBoxEntry(origin, dir, boxes.getValue(entity))
    }

  @Test
  fun rayPassesThroughAPointerEventsNonePaneToTheBall() {
    val t = targets("""{"collider": false, "pointerEvents": "none"}""")
    assertFalse(t.accepts(0))
    assertTrue(t.accepts(1))
    assertTrue(t.accepts(2))
    val (node, distance) = hit(t)!!
    assertEquals(1, node)
    assertEquals(4.9, distance, 1e-9)
  }

  @Test
  fun rayStopsAtAnOrdinaryPane() {
    assertEquals(0, hit(targets("""{"collider": false}"""))!!.first)
  }

  @Test
  fun deeplyNestedExtrasStillHonorPointerEventsNone() {
    // Valid JSON, but nested past MiniJson's depth cap, so trait parsing
    // takes the legacy scanner. The pane must stay unpickable either way.
    var pad = "{\"leaf\": 1}"
    repeat(70) { pad = "{\"a\": $pad}" }
    val t =
      PointerTargets(
        XRLiveSceneCoreHelper.parseNodeTraitsFromGltfJson(
          """{"scenes": [{"nodes": [0, 1]}], "nodes": [
            {"name": "Pane", "extras": {"xr": {"pointerEvents": "none"}, "pad": $pad}},
            {"name": "Ball", "extras": {"xr": {"physics": "dynamic"}}}
          ]}"""
        )
      )
    assertFalse(t.accepts(0))
    assertTrue(t.accepts(1))
  }

  @Test
  fun emptyTraitsAcceptAllNodes() {
    val t = PointerTargets(emptyList())
    assertTrue(t.accepts(0))
    assertEquals(0 to 1.0, t.nearest(mapOf(10 to 0)) { _, _, _ -> 1.0 })
  }

  @Test
  fun nothingBehindThePaneIsAMiss() {
    val t = targets("""{"pointerEvents": "none"}""")
    assertNull(t.nearest(mapOf(10 to 0)) { _, _, _ -> 1.0 })
  }
}
