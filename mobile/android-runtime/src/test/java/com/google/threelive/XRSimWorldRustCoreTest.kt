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

import java.util.Random
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/**
 * Runs every [XRSimWorldTest], goldens included, on the shared Rust core, and checks what is
 * particular to it. Needs `bash scripts/build_host_kernels.sh` first.
 */
class XRSimWorldRustCoreTest : XRSimWorldTest() {
  private val head = XRPose(floatArrayOf(0f, 1.6f, 4f), floatArrayOf(0f, 0f, 0f, 1f))

  @Before
  fun useRust() {
    val required = System.getenv("THREE_LIVE_REQUIRE_NATIVE") == "1"
    if (!required) assumeTrue("desktop library not built", ThreeLiveKernels.ensureLoaded())
    assertTrue("desktop library is missing or out of date", ThreeLiveNativeSim.isAvailable)
    XRSimWorld.useRustCore = true
  }

  @After
  fun useKotlin() {
    XRSimWorld.useRustCore = false
  }

  private fun scene(name: String): String {
    val dir =
      listOfNotNull(System.getenv("THREE_LIVE_GOLDEN_DIR"), "testdata/golden", "../../testdata/golden")
        .map { java.io.File(it, name) }
        .first { it.isFile }
    return MiniJson.stringify(MiniJson.parseObjectOrNull(dir.readText())!!["gltf"])
  }

  private fun open(json: String, rust: Boolean): XRSimWorld {
    XRSimWorld.useRustCore = rust
    return XRSimWorld(XRLiveRuntimeSession(json), json)
  }

  private fun assertSame(message: String, a: XRSimWorld, b: XRSimWorld) {
    for ((x, y) in a.bodies.zip(b.bodies)) {
      assertArrayEquals("$message ${x.name} pos", x.pos, y.pos, 1e-9)
      assertArrayEquals("$message ${x.name} rot", x.rot, y.rot, 1e-9)
      assertArrayEquals("$message ${x.name} vel", x.vel, y.vel, 1e-9)
      assertEquals("$message ${x.name} yaw", x.yaw, y.yaw, 1e-9)
    }
  }

  @Test
  fun goldenScenesUseTheCoreUnlessTheyNeedKotlin() {
    for ((name, rust) in
      listOf(
        "joints" to true,
        "rigid_body" to true,
        "character" to true,
        "zones" to true,
        "visuals" to false, // Hits and spawners.
      )) {
      val w = open(scene("sim_${name}_scene.json"), rust = true)
      w.step(1.0 / 60, head)
      assertEquals(name, rust, w.core != null)
    }
  }

  @Test
  fun handsARunningSceneOverToKotlin() {
    for (name in listOf("joints", "rigid_body", "zones")) {
      val json = scene("sim_${name}_scene.json")
      val kotlin = open(json, rust = false)
      val mixed = open(json, rust = true)
      val zoneEvents = List(2) { ArrayList<String>() }
      for ((i, w) in listOf(kotlin, mixed).withIndex()) {
        w.listener =
          object : XRSimWorld.Listener {
            override fun onSimEvent(type: String, detail: Map<String, Any?>) {
              if (type.startsWith("xrzone")) zoneEvents[i] += "$type $detail"
            }
          }
        w.moveZ = 1.0
      }
      repeat(70) { for (w in listOf(kotlin, mixed)) w.step(1.0 / 60, head) }
      assertNotNull(mixed.core)
      assertSame("$name before", kotlin, mixed)
      // Hits need the Kotlin code. Nothing here has integrity, so they change nothing else.
      for (w in listOf(kotlin, mixed)) w.hitMode = "contact"
      repeat(200) { for (w in listOf(kotlin, mixed)) w.step(1.0 / 60, head) }
      assertNull(mixed.core)
      assertSame("$name after", kotlin, mixed)
      assertEquals(zoneEvents[0], zoneEvents[1])
    }
  }

  @Test
  fun hostsCanMoveBodiesBetweenSteps() {
    val json = scene("sim_rigid_body_scene.json")
    val worlds = listOf(open(json, rust = false), open(json, rust = true))
    for (w in worlds) {
      repeat(30) { w.step(1.0 / 60, head) }
      val box = w.body("Box")!!
      box.pos = doubleArrayOf(5.0, 3.0, 5.0)
      box.vel[1] = 4.0
      w.body("BallB")!!.hidden = true
      w.body("Drum")!!.yaw = 1.0
      repeat(30) { w.step(1.0 / 60, head) }
      assertTrue(box.pos[1] > 3.0)
    }
    assertNotNull(worlds[1].core)
    assertSame("moved", worlds[0], worlds[1])
  }

  @Test
  fun arraysReadBeforeAStepKeepTheirValues() {
    val w = open(scene("sim_rigid_body_scene.json"), rust = true)
    w.step(1.0 / 60, head)
    val before = w.body("Box")!!.pos
    val y = before[1]
    repeat(10) { w.step(1.0 / 60, head) }
    assertEquals(y, before[1], 0.0)
    assertTrue(w.body("Box")!!.pos[1] < y)
  }

  @Test
  fun restartingFromAListenerDropsEventsOfTheOldRun() {
    val w = open(scene("sim_zones_scene.json"), rust = true)
    var events = 0
    w.listener =
      object : XRSimWorld.Listener {
        override fun onSimEvent(type: String, detail: Map<String, Any?>) {
          events++
          w.reset()
        }
      }
    while (events == 0) w.step(1.0 / 12, head)
    assertEquals(1, events)
    assertEquals(0.0, w.timeMs, 0.0)
    assertArrayEquals(w.body("Dropped")!!.initPos, w.body("Dropped")!!.pos, 0.0)
  }

  /** Everything a world reports to its host, in order. */
  private class Log : XRSimWorld.Listener {
    val lines = ArrayList<Pair<String, Map<String, Any?>>>()

    override fun onSimEvent(type: String, detail: Map<String, Any?>) {
      lines += type to detail
    }

    override fun onCharacterClip(clipName: String) {
      lines += "clip $clipName" to emptyMap()
    }
  }

  /** Something an app or a person might do between frames, to apply to both worlds alike. */
  private fun change(random: Random, bodies: Int): (XRSimWorld) -> Unit {
    val i = random.nextInt(bodies)
    val axis = random.nextInt(3)
    val a = random.nextDouble() * 2 - 1
    val b = random.nextDouble() * 2 - 1
    val on = random.nextBoolean()
    return when (random.nextInt(18)) {
      0,
      1,
      2 -> { w ->
          w.moveX = a
          w.moveZ = b
        }
      3 -> { w -> w.sprint = on }
      4 -> { w -> w.jump() }
      5,
      6 -> { w ->
          RigidBodyPhysics.applyImpulse(w, w.bodies[i], doubleArrayOf(a * 4, 3.0, b * 4))
        }
      7 -> { w ->
          w.characterMode = listOf(null, "first-person", "top-down", "fixed", "none")[i % 5]
        }
      8 -> { w -> w.characterSpeed = if (on) 3 + a else null }
      9 -> { w -> w.characterJump = if (on) 5 + a else null }
      10 -> { w -> w.characterCamera = if (on) "on-input" else "immediate" }
      11 -> { w -> w.rigidBodyEnabled = on }
      12 -> { w -> w.bodies[i].pos = doubleArrayOf(a * 3, 2 + b, a + b) }
      13 -> { w -> w.bodies[i].pos[axis] += a / 2 }
      14 -> { w -> w.bodies[i].vel[axis] = a * 3 }
      15 -> { w -> w.bodies[i].yaw = a * 3 }
      16 -> { w -> w.bodies[i].hidden = on }
      else -> { w -> if (a > 0.7) w.reset() else w.bodies[i].rot[axis] = b / 10 }
    }
  }

  private fun near(a: Any?, b: Any?): Boolean =
    when {
      a is Number && b is Number -> Math.abs(a.toDouble() - b.toDouble()) < 1e-6
      a is List<*> && b is List<*> -> a.size == b.size && a.zip(b).all { (x, y) -> near(x, y) }
      a is Map<*, *> && b is Map<*, *> -> a.keys == b.keys && a.keys.all { near(a[it], b[it]) }
      else -> a == b
    }

  /** Runs both versions for two minutes while changing things at random, comparing every frame. */
  private fun sideBySide(name: String, seed: Long) {
    val json = scene("sim_${name}_scene.json")
    val kotlin = open(json, rust = false)
    val rust = open(json, rust = true)
    val logs = listOf(Log(), Log())
    kotlin.listener = logs[0]
    rust.listener = logs[1]
    val random = Random(seed)
    var pose = head
    var xr = false
    var checked = 0
    for (frame in 0 until 7200) {
      if (random.nextInt(20) == 0) change(random, kotlin.bodies.size).let { it(kotlin); it(rust) }
      if (random.nextInt(200) == 0) {
        val yaw = random.nextFloat() * 6
        val turn = floatArrayOf(0f, Math.sin(yaw / 2.0).toFloat(), 0f, Math.cos(yaw / 2.0).toFloat())
        pose = XRPose(floatArrayOf(random.nextFloat(), 1.5f, random.nextFloat() * 3), turn)
        xr = random.nextInt(4) == 0
      }
      val dt = if (random.nextInt(10) == 0) random.nextDouble() / 8 else 1.0 / 60
      for (w in listOf(kotlin, rust)) w.step(dt, pose, xr)
      val at = "$name seed $seed frame $frame"
      assertNull("$at ran on Kotlin", kotlin.core)
      assertNotNull("$at ran on Rust", rust.core)
      assertEquals(at, kotlin.timeMs, rust.timeMs, 1e-6)
      assertEquals(at, kotlin.character?.name, rust.character?.name)
      for ((x, y) in kotlin.bodies.zip(rust.bodies)) {
        assertArrayEquals("$at ${x.name} pos", x.pos, y.pos, 1e-6)
        assertArrayEquals("$at ${x.name} rot", x.rot, y.rot, 1e-6)
        assertArrayEquals("$at ${x.name} vel", x.vel, y.vel, 1e-6)
        assertEquals("$at ${x.name} yaw", 1.0, Math.cos(x.yaw - y.yaw), 1e-9)
        assertEquals("$at ${x.name} hidden", x.hidden, y.hidden)
        assertEquals(at, RigidBodyPhysics.isSleeping(kotlin, x), RigidBodyPhysics.isSleeping(rust, y))
      }
      val rigs = listOf(kotlin, rust).map { CharacterController.cameraRig(it) }
      assertEquals(at, rigs[0]?.mode, rigs[1]?.mode)
      rigs[0]?.let { assertArrayEquals("$at camera", it.target, rigs[1]!!.target, 1e-6) }
      assertEquals("$at events", logs[0].lines.size, logs[1].lines.size)
      while (checked < logs[0].lines.size) {
        val (a, b) = logs.map { it.lines[checked] }
        assertEquals("$at event $checked", a.first, b.first)
        assertTrue("$at event $checked: $a and $b", near(a.second, b.second))
        checked++
      }
    }
    assertTrue("$name seed $seed reported something", checked > 0)
  }

  @Test
  fun matchesKotlinWhileThingsChange() {
    for (name in listOf("joints", "rigid_body", "character", "first_person", "zones", "physics")) {
      for (seed in 1L..4L) sideBySide(name, seed)
    }
  }

  /** Prints how long a frame takes on each implementation, with rendering left out. */
  @Test
  fun timesAFrame() {
    for (name in listOf("rigid_body", "joints", "character", "zones")) {
      val json = scene("sim_${name}_scene.json")
      val times =
        listOf(false, true).map { rust ->
          val w = open(json, rust)
          w.moveZ = 1.0
          var best = Double.MAX_VALUE
          repeat(30) {
            w.reset()
            val start = System.nanoTime()
            repeat(600) { w.step(1.0 / 60, head) }
            best = minOf(best, (System.nanoTime() - start) / 600e3)
          }
          best
        }
      println("%-12s Kotlin %6.2f us  Rust %6.2f us".format(name, times[0], times[1]))
    }
  }
}
