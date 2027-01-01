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

@testable import ThreeLiveRuntime

/// Compares the Rust and Swift decoders on the same input.
final class MeshoptDecoderRustTests: XCTestCase {
  private struct Case {
    let mode: String
    let stride: Int
    let filter: String
  }

  private let cases: [Case] =
    [4, 12, 16, 256].flatMap { s in
      ["NONE", "EXPONENTIAL"].map { Case(mode: "ATTRIBUTES", stride: s, filter: $0) }
    }
    + [4, 8].flatMap { s in
      ["OCTAHEDRAL", "COLOR"].map { Case(mode: "ATTRIBUTES", stride: s, filter: $0) }
    }
    + [Case(mode: "ATTRIBUTES", stride: 8, filter: "QUATERNION")]
    + [2, 4].flatMap { s in
      ["TRIANGLES", "INDICES"].map { Case(mode: $0, stride: s, filter: "NONE") }
    }

  /// The same numbers on every run.
  private struct Random: RandomNumberGenerator {
    var state: UInt64 = 7
    mutating func next() -> UInt64 {
      state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return state ^ (state >> 29)
    }
  }
  private var random = Random()

  override func tearDown() {
    MeshoptDecoder.useRust = true
    super.tearDown()
  }

  /// Smooth values with some noise, like real meshes.
  private func data(_ c: Case, _ count: Int) -> Data {
    var out = Data(count: count * c.stride)
    if c.mode == "ATTRIBUTES" {
      for i in 0..<out.count {
        let v = i / c.stride * (i % c.stride + 1) / 3 + Int.random(in: 0..<3, using: &random)
        out[i] = UInt8(truncatingIfNeeded: v)
      }
    } else {
      for i in 0..<count {
        let v = min(i / 2 + Int.random(in: 0..<4, using: &random), 65000)
        for b in 0..<c.stride { out[i * c.stride + b] = UInt8(truncatingIfNeeded: v >> (8 * b)) }
      }
    }
    return out
  }

  private func decode(rust: Bool, _ src: Data, _ count: Int, _ c: Case) -> Result<Data, Error> {
    MeshoptDecoder.useRust = rust
    return Result {
      try MeshoptDecoder.decodeBuffer(
        src, count: count, byteStride: c.stride, mode: c.mode, filter: c.filter)
    }
  }

  func testRustDecodesTheSameBytes() throws {
    for c in cases {
      for count in [3, 48, 255, 3000] {
        let src = MeshoptDecoder.encodeBuffer(
          data(c, count), count: count, byteStride: c.stride, mode: c.mode)
        let direct = try XCTUnwrap(
          MeshoptDecoder.decodeWithRust(src, count, c.stride, c.mode, c.filter),
          "\(c) \(count) ran in Rust")
        XCTAssertEqual(try decode(rust: false, src, count, c).get(), direct, "\(c) \(count)")
        XCTAssertEqual(try decode(rust: true, src, count, c).get(), direct, "\(c) \(count)")
      }
    }
  }

  func testDamagedInputGivesTheSameResultOrError() {
    var refused = 0
    for round in 0..<100 {
      for c in cases {
        let src = MeshoptDecoder.encodeBuffer(
          data(c, 60), count: 60, byteStride: c.stride, mode: c.mode)
        var bad = src
        if round % 3 == 0 {
          bad = src.prefix(Int.random(in: 0..<src.count, using: &random))
        } else {
          for _ in 0..<3 {
            bad[Int.random(in: 0..<bad.count, using: &random)] = UInt8.random(
              in: 0...255, using: &random)
          }
        }
        switch (decode(rust: false, bad, 60, c), decode(rust: true, bad, 60, c)) {
        case (.success(let a), .success(let b)):
          XCTAssertEqual(a, b, "\(c)")
        case (.failure(let a), .failure(let b)):
          refused += 1
          XCTAssertEqual(a.localizedDescription, b.localizedDescription, "\(c)")
        case (let a, let b):
          XCTFail("\(c): Swift gave \(a) and Rust gave \(b)")
        }
      }
    }
    XCTAssertGreaterThan(refused, 100)
  }

  func testTimesLargeMeshes() throws {
    let count = 300_000
    for c in [
      Case(mode: "ATTRIBUTES", stride: 16, filter: "NONE"),
      Case(mode: "TRIANGLES", stride: 4, filter: "NONE"),
    ] {
      let src = MeshoptDecoder.encodeBuffer(
        data(c, count), count: count, byteStride: c.stride, mode: c.mode)
      let ms = try [false, true].map { rust -> Double in
        var best = UInt64.max
        for _ in 0..<5 {
          let start = DispatchTime.now().uptimeNanoseconds
          _ = try decode(rust: rust, src, count, c).get()
          best = min(best, DispatchTime.now().uptimeNanoseconds - start)
        }
        return Double(best) / 1e6
      }
      print("ThreeLiveBenchmark \(c.mode): Swift \(ms[0]) ms, Rust \(ms[1]) ms")
    }
  }
}
