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

/// Where the model sits in the room, and how big it is. Matches Android's `ArPlacement` and the web
/// viewer's AR mode.
public struct XRArPlacement: Sendable, Equatable {
  private let pivot: SIMD3<Float>
  private let baseScale: Float
  private var userScale: Float = 1

  /// Whether the user has put the model down. Until then it follows the middle of the screen.
  public private(set) var placed = false
  /// Heading in radians, counterclockwise seen from above.
  public private(set) var yaw: Float = 0
  public private(set) var position: SIMD3<Float>?

  /// - Parameters:
  ///   - center: Center of the model's box, in model space.
  ///   - halfExtents: Half the size of the model's box.
  ///   - fixedScale: Keep the model at its real size instead of fitting it to a tabletop.
  ///   - wallPlacement: Anchor vertically at the model's center instead of its bottom (`ar-placement="wall"`).
  public init(
    center: SIMD3<Float>, halfExtents: SIMD3<Float>, fixedScale: Bool = false,
    wallPlacement: Bool = false
  ) {
    pivot = SIMD3(center.x, wallPlacement ? center.y : center.y - halfExtents.y, center.z)
    let radius = simd_length(halfExtents)
    if fixedScale {
      baseScale = 1
    } else if radius > 0.45 {
      baseScale = 0.3 / radius
    } else if radius < 0.05 {
      baseScale = 0.12 / max(radius, 0.001)
    } else {
      baseScale = 1
    }
  }

  public var scale: Float { max(0.01, baseScale * userScale) }

  /// Previews the model at `point` until it is placed, turned to face the camera.
  public mutating func preview(at point: SIMD3<Float>, camera: SIMD3<Float>) {
    guard !placed else { return }
    if position == nil { yaw = atan2(camera.x - point.x, camera.z - point.z) }
    position = point
  }

  /// Puts the model down where it is previewed. Returns `false` with no surface yet.
  public mutating func place() -> Bool {
    guard !placed, position != nil else { return false }
    placed = true
    return true
  }

  public mutating func move(to point: SIMD3<Float>) {
    if placed { position = point }
  }

  /// Applies a two-finger gesture: `factor` zooms, `twist` turns (radians, clockwise on screen).
  public mutating func pinch(factor: Float, twist: Float) {
    if factor.isFinite, factor > 0 { userScale = min(max(userScale * factor, 0.15), 6) }
    guard twist.isFinite else { return }
    var t = twist
    if t > .pi { t -= 2 * .pi }
    if t < -.pi { t += 2 * .pi }
    yaw -= t
  }

  /// The model's world matrix, or `nil` while there is nowhere to show it.
  public var matrix: simd_float4x4? {
    guard let p = position else { return nil }
    let s = scale
    let c = cos(yaw)
    let n = sin(yaw)
    let x = SIMD3<Float>(s * c, 0, -s * n)
    let y = SIMD3<Float>(0, s, 0)
    let z = SIMD3<Float>(s * n, 0, s * c)
    let t = p - (x * pivot.x + y * pivot.y + z * pivot.z)
    return simd_float4x4(SIMD4(x, 0), SIMD4(y, 0), SIMD4(z, 0), SIMD4(t, 1))
  }
}
