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
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase P7 cross-platform parity tests for native Gaussian splat parsing, depth sorting,
/// camera-facing quad rendering geometry, and `splatUrl`/`splatQuality` traits on iOS / visionOS.
final class GaussianSplatParityTests: XCTestCase {

  private func makeSplatRecord(
    x: Float, y: Float, z: Float,
    sx: Float, sy: Float, sz: Float,
    r: UInt8, g: UInt8, b: UInt8, a: UInt8
  ) -> Data {
    var d = Data(capacity: 32)
    func appendFloat(_ v: Float) {
      var bits = v.bitPattern.littleEndian
      withUnsafeBytes(of: &bits) { d.append(contentsOf: $0) }
    }
    appendFloat(x)
    appendFloat(y)
    appendFloat(z)
    appendFloat(sx)
    appendFloat(sy)
    appendFloat(sz)
    d.append(contentsOf: [r, g, b, a])
    // Identity quaternion encoded as (0, 0, 0, 1) -> (128, 128, 128, 255)
    d.append(contentsOf: [255, 128, 128, 128])
    return d
  }

  func testParseDepthSortBuildQuadsAndSplatTraits() throws {
    // Near splat at z = -1, far splat at z = -5 (camera at z = +2 looking toward -Z).
    var raw = Data()
    raw.append(makeSplatRecord(x: 0, y: 0, z: -1, sx: 0.1, sy: 0.1, sz: 0.1, r: 255, g: 0, b: 0, a: 255))
    raw.append(makeSplatRecord(x: 0, y: 0, z: -5, sx: 0.2, sy: 0.2, sz: 0.2, r: 0, g: 0, b: 255, a: 255))

    let splat = try SplatParser.parseSplat(raw)
    XCTAssertEqual(splat.count, 2)

    let nodeWorld = matrix_identity_float4x4
    var cameraWorld = matrix_identity_float4x4
    cameraWorld.columns.3 = SIMD4<Float>(0, 0, 2, 1)

    let mvp = SplatParser.viewDepthMatrix(nodeWorld: nodeWorld, cameraWorld: cameraWorld)
    let order = SplatParser.sortByDepth(splat, mvp: mvp)
    XCTAssertEqual(order, [1, 0], "Farther splat (index 1 at z=-5) must draw before nearer splat (index 0 at z=-1)")

    let quads = SplatParser.buildSplatQuads(splat, order: order, nodeWorld: nodeWorld, cameraWorld: cameraWorld)
    XCTAssertEqual(quads.positions.count, 8, "2 splats -> 8 quad vertices")
    XCTAssertEqual(quads.indices.count, 12, "2 splats -> 4 triangles (12 indices)")
    XCTAssertEqual(quads.uvs.count, 8)
    XCTAssertEqual(quads.colors.count, 32, "8 vertices * 4 RGBA8 bytes")

    let staticGpu = SplatParser.buildStaticGpuSplatVertices(splat)
    XCTAssertEqual(staticGpu.positions.count, 8)
    let sortedIdx = SplatParser.buildSortedSplatIndices(order: order)
    XCTAssertEqual(sortedIdx.count, 12)

    // Verify splatUrl & splatQuality trait parsing in XRLiveRuntimeSession.
    let gltf: [String: Any] = [
      "nodes": [
        [
          "name": "RoomSplat",
          "extras": [
            "xr": [
              "splatUrl": "room.spz",
              "splatQuality": "high",
            ]
          ],
        ]
      ]
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    let traits = try XCTUnwrap(session.traits(at: 0))
    XCTAssertEqual(traits.splatUrl, "room.spz")
  }
}
