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

#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import RealityKit
  import XCTest
  import simd

  @testable import ThreeLiveRuntime

  /// Moves entities the way a system gesture does and reports it to the tracker. The gesture itself
  /// needs visionOS, so these tests say nothing about input.
  @MainActor
  final class XRSystemManipulationTests: XCTestCase {
    private let nodes = #"""
      {"nodes":[
        {"name":"Shelf","translation":[1,0,0],"children":[1]},
        {"name":"Box","translation":[0,1,0],"children":[2],"extras":{"xr":{"grab":"2-hand","anchor":"table","scale":{"min":0.5,"max":2}}}},
        {"name":"Lid","translation":[0,0.1,0]}
      ],"scenes":[{"nodes":[0]}]}
      """#

    private var live: XRLiveRealityKitSession!
    private var tracker: XRSystemGrabTracker!
    private var log: [String] = []

    private func load(baked: Bool = false) throws {
      let gltf = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(nodes.utf8)) as? [String: Any])
      let root = Entity()
      var parent = root
      for (name, position) in [
        ("Shelf", SIMD3<Float>(1, 0, 0)), ("Box", SIMD3<Float>(0, 1, 0)),
        ("Lid", SIMD3<Float>(0, 0.1, 0)),
      ] {
        let entity = Entity()
        entity.name = name
        if baked {
          // A flattened USD file: siblings at identity, with their place baked into the vertices.
          root.addChild(entity)
        } else {
          entity.position = position
          parent.addChild(entity)
          parent = entity
        }
      }
      live = XRLiveRealityKitSession(session: XRLiveRuntimeSession(gltf: gltf), root: root)
      tracker = XRSystemGrabTracker(live: live)
      tracker.onStart = { [unowned self] in log.append("start \($0)") }
      tracker.onMove = { [unowned self] in log.append("move \($0)") }
      tracker.onEnd = { [unowned self] in log.append("end \($0)") }
      tracker.onCancel = { [unowned self] in log.append("cancel \($0) \($1.rawValue)") }
    }

    private func entity(_ node: Int) throws -> Entity { try XCTUnwrap(live.entity(forNode: node)) }

    private func scenePosition(_ node: Int) -> SIMD3<Float> {
      XRSpatialMath.decompose(live.session.sceneMatrix(of: node)).translation
    }

    private func assertNear(
      _ a: SIMD3<Float>, _ b: SIMD3<Float>, file: StaticString = #filePath, line: UInt = #line
    ) {
      XCTAssertLessThan(simd_distance(a, b), 1e-4, "\(a) != \(b)", file: file, line: line)
    }

    func testSessionFollowsTheEntity() throws {
      try load()
      tracker.begin(1)
      try entity(1).position = [0, 1.5, -1]
      tracker.move(1)
      tracker.end(1)
      assertNear(scenePosition(1), [1, 1.5, -1])
      assertNear(scenePosition(2), [1, 1.6, -1])
      live.setNodeTransform(0, XRNodeTransform(translation: [2, 0, 0]))
      live.step(dt: 1 / 60)
      try assertNear(entity(1).position, [0, 1.5, -1])
      XCTAssertEqual(log, ["start 1", "move 1", "end 1"])
    }

    func testSessionDoesNotWriteToAHeldEntity() throws {
      try load()
      tracker.begin(1)
      try entity(1).position = [0, 1.5, -1]
      live.setNodeTransform(1, XRNodeTransform(translation: [9, 9, 9]))
      try assertNear(entity(1).position, [0, 1.5, -1])
      tracker.end(1)
      live.setNodeTransform(1, XRNodeTransform(translation: [0, 2, 0]))
      try assertNear(entity(1).position, [0, 2, 0])
    }

    func testFlattenedEntityKeepsItsPlaceAndMovesItsChildren() throws {
      try load(baked: true)
      tracker.begin(1)
      let turn = simd_quatf(angle: .pi / 2, axis: [0, 1, 0])
      try entity(1).transform = Transform(rotation: turn, translation: [0, 0.5, 0])
      tracker.move(1)
      // The box was at (1, 1, 0) in the scene.
      assertNear(scenePosition(1), [0, 1.5, -1])
      try assertNear(entity(2).position, [0, 0.5, 0])
      tracker.end(1)
      let before = try entity(1).transform.matrix
      live.setNodeTransform(1, try XCTUnwrap(live.session.nodeTransform(at: 1)))
      let after = try entity(1).transform.matrix
      for column in 0..<4 { XCTAssertLessThan(simd_distance(before[column], after[column]), 1e-4) }
    }

    func testEveryStartEndsOnce() throws {
      try load()
      tracker.move(1)
      tracker.end(1)
      tracker.begin(1)
      tracker.begin(1)
      tracker.end(1, canceledBy: .sessionHidden)
      // The system's own events for that grab arrive late.
      tracker.move(1)
      tracker.end(1)
      tracker.end(1, canceledBy: .inputLost)
      XCTAssertEqual(log, ["start 1", "cancel 1 session-hidden"])
      XCTAssertEqual(tracker.heldNodes, [])
    }

    /// A level surface of 2 x 1 m, centered at `center`.
    private func level(_ label: String?, at center: SIMD3<Float>) -> XRRoomSurface {
      var extent = simd_float4x4(simd_quatf(angle: -.pi / 2, axis: [1, 0, 0]))
      extent.columns.3 = SIMD4<Float>(center, 1)
      return XRRoomSurface(
        orientation: .horizontal, label: label, normal: [0, 1, 0], worldFromExtent: extent,
        size: [2, 1])
    }

    private func box(at center: SIMD3<Float>, half: Float = 0.1) -> [SIMD3<Float>] {
      (0..<8).map {
        center + half * SIMD3($0 & 1 == 0 ? -1 : 1, $0 & 2 == 0 ? -1 : 1, $0 & 4 == 0 ? -1 : 1)
      }
    }

    func testAnchorChoosesTheSurface() {
      let surfaces = [level("floor", at: .zero), level("table", at: [0, 0.3, 0])]
      func move(_ anchor: String, _ center: SIMD3<Float>) -> SIMD3<Float>? {
        XRRoomSurface.move(corners: box(at: center), anchor: anchor, surfaces: surfaces)
      }
      assertNear(move("floor", [0, 0.35, 0]) ?? .one, [0, -0.25, 0])
      assertNear(move("table", [0, 0.35, 0]) ?? .one, [0, 0.05, 0])
      assertNear(move("horizontal", [0, 0.35, 0]) ?? .one, [0, 0.05, 0])
      XCTAssertNil(move("vertical", [0, 0.35, 0]))
      XCTAssertNil(move("wall", [0, 0.35, 0]))
      XCTAssertNil(move("table", [0, 0.8, 0]), "too far")
      XCTAssertNil(move("table", [1.05, 0.35, 0]), "past the short edge")
      XCTAssertNil(move("table", [0, 0.35, 0.55]), "past the long edge")
    }

    func testRestsAgainstWallsAndCeilings() {
      var extent = matrix_identity_float4x4
      extent.columns.3 = [0, 1, -2, 1]
      let wall = XRRoomSurface(
        orientation: .vertical, label: "wall", normal: [0, 0, 1], worldFromExtent: extent,
        size: [3, 2])
      let ceiling = level("ceiling", at: [0, 2.4, 0])
      assertNear(
        XRRoomSurface.move(corners: box(at: [1, 1, -1.7]), anchor: "wall", surfaces: [wall])
          ?? .one, [0, 0, -0.2])
      assertNear(
        XRRoomSurface.move(corners: box(at: [0, 2.2, 0]), anchor: "ceiling", surfaces: [ceiling])
          ?? .one, [0, 0.1, 0])
    }

    func testReleasedNodeRestsBeforeItsEndIsReported() throws {
      for baked in [false, true] {
        try load(baked: baked)
        log = []
        let model = ModelEntity(mesh: .generateBox(size: 0.2))
        // A baked entity keeps its place in its vertices. The box is at (1, 1, 0) in the scene.
        model.position = baked ? [1, 1, 0] : .zero
        try entity(1).addChild(model)
        tracker.surfaces = { [self] in [level("table", at: [1, 0.5, 0])] }
        tracker.onEnd = { [unowned self] in
          log.append("end at \(String(format: "%.2f", scenePosition($0).y))")
        }

        tracker.begin(1)
        try entity(1).position.y -= 0.2
        tracker.end(1)
        XCTAssertEqual(log, ["start 1", "end at 0.60"], "baked: \(baked)")
        XCTAssertEqual(model.visualBounds(relativeTo: nil).min.y, 0.5, accuracy: 1e-4)

        // A canceled node stays where it was last moved to.
        tracker.begin(1)
        try entity(1).position.y += 0.1
        tracker.end(1, canceledBy: .inputLost)
        XCTAssertEqual(scenePosition(1).y, 0.7, accuracy: 1e-4)
      }
    }

    func testCancelFromAListener() throws {
      try load()
      tracker.onStart = { [unowned self] in
        log.append("start \($0)")
        tracker.end($0, canceledBy: .sessionEnd)
      }
      tracker.begin(1)
      tracker.begin(1)
      XCTAssertEqual(
        log, ["start 1", "cancel 1 session-end", "start 1", "cancel 1 session-end"])
    }

    func testResizingStaysInTheTraitRange() throws {
      try load()
      for (asked, expected) in [(1.5, 1.5), (5, 2), (0.1, 0.5)] as [(Float, Float)] {
        tracker.begin(1)
        try entity(1).scale = SIMD3(repeating: asked)
        tracker.end(1)
        XCTAssertEqual(try entity(1).scale.x, expected, accuracy: 1e-4)
        XCTAssertEqual(
          try XCTUnwrap(live.session.nodeTransform(at: 1)).scale.x, expected, accuracy: 1e-4)
      }
    }

    func testMovingKeepsAnAuthoredScaleOutsideTheRange() throws {
      try load()
      live.setNodeTransform(1, XRNodeTransform(scale: SIMD3(repeating: 0.01)))
      tracker.begin(1)
      try entity(1).position = [0, 3, 0]
      tracker.end(1)
      XCTAssertEqual(try entity(1).scale.x, 0.01, accuracy: 1e-6)
    }

    #if os(visionOS)
      @available(visionOS 26.0, *)
      func testComponentFollowsTheTraits() throws {
        try load()
        let grabs = XRSystemManipulation(live: live)
        let box = try entity(1)
        box.components.set(ModelComponent(mesh: .generateBox(size: 0.2), materials: []))
        grabs.attach()
        let component = try XCTUnwrap(box.components[ManipulationComponent.self])
        XCTAssertEqual(component.releaseBehavior, .stay)
        XCTAssertNotEqual(component.dynamics.scalingBehavior, .none)
        XCTAssertNotNil(box.components[InputTargetComponent.self])
        XCTAssertNil(try entity(0).components[ManipulationComponent.self])

        grabs.onGrabCancel = { [unowned self] in log.append("cancel \($0) \($1.rawValue)") }
        grabs.tracker.begin(1)
        grabs.cancelGrabs(reason: .sessionHidden)
        XCTAssertNotNil(box.components[ManipulationComponent.self])
        grabs.tracker.begin(1)
        grabs.stop()
        XCTAssertNil(box.components[ManipulationComponent.self])
        XCTAssertEqual(log, ["cancel 1 session-hidden", "cancel 1 session-end"])
      }
    #endif
  }
#endif
