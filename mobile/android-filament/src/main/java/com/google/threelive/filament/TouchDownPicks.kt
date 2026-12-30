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
package com.google.threelive.filament

/**
 * Reports a tap as a hit on whatever was under the finger when it landed. A tap is only known once
 * the finger lifts, and by then a moving object may have left, so picking late hits what is behind
 * it. Picks are asynchronous: a tap that ends first waits for its result.
 */
internal class TouchDownPicks<T : Any> {
  private var current = 0
  private var resolved = false
  private var hit: T? = null
  private var waiting: ((T?) -> Unit)? = null

  /** Starts a touch and returns the id to pass to [resolve]. Drops any earlier touch. */
  fun begin(): Int {
    resolved = false
    hit = null
    waiting = null
    return ++current
  }

  fun resolve(id: Int, result: T?) {
    if (id != current) return
    resolved = true
    hit = result
    waiting?.let {
      waiting = null
      it(result)
    }
  }

  fun onTap(deliver: (T?) -> Unit) {
    if (resolved) deliver(hit) else waiting = deliver
  }
}
