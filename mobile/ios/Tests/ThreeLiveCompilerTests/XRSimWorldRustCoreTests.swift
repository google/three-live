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
import simd

@testable import ThreeLiveRuntime

/// Runs every `XRSimWorldTests`, goldens included, on the shared Rust core, and checks what is
/// particular to it.
final class XRSimWorldRustCoreTests: XRSimWorldTests {
  private let head = XRPose(position: SIMD3<Float>(0, 1.6, 4))

  override func setUp() {
    super.setUp()
    XRSimWorld.useRustCore = true
  }

  override func tearDown() {
    XRSimWorld.useRustCore = false
    super.tearDown()
  }

  private final class Recorder: XRSimWorldDelegate {
    var zones: [String] = []
    var count = 0
    var onEvent: () -> Void = {}
    func simEvent(_ type: String, detail: [String: Any]) {
      count += 1
      if type.hasPrefix("xrzone") {
        zones.append("\(type) \(detail["zoneId"] ?? "") \(detail["nodeId"] ?? "")")
      }
      onEvent()
    }
  }

  private func open(_ name: String, rust: Bool) throws -> XRSimWorld {
    let url = goldenDir().appendingPathComponent("sim_\(name)_scene.json")
    let scene = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    let gltf = try XCTUnwrap(scene["gltf"] as? [String: Any])
    XRSimWorld.useRustCore = rust
    return XRSimWorld(session: XRLiveRuntimeSession(gltf: gltf), gltf: gltf)
  }

  private func assertSame(_ message: String, _ a: XRSimWorld, _ b: XRSimWorld) {
    for (x, y) in zip(a.bodies, b.bodies) {
      XCTAssertLessThan(simd_length(x.pos - y.pos), 1e-9, "\(message) \(x.name) pos")
      XCTAssertLessThan(simd_length(x.vel - y.vel), 1e-9, "\(message) \(x.name) vel")
      XCTAssertLessThan(
        simd_length(x.rot.vector - y.rot.vector), 1e-9, "\(message) \(x.name) rot")
      XCTAssertEqual(x.yaw, y.yaw, accuracy: 1e-9, "\(message) \(x.name) yaw")
    }
  }

  func testGoldenScenesUseTheCoreUnlessTheyNeedSwift() throws {
    // The last one has hits and spawners.
    for (name, rust) in [
      ("joints", true), ("rigid_body", true), ("character", true), ("zones", true),
      ("visuals", false),
    ] {
      let w = try open(name, rust: true)
      w.step(dt: 1.0 / 60, headPose: head)
      XCTAssertEqual(w.core != nil, rust, name)
    }
  }

  func testHandsARunningSceneOverToSwift() throws {
    for name in ["joints", "rigid_body", "zones"] {
      let worlds = [try open(name, rust: false), try open(name, rust: true)]
      let recorders = [Recorder(), Recorder()]
      for (w, r) in zip(worlds, recorders) {
        w.delegate = r
        w.moveZ = 1
        for _ in 0..<70 { w.step(dt: 1.0 / 60, headPose: head) }
      }
      XCTAssertNotNil(worlds[1].core)
      assertSame("\(name) before", worlds[0], worlds[1])
      // Hits need the Swift code. Nothing here has integrity, so they change nothing else.
      for w in worlds {
        w.hitMode = "contact"
        for _ in 0..<200 { w.step(dt: 1.0 / 60, headPose: head) }
      }
      XCTAssertNil(worlds[1].core)
      assertSame("\(name) after", worlds[0], worlds[1])
      XCTAssertEqual(recorders[0].zones, recorders[1].zones)
    }
  }

  func testHostsCanMoveBodiesBetweenSteps() throws {
    let worlds = [try open("rigid_body", rust: false), try open("rigid_body", rust: true)]
    for w in worlds {
      for _ in 0..<30 { w.step(dt: 1.0 / 60, headPose: head) }
      let box = try XCTUnwrap(w.body(named: "Box"))
      box.pos = SIMD3(5, 3, 5)
      box.vel.y = 4
      w.body(named: "BallB")?.hidden = true
      w.body(named: "Drum")?.yaw = 1
      for _ in 0..<30 { w.step(dt: 1.0 / 60, headPose: head) }
      XCTAssertGreaterThan(box.pos.y, 3)
    }
    XCTAssertNotNil(worlds[1].core)
    assertSame("moved", worlds[0], worlds[1])
  }

  func testRestartingFromADelegateDropsEventsOfTheOldRun() throws {
    let w = try open("zones", rust: true)
    let recorder = Recorder()
    recorder.onEvent = { [unowned w] in w.reset() }
    w.delegate = recorder
    while recorder.count == 0 { w.step(dt: 1.0 / 12, headPose: head) }
    XCTAssertEqual(recorder.count, 1)
    XCTAssertEqual(w.timeMs, 0)
    let dropped = try XCTUnwrap(w.body(named: "Dropped"))
    XCTAssertEqual(dropped.pos, dropped.initPos)
  }

  func testBodiesOutliveTheirWorld() throws {
    var w: XRSimWorld? = try open("rigid_body", rust: true)
    for _ in 0..<30 { w?.step(dt: 1.0 / 60, headPose: head) }
    let box = try XCTUnwrap(w?.body(named: "Box"))
    let y = box.pos.y
    w = nil
    XCTAssertEqual(box.pos.y, y)
  }

  /// Everything a world reports to its host, in order.
  private final class Log: XRSimWorldDelegate {
    var lines: [(String, [String: Any])] = []
    func simEvent(_ type: String, detail: [String: Any]) { lines.append((type, detail)) }
    func simCharacterClip(_ name: String) { lines.append(("clip \(name)", [:])) }
  }

  /// The same numbers on every run.
  private struct Random: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return state ^ (state >> 29)
    }
  }

  /// Something an app or a person might do between frames, to apply to both worlds alike.
  private func change(_ random: inout Random, _ bodies: Int) -> (XRSimWorld) -> Void {
    let i = Int.random(in: 0..<bodies, using: &random)
    let axis = Int.random(in: 0..<3, using: &random)
    let a = Double.random(in: -1...1, using: &random)
    let b = Double.random(in: -1...1, using: &random)
    let on = Bool.random(using: &random)
    switch Int.random(in: 0..<18, using: &random) {
    case 0, 1, 2:
      return {
        $0.moveX = a
        $0.moveZ = b
      }
    case 3: return { $0.sprint = on }
    case 4: return { $0.jump() }
    case 5, 6:
      return { _ = RigidBodyPhysics.applyImpulse($0, $0.bodies[i], SIMD3(a * 4, 3, b * 4)) }
    case 7:
      let modes = [nil, "first-person", "top-down", "fixed", "none"]
      return { $0.characterMode = modes[i % 5] }
    case 8: return { $0.characterSpeed = on ? 3 + a : nil }
    case 9: return { $0.characterJump = on ? 5 + a : nil }
    case 10: return { $0.characterCamera = on ? "on-input" : "immediate" }
    case 11: return { $0.rigidBodyEnabled = on }
    case 12: return { $0.bodies[i].pos = SIMD3(a * 3, 2 + b, a + b) }
    case 13: return { $0.bodies[i].pos[axis] += a / 2 }
    case 14: return { $0.bodies[i].vel[axis] = a * 3 }
    case 15: return { $0.bodies[i].yaw = a * 3 }
    case 16: return { $0.bodies[i].hidden = on }
    default:
      if a > 0.7 { return { $0.reset() } }
      let rot = simd_quatd(angle: b / 5, axis: simd_normalize(SIMD3(1, a, b)))
      return { $0.bodies[i].rot = rot }
    }
  }

  private func near(_ a: Any, _ b: Any) -> Bool {
    if let a = a as? Double, let b = b as? Double { return abs(a - b) < 1e-6 }
    if let a = a as? [Double], let b = b as? [Double] {
      return a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) < 1e-6 }
    }
    return (a as? String) != nil && (a as? String) == (b as? String)
  }

  /// Describes the first difference between two worlds, if there is one.
  private func difference(_ a: XRSimWorld, _ b: XRSimWorld) -> String? {
    if abs(a.timeMs - b.timeMs) > 1e-6 { return "time" }
    if a.character?.name != b.character?.name { return "character" }
    for (x, y) in zip(a.bodies, b.bodies) {
      if simd_length(x.pos - y.pos) > 1e-6 { return "\(x.name) pos \(x.pos) \(y.pos)" }
      if simd_length(x.vel - y.vel) > 1e-6 { return "\(x.name) vel \(x.vel) \(y.vel)" }
      if simd_length(x.rot.vector - y.rot.vector) > 1e-6 { return "\(x.name) rot" }
      if 1 - cos(x.yaw - y.yaw) > 1e-9 { return "\(x.name) yaw \(x.yaw) \(y.yaw)" }
      if x.hidden != y.hidden { return "\(x.name) hidden" }
      if RigidBodyPhysics.isSleeping(a, x) != RigidBodyPhysics.isSleeping(b, y) {
        return "\(x.name) sleeping"
      }
    }
    let rigs = [a, b].map { CharacterController.cameraRig($0) }
    if rigs[0]?.mode != rigs[1]?.mode { return "camera mode" }
    if let p = rigs[0]?.target, let q = rigs[1]?.target, simd_length(p - q) > 1e-6 {
      return "camera target"
    }
    return nil
  }

  /// Runs both versions for a minute while changing things at random, comparing every frame.
  private func sideBySide(_ name: String, seed: UInt64) throws {
    let swift = try open(name, rust: false)
    let rust = try open(name, rust: true)
    let logs = [Log(), Log()]
    swift.delegate = logs[0]
    rust.delegate = logs[1]
    var random = Random(state: seed)
    var pose = head
    var xr = false
    var checked = 0
    for frame in 0..<3600 {
      if Int.random(in: 0..<20, using: &random) == 0 {
        let edit = change(&random, swift.bodies.count)
        edit(swift)
        edit(rust)
      }
      if Int.random(in: 0..<200, using: &random) == 0 {
        pose = XRPose(
          position: SIMD3<Float>(0.5, 1.5, 2),
          orientation: simd_quatf(
            angle: Float.random(in: 0..<6, using: &random), axis: SIMD3<Float>(0, 1, 0)))
        xr = Int.random(in: 0..<4, using: &random) == 0
      }
      let uneven = Int.random(in: 0..<10, using: &random) == 0
      let dt = uneven ? Double.random(in: 0..<0.125, using: &random) : 1.0 / 60
      swift.step(dt: dt, headPose: pose, inXRSession: xr)
      rust.step(dt: dt, headPose: pose, inXRSession: xr)
      let at = "\(name) seed \(seed) frame \(frame)"
      guard swift.core == nil, rust.core != nil else {
        return XCTFail("\(at): each world must run on its own version")
      }
      if let d = difference(swift, rust) { return XCTFail("\(at): \(d)") }
      guard logs[0].lines.count == logs[1].lines.count else {
        return XCTFail("\(at): different events")
      }
      while checked < logs[0].lines.count {
        let (a, b) = (logs[0].lines[checked], logs[1].lines[checked])
        let same = a.0 == b.0 && a.1.count == b.1.count
          && a.1.allSatisfy { key, value in b.1[key].map { near(value, $0) } ?? false }
        guard same else { return XCTFail("\(at) event \(checked): \(a) and \(b)") }
        checked += 1
      }
    }
    XCTAssertGreaterThan(checked, 0, "\(name) seed \(seed) reported something")
  }

  func testMatchesSwiftWhileThingsChange() throws {
    for name in ["joints", "rigid_body", "character", "first_person", "zones", "physics"] {
      for seed in 1...4 as ClosedRange<UInt64> { try sideBySide(name, seed: seed) }
    }
  }

  /// Prints how long a frame takes on each implementation, with rendering left out.
  func testTimesAFrame() throws {
    for name in ["rigid_body", "joints", "character", "zones"] {
      let times = try [false, true].map { rust -> Double in
        let w = try open(name, rust: rust)
        w.moveZ = 1
        var best = UInt64.max
        for _ in 0..<30 {
          w.reset()
          let start = DispatchTime.now().uptimeNanoseconds
          for _ in 0..<600 { w.step(dt: 1.0 / 60, headPose: head) }
          best = min(best, DispatchTime.now().uptimeNanoseconds - start)
        }
        return Double(best) / 600e3
      }
      print("ThreeLiveBenchmark \(name): Swift \(times[0]) us, Rust \(times[1]) us")
    }
  }
}
