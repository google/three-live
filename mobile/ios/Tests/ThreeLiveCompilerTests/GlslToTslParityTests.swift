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
import simd
import ThreeLiveCompiler
import ThreeLiveRuntime
import XCTest

final class GlslToTslParityTests: XCTestCase {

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

  func testGlslShaderMaterialTranspilesBakesTextureAndEvaluatesVertexPosition() async throws {
    let script = """
      const stripeMat = new THREE.ShaderMaterial({
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec2 vUv;
          void main() {
            float s = step(0.5, fract(vUv.x * 4.0));
            gl_FragColor = vec4(mix(vec3(0.1, 0.2, 0.4), vec3(0.95, 0.5, 0.1), s), 1.0);
          }
        `,
      });
      stripeMat.name = 'StripeMat';
      const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stripeMat);
      box.name = 'StripeBox';
      scene.add(box);

      const waveMat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uAmp: { value: 0.25 } },
        vertexShader: `
          uniform float uTime;
          uniform float uAmp;
          varying vec2 vUv;
          void main() {
            vUv = uv;
            vec3 pos = position;
            pos.y += sin(pos.x * 4.0 + uTime) * uAmp;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
          }
        `,
        fragmentShader: `
          varying vec2 vUv;
          void main() {
            gl_FragColor = vec4(vUv.x, vUv.y, 0.8, 1.0);
          }
        `,
      });
      waveMat.name = 'WaveMat';
      const wavePlane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 4, 4), waveMat);
      wavePlane.name = 'WavePlane';
      scene.add(wavePlane);

      const badMat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(0x2288ff) } },
        fragmentShader: `
          uniform sampler2D uTex;
          varying vec2 vUv;
          void main() {
            gl_FragColor = texture2D(uTex, vUv);
          }
        `,
      });
      badMat.name = 'BadShader';
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), badMat));
      """

    let glb = try await ThreeCompiler.compile(script)
    let gltf = try parseGlbJson(glb)
    let mats = try XCTUnwrap(gltf["materials"] as? [[String: Any]])

    let stripeMat = try XCTUnwrap(mats.first { ($0["name"] as? String) == "StripeMat" })
    let stripeExtras = try XCTUnwrap(stripeMat["extras"] as? [String: Any])
    let stripeTsl = try XCTUnwrap(stripeExtras["tsl"])
    let stripePbr = try XCTUnwrap(stripeMat["pbrMetallicRoughness"] as? [String: Any])
    XCTAssertNotNil(
      stripePbr["baseColorTexture"],
      "Portable GLB must bake static PNG baseColorTexture for UV ShaderMaterial"
    )

    let validatedStripe = try XRTslMaterialValidator.validateDetailed(
      stripeTsl,
      materialLabel: "StripeMat"
    ).get()
    XCTAssertFalse(validatedStripe.usesTime)

    let waveMat = try XCTUnwrap(mats.first { ($0["name"] as? String) == "WaveMat" })
    let waveTsl = try XCTUnwrap((waveMat["extras"] as? [String: Any])?["tsl"])
    let validatedWave = try XRTslMaterialValidator.validateDetailed(
      waveTsl,
      materialLabel: "WaveMat"
    ).get()
    XCTAssertTrue(validatedWave.usesVertexPosition)
    // Nothing in the script animates `uTime`, so it stays a static uniform
    // (conventional time names map to the TSL time builtin only when an
    // animate loop exists).
    XCTAssertFalse(validatedWave.usesTime)

    let buf = validatedWave.makeDefaultBuffer()
    let displaced = try XCTUnwrap(
      validatedWave.evaluateVertexPosition(
        buf68: buf,
        positionLocal: SIMD3<Float>(Float.pi / 8.0, 1.0, 0.0)
      )
    )
    XCTAssertEqual(displaced.y, 1.25, accuracy: 1e-3)

    // The CPU reference refuses graphs it cannot evaluate exactly (world-space builtins).
    let worldNodes: [[String: Any]] = [
      ["op": "builtin", "type": "vec3", "name": "positionWorld"],
      ["op": "const", "type": "vec3", "value": [0.0, 1.0, 0.0]],
      ["op": "add", "type": "vec3", "args": [0, 1]],
    ]
    let worldRaw: [String: Any] = [
      "version": 1,
      "nodes": worldNodes,
      "outputs": ["position": 2],
    ]
    let worldGraph = try XRTslMaterialValidator.validateDetailed(
      worldRaw,
      materialLabel: "WorldDisp"
    ).get()
    XCTAssertNil(
      worldGraph.evaluateVertexPosition(
        buf68: worldGraph.makeDefaultBuffer(),
        positionLocal: SIMD3<Float>(1, 0, 0)
      )
    )

    let badMat = try XCTUnwrap(mats.first { ($0["name"] as? String) == "BadShader" })
    XCTAssertNil((badMat["extras"] as? [String: Any])?["tsl"])

    // USDZ export carries TSLGraph and outputs:displacement
    let usdz = try await ThreeCompiler.compileUSDZ(script)
    let usdzStr = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzStr.contains("def NodeGraph \"TSLGraph\""))
    XCTAssertTrue(usdzStr.contains("outputs:displacement"))
  }
}
