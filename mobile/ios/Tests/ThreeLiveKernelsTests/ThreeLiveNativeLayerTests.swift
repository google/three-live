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

import ThreeLiveKernels
import XCTest

final class ThreeLiveNativeLayerTests: XCTestCase {
  func testArgumentsArePassedCorrectly() {
    let a: Int64 = 0x5AE7_4E12_1234_5678
    let b: Int32 = 0x1357_2468
    let c: Float = 3.25
    XCTAssertEqual(
      three_live_kernel_native_probe(a, b, c), a ^ Int64(b) ^ Int64(c.bitPattern))
  }

  func testSharesABufferWithoutCopying() {
    var values = [1.5, -2.0, 1e300]
    let count = values.withUnsafeMutableBufferPointer {
      three_live_kernel_native_double_all($0.baseAddress, 2)
    }
    XCTAssertEqual(count, 2)
    XCTAssertEqual(values, [3, -4, 1e300])
    XCTAssertEqual(
      three_live_kernel_native_double_all(nil, 1), THREE_LIVE_KERNEL_NATIVE_ERR_ARGUMENT)
  }

  /// Prints the cost of each call. Run on a phone for real numbers.
  func testTimesEachKindOfCall() {
    var sink: Int64 = 0
    report("probe", calls: 1_000_000) { sink &+= three_live_kernel_native_probe(Int64($0), 1, 1) }
    let buffer = UnsafeMutableBufferPointer<Double>.allocate(capacity: 1024)
    defer { buffer.deallocate() }
    buffer.initialize(repeating: 0)
    for count in [1, 1024] {
      report("\(count) doubles", calls: 100_000) { _ in
        sink &+= Int64(three_live_kernel_native_double_all(buffer.baseAddress, count))
      }
    }
    XCTAssertNotEqual(sink, 0)
  }

  private func report(_ name: String, calls: Int, _ body: (Int) -> Void) {
    var best = UInt64.max
    for _ in 0..<8 {
      let start = DispatchTime.now().uptimeNanoseconds
      for i in 1...calls { body(i) }
      best = min(best, DispatchTime.now().uptimeNanoseconds - start)
    }
    print("ThreeLiveBenchmark \(name): \(Double(best) / Double(calls)) ns")
  }
}
