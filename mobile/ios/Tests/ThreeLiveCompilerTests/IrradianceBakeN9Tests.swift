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

/// Phase N9 cross-platform parity tests for 1-bounce diffuse & emissive irradiance
/// baking (`THREE.AOBaker.bake(scene, { bounce: true })`) on iOS / visionOS.
final class IrradianceBakeN9Tests: XCTestCase {

  func testCoveNightRoomOneBounceIrradianceCompilesToGlbWithVertexColors() async throws {
    let script = """
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0xd0d0d0 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.name = 'Floor';
      scene.add(floor);

      const cove = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2, 1, 1),
        new THREE.MeshStandardMaterial({
          color: 0x333333,
          emissive: new THREE.Color(1.0, 0.7, 0.3),
          emissiveIntensity: 2.0
        })
      );
      cove.rotation.x = Math.PI / 2;
      cove.position.y = 0.5;
      cove.name = 'CoveLight';
      scene.add(cove);

      THREE.AOBaker.bake(scene, {
        bounce: true,
        samples: 16,
        radius: 2.0,
        maxEdgeLength: 0,
        sunColor: [0, 0, 0],
        skyColor: [0, 0, 0],
        bounceIntensity: 1.0,
        emissiveBoost: 1.5
      });
      """

    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 100)
    // Verify GLB contains COLOR_0 attribute produced by 1-bounce irradiance bake
    let jsonLen = Int(
      glb.withUnsafeBytes { $0.load(fromByteOffset: 12, as: UInt32.self).littleEndian }
    )
    let jsonStr = String(data: glb.subdata(in: 20..<(20 + jsonLen)), encoding: .utf8) ?? ""
    XCTAssertTrue(jsonStr.contains("COLOR_0"), "Expected baked COLOR_0 irradiance attribute in GLB")
  }

  func testParallelNativeAOBakeOver256VerticesAndWalkableSceneCompile() async throws {
    let script = """
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(4, 4, 20, 20),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.name = 'WalkableFloor';
      floor.userData.xr = { navigable: 'walkable' };
      scene.add(floor);

      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(4, 2, 0.2),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      wall.position.set(0, 1, -2);
      wall.name = 'BackWall';
      scene.add(wall);

      const receipt = THREE.AOBaker.bake(scene, {
        samples: 16,
        radius: 1.0,
        maxEdgeLength: 0,
      });
      if (receipt.vertexCount < 300 || receipt.usedNativeKernel !== true) {
        throw new Error('Expected parallel native AO over >256 verts: ' + JSON.stringify(receipt));
      }
      """

    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 500)
    let jsonLen = Int(
      glb.withUnsafeBytes { $0.load(fromByteOffset: 12, as: UInt32.self).littleEndian }
    )
    let jsonStr = String(data: glb.subdata(in: 20..<(20 + jsonLen)), encoding: .utf8) ?? ""
    XCTAssertTrue(jsonStr.contains("COLOR_0"), "Expected COLOR_0 from parallel native AO kernel")
    XCTAssertFalse(jsonStr.contains("__tlAOTarget"), "Internal AO marker must never leak to GLB")
  }
}
