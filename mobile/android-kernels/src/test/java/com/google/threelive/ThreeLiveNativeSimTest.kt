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

import java.lang.ref.WeakReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Needs a desktop build of the library: run `bash scripts/build_host_kernels.sh` first. */
class ThreeLiveNativeSimTest {
  private val scene =
    """{"floorY":0,"bodies":[
      {"name":"Ball","pos":[0,2,0],"half":[0.25,0.25,0.25],"xr":{"rigidBody":true}},
      {"name":"Hero","pos":[3,0,0],"half":[0.25,0.5,0.25],"center":[0,0.5,0],"xr":{"character":true}}
    ]}"""

  @Before
  fun needsLibrary() {
    val required = System.getenv("THREE_LIVE_REQUIRE_NATIVE") == "1"
    if (!required) assumeTrue("desktop library not built", ThreeLiveKernels.ensureLoaded())
    assertTrue("desktop library is missing or out of date", ThreeLiveNativeSim.isAvailable)
  }

  @Test
  fun stepsBodiesInTheSharedBuffer() {
    val sim = ThreeLiveNativeSim.create(scene, 2)!!
    val ball = sim.bodyAt(0)
    val hero = sim.bodyAt(1)
    assertEquals(2.0, sim.get(ball + ThreeLiveNativeSim.POS + 1), 0.0)
    sim.put(ThreeLiveNativeSim.MOVE_X, 1.0)
    var hits = 0
    repeat(60) {
      for (e in 0 until sim.step(1.0 / 60)) {
        val kind = sim.get(sim.eventAt(e) + ThreeLiveNativeSim.EVENT_KIND).toInt()
        if (kind == ThreeLiveNativeSim.KIND_COLLISION) hits++
      }
    }
    assertEquals(1000.0, sim.get(ThreeLiveNativeSim.TIME_MS), 1e-6)
    assertTrue("the ball fell", sim.get(ball + ThreeLiveNativeSim.POS + 1) < 1.5)
    assertTrue("the ball hit the ground", hits > 0)
    assertTrue("the character walked", sim.get(hero + ThreeLiveNativeSim.POS) > 4.0)
    assertTrue(sim.impulse(0, 3.0, 0.0, 0.0))
    assertFalse(sim.impulse(1, 3.0, 0.0, 0.0))
    assertEquals(3.0, sim.get(ball + ThreeLiveNativeSim.VEL), 1e-9)
    assertEquals(0, sim.reset())
    assertEquals(2.0, sim.get(ball + ThreeLiveNativeSim.POS + 1), 0.0)
    sim.dispose()
  }

  @Test
  fun callsAfterDisposeDoNothing() {
    val sim = ThreeLiveNativeSim.create(scene, 2)!!
    sim.dispose()
    sim.dispose()
    assertEquals(ThreeLiveNativeLayer.ERR_HANDLE, sim.step(0.1))
    assertEquals(ThreeLiveNativeLayer.ERR_HANDLE, sim.reset())
    assertFalse(sim.impulse(0, 1.0, 0.0, 0.0))
    assertEquals(2.0, sim.get(sim.bodyAt(0) + 1), 0.0)
  }

  @Test
  fun refusesScenesItCannotRun() {
    assertNull(ThreeLiveNativeSim.create("{", 0))
    val guide = """{"bodies":[{"name":"Guide","pos":[0,0,0],"xr":{"agent":"wander"}}]}"""
    assertNull(ThreeLiveNativeSim.create(guide, 1))
  }

  @Test
  fun worldsThatAreNoLongerUsedAreFreed() {
    val forgotten = WeakReference(ThreeLiveNativeSim.create(scene, 2))
    for (i in 0 until 50) {
      System.gc()
      if (forgotten.get() == null) break
      Thread.sleep(10)
    }
    assertNull(forgotten.get())
    // Loading many more scenes frees the forgotten ones along the way.
    repeat(500) { assertNotNull(ThreeLiveNativeSim.create(scene, 2)) }
  }
}
