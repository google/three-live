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

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PrefabPoolTest {
  /** Records what the pool asked for. Copy `i` shows prefab `prefabs[i]` at `x[i]`. */
  private class FakeHost : PrefabPool.Host {
    val prefabs = ArrayList<Int>()
    val visible = ArrayList<Boolean>()
    val x = ArrayList<Float>()
    var visibilityChanges = 0

    override fun create(prefab: Int): Int {
      prefabs.add(prefab)
      visible.add(true)
      x.add(Float.NaN)
      return prefabs.size - 1
    }

    override fun setVisible(instance: Int, visible: Boolean) {
      assertTrue("redundant visibility change", this.visible[instance] != visible)
      this.visible[instance] = visible
      visibilityChanges++
    }

    override fun place(instance: Int, poses: FloatArray, offset: Int) {
      assertTrue("moved a hidden copy", visible[instance])
      x[instance] = poses[offset + 2]
    }

    fun shown(prefab: Int) = prefabs.indices.filter { visible[it] && prefabs[it] == prefab }.map { x[it] }
  }

  private val host = FakeHost()
  private val pool = PrefabPool(2, host)

  /** One slot. [id] is the prefab index + 1, or 0 for an empty slot. */
  private fun slot(id: Float, x: Float = 0f, generation: Float = 1f, scale: Float = 1f) =
    floatArrayOf(id, generation, x, 0f, 0f, 0f, 0f, 0f, 1f, 1f, 1f, scale)

  private fun update(vararg slots: FloatArray) =
    pool.update(slots.fold(FloatArray(0)) { all, s -> all + s }, slots.size)

  @Test
  fun unchangedSlotsOnlyMove() {
    update(slot(1f, 1f), slot(2f, 2f), slot(0f))
    update(slot(1f, 3f), slot(2f, 4f), slot(0f))
    assertEquals(listOf(3f), host.shown(0))
    assertEquals(listOf(4f), host.shown(1))
    assertEquals(2, host.prefabs.size)
    assertEquals(0, host.visibilityChanges)
  }

  @Test
  fun aNewGenerationOfTheSamePrefabOnlyMoves() {
    update(slot(1f, 1f, generation = 1f))
    update(slot(1f, 9f, generation = 2f))
    assertEquals(listOf(9f), host.shown(0))
    assertEquals(0, host.visibilityChanges)
  }

  @Test
  fun removedCopiesAreHiddenThenReused() {
    update(slot(1f, 1f), slot(1f, 2f))
    update(slot(0f), slot(1f, 2f))
    assertEquals(listOf(2f), host.shown(0))
    update(slot(0f), slot(1f, 2f), slot(1f, 3f))
    assertEquals(listOf(2f, 3f), host.shown(0).sorted())
    assertEquals(2, host.prefabs.size)
  }

  @Test
  fun aCopyFreedInAFrameIsReusedInThatFrame() {
    update(slot(1f, 1f), slot(2f, 2f))
    update(slot(2f, 5f), slot(1f, 6f))
    assertEquals(listOf(6f), host.shown(0))
    assertEquals(listOf(5f), host.shown(1))
    assertEquals(2, host.prefabs.size)
  }

  @Test
  fun slotsPastTheEndAreRemoved() {
    update(slot(1f), slot(1f), slot(2f))
    update(slot(1f, 7f))
    assertEquals(listOf(7f), host.shown(0))
    assertEquals(emptyList<Float>(), host.shown(1))
  }

  @Test
  fun growsAndKeepsEarlierCopies() {
    update(slot(1f, -1f))
    update(*Array(200) { slot(1f, it.toFloat()) })
    assertEquals(List(200) { it.toFloat() }, host.shown(0).sorted())
    update(*Array(200) { slot(0f) })
    update(*Array(200) { slot(1f, it.toFloat()) })
    assertEquals(200, host.prefabs.size)
  }

  @Test
  fun unknownPrefabsAndBadNumbersAreNotDrawn() {
    update(slot(1f, 1f))
    update(slot(1f, Float.NaN), slot(3f), slot(-1f), slot(0.5f), slot(Float.NaN))
    update(slot(1f, scale = Float.POSITIVE_INFINITY), slot(Float.POSITIVE_INFINITY))
    assertEquals(emptyList<Float>(), host.shown(0))
    assertEquals(1, host.prefabs.size)
  }

  @Test
  fun matrixAppliesScaleThenRotationThenPosition() {
    val h = Math.sqrt(0.5).toFloat()
    val m = FloatArray(16)
    // A quarter turn about +Y takes +Z to +X and +X to -Z.
    PrefabPool.writeMatrix(floatArrayOf(1f, 1f, 3f, 4f, 5f, 0f, h, 0f, h, 2f, 3f, 4f), 0, m)
    val expected = floatArrayOf(0f, 0f, -2f, 0f, 0f, 3f, 0f, 0f, 4f, 0f, 0f, 0f, 3f, 4f, 5f, 1f)
    assertArrayEquals(expected, m, 1e-5f)
  }

  @Test
  fun badGlbFilesAreRejectedWithTheirIndex() {
    fun glb(json: String): ByteArray {
      val bytes = json.toByteArray()
      val out = ByteBuffer.allocate(20 + bytes.size).order(ByteOrder.LITTLE_ENDIAN)
      return out.putInt(0x46546C67).putInt(2).putInt(20 + bytes.size).putInt(bytes.size)
        .putInt(0x4E4F534A).put(bytes).array()
    }
    fun failure(bytes: ByteArray) =
      assertThrows(IllegalArgumentException::class.java) {
          PrefabRenderer.checkPrefabGlb(3, bytes)
        }
        .message!!

    PrefabRenderer.checkPrefabGlb(0, glb("{}"))
    assertEquals("Prefab 3: not a GLB file", failure(ByteArray(40)))
    assertEquals("Prefab 3: the GLB is cut short", failure(glb("{\"a\":1}").copyOf(22)))
    val instanced = glb("""{"extensionsUsed":["EXT_mesh_gpu_instancing"]}""")
    assertTrue("EXT_mesh_gpu_instancing" in failure(instanced))
  }
}
