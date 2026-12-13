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

/// `animation-crossfade-duration` (milliseconds, default 300 like `<model-viewer>`): the blend
/// time when the playing animation changes, as a RealityKit `transitionDuration` in seconds.
public enum XRAnimationCrossfade {
  /// Default crossfade, in milliseconds.
  public static let defaultMilliseconds: Double = 300

  /// Parses the attribute value (`"300"`, `nil` / invalid → default) into seconds.
  public static func transitionDuration(_ milliseconds: String?) -> TimeInterval {
    guard let s = milliseconds?.trimmingCharacters(in: .whitespaces), let ms = Double(s),
      ms.isFinite, ms >= 0
    else { return defaultMilliseconds / 1000 }
    return ms / 1000
  }
}
