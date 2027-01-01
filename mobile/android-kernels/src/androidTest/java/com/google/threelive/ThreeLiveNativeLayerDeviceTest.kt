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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Checks the native call layer on a phone, where `@CriticalNative` and `@FastNative` take effect:
 *
 * ```
 * THREE_LIVE_BUILD_RUST_FROM_SOURCE=1 bash scripts/build_android_aar.sh
 * ./gradlew :mobile:android-kernels:connectedDebugAndroidTest
 * adb logcat -d -s ThreeLiveBenchmark
 * ```
 */
@RunWith(AndroidJUnit4::class)
class ThreeLiveNativeLayerDeviceTest {
  @Test
  fun callsWork() {
    assertTrue(ThreeLiveNativeLayer.isAvailable)
    val buffer = ThreeLiveNativeLayer.allocateDoubles(1).putDouble(0, 21.0)
    assertEquals(1, ThreeLiveNativeLayer.doubleAll(buffer, 1))
    assertEquals(42.0, buffer.getDouble(0), 0.0)
  }

  @Test
  fun timesEachKindOfCall() {
    for (line in NativeLayerBenchmark.describe(NativeLayerBenchmark.run()).lines()) {
      Log.i("ThreeLiveBenchmark", line)
    }
  }
}
