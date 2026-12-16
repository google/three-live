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

final class VertexAnimMorphBakeParityTests: XCTestCase {
  private final class MorphSpyDelegate: XRLiveRuntimeSessionDelegate {
    var sawNonZeroWeight = false
    var latest: [Int: [Float]] = [:]
    func morphWeightsChanged(_ nodeIndex: Int, weights: [Float]) {
      latest[nodeIndex] = weights
      if weights.contains(where: { $0 > 0.5 }) {
        sawNonZeroWeight = true
      }
    }
  }

  /// Reads a tightly packed little-endian FLOAT accessor from the GLB BIN chunk.
  private func readFloats(
    _ gltf: [String: Any], _ glb: Data, accessor accIdx: Int, comps: Int
  ) throws -> [Float] {
    let jsonLen = glb.withUnsafeBytes { raw -> Int in
      Int(raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian)
    }
    let binStart = 20 + jsonLen + 8
    let accessors = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    let views = try XCTUnwrap(gltf["bufferViews"] as? [[String: Any]])
    let acc = accessors[accIdx]
    let bv = views[try XCTUnwrap(acc["bufferView"] as? Int)]
    let off = binStart + ((bv["byteOffset"] as? Int) ?? 0) + ((acc["byteOffset"] as? Int) ?? 0)
    let n = try XCTUnwrap(acc["count"] as? Int) * comps
    return glb.withUnsafeBytes { raw in
      (0..<n).map { i in
        Float(bitPattern: raw.loadUnaligned(fromByteOffset: off + i * 4, as: UInt32.self).littleEndian)
      }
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

  func testDeformingMeshVertexAnimBakesToCoreMorphTargetsAndUsdzBlendShapes() async throws {
    let script = """
      const geo = new THREE.PlaneGeometry(2, 2, 4, 4);
      const pos = geo.attributes.position;
      const baseZ = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) baseZ[i] = pos.getZ(i);
      const flag = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
      );
      flag.name = 'WaveFlag';
      scene.add(flag);

      scene.userData.animationDuration = 2.0;
      scene.userData.animationFps = 12;
      function animate(t) {
        const env = Math.sin((t / 2.0) * Math.PI * 2);
        for (let i = 0; i < pos.count; i++) {
          pos.setZ(i, baseZ[i] + Math.sin(pos.getX(i) * Math.PI) * 0.35 * env);
        }
        pos.needsUpdate = true;
        geo.computeVertexNormals();
      }
      """

    let glb = try await ThreeCompiler.compile(script)
    let gltf = try parseGlbJson(glb)
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let prims = try XCTUnwrap(meshes[0]["primitives"] as? [[String: Any]])
    let targets = try XCTUnwrap(prims[0]["targets"] as? [[String: Any]])
    XCTAssertGreaterThanOrEqual(targets.count, 4)
    XCTAssertLessThanOrEqual(targets.count, 16)
    XCTAssertNotNil(targets[0]["POSITION"])
    XCTAssertNotNil(targets[0]["NORMAL"])

    let anims = try XCTUnwrap(gltf["animations"] as? [[String: Any]])
    let channels = try XCTUnwrap(anims[0]["channels"] as? [[String: Any]])
    let hasWeights = channels.contains { ch in
      (ch["target"] as? [String: Any])?["path"] as? String == "weights"
    }
    XCTAssertTrue(hasWeights, "C8a GLB must emit core glTF 2.0 weights channel")

    // Replay weights channel in iOS XRLiveRuntimeSession
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let spy = MorphSpyDelegate()
    session.delegate = spy
    session.start()

    // End-to-end: replayed weights must deform the compiler-produced targets
    // like Three.js (vertex x = 0.5: z = 0.35 * sin(PI * t)).
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let flagNode = try XCTUnwrap(nodes.firstIndex { $0["name"] as? String == "WaveFlag" })
    let attrs = try XCTUnwrap(prims[0]["attributes"] as? [String: Any])
    let base = try readFloats(gltf, glb, accessor: try XCTUnwrap(attrs["POSITION"] as? Int), comps: 3)
    let deltas = try targets.map {
      try readFloats(gltf, glb, accessor: try XCTUnwrap($0["POSITION"] as? Int), comps: 3)
    }
    let probe = try XCTUnwrap(
      (0..<(base.count / 3)).first { abs(base[$0 * 3] - 0.5) < 1e-4 && abs(base[$0 * 3 + 1]) < 1e-4 })
    func deformedZ() throws -> Float {
      let w = try XCTUnwrap(spy.latest[flagNode])
      var z = base[probe * 3 + 2]
      for k in 0..<min(w.count, deltas.count) { z += w[k] * deltas[k][probe * 3 + 2] }
      return z
    }
    for _ in 0..<5 { session.step(dt: 0.1) }
    XCTAssertEqual(try deformedZ(), 0.35, accuracy: 0.02)
    for _ in 0..<10 { session.step(dt: 0.1) }
    XCTAssertEqual(try deformedZ(), -0.35, accuracy: 0.02)
    XCTAssertTrue(spy.sawNonZeroWeight, "iOS runtime must replay C8a baked morph target weights")

    // USDZ export carries BlendShape + blendShapeWeights.timeSamples for RealityKit
    let usdz = try await ThreeCompiler.compileUSDZ(script)
    let usdzStr = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzStr.contains("def BlendShape"))
    XCTAssertTrue(usdzStr.contains("blendShapeWeights.timeSamples"))
  }
}
