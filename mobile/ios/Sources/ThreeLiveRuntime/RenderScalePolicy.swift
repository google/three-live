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

/// Cross-platform `max-dpr` render-scale cap policy (parity with `<three-live max-dpr>`).
public enum RenderScalePolicy {
  public static let defaultMaxDpr: Double = 2.0
  public static let minMaxDpr: Double = 0.5
  public static let maxMaxDpr: Double = 4.0

  /// Clamps a requested `max-dpr` value to `[0.5, 4.0]`, falling back to `2.0` for non-finite input.
  public static func clampMaxDpr(_ raw: Double) -> Double {
    guard raw.isFinite, raw > 0 else { return defaultMaxDpr }
    return max(minMaxDpr, min(maxMaxDpr, raw))
  }

  /// Effective device pixel ratio given the screen's native scale factor and `maxDpr`.
  public static func effectiveDpr(deviceDpr: Double, maxDpr: Double = defaultMaxDpr) -> Double {
    let native = (deviceDpr.isFinite && deviceDpr > 0) ? deviceDpr : 1.0
    return min(native, clampMaxDpr(maxDpr))
  }

  /// Normalized `[0.25, 1.0]` resolution scale ratio relative to native display scale.
  public static func renderScaleFactor(deviceDpr: Double, maxDpr: Double = defaultMaxDpr) -> Double {
    let native = (deviceDpr.isFinite && deviceDpr > 0) ? deviceDpr : 1.0
    let ratio = effectiveDpr(deviceDpr: native, maxDpr: maxDpr) / native
    return max(0.25, min(1.0, ratio))
  }
}
