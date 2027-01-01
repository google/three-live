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

/**
 * @fileoverview Turns the packed pose slots passed to `PrefabView.draw()` into
 * one matrix array per prefab. Plain math, so it runs in tests without a GPU.
 */

/** Floats per slot: prefab + 1, generation, position, quaternion, scale xyz. */
export const PREFAB_POSE_STRIDE = 12;

const INITIAL_CAPACITY = 16;

export class PrefabBatches {
  /** Instances to draw for each prefab. */
  readonly counts: Uint32Array;
  /** Column-major 4x4 matrices for each prefab. An array is replaced when it grows. */
  readonly matrices: Float32Array[];

  constructor(readonly prefabCount: number) {
    this.counts = new Uint32Array(prefabCount);
    this.matrices = Array.from(
      {length: prefabCount},
      () => new Float32Array(INITIAL_CAPACITY * 16),
    );
  }

  /**
   * Rebuilds every batch. Live slots are packed together, so empty slots cost
   * nothing on the GPU. Slots that name an unknown prefab, or that hold a
   * number that isn't finite, are skipped.
   */
  update(poses: Float32Array): void {
    const {counts, prefabCount} = this;
    counts.fill(0);
    const end = poses.length - PREFAB_POSE_STRIDE;
    for (let o = 0; o <= end; o += PREFAB_POSE_STRIDE) {
      const id = poses[o]!;
      if (!(id >= 1 && id < prefabCount + 1)) continue;
      const x = poses[o + 2]!;
      const y = poses[o + 3]!;
      const z = poses[o + 4]!;
      const qx = poses[o + 5]!;
      const qy = poses[o + 6]!;
      const qz = poses[o + 7]!;
      const qw = poses[o + 8]!;
      const sx = poses[o + 9]!;
      const sy = poses[o + 10]!;
      const sz = poses[o + 11]!;
      if (!Number.isFinite(x + y + z + qx + qy + qz + qw + sx + sy + sz)) continue;
      const prefab = Math.trunc(id) - 1;
      const index = counts[prefab]!++;
      let m = this.matrices[prefab]!;
      if ((index + 1) * 16 > m.length) {
        const grown = new Float32Array(m.length * 2);
        grown.set(m);
        m = this.matrices[prefab] = grown;
      }
      const i = index * 16;
      m[i] = sx * (1 - 2 * (qy * qy + qz * qz));
      m[i + 1] = sx * 2 * (qx * qy + qz * qw);
      m[i + 2] = sx * 2 * (qx * qz - qy * qw);
      m[i + 3] = 0;
      m[i + 4] = sy * 2 * (qx * qy - qz * qw);
      m[i + 5] = sy * (1 - 2 * (qx * qx + qz * qz));
      m[i + 6] = sy * 2 * (qy * qz + qx * qw);
      m[i + 7] = 0;
      m[i + 8] = sz * 2 * (qx * qz + qy * qw);
      m[i + 9] = sz * 2 * (qy * qz - qx * qw);
      m[i + 10] = sz * (1 - 2 * (qx * qx + qy * qy));
      m[i + 11] = 0;
      m[i + 12] = x;
      m[i + 13] = y;
      m[i + 14] = z;
      m[i + 15] = 1;
    }
  }
}
