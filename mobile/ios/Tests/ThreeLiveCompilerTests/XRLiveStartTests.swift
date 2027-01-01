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

#if canImport(RealityKit) && (os(macOS) || os(iOS))
  import RealityKit
  import XCTest

  @testable import ThreeLiveRuntime

  /// `start()` before the model is in a scene, as in a `RealityView` `make` closure.
  @MainActor
  final class XRLiveStartTests: XCTestCase {
    private let anchor = AnchorEntity(world: [0, 0, 0])

    private func startBeforeScene() -> XRLiveRealityKitSession {
      let root = Entity()
      anchor.addChild(root)
      let live = XRLiveRealityKitSession(
        session: XRLiveRuntimeSession(gltf: ["nodes": [["name": "Box"]]]), root: root)
      live.start()
      XCTAssertFalse(live.isUpdating)
      return live
    }

    private func joinScene() async throws -> ARView {
      let view = ARView(frame: .zero)
      view.scene.addAnchor(anchor)
      try await Task.sleep(nanoseconds: 300_000_000)
      return view
    }

    func testStepsOnceTheModelJoinsAScene() async throws {
      let live = startBeforeScene()
      let view = try await joinScene()
      XCTAssertTrue(live.isUpdating)
      live.stop()
      XCTAssertFalse(live.isUpdating)
      _ = view
    }

    func testStopBeforeTheSceneCancelsTheWait() async throws {
      let live = startBeforeScene()
      live.stop()
      let view = try await joinScene()
      XCTAssertFalse(live.isUpdating)
      _ = view
    }

    func testSteppingByHandBeforeTheSceneCancelsTheWait() async throws {
      let live = startBeforeScene()
      live.step(dt: 1.0 / 60.0)
      let view = try await joinScene()
      XCTAssertFalse(live.isUpdating)
      _ = view
    }

    func testSteppingByHandAfterTheWaitStopsTheSceneUpdates() async throws {
      let live = startBeforeScene()
      let view = try await joinScene()
      XCTAssertTrue(live.isUpdating)
      live.step(dt: 1.0 / 60.0)
      XCTAssertFalse(live.isUpdating)
      _ = view
    }
  }
#endif
