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

/**
 * Matches the pose slots passed to [PrefabRenderer.draw] to pooled copies of each model.
 *
 * A slot keeps its copy while its prefab stays the same. Copies that are no longer needed are hidden
 * and handed to the next slot that wants the same prefab. It has no Filament types, so it can be
 * tested without a GPU.
 */
internal class PrefabPool(private val prefabCount: Int, private val host: Host) {
  /** Owns the copies. Each is identified by the number [create] returned for it. */
  interface Host {
    /** Makes a visible copy of [prefab]. */
    fun create(prefab: Int): Int

    fun setVisible(instance: Int, visible: Boolean)

    /** Moves a copy to the pose that starts at [offset] in [poses]. */
    fun place(instance: Int, poses: FloatArray, offset: Int)
  }

  private var slotPrefab = IntArray(0)
  private var slotInstance = IntArray(0)
  private val free = Array(prefabCount) { IntArray(16) }
  private val freeCount = IntArray(prefabCount)

  fun update(poses: FloatArray, slotCount: Int) {
    if (slotCount > slotPrefab.size) {
      val oldSize = slotPrefab.size
      val newSize = maxOf(slotCount, oldSize * 2)
      slotPrefab = slotPrefab.copyOf(newSize).also { it.fill(NONE, oldSize, newSize) }
      slotInstance = slotInstance.copyOf(newSize)
    }
    // Release first, so a copy freed by one slot can be reused by another in the same frame.
    for (slot in slotPrefab.indices) {
      val current = slotPrefab[slot]
      if (current == NONE) continue
      if (slot < slotCount && prefabAt(poses, slot * STRIDE) == current) continue
      release(current, slotInstance[slot])
      slotPrefab[slot] = NONE
    }
    for (slot in 0 until slotCount) {
      val offset = slot * STRIDE
      val prefab = prefabAt(poses, offset)
      if (prefab == NONE) continue
      if (slotPrefab[slot] == NONE) {
        slotInstance[slot] = acquire(prefab)
        slotPrefab[slot] = prefab
      }
      host.place(slotInstance[slot], poses, offset)
    }
  }

  /** The prefab to draw, or [NONE] if the slot is empty or holds a bad index or number. */
  private fun prefabAt(poses: FloatArray, offset: Int): Int {
    val id = poses[offset]
    if (!(id >= 1f && id < prefabCount + 1f)) return NONE
    var sum = 0f
    for (i in offset + 2..offset + 11) sum += poses[i]
    return if (sum.isFinite()) id.toInt() - 1 else NONE
  }

  private fun acquire(prefab: Int): Int {
    if (freeCount[prefab] == 0) return host.create(prefab)
    val instance = free[prefab][--freeCount[prefab]]
    host.setVisible(instance, true)
    return instance
  }

  private fun release(prefab: Int, instance: Int) {
    host.setVisible(instance, false)
    val count = freeCount[prefab]
    if (count == free[prefab].size) free[prefab] = free[prefab].copyOf(count * 2)
    free[prefab][count] = instance
    freeCount[prefab] = count + 1
  }

  companion object {
    /** Floats per slot: prefab + 1, generation, position, quaternion, scale xyz. */
    const val STRIDE = 12
    private const val NONE = -1

    /** Writes the column-major matrix for the pose that starts at [o] in [poses]. */
    fun writeMatrix(poses: FloatArray, o: Int, m: FloatArray) {
      val qx = poses[o + 5]
      val qy = poses[o + 6]
      val qz = poses[o + 7]
      val qw = poses[o + 8]
      val sx = poses[o + 9]
      val sy = poses[o + 10]
      val sz = poses[o + 11]
      m[0] = sx * (1 - 2 * (qy * qy + qz * qz))
      m[1] = sx * 2 * (qx * qy + qz * qw)
      m[2] = sx * 2 * (qx * qz - qy * qw)
      m[3] = 0f
      m[4] = sy * 2 * (qx * qy - qz * qw)
      m[5] = sy * (1 - 2 * (qx * qx + qz * qz))
      m[6] = sy * 2 * (qy * qz + qx * qw)
      m[7] = 0f
      m[8] = sz * 2 * (qx * qz + qy * qw)
      m[9] = sz * 2 * (qy * qz - qx * qw)
      m[10] = sz * (1 - 2 * (qx * qx + qy * qy))
      m[11] = 0f
      m[12] = poses[o + 2]
      m[13] = poses[o + 3]
      m[14] = poses[o + 4]
      m[15] = 1f
    }
  }
}
