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

// `<model-viewer>` / `<three-live>` `skybox-height` geometry: the three.js `GroundedSkybox`
// sphere whose lower half is flattened onto a ground plane `height` below its center, with
// equirectangular UVs. Draw it with an unlit material of the `skybox-image` texture, centered
// on the camera target, raised by `height` (the web viewer uses a radius of 10 × the model's
// bounding radius).

import Foundation

/// Mesh buffers for a ground-projected skybox (shared with the web and Android viewers).
public struct XRGroundedSkybox: Sendable, Equatable {
  /// Flat `x y z` positions.
  public var positions: [Float]
  /// Flat `u v` equirectangular texture coordinates (`v = 1` at the top).
  public var uvs: [Float]
  /// Triangle indices, wound to face the inside of the sphere.
  public var indices: [UInt32]

  /// `<model-viewer>` `GROUNDED_SKYBOX_SIZE`: the skybox radius in model bounding radii.
  public static let radiusScale: Double = 10

  /// Builds the geometry, or `nil` unless `height`, `radius` and `resolution` are positive.
  public static func make(height: Double, radius: Double, resolution: Int = 128) -> XRGroundedSkybox? {
    guard height > 0, radius > 0, resolution > 0, height.isFinite, radius.isFinite else { return nil }
    let w = 2 * resolution
    let h = resolution
    var positions: [Float] = []
    var uvs: [Float] = []
    var indices: [UInt32] = []
    positions.reserveCapacity((w + 1) * (h + 1) * 3)
    let y1 = -height * 3 / 2
    for iy in 0...h {
      let v = Double(iy) / Double(h)
      let y = radius * cos(v * .pi)
      let ring = max(0, radius * radius - y * y).squareRoot()
      let uOffset = iy == 0 ? 0.5 / Double(w) : (iy == h ? -0.5 / Double(w) : 0)
      for ix in 0...w {
        let u = Double(ix) / Double(w)
        let phi = u * 2 * .pi
        // three.js SphereGeometry, mirrored in z (`geometry.scale(1, 1, -1)`).
        var p = SIMD3<Double>(-ring * cos(phi), y, -ring * sin(phi))
        if p.y < 0 {
          // Smooth transition from the flat floor to the sphere.
          p *= p.y < y1 ? -height / p.y : 1 - p.y * p.y / (3 * y1 * y1)
        }
        positions += [Float(p.x), Float(p.y), Float(p.z)]
        uvs += [Float(u + uOffset), Float(1 - v)]
      }
    }
    for iy in 0..<h {
      for ix in 0..<w {
        let a = UInt32(iy * (w + 1) + ix + 1)
        let b = UInt32(iy * (w + 1) + ix)
        let c = UInt32((iy + 1) * (w + 1) + ix)
        let d = UInt32((iy + 1) * (w + 1) + ix + 1)
        if iy != 0 { indices += [a, b, d] }
        if iy != h - 1 { indices += [b, c, d] }
      }
    }
    return XRGroundedSkybox(positions: positions, uvs: uvs, indices: indices)
  }
}
