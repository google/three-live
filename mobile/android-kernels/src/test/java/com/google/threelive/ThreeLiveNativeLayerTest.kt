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

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Needs a desktop build of the library: run `bash scripts/build_host_kernels.sh` first. */
class ThreeLiveNativeLayerTest {
  @Before
  fun needsLibrary() {
    val required = System.getenv("THREE_LIVE_REQUIRE_NATIVE") == "1"
    if (!required) assumeTrue("desktop library not built", ThreeLiveKernels.ensureLoaded())
    assertTrue("desktop library is missing or out of date", ThreeLiveNativeLayer.isAvailable)
  }

  @Test
  fun reportsTheLibraryVersion() {
    assertTrue(ThreeLiveNativeLayer.libraryVersion!!.matches(Regex("""\d+\.\d+\.\d+.*""")))
  }

  @Test
  fun sharesADirectBufferWithoutCopying() {
    val buffer = ThreeLiveNativeLayer.allocateDoubles(3)
    buffer.putDouble(0, 1.5).putDouble(8, -2.0).putDouble(16, 1e300)
    assertEquals(2, ThreeLiveNativeLayer.doubleAll(buffer, 2))
    assertEquals(3.0, buffer.getDouble(0), 0.0)
    assertEquals(-4.0, buffer.getDouble(8), 0.0)
    assertEquals("past the count, untouched", 1e300, buffer.getDouble(16), 0.0)
  }

  @Test
  fun refusesBuffersItCannotUse() {
    val small = ThreeLiveNativeLayer.allocateDoubles(2)
    val error = ThreeLiveNativeLayer.ERR_ARGUMENT
    assertEquals(error, ThreeLiveNativeLayer.doubleAll(small, 3))
    assertEquals(error, ThreeLiveNativeLayer.doubleAll(small, -1))
    assertEquals(error, ThreeLiveNativeLayer.doubleAll(ByteBuffer.allocate(64), 1))
    assertEquals(error, ThreeLiveNativeLayer.doubleAll(small.asReadOnlyBuffer(), 1))
    assertEquals("Java's default order", error, ThreeLiveNativeLayer.doubleAll(small.slice(), 1))
  }

  @Test
  fun timesEachKindOfCall() {
    println("Native calls on desktop Java:\n" + describe())
  }

  private fun describe() = NativeLayerBenchmark.describe(NativeLayerBenchmark.run())
}

/** Without the library, everything reports that it is unavailable instead of failing. */
class ThreeLiveNativeLayerUnavailableTest {
  @Test
  fun staysOffWithoutTheLibrary() {
    assumeTrue(!ThreeLiveKernels.ensureLoaded())
    assertFalse(ThreeLiveNativeLayer.isAvailable)
    assertNull(ThreeLiveNativeLayer.libraryVersion)
  }
}
