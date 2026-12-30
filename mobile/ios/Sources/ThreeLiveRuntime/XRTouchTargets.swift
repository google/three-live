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
import simd

/// Finger-sized tap targets, shared with web (`bodyNearTouch`) and Android (`TouchTargets`).
enum XRTouchTargets {
  /// How far from the exact tap a finger still counts as touching a body, as an angle at the eye:
  /// about 24 pt on a phone, half of a 48 pt touch target.
  static let slopRadians: Float = 0.033

  /// How far back a tap looks. It is handled when the finger lifts, but was aimed at what the
  /// screen showed when the finger landed. Up close in AR, a moving body is long gone by then.
  static let lookBackSeconds: Double = 0.25

  struct Body {
    let node: Int
    let center: SIMD3<Float>
    let radius: Float
  }

  /// Where the eye and the bodies were at one moment.
  struct Frame {
    let time: Double
    let eye: SIMD3<Float>
    let bodies: [Body]
  }

  /// Node of the body that came nearest a tap on `point` in any of `frames`, or `nil` when none
  /// came within `slopRadians`. Bodies hidden behind a blocker do not count.
  static func bodyNear(
    frames: [Frame], point: SIMD3<Float>,
    blockers: [(min: SIMD3<Float>, max: SIMD3<Float>)]
  ) -> Int? {
    var best: Int?
    var bestMiss = slopRadians
    for frame in frames {
      let eye = frame.eye
      let ray = point - eye
      let len = simd_length(ray)
      guard len > 1e-6 else { continue }
      for body in frame.bodies {
        let toBody = body.center - eye
        let dist = simd_length(toBody)
        guard dist > body.radius else { continue }
        let cosine = max(-1, min(1, simd_dot(toBody, ray) / (dist * len)))
        let miss = acosf(cosine) - asinf(body.radius / dist)
        if miss > bestMiss { continue }
        if blockers.contains(where: { segmentHitsBox(eye, body.center, $0.min, $0.max) }) {
          continue
        }
        bestMiss = miss
        best = body.node
      }
    }
    return best
  }

  private static func segmentHitsBox(
    _ a: SIMD3<Float>, _ b: SIMD3<Float>, _ lo: SIMD3<Float>, _ hi: SIMD3<Float>
  ) -> Bool {
    var t0: Float = 0
    var t1: Float = 1
    for k in 0..<3 {
      let d = b[k] - a[k]
      if abs(d) < 1e-9 {
        if a[k] < lo[k] || a[k] > hi[k] { return false }
        continue
      }
      let u = (lo[k] - a[k]) / d
      let v = (hi[k] - a[k]) / d
      t0 = max(t0, min(u, v))
      t1 = min(t1, max(u, v))
      if t0 > t1 { return false }
    }
    return true
  }
}
