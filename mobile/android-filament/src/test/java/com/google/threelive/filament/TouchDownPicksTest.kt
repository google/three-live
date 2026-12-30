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

import org.junit.Assert.assertEquals
import org.junit.Test

class TouchDownPicksTest {
  private val picks = TouchDownPicks<String>()
  private val taps = mutableListOf<String?>()

  @Test
  fun tapReportsWhatWasUnderTheFingerWhenItLanded() {
    val id = picks.begin()
    picks.resolve(id, "ball")
    picks.onTap { taps.add(it) }
    assertEquals(listOf<String?>("ball"), taps)
  }

  @Test
  fun quickTapWaitsForItsPick() {
    val id = picks.begin()
    picks.onTap { taps.add(it) }
    assertEquals(emptyList<String?>(), taps)
    picks.resolve(id, "ball")
    assertEquals(listOf<String?>("ball"), taps)
  }

  @Test
  fun lateResultFromAnEarlierTouchIsIgnored() {
    val old = picks.begin()
    val id = picks.begin()
    picks.onTap { taps.add(it) }
    picks.resolve(old, "table")
    picks.resolve(id, null)
    assertEquals(listOf<String?>(null), taps)
  }
}
