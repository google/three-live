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
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ThreeLiveKernelsTest {

  @Test
  fun reportsTheLibraryOrCleanZeroFallbacksWithoutIt() {
    assertEquals(1, ThreeLiveKernels.ABI_VERSION)
    assertEquals("material_preset", ThreeLiveKernels.MATERIAL_PRESET_KERNEL_NAME)
    assertEquals("material_preset_ext", ThreeLiveKernels.MATERIAL_PRESET_EXT_KERNEL_NAME)
    // Loaded when scripts/build_host_kernels.sh has been run.
    val loaded = ThreeLiveKernels.ensureLoaded()
    assertEquals(if (loaded) ThreeLiveKernels.ABI_VERSION else 0, ThreeLiveKernels.abiVersion())
    assertEquals(loaded, ThreeLiveKernels.kernelCount() > 0)
    assertEquals(loaded, ThreeLiveKernels.tableAddress() != 0L)
  }

  @Test
  fun unpackMaterialPresetBufferMatchesCAbiLayout() {
    val size = 4
    val mapLen = size * size * 4
    val buf = ByteBuffer.allocate(4 + mapLen * 3).order(ByteOrder.LITTLE_ENDIAN)
    buf.putInt(mapLen)
    buf.put(ByteArray(mapLen) { 11 })
    buf.put(ByteArray(mapLen) { 22 })
    buf.put(ByteArray(mapLen) { 33 })
    val out =
      requireNotNull(ThreeLiveKernels.unpackMaterialPresetBuffer(buf.array(), size, ByteOrder.LITTLE_ENDIAN))
    assertEquals(size, out.size)
    assertEquals(mapLen, out.albedo.size)
    assertEquals(11.toByte(), out.albedo[0])
    assertEquals(22.toByte(), out.normal[0])
    assertEquals(33.toByte(), out.orm[0])
    assertNull(ThreeLiveKernels.unpackMaterialPresetBuffer(ByteArray(8), size, ByteOrder.LITTLE_ENDIAN))
    assertNull(ThreeLiveKernels.unpackMaterialPresetBuffer(buf.array(), 0, ByteOrder.LITTLE_ENDIAN))
  }
}
