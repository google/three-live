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

import ThreeLiveKernelsC

/// How Three-Live's Swift code calls its Rust modules.
///
/// Meant for Three-Live's own libraries. Swift calls the C functions in `ThreeLiveKernels.h`
/// directly, and modules that keep state between calls share numbers through a buffer that Swift
/// owns, with one call per frame.
public enum ThreeLiveNativeLayer {
  /// Whether the linked library agrees with this code about how arguments are passed. Checked once,
  /// on first use.
  public static let isAvailable: Bool = {
    let a: Int64 = 0x5AE7_4E12_1234_5678
    let b: Int32 = 0x1357_2468
    let c: Float = 3.25
    return three_live_kernel_native_probe(a, b, c) == a ^ Int64(b) ^ Int64(c.bitPattern)
  }()
}
