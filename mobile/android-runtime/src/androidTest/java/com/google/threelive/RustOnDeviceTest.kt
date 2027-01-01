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

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Compares the Rust and Kotlin versions on a phone. See `ThreeLiveNativeLayerDeviceTest` for how to
 * build the native library from source first, then:
 *
 * ```
 * THREE_LIVE_BUILD_RUST_FROM_SOURCE=1 bash scripts/build_android_aar.sh
 * ./gradlew :mobile:android-runtime:connectedDebugAndroidTest
 * adb logcat -d -s ThreeLiveBenchmark
 * ```
 */
@RunWith(AndroidJUnit4::class)
class RustOnDeviceTest {
  private val names =
    listOf("physics", "joints", "rigid_body", "character", "first_person", "zones", "xr_zone")

  @After
  fun restore() {
    XRSimWorld.useRustCore = false
    MeshoptDecoder.useRust = true
  }

  private fun golden(name: String): Map<String, Any?> {
    val assets = InstrumentationRegistry.getInstrumentation().context.assets
    return MiniJson.parseObjectOrNull(assets.open(name).bufferedReader().readText())!!
  }

  /** Largest difference between two results, or infinity if they have different shapes. */
  private fun difference(a: Any?, b: Any?): Double =
    when {
      a is Number && b is Number -> Math.abs(a.toDouble() - b.toDouble())
      a is List<*> && b is List<*> && a.size == b.size ->
        a.indices.maxOfOrNull { difference(a[it], b[it]) } ?: 0.0
      a is Map<*, *> && b is Map<*, *> && a.keys == b.keys ->
        a.keys.maxOfOrNull { difference(a[it], b[it]) } ?: 0.0
      a == b -> 0.0
      else -> Double.POSITIVE_INFINITY
    }

  @Test
  fun simulationMatchesTheGoldens() {
    XRSimWorld.useRustCore = true
    for (name in names) {
      val scene = golden("sim_${name}_scene.json")
      val tolerance = (scene["tolerance"] as? Number)?.toDouble() ?: 1e-4
      val d = difference(golden("sim_${name}_expected.json"), XRSimParity.run(scene))
      assertTrue("$name differs by $d", d <= tolerance)
    }
  }

  @Test
  fun timesAFrame() {
    val head = XRPose(floatArrayOf(0f, 1.6f, 4f), floatArrayOf(0f, 0f, 0f, 1f))
    for (name in names) {
      val json = MiniJson.stringify(golden("sim_${name}_scene.json")["gltf"])
      val us =
        listOf(false, true).map { rust ->
          XRSimWorld.useRustCore = rust
          val w = XRSimWorld(XRLiveRuntimeSession(json), json)
          w.moveZ = 1.0
          val best =
            (1..20).minOf {
              w.reset()
              val start = System.nanoTime()
              repeat(600) { w.step(1.0 / 60, head) }
              (System.nanoTime() - start) / 600e3
            }
          assertEquals(rust, w.isUsingRustCore)
          best
        }
      Log.i("ThreeLiveBenchmark", "%-12s Kotlin %7.2f us  Rust %7.2f us".format(name, us[0], us[1]))
    }
  }

  @Test
  fun timesDecoding() {
    val count = 300_000
    val raw = ByteArray(count * 16) { (it / 16 * (it % 16 + 1) / 3).toByte() }
    val src = MeshoptDecoder.encodeBuffer(raw, count, 16, "ATTRIBUTES")
    assertTrue(ThreeLiveNativeMeshopt.decode(src, count, 16, "ATTRIBUTES", "NONE")!!.contentEquals(raw))
    val ms =
      listOf(false, true).map { rust ->
        MeshoptDecoder.useRust = rust
        (1..10).minOf {
          val start = System.nanoTime()
          MeshoptDecoder.decodeBuffer(src, count, 16, "ATTRIBUTES")
          (System.nanoTime() - start) / 1e6
        }
      }
    Log.i("ThreeLiveBenchmark", "decoding     Kotlin %7.2f ms  Rust %7.2f ms".format(ms[0], ms[1]))
  }
}
