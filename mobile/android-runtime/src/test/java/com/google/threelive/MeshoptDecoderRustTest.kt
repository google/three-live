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

/** Compares the Rust and Kotlin decoders on the same input. */
class MeshoptDecoderRustTest {
  private val random = Random(7)
  private val cases =
    listOf("NONE", "EXPONENTIAL").flatMap { f -> listOf(4, 12, 16, 256).map { Case("ATTRIBUTES", it, f) } } +
      listOf("OCTAHEDRAL", "COLOR").flatMap { f -> listOf(4, 8).map { Case("ATTRIBUTES", it, f) } } +
      Case("ATTRIBUTES", 8, "QUATERNION") +
      listOf("TRIANGLES", "INDICES").flatMap { m -> listOf(2, 4).map { Case(m, it, "NONE") } }

  private data class Case(val mode: String, val stride: Int, val filter: String)

  @Before
  fun needsLibrary() {
    val required = System.getenv("THREE_LIVE_REQUIRE_NATIVE") == "1"
    if (!required) assumeTrue("desktop library not built", ThreeLiveKernels.ensureLoaded())
    assertTrue("desktop library is missing or out of date", ThreeLiveNativeLayer.isAvailable)
  }

  @After
  fun restore() {
    MeshoptDecoder.useRust = true
  }

  /** Smooth values with some noise, like real meshes. */
  private fun data(c: Case, count: Int): ByteArray {
    val out = ByteArray(count * c.stride)
    if (c.mode == "ATTRIBUTES") {
      for (i in out.indices) out[i] = (i / c.stride * (i % c.stride + 1) / 3 + random.nextInt(3)).toByte()
    } else {
      for (i in 0 until count) {
        val v = minOf(i / 2 + random.nextInt(4), 65000)
        for (b in 0 until c.stride) out[i * c.stride + b] = (v shr (8 * b)).toByte()
      }
    }
    return out
  }

  private fun decode(rust: Boolean, src: ByteArray, count: Int, c: Case): Result<ByteArray> {
    MeshoptDecoder.useRust = rust
    return runCatching { MeshoptDecoder.decodeBuffer(src, count, c.stride, c.mode, c.filter) }
  }

  @Test
  fun rustDecodesTheSameBytes() {
    for (c in cases) {
      for (count in listOf(3, 48, 255, 3000)) {
        val src = MeshoptDecoder.encodeBuffer(data(c, count), count, c.stride, c.mode)
        val direct = ThreeLiveNativeMeshopt.decode(src, count, c.stride, c.mode, c.filter)
        assertNotNull("$c $count ran in Rust", direct)
        assertArrayEquals("$c $count", decode(false, src, count, c).getOrThrow(), direct)
        assertArrayEquals(direct, decode(true, src, count, c).getOrThrow())
      }
    }
  }

  @Test
  fun damagedInputGivesTheSameResultOrError() {
    var refused = 0
    for (round in 0 until 300) {
      for (c in cases) {
        val src = MeshoptDecoder.encodeBuffer(data(c, 60), 60, c.stride, c.mode)
        val bad =
          if (round % 3 == 0) {
            src.copyOf(random.nextInt(src.size))
          } else {
            src.copyOf().also { b -> repeat(3) { b[random.nextInt(b.size)] = random.nextInt().toByte() } }
          }
        val kotlin = decode(false, bad, 60, c)
        val rust = decode(true, bad, 60, c)
        assertEquals("$c", kotlin.exceptionOrNull()?.message, rust.exceptionOrNull()?.message)
        if (kotlin.isSuccess) {
          assertArrayEquals("$c", kotlin.getOrThrow(), rust.getOrThrow())
        } else {
          refused++
          assertNull(ThreeLiveNativeMeshopt.decode(bad, 60, c.stride, c.mode, c.filter))
        }
      }
    }
    assertTrue("some inputs were refused", refused > 100)
  }

  @Test
  fun timesLargeMeshes() {
    for (c in listOf(Case("ATTRIBUTES", 16, "NONE"), Case("TRIANGLES", 4, "NONE"))) {
      val count = 300_000
      val src = MeshoptDecoder.encodeBuffer(data(c, count), count, c.stride, c.mode)
      val ms =
        listOf(false, true).map { rust ->
          (1..15).minOf {
            val start = System.nanoTime()
            decode(rust, src, count, c).getOrThrow()
            (System.nanoTime() - start) / 1e6
          }
        }
      println("%-10s Kotlin %6.2f ms  Rust %6.2f ms".format(c.mode, ms[0], ms[1]))
    }
  }
}
