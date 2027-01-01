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

  /// A box at the origin of a rotated stand, with the entities nested like the nodes.
  @MainActor
  final class XRNestedEntityTests: XCTestCase {
    private let quarterTurn = simd_quatf(angle: .pi / 2, axis: [0, 1, 0])

    private func load(
      nested: Bool = true
    ) throws -> (live: XRLiveRealityKitSession, stand: Entity, box: Entity) {
      let half = Float(0.5).squareRoot()
      let json = """
        {"nodes":[
          {"name":"Stand","translation":[1,0,0],"rotation":[0,\(half),0,\(half)],"children":[1]},
          {"name":"Box"}
        ],"scenes":[{"nodes":[0]}]}
        """
      let gltf = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
      let root = Entity()
      let stand = Entity()
      stand.name = "Stand"
      let box = Entity()
      box.name = "Box"
      root.addChild(stand)
      if nested {
        stand.transform = Transform(rotation: quarterTurn, translation: [1, 0, 0])
        stand.addChild(box)
      } else {
        // A flattened USD file: siblings at identity, with their place baked into the vertices.
        root.addChild(box)
      }
      let session = XRLiveRuntimeSession(gltf: gltf)
      return (XRLiveRealityKitSession(session: session, root: root), stand, box)
    }

    private func assertNear(
      _ a: SIMD3<Float>, _ b: SIMD3<Float>, file: StaticString = #filePath, line: UInt = #line
    ) {
      XCTAssertLessThan(simd_distance(a, b), 1e-4, "\(a) != \(b)", file: file, line: line)
    }

    func testChildMovesInItsParentsSpace() throws {
      let (live, _, box) = try load()
      live.setNodeTransform(1, XRNodeTransform(translation: [1, 0, 0]))
      assertNear(box.position, [1, 0, 0])
      assertNear(box.position(relativeTo: nil), [1, 0, -1])
      assertNear(
        XRSpatialMath.decompose(live.session.sceneMatrix(of: 1)).translation, [1, 0, -1])
    }

    func testChildMovesOnceWithItsParent() throws {
      let (live, _, box) = try load()
      live.setNodeTransform(0, XRNodeTransform(translation: [3, 0, 0], rotation: quarterTurn))
      assertNear(box.position, [0, 0, 0])
      assertNear(box.position(relativeTo: nil), [3, 0, 0])
    }

    func testFlattenedChildStillFollowsItsParent() throws {
      let (live, stand, box) = try load(nested: false)
      live.setNodeTransform(0, XRNodeTransform(translation: [3, 0, 0], rotation: quarterTurn))
      assertNear(stand.position, [2, 0, 0])
      assertNear(box.position, [2, 0, 0])
    }
  }
#endif
