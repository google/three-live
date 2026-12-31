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

/**
 * Times each kind of native call. Runs on desktop Java in `ThreeLiveNativeLayerTest` and on a
 * phone in `ThreeLiveNativeLayerDeviceTest`. Desktop Java ignores `@CriticalNative` and
 * `@FastNative`, so only the phone shows what they save.
 */
internal object NativeLayerBenchmark {
  private const val BUFFER_DOUBLES = 1024

  /** Nanoseconds per call by kind, taking the fastest of several rounds. */
  fun run(calls: Int = 200_000): Map<String, Double> {
    val buffer = ThreeLiveNativeLayer.allocateDoubles(BUFFER_DOUBLES)
    var sink = 0L
    val results =
      linkedMapOf(
        "critical: probe" to
          time(calls) { sink += ThreeLiveNativeLayer.nativeProbe(it.toLong(), it, 1f) },
        "fast: version string" to
          time(calls / 10) { sink += ThreeLiveNativeLayer.nativeVersion().length },
        "plain: 1 double" to
          time(calls) { sink += ThreeLiveNativeLayer.nativeDoubleAll(buffer, 1) },
        "plain: $BUFFER_DOUBLES doubles" to
          time(calls / 10) { sink += ThreeLiveNativeLayer.nativeDoubleAll(buffer, BUFFER_DOUBLES) },
      )
    check(sink != 0L)
    return results
  }

  fun describe(results: Map<String, Double>): String =
    results.entries.joinToString("\n") { (name, ns) -> "%-24s %8.1f ns".format(name, ns) }

  private inline fun time(calls: Int, body: (Int) -> Unit): Double {
    var best = Double.MAX_VALUE
    repeat(8) {
      val start = System.nanoTime()
      for (i in 1..calls) body(i)
      best = minOf(best, (System.nanoTime() - start).toDouble() / calls)
    }
    return best
  }
}
