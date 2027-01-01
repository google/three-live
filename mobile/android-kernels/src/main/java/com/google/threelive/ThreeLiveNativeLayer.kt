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

import dalvik.annotation.optimization.CriticalNative
import dalvik.annotation.optimization.FastNative
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * How Three-Live's Kotlin code calls its Rust modules.
 *
 * Meant for Three-Live's own libraries. Modules that keep state between calls make one plain JNI
 * call per frame and share numbers through a direct [ByteBuffer], so nothing is copied or allocated.
 *
 * Choosing how to declare a native function:
 * - `@CriticalNative`: tiny calls that only take numbers. The function must not wait on anything,
 *   because garbage collection is held up while it runs. It must return `Long`.
 * - `@FastNative`: short calls that need a Java object. The same limits on waiting apply.
 * - No annotation: everything else, including stepping, loading, and cleanup.
 *
 * Every function is registered by name when the library loads (`compiler/src/native_jni.rs`),
 * because Android 8 to 11 cannot find annotated functions on its own.
 */
object ThreeLiveNativeLayer {
  /** The handle was never valid, or its object has been disposed. */
  const val ERR_HANDLE: Int = -1
  /** A buffer that is missing, too small, or not shareable, or malformed input. */
  const val ERR_ARGUMENT: Int = -2
  /** The native code failed, and the object it was working on is no longer usable. */
  const val ERR_PANIC: Int = -3
  /** Another thread is using the same object. */
  const val ERR_BUSY: Int = -4

  /** Matches `LAYER_VERSION` in `compiler/src/native_jni.rs`. */
  private const val LAYER_VERSION = 3

  /**
   * Whether native modules can be used: the library is loaded, has every function, and agrees with
   * this code about how arguments are passed. Checked once, on first use. Call the functions below
   * only when this is true.
   */
  @JvmStatic
  val isAvailable: Boolean by lazy {
    ThreeLiveKernels.ensureLoaded() && hasEveryFunction() && argumentsMatch()
  }

  /** Version of the loaded native library, or `null` when it is unavailable. */
  @JvmStatic
  val libraryVersion: String? by lazy { if (isAvailable) nativeVersion() else null }

  /** A buffer that native code can read and write, holding [count] doubles set to zero. */
  @JvmStatic
  fun allocateDoubles(count: Int): ByteBuffer =
    ByteBuffer.allocateDirect(Math.multiplyExact(count, Double.SIZE_BYTES))
      .order(ByteOrder.nativeOrder())

  /**
   * Whether native code can use [buffer]: direct, writable, and in the processor's byte order.
   * Native code can't check the last two, and writing to read-only memory crashes the app.
   */
  @JvmStatic
  fun canShare(buffer: ByteBuffer): Boolean =
    buffer.isDirect && !buffer.isReadOnly && buffer.order() == ByteOrder.nativeOrder()

  /** Doubles the first [count] numbers of [buffer] in place. For tests and timing. */
  @JvmStatic
  fun doubleAll(buffer: ByteBuffer, count: Int): Int =
    if (canShare(buffer)) nativeDoubleAll(buffer, count) else ERR_ARGUMENT

  /** Uses a plain JNI call, the only kind that is safe to try on a library that may lack it. */
  private fun hasEveryFunction(): Boolean =
    try {
      nativeLayerVersion() == LAYER_VERSION
    } catch (_: UnsatisfiedLinkError) {
      false // An older library without these functions.
    }

  private fun argumentsMatch(): Boolean {
    val a = 0x5AE7_4E12_1234_5678L
    val b = 0x1357_2468
    val c = 3.25f
    return nativeProbe(a, b, c) == (a xor b.toLong() xor c.toRawBits().toLong())
  }

  @JvmStatic private external fun nativeLayerVersion(): Int

  /** Mixes its arguments into one number, for [isAvailable] and for timing. */
  @JvmStatic @CriticalNative external fun nativeProbe(a: Long, b: Int, c: Float): Long

  @JvmStatic @FastNative external fun nativeVersion(): String

  @JvmStatic private external fun nativeDoubleAll(buffer: ByteBuffer, count: Int): Int
}
