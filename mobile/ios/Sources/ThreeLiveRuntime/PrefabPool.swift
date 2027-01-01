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

/// Owns the copies that `PrefabPool` hands out. Each is identified by the number
/// `createInstance(of:)` returned for it.
@MainActor
protocol PrefabPoolHost: AnyObject {
  /// Makes a visible copy of a prefab.
  func createInstance(of prefab: Int) -> Int
  func setVisible(_ visible: Bool, instance: Int)
  /// Moves a copy to the pose that starts at `offset` in `poses`.
  func place(instance: Int, poses: UnsafeBufferPointer<Float>, offset: Int)
}

/// Matches the pose slots passed to `PrefabRenderer.draw` to pooled copies of each model.
///
/// A slot keeps its copy while its prefab stays the same. Copies that are no longer needed are
/// hidden and handed to the next slot that wants the same prefab. It has no RealityKit types, so it
/// can be tested without a GPU.
@MainActor
final class PrefabPool {
  /// Floats per slot: prefab + 1, generation, position, quaternion, scale xyz.
  nonisolated static let stride = 12
  private static let none = -1

  private let prefabCount: Int
  private var slotPrefab: [Int] = []
  private var slotInstance: [Int] = []
  private var free: [[Int]]

  init(prefabCount: Int) {
    self.prefabCount = prefabCount
    free = Array(repeating: [], count: prefabCount)
  }

  func update(_ poses: UnsafeBufferPointer<Float>, host: PrefabPoolHost) {
    let slotCount = poses.count / Self.stride
    while slotPrefab.count < slotCount {
      slotPrefab.append(Self.none)
      slotInstance.append(0)
    }
    // Release first, so a copy freed by one slot can be reused by another in the same frame.
    for slot in slotPrefab.indices {
      let current = slotPrefab[slot]
      if current == Self.none { continue }
      if slot < slotCount, prefab(in: poses, at: slot * Self.stride) == current { continue }
      host.setVisible(false, instance: slotInstance[slot])
      free[current].append(slotInstance[slot])
      slotPrefab[slot] = Self.none
    }
    for slot in 0..<slotCount {
      let offset = slot * Self.stride
      let prefab = prefab(in: poses, at: offset)
      if prefab == Self.none { continue }
      if slotPrefab[slot] == Self.none {
        if let reused = free[prefab].popLast() {
          host.setVisible(true, instance: reused)
          slotInstance[slot] = reused
        } else {
          slotInstance[slot] = host.createInstance(of: prefab)
        }
        slotPrefab[slot] = prefab
      }
      host.place(instance: slotInstance[slot], poses: poses, offset: offset)
    }
  }

  /// The prefab to draw, or `none` if the slot is empty or holds a bad index or number.
  private func prefab(in poses: UnsafeBufferPointer<Float>, at offset: Int) -> Int {
    let id = poses[offset]
    // Written so that NaN fails too: converting NaN to Int would crash.
    guard id >= 1, id < Float(prefabCount + 1) else { return Self.none }
    var sum: Float = 0
    for i in (offset + 2)...(offset + 11) { sum += poses[i] }
    return sum.isFinite ? Int(id) - 1 : Self.none
  }
}
