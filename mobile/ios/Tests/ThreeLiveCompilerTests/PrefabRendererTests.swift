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

import XCTest

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

@MainActor
final class PrefabPoolTests: XCTestCase {
  /// Records what the pool asked for. Copy `i` shows prefab `prefabs[i]` at `x[i]`.
  private final class FakeHost: PrefabPoolHost {
    var prefabs: [Int] = []
    var visible: [Bool] = []
    var x: [Float] = []
    var visibilityChanges = 0

    func createInstance(of prefab: Int) -> Int {
      prefabs.append(prefab)
      visible.append(true)
      x.append(.nan)
      return prefabs.count - 1
    }

    func setVisible(_ visible: Bool, instance: Int) {
      XCTAssertNotEqual(self.visible[instance], visible, "redundant visibility change")
      self.visible[instance] = visible
      visibilityChanges += 1
    }

    func place(instance: Int, poses: UnsafeBufferPointer<Float>, offset: Int) {
      XCTAssertTrue(visible[instance], "moved a hidden copy")
      x[instance] = poses[offset + 2]
    }

    func shown(_ prefab: Int) -> [Float] {
      prefabs.indices.filter { visible[$0] && prefabs[$0] == prefab }.map { x[$0] }.sorted()
    }
  }

  /// One slot. `id` is the prefab index + 1, or 0 for an empty slot.
  private func slot(_ id: Float, _ x: Float = 0, generation: Float = 1, scale: Float = 1)
    -> [Float]
  {
    [id, generation, x, 0, 0, 0, 0, 0, 1, 1, 1, scale]
  }

  private func update(_ pool: PrefabPool, _ host: FakeHost, _ slots: [[Float]]) {
    Array(slots.joined()).withUnsafeBufferPointer { pool.update($0, host: host) }
  }

  func testUnchangedSlotsOnlyMove() {
    let (pool, host) = (PrefabPool(prefabCount: 2), FakeHost())
    update(pool, host, [slot(1, 1), slot(2, 2), slot(0)])
    update(pool, host, [slot(1, 3, generation: 2), slot(2, 4), slot(0)])
    XCTAssertEqual(host.shown(0), [3])
    XCTAssertEqual(host.shown(1), [4])
    XCTAssertEqual(host.prefabs.count, 2)
    XCTAssertEqual(host.visibilityChanges, 0)
  }

  func testRemovedCopiesAreHiddenThenReused() {
    let (pool, host) = (PrefabPool(prefabCount: 2), FakeHost())
    update(pool, host, [slot(1, 1), slot(1, 2)])
    update(pool, host, [slot(0), slot(1, 2)])
    XCTAssertEqual(host.shown(0), [2])
    update(pool, host, [slot(0), slot(1, 2), slot(1, 3)])
    XCTAssertEqual(host.shown(0), [2, 3])
    XCTAssertEqual(host.prefabs.count, 2)
  }

  func testACopyFreedInAFrameIsReusedInThatFrame() {
    let (pool, host) = (PrefabPool(prefabCount: 2), FakeHost())
    update(pool, host, [slot(1, 1), slot(2, 2)])
    update(pool, host, [slot(2, 5), slot(1, 6)])
    XCTAssertEqual(host.shown(0), [6])
    XCTAssertEqual(host.shown(1), [5])
    XCTAssertEqual(host.prefabs.count, 2)
  }

  func testSlotsPastTheEndAreRemovedAndTheArrayCanGrow() {
    let (pool, host) = (PrefabPool(prefabCount: 2), FakeHost())
    update(pool, host, [slot(1), slot(1), slot(2)])
    update(pool, host, [slot(1, 7)])
    XCTAssertEqual(host.shown(0), [7])
    XCTAssertEqual(host.shown(1), [])
    update(pool, host, (0..<200).map { slot(1, Float($0)) })
    XCTAssertEqual(host.shown(0), (0..<200).map { Float($0) })
  }

  func testUnknownPrefabsAndBadNumbersAreNotDrawn() {
    let (pool, host) = (PrefabPool(prefabCount: 2), FakeHost())
    update(pool, host, [slot(1, 1)])
    update(pool, host, [slot(1, .nan), slot(3), slot(-1), slot(0.5), slot(.nan)])
    update(pool, host, [slot(1, scale: .infinity), slot(.infinity)])
    XCTAssertEqual(host.shown(0), [])
    XCTAssertEqual(host.prefabs.count, 1)
  }
}

#if canImport(RealityKit) && !os(visionOS) && (!os(tvOS) || compiler(>=6.2))
  import RealityKit
  import simd

  @available(iOS 15.0, macOS 12.0, tvOS 26.0, *)
  @MainActor
  final class PrefabRendererTests: XCTestCase {
    private func cube(_ color: String) async throws -> Data {
      try await ThreeCompiler.compileUSDZ(
        """
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({color: \(color)}));
        mesh.position.y = 0.5;
        scene.add(mesh);
        """)
    }

    /// The copies under the scene's model anchor.
    private func copies(_ renderer: PrefabRenderer) -> [Entity] {
      renderer.view.scene.anchors.flatMap { Array($0.children) }.filter {
        !($0 is DirectionalLight) && !($0 is PerspectiveCamera)
      }
    }

    private let camera: [Float] = [0, 1, 6, 0, 0.5, 0, 45]

    func testDrawPlacesHidesAndReusesCopies() async throws {
      let renderer = PrefabRenderer()
      try await renderer.load([cube("0xcc2222"), cube("0x22cc22")])
      let h = Float(0.5).squareRoot()
      renderer.draw(
        poses: [
          1, 1, 3, 0, -2, 0, h, 0, h, 2, 3, 4,
          2, 1, -1, 0, 0, 0, 0, 0, 1, 1, 1, 1,
        ],
        camera: camera)
      XCTAssertEqual(copies(renderer).count, 2)
      let bounds = copies(renderer)[0].visualBounds(relativeTo: nil)
      XCTAssertEqual(simd_distance(bounds.center, [3, 1.5, -2]), 0, accuracy: 0.01)
      XCTAssertEqual(simd_distance(bounds.extents, [4, 3, 2]), 0, accuracy: 0.01)

      renderer.draw(poses: [0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], camera: camera)
      XCTAssertEqual(copies(renderer).filter { $0.isEnabled }.count, 0)
      renderer.draw(poses: [1, 2, 5, 0, 0, 0, 0, 0, 1, 1, 1, 1], camera: camera)
      XCTAssertEqual(copies(renderer).count, 2)
      XCTAssertEqual(copies(renderer).filter { $0.isEnabled }.map { $0.position.x }, [5])
      renderer.dispose()
      renderer.draw(poses: [], camera: camera)
      XCTAssertEqual(renderer.view.scene.anchors.count, 0)
    }

    func testAFailedLoadKeepsTheOldModels() async throws {
      let renderer = PrefabRenderer()
      try await renderer.load([cube("0xcc2222")])
      do {
        try await renderer.load([Data([1, 2, 3])])
        XCTFail("expected an error")
      } catch {}
      renderer.draw(poses: [1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], camera: camera)
      XCTAssertEqual(copies(renderer).count, 1)
      renderer.dispose()
    }

    func testLoadsFilesAndAimsTheCamera() async throws {
      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("prefab-\(UUID().uuidString).usdz")
      try await cube("0xcc2222").write(to: url)
      defer { try? FileManager.default.removeItem(at: url) }
      let renderer = PrefabRenderer(shadows: false)
      try await renderer.load(contentsOf: [url])

      let eye = try XCTUnwrap(
        renderer.view.scene.anchors.flatMap { Array($0.children) }
          .compactMap { $0 as? PerspectiveCamera }.first)
      // Straight down: -Z is up on screen, so the camera's own +Y axis points to -Z.
      renderer.draw(poses: [], camera: [2, 9, 0, 2, 0, 0, 60])
      XCTAssertEqual(eye.camera.fieldOfViewInDegrees, 60)
      XCTAssertEqual(simd_distance(eye.position, [2, 9, 0]), 0, accuracy: 1e-4)
      XCTAssertEqual(simd_distance(eye.orientation.act([0, 1, 0]), [0, 0, -1]), 0, accuracy: 1e-3)
      renderer.draw(poses: [], camera: [.nan, 1, 1, 0, 0, 0, 60])
      XCTAssertEqual(simd_distance(eye.position, [2, 9, 0]), 0, accuracy: 1e-4)
      renderer.dispose()
    }
  }
#endif
