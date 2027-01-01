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

import ThreeLiveRuntime
import XCTest

/// Compares the Rust and Swift simulations on a phone. From `mobile/examples/ios_swiftui`:
///
///     bash ../../../scripts/build_ios_xcframework.sh
///     xcodegen generate
///     xcodebuild test -project ThreeLiveDemo.xcodeproj -scheme ThreeLiveDemo \
///       -configuration Release -destination 'platform=iOS,name=<your iPhone>' \
///       -allowProvisioningUpdates DEVELOPMENT_TEAM=<your team> | grep ThreeLiveBenchmark
final class RustOnDeviceTests: XCTestCase {
  private let names = [
    "physics", "joints", "rigid_body", "character", "first_person", "zones", "xr_zone",
  ]

  override func tearDown() {
    XRSimWorld.useRustCore = false
    super.tearDown()
  }

  private func golden(_ name: String) throws -> [String: Any] {
    let url = try XCTUnwrap(
      Bundle(for: Self.self).url(forResource: name, withExtension: "json", subdirectory: "golden"))
    return try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
  }

  /// Largest difference between two results, or infinity if they have different shapes.
  private func difference(_ a: Any, _ b: Any) -> Double {
    if let a = a as? NSNumber, let b = b as? NSNumber { return abs(a.doubleValue - b.doubleValue) }
    if let a = a as? [Any], let b = b as? [Any], a.count == b.count {
      return zip(a, b).map { difference($0, $1) }.max() ?? 0
    }
    if let a = a as? [String: Any], let b = b as? [String: Any], Set(a.keys) == Set(b.keys) {
      return a.map { difference($1, b[$0] ?? NSNull()) }.max() ?? 0
    }
    if let a = a as? String, let b = b as? String, a == b { return 0 }
    return a is NSNull && b is NSNull ? 0 : .infinity
  }

  func testSimulationMatchesTheGoldens() throws {
    XRSimWorld.useRustCore = true
    for name in names {
      let scene = try golden("sim_\(name)_scene")
      let want = try golden("sim_\(name)_expected")
      let got = XRSimWorld.runParityScene(scene)
      let tolerance = (scene["tolerance"] as? NSNumber)?.doubleValue ?? 1e-4
      for key in ["checkpoints", "events", "eventLog"] {
        guard let w = want[key] else { continue }
        XCTAssertLessThanOrEqual(
          difference(w, got[key] ?? NSNull()), tolerance, "\(name) \(key)")
      }
    }
  }

  func testTimesAFrame() throws {
    let head = XRPose(position: SIMD3<Float>(0, 1.6, 4))
    for name in names {
      let gltf = try XCTUnwrap(golden("sim_\(name)_scene")["gltf"] as? [String: Any])
      var us: [Double] = []
      for rust in [false, true] {
        XRSimWorld.useRustCore = rust
        let w = XRSimWorld(session: XRLiveRuntimeSession(gltf: gltf), gltf: gltf)
        w.moveZ = 1
        var best = UInt64.max
        for _ in 0..<20 {
          w.reset()
          let start = DispatchTime.now().uptimeNanoseconds
          for _ in 0..<600 { w.step(dt: 1.0 / 60, headPose: head) }
          best = min(best, DispatchTime.now().uptimeNanoseconds - start)
        }
        XCTAssertEqual(w.isUsingRustCore, rust, name)
        us.append(Double(best) / 600e3)
      }
      print("ThreeLiveBenchmark \(name): Swift \(us[0]) us, Rust \(us[1]) us")
    }
  }
}
