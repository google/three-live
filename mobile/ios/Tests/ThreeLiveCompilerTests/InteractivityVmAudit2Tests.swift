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
import ThreeLiveRuntime
import XCTest
import simd

/// Audit-2 (vm slice) parity tests for the iOS `KHR_interactivity` VM: memoized value sockets,
/// shared caps that abort instead of substituting defaults, depth-first `flow/sequence`, spec
/// `event/onTick` / `math/quatFromAxisAngle` sockets, drift-free elapsed time, and the shared
/// compiler-generated C8b golden (`testdata/golden/c8b_ontick.glb`).
final class InteractivityVmAudit2Tests: XCTestCase {
  private func session(_ nodesJSON: String, variables: String = "[]") throws
    -> XRLiveRuntimeSession
  {
    let json = """
      {"asset": {"version": "2.0"}, "scenes": [{"nodes": [0]}],
       "nodes": [{"name": "m", "translation": [0, 42, 0]}],
       "extensions": {"KHR_interactivity": {"graphs": [
         {"variables": \(variables), "nodes": [\(nodesJSON)]}]}}}
      """
    let root = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    return XRLiveRuntimeSession(gltf: root)
  }

  private func y(_ s: XRLiveRuntimeSession) -> Float {
    s.nodeTransform(at: 0)?.translation.y ?? .nan
  }

  /// onTick -> `len` chained `+ 0.01` -> translation.y.
  private func chain(_ len: Int) -> String {
    var nodes: [String] = []
    nodes.append(#"{"op": "event/onTick", "flows": {"out": {"node": \#(len + 3)}}}"#)
    nodes.append(
      #"{"op": "math/mul", "values": {"a": {"node": 0, "socket": "timeSinceStart"}, "b": {"value": 1}}}"#
    )
    for i in 0..<len {
      nodes.append(
        #"{"op": "math/add", "values": {"a": {"node": \#(i + 1)}, "b": {"value": 0.01}}}"#)
    }
    nodes.append(
      #"{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": \#(len + 1)}, "c": {"value": 0}}}"#
    )
    nodes.append(
      #"{"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"}, "values": {"value": {"node": \#(len + 2)}}}"#
    )
    return nodes.joined(separator: ",\n")
  }

  func testDeepChainWithinCapIsExact() throws {
    let s = try session(chain(60))
    for _ in 0..<60 { s.step(dt: 0.1) }
    XCTAssertEqual(y(s), 6.6, accuracy: 1e-4)
    XCTAssertEqual(s.evalAbortCount, 0)
  }

  func testOverDeepChainAbortsWithoutDefaultSubstitution() throws {
    let s = try session(chain(XRLiveRuntimeSession.maxEvalDepth + 10))
    s.step(dt: 0.1)
    XCTAssertEqual(y(s), 42)
    XCTAssertEqual(s.evalAbortCount, 1)
  }

  func testDiamondGraphIsMemoizedAndExact() throws {
    var nodes: [String] = []
    nodes.append(#"{"op": "event/onTick", "flows": {"out": {"node": 40}}}"#)
    nodes.append(#"{"op": "math/sin", "values": {"a": {"node": 0, "socket": "timeSinceStart"}}}"#)
    nodes.append(#"{"op": "math/mul", "values": {"a": {"node": 1}, "b": {"value": 0.5}}}"#)
    var a = 2
    for _ in 0..<9 {
      let base = nodes.count
      nodes.append(#"{"op": "math/mul", "values": {"a": {"node": \#(a)}, "b": {"node": \#(a)}}}"#)
      nodes.append(
        #"{"op": "math/mul", "values": {"a": {"node": \#(base)}, "b": {"value": 0.5}}}"#)
      nodes.append(#"{"op": "math/mul", "values": {"a": {"node": \#(a)}, "b": {"value": 0.5}}}"#)
      nodes.append(
        #"{"op": "math/add", "values": {"a": {"node": \#(base + 1)}, "b": {"node": \#(base + 2)}}}"#
      )
      a = base + 3
    }
    nodes.append(
      #"{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": \#(a)}, "c": {"value": 0}}}"#
    )
    nodes.append(
      #"{"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"}, "values": {"value": {"node": \#(nodes.count - 1)}}}"#
    )
    XCTAssertEqual(nodes.count, 41)
    let s = try session(nodes.joined(separator: ",\n"))
    for _ in 0..<10 { s.step(dt: 0.1) }
    var want = sin(1.0) * 0.5
    for _ in 0..<9 { want = want * want * 0.5 + want * 0.5 }
    XCTAssertEqual(y(s), Float(want), accuracy: 1e-6)
    XCTAssertEqual(s.evalAbortCount, 0)
  }

  func testSequenceIsDepthFirst() throws {
    // onStart -> sequence{0: v=1 -> y = v*10, 1: v=2}; spec / Rust: y = 10 (was 20).
    let nodes = #"""
      {"op": "event/onStart", "flows": {"out": {"node": 1}}},
      {"op": "flow/sequence", "flows": {"0": {"node": 2}, "1": {"node": 7}}},
      {"op": "variable/set", "configuration": {"variable": 0}, "values": {"value": {"value": 1}},
       "flows": {"out": {"node": 6}}},
      {"op": "variable/get", "configuration": {"variable": 0}},
      {"op": "math/mul", "values": {"a": {"node": 3}, "b": {"value": 10}}},
      {"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": 4}, "c": {"value": 0}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
       "values": {"value": {"node": 5}}},
      {"op": "variable/set", "configuration": {"variable": 0}, "values": {"value": {"value": 2}}}
      """#
    let s = try session(nodes, variables: #"[{"id": "v", "value": 0}]"#)
    s.start()
    XCTAssertEqual(y(s), 10, accuracy: 1e-6)
  }

  func testSpecOnTickSocketsQuatInputsAndRealElapsed() throws {
    let nodes = #"""
      {"op": "event/onTick", "flows": {"out": {"node": 2}}},
      {"op": "math/combine3", "values": {"a": {"node": 0, "socket": "timeSinceStart"},
        "b": {"node": 0, "socket": "timeSinceLastTick"}, "c": {"node": 0, "socket": "elapsedTime"}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
       "values": {"value": {"node": 1}}, "flows": {"out": {"node": 4}}},
      {"op": "math/quatFromAxisAngle", "values": {"axis": {"value": [1, 0, 0]},
        "angle": {"value": 1.5707963267948966}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/rotation"},
       "values": {"value": {"node": 3}}}
      """#
    let s = try session(nodes)
    s.step(dt: 1.0)  // a 1 s hitch
    let t = try XCTUnwrap(s.nodeTransform(at: 0)).translation
    XCTAssertEqual(t.x, 1.0, accuracy: 1e-6, "timeSinceStart tracks the real clock")
    XCTAssertEqual(t.y, 0.25, accuracy: 1e-6, "timeSinceLastTick is clamped")
    XCTAssertEqual(t.z, 1.0, accuracy: 1e-6, "legacy elapsedTime alias")
    s.step(dt: 0.5)
    XCTAssertEqual(try XCTUnwrap(s.nodeTransform(at: 0)).translation.x, 1.5, accuracy: 1e-6)
    let q = try XCTUnwrap(s.nodeTransform(at: 0)).rotation.vector
    XCTAssertEqual(q.x, Float(0.5.squareRoot()), accuracy: 1e-6)
    XCTAssertEqual(q.w, Float(0.5.squareRoot()), accuracy: 1e-6)
  }

  func testCompilerGoldenRunsPastTheBakeWindow() throws {
    let goldenDir = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("testdata/golden")
    let url = goldenDir.appendingPathComponent("c8b_ontick.glb")
    guard FileManager.default.fileExists(atPath: url.path) else {
      throw XCTSkip("testdata/golden/c8b_ontick.glb not available in this test environment")
    }
    let glb = try Data(contentsOf: url)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    XCTAssertTrue(session.hasOnTickInteractivity)
    let header = glb.withUnsafeBytes { raw -> UInt32 in
      raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian
    }
    let gltf = try XCTUnwrap(
      JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + Int(header))))
        as? [String: Any])
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let wheel = try XCTUnwrap(nodes.firstIndex { ($0["name"] as? String) == "wheel" })
    let bob = try XCTUnwrap(nodes.firstIndex { ($0["name"] as? String) == "bob" })
    session.start()
    for _ in 0..<60 { session.step(dt: 0.1) }  // t = 6 s, past the 4 s bake window
    XCTAssertEqual(session.evalAbortCount, 0)
    let sx = Float(sin(0.25))
    let cx = Float(cos(0.25))
    let sy = Float(sin(6.0))
    let cy = Float(cos(6.0))
    let qv = try XCTUnwrap(session.nodeTransform(at: wheel)).rotation.vector
    let dot = abs(qv.x * (sx * cy) + qv.y * (cx * sy) + qv.z * (sx * sy) + qv.w * (cx * cy))
    XCTAssertGreaterThan(dot, 0.999)
    XCTAssertEqual(
      try XCTUnwrap(session.nodeTransform(at: bob)).translation.y, Float(1.0 + sin(12.0) * 0.25),
      accuracy: 1e-4)
  }
}
