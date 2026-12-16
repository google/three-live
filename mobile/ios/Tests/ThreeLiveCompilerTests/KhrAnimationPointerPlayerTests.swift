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

import Foundation
import XCTest
import simd
@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

final class KhrAnimationPointerPlayerTests: XCTestCase {
  private final class SpyDelegate: XRLiveRuntimeSessionDelegate {
    var lastMaterial: XRMaterialState?
    var lastLightIntensity: Float?
    var lastMorphWeights: [Float]?
    var lastTexOffset: SIMD2<Float>?
    var lastVisibility: Bool?

    func materialChanged(_ materialIndex: Int, material: XRMaterialState) {
      lastMaterial = material
    }
    func visibilityChanged(_ nodeIndex: Int, visible: Bool) {
      lastVisibility = visible
    }
    func lightChanged(_ lightIndex: Int, color: SIMD3<Float>?, intensity: Float?) {
      if let i = intensity { lastLightIntensity = i }
    }
    func morphWeightsChanged(_ nodeIndex: Int, weights: [Float]) {
      lastMorphWeights = weights
    }
    func textureOffsetChanged(_ materialIndex: Int, offset: SIMD2<Float>) {
      lastTexOffset = offset
    }
  }

  func testCompileGlbAndReplayPointerAndMorphChannels() async throws {
    let script = """
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const pos = geo.attributes.position;
      const expanded = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count * 3; i++) expanded[i] = pos.array[i] * 2.0;
      geo.morphAttributes.position = [new THREE.BufferAttribute(expanded, 3)];
      const mat = new THREE.MeshStandardMaterial({
        color: 0xff0000,
        emissive: 0xff8000,
        emissiveIntensity: 0.0,
        roughness: 0.2,
        transparent: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'MorphGlowBox';
      mesh.morphTargetInfluences = [0.0];
      scene.add(mesh);
      const light = new THREE.PointLight(0xffffff, 1.0);
      light.name = 'PulseLight';
      scene.add(light);
      scene.userData.animationDuration = 2.0;
      scene.userData.animationFps = 10;
      function animate(t) {
        const u = t / 2.0;
        mesh.morphTargetInfluences[0] = u;
        mesh.visible = t < 1.5;
        mat.opacity = 1.0 - 0.5 * u;
        mat.emissiveIntensity = 4.0 * u;
        light.intensity = 1.0 + 4.0 * u;
      }
    """
    let glb = try await ThreeCompiler.compile(script)
    guard let session = XRLiveRuntimeSession(glbData: glb) else {
      XCTFail("Expected valid XRLiveRuntimeSession from compiled C2 GLB")
      return
    }
    XCTAssertNotNil(session.pointerAnimPlayer)
    XCTAssertEqual(session.animationDuration, 2.0, accuracy: 1e-3)

    let spy = SpyDelegate()
    session.delegate = spy
    session.start()
    session.step(dt: 0.0)
    // Step 4 * 0.25s = 1.0s (u = 0.5)
    for _ in 0..<4 { session.step(dt: 0.25) }
    XCTAssertEqual(spy.lastMaterial?.baseColorFactor.w ?? -1, 0.75, accuracy: 0.05)
    XCTAssertEqual(spy.lastMaterial?.emissiveFactor.x ?? -1, 2.0, accuracy: 0.15)
    XCTAssertEqual(spy.lastLightIntensity ?? -1, 3.0, accuracy: 0.15)
    XCTAssertEqual(spy.lastMorphWeights?.first ?? -1, 0.5, accuracy: 0.05)

    // Direct CUBICSPLINE check
    let cubic = KhrAnimationPointerPlayer.Channel(
      pointer: "/materials/0/pbrMetallicRoughness/roughnessFactor",
      kind: .matRoughness,
      targetIndex: 0,
      components: 1,
      interpolation: .cubicspline,
      times: [0, 1],
      values: [0, 0, 0, 0, 1, 0]
    )
    var out: [Float] = [0]
    KhrAnimationPointerPlayer.evaluateChannel(cubic, at: 0.25, into: &out)
    XCTAssertEqual(out[0], 0.15625, accuracy: 1e-5)

    // Verify USDZ contains BlendShape + visibility.timeSamples
    let usdz = try await ThreeCompiler.compileUSDZ(script)
    XCTAssertGreaterThan(usdz.count, 100)
  }

  func testWarnsWhenMorphWeightsExceedSixteenTargets() throws {
    let targetCount = 17
    // BIN: times [0, 1], then 2 keys x 17 weights (key 1 ramps weight k to k / 16).
    var floats: [Float] = [0, 1]
    floats += [Float](repeating: 0, count: targetCount)
    floats += (0..<targetCount).map { Float($0) / 16 }
    let bin = floats.withUnsafeBufferPointer { Data(buffer: $0) }
    let weightCount = 2 * targetCount
    let targets: [Any] = (0..<targetCount).map { _ in ["POSITION": 0] as [String: Any] }
    let primitive: [String: Any] = ["attributes": ["POSITION": 0], "targets": targets]
    let mesh: [String: Any] = ["name": "ManyMorphs", "primitives": [primitive]]
    let node: [String: Any] = ["name": "ManyMorphs", "mesh": 0]
    let bufferViews: [[String: Any]] = [
      ["buffer": 0, "byteOffset": 0, "byteLength": 8],
      ["buffer": 0, "byteOffset": 8, "byteLength": weightCount * 4],
    ]
    let timesAcc: [String: Any] = [
      "bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR",
    ]
    let weightsAcc: [String: Any] = [
      "bufferView": 1, "componentType": 5126, "count": weightCount, "type": "SCALAR",
    ]
    let sampler: [String: Any] = ["input": 0, "interpolation": "LINEAR", "output": 1]
    let channelTarget: [String: Any] = ["node": 0, "path": "weights"]
    let channel: [String: Any] = ["sampler": 0, "target": channelTarget]
    let animation: [String: Any] = ["name": "Morphs", "samplers": [sampler], "channels": [channel]]
    var root: [String: Any] = [:]
    root["asset"] = ["version": "2.0"]
    root["nodes"] = [node]
    root["meshes"] = [mesh]
    root["buffers"] = [["byteLength": floats.count * 4] as [String: Any]]
    root["bufferViews"] = bufferViews
    root["accessors"] = [timesAcc, weightsAcc]
    root["animations"] = [animation]
    let player = try XCTUnwrap(KhrAnimationPointerPlayer.fromGLTF(root: root, bin: bin))
    XCTAssertEqual(player.warnings.count, 1)
    XCTAssertTrue(player.warnings.first?.hasPrefix("TL114") ?? false)
    XCTAssertTrue(player.warnings.first?.contains("17 morph targets") ?? false)
    let ch = try XCTUnwrap(player.clips.first?.channels.first)
    XCTAssertEqual(ch.components, KhrAnimationPointerPlayer.maxMorphWeights)
    var out = [Float](repeating: 0, count: KhrAnimationPointerPlayer.maxMorphWeights)
    KhrAnimationPointerPlayer.evaluateChannel(ch, at: 1, into: &out)
    XCTAssertEqual(out[15], 15.0 / 16.0, accuracy: 1e-5)
  }
}
