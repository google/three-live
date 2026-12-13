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
 * `animation-crossfade-duration` (milliseconds, default 300 like `<model-viewer>`): the blend time
 * when the playing animation changes.
 */
object AnimationCrossfade {
  /** Default crossfade, in milliseconds. */
  const val DEFAULT_MS: Long = 300

  /** Parses the attribute value (`"300"`; `null` / invalid → [DEFAULT_MS]). */
  @JvmStatic
  fun parseMillis(value: String?): Long =
    value?.trim()?.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0.0 }?.toLong() ?: DEFAULT_MS

  /** Weight of the new animation after [elapsedMs] of a [durationMs] crossfade (0..1). */
  @JvmStatic
  fun weight(elapsedMs: Double, durationMs: Long): Double =
    if (durationMs <= 0L) 1.0 else (elapsedMs / durationMs).coerceIn(0.0, 1.0)
}
