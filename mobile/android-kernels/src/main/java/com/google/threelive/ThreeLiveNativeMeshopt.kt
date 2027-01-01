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
 * Decodes `EXT_meshopt_compression` data in Rust (`compiler/src/meshopt.rs`). Meant for Three-Live's
 * own libraries; apps use `MeshoptDecoder`.
 */
object ThreeLiveNativeMeshopt {
  private val MODES = listOf("ATTRIBUTES", "TRIANGLES", "INDICES")
  private val FILTERS = listOf("NONE", "OCTAHEDRAL", "QUATERNION", "EXPONENTIAL", "COLOR")

  /** `null` when the library is unavailable or the input is not valid. */
  @JvmStatic
  fun decode(
    source: ByteArray,
    count: Int,
    byteStride: Int,
    mode: String,
    filter: String,
  ): ByteArray? {
    val modeCode = MODES.indexOf(mode)
    val filterCode = if (filter.isEmpty()) 0 else FILTERS.indexOf(filter)
    if (modeCode < 0 || filterCode < 0 || !ThreeLiveNativeLayer.isAvailable) return null
    return try {
      nativeDecode(source, count, byteStride, modeCode, filterCode)
    } catch (_: UnsatisfiedLinkError) {
      null // An older library without this function.
    }
  }

  @JvmStatic
  external fun nativeDecode(
    source: ByteArray,
    count: Int,
    byteStride: Int,
    mode: Int,
    filter: Int,
  ): ByteArray?
}
