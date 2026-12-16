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

import Foundation
import ThreeLiveCompiler
import ThreeLiveRuntime
import XCTest
import simd

final class AnimateToOnTickParityTests: XCTestCase {
  private final class OnTickSpyDelegate: XRLiveRuntimeSessionDelegate {
    var transforms: [Int: XRNodeTransform] = [:]
    var materials: [Int: XRMaterialState] = [:]

    func nodeTransformChanged(_ nodeIndex: Int, transform: XRNodeTransform) {
      transforms[nodeIndex] = transform
    }

    func materialChanged(_ materialIndex: Int, material: XRMaterialState) {
      materials[materialIndex] = material
    }
  }

  private func parseGlbJson(_ glb: Data) throws -> [String: Any] {
    XCTAssertGreaterThanOrEqual(glb.count, 20)
    let jsonLen = glb.withUnsafeBytes { raw -> UInt32 in
      raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian
    }
    let jsonData = glb.subdata(in: 20..<(20 + Int(jsonLen)))
    return try XCTUnwrap(
      JSONSerialization.jsonObject(with: jsonData) as? [String: Any]
    )
  }

  func testAnimateLowersToOnTickWithDualModePortabilityAndUsdzTimeSamples() async throws {
    let script = """
      const wheel = new THREE.Mesh(
        new THREE.BoxGeometry(1, 0.2, 1),
        new THREE.MeshStandardMaterial({ color: 0x336699 })
      );
      wheel.name = 'wheel';
      wheel.rotation.x = 0.5;
      scene.add(wheel);

      const bob = new THREE.Mesh(
        new THREE.SphereGeometry(0.3, 8, 8),
        new THREE.MeshStandardMaterial({
          color: 0xff8800,
          emissive: 0x00ffaa,
          emissiveIntensity: 0.0,
        })
      );
      bob.name = 'bob';
      bob.position.set(1.5, 1.0, -2.0);
      scene.add(bob);

      function animate(t, dt) {
        wheel.rotation.y += 2.0 * dt;
        bob.position.y = 1.0 + Math.sin(t * 2.0) * 0.25;
        bob.material.emissiveIntensity = 1.5 + Math.sin(t * 3.0) * 0.5;
      }
      """

    let glb = try await ThreeCompiler.compile(script)
    let gltf = try parseGlbJson(glb)

    // Dual-mode portable GLB carries both KHR_interactivity event/onTick and superseded ProceduralLoop
    let exts = try XCTUnwrap(gltf["extensions"] as? [String: Any])
    let inter = try XCTUnwrap(exts["KHR_interactivity"] as? [String: Any])
    let graphs = try XCTUnwrap(inter["graphs"] as? [[String: Any]])
    let decls = try XCTUnwrap(graphs[0]["declarations"] as? [[String: Any]])
    let ops = decls.compactMap { $0["op"] as? String }
    XCTAssertTrue(ops.contains("event/onTick"))
    XCTAssertTrue(ops.contains("math/quatFromAxisAngle"))
    XCTAssertTrue(ops.contains("math/quatMul"))

    let anims = try XCTUnwrap(gltf["animations"] as? [[String: Any]])
    let animExtras = try XCTUnwrap(anims[0]["extras"] as? [String: Any])
    XCTAssertEqual(animExtras["supersededByInteractivity"] as? Bool, true)

    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let wheelIdx = try XCTUnwrap(nodes.firstIndex { ($0["name"] as? String) == "wheel" })
    let bobIdx = try XCTUnwrap(nodes.firstIndex { ($0["name"] as? String) == "bob" })

    // Verify iOS XRLiveRuntimeSession suppresses fallback clip and executes infinite onTick
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    XCTAssertTrue(session.hasOnTickInteractivity)
    XCTAssertTrue(session.isAnimationSupersededByInteractivity(0))
    XCTAssertNil(session.defaultAutoplayAnimationIndex)
    XCTAssertNil(session.pointerAnimPlayer)

    let spy = OnTickSpyDelegate()
    session.delegate = spy
    session.start()
    // Sample at t = 6 s, past the 4 s fallback-clip bake window, so only the
    // onTick graph (not baked samples) can produce these values.
    for _ in 0..<60 {
      session.step(dt: 0.1)
    }

    let wheelTransform = try XCTUnwrap(spy.transforms[wheelIdx])
    let sx = Float(sin(0.25))
    let cx = Float(cos(0.25))
    let sy = Float(sin(6.0))
    let cy = Float(cos(6.0))
    let qv = wheelTransform.rotation.vector
    let dot = abs(qv.x * (sx * cy) + qv.y * (cx * sy) + qv.z * (sx * sy) + qv.w * (cx * cy))
    XCTAssertGreaterThan(dot, 0.999)

    let bobTransform = try XCTUnwrap(spy.transforms[bobIdx])
    XCTAssertEqual(bobTransform.translation.x, 1.5, accuracy: 1e-4)
    XCTAssertEqual(bobTransform.translation.y, Float(1.0 + sin(12.0) * 0.25), accuracy: 1e-3)
    XCTAssertEqual(bobTransform.translation.z, -2.0, accuracy: 1e-4)

    let bobMeshIdx = try XCTUnwrap(nodes[bobIdx]["mesh"] as? Int)
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let bobPrims = try XCTUnwrap(meshes[bobMeshIdx]["primitives"] as? [[String: Any]])
    let bobMatIdx = try XCTUnwrap(bobPrims[0]["material"] as? Int)
    let bobMat = try XCTUnwrap(spy.materials[bobMatIdx])
    let expectedStrength = Float(1.5 + sin(18.0) * 0.5)
    XCTAssertEqual(bobMat.emissiveFactor.y, expectedStrength, accuracy: 1e-2)

    // USDZ export always preserves baked .timeSamples (including wheel's 2nd-arg dt rotation!)
    let usdz = try await ThreeCompiler.compileUSDZ(script)
    let usdzStr = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzStr.contains("timeSamples"))
    XCTAssertTrue(
      usdzStr.contains("orient.timeSamples") || usdzStr.contains("rotateXYZ.timeSamples"),
      "USDZ must include baked rotation timeSamples for 2-param animate(t, dt)"
    )
  }
}
