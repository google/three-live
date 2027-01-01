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

#if canImport(ThreeLiveKernelsC)
  import ThreeLiveKernelsC
#endif

/// Runs an `XRSimWorld` on the shared Rust core instead of the Swift systems.
///
/// Used when `XRSimWorld.useRustCore` is on and the scene has no steering agents, spawners,
/// objectives, or hits. If the host turns one of those on later, `handOver()` moves the running
/// scene to the Swift code. The buffer it shares with Rust holds the state of every body, and
/// `XRSimWorld.Body` reads and writes it directly. The buffer's layout is described in
/// `ThreeLiveKernels.h`.
final class XRSimCore {
  /// Owns one native world and the numbers it shares with Swift.
  final class Memory {
    let handle: Int64
    let data: UnsafeMutableBufferPointer<Double>

    init(handle: Int64, count: Int) {
      self.handle = handle
      data = .allocate(capacity: count)
      data.initialize(repeating: 0)
    }

    deinit {
      #if canImport(ThreeLiveKernelsC)
        _ = three_live_kernel_sim_dispose(handle)
      #endif
      data.deallocate()
    }

    func vector(_ i: Int) -> SIMD3<Double> { SIMD3(data[i], data[i + 1], data[i + 2]) }

    func setVector(_ i: Int, _ v: SIMD3<Double>) {
      data[i] = v.x
      data[i + 1] = v.y
      data[i + 2] = v.z
    }

    func rotation(_ i: Int) -> simd_quatd {
      simd_quatd(ix: data[i], iy: data[i + 1], iz: data[i + 2], r: data[i + 3])
    }

    func setRotation(_ i: Int, _ q: simd_quatd) {
      setVector(i, q.imag)
      data[i + 3] = q.real
    }
  }

  /// One body's place in the shared numbers. Keeps them alive for as long as the body is.
  struct Link {
    let memory: Memory
    let index: Int
    let at: Int
  }

  #if canImport(ThreeLiveKernelsC)
    private static let groups = ["neutral", "character", "physics", "user"]
    private static let cameraModes = [nil, "third-person", "first-person", "top-down"]
    private static let headerLength = Int(THREE_LIVE_KERNEL_SIM_HEADER_LEN)
    private static let bodyLength = Int(THREE_LIVE_KERNEL_SIM_BODY_LEN)
    private static let eventLength = Int(THREE_LIVE_KERNEL_SIM_EVENT_LEN)
    private static let isAvailable =
      three_live_kernel_sim_layout_version() == THREE_LIVE_KERNEL_SIM_LAYOUT_VERSION

    private unowned let world: XRSimWorld
    private let memory: Memory
    private let bodies: [XRSimWorld.Body]
    private let links: [Link]
    /// What each zone holds, only needed by `handOver()`.
    private var occupants: [ObjectIdentifier: Set<String>] = [:]
    private var resets = 0
    private var settings: Settings?

    private struct Settings: Equatable {
      var mode: String?
      var camera: String?
      var speed: Double?
      var jump: Double?
    }

    private var data: UnsafeMutableBufferPointer<Double> { memory.data }

    private init(_ world: XRSimWorld, _ memory: Memory) {
      self.world = world
      self.memory = memory
      bodies = world.bodies
      links = bodies.indices.map {
        Link(memory: memory, index: $0, at: Self.headerLength + $0 * Self.bodyLength)
      }
      _ = three_live_kernel_sim_reset(memory.handle, memory.data.baseAddress, memory.data.count)
      for (b, l) in zip(bodies, links) { b.attach(l) }
    }

    /// Loads `world` into Rust, or returns `nil` when it has to stay on the Swift code. `xr` is
    /// the `extras.xr` of each body.
    static func create(_ world: XRSimWorld, xr: [Any]) -> XRSimCore? {
      guard isAvailable, !needsSwift(world), xr.count == world.bodies.count else { return nil }
      func list(_ v: SIMD3<Double>) -> [Double] { [v.x, v.y, v.z] }
      let bodies = zip(world.bodies, xr).map { b, xr in
        [
          "name": b.name, "xr": xr, "pos": list(b.initPos),
          "quat": list(b.initQuat.imag) + [b.initQuat.real], "center": list(b.center),
          "half": list(b.half),
        ] as [String: Any]
      }
      guard let json = encode(["floorY": world.floorY, "bodies": bodies]) else { return nil }
      let handle = json.withUnsafeBytes {
        three_live_kernel_sim_create($0.bindMemory(to: UInt8.self).baseAddress, $0.count)
      }
      guard handle > 0 else { return nil }
      let count = Int(three_live_kernel_sim_buffer_len(handle))
      guard count >= headerLength + bodies.count * bodyLength else {
        _ = three_live_kernel_sim_dispose(handle)
        return nil
      }
      return XRSimCore(world, Memory(handle: handle, count: count))
    }

    private static func encode(_ value: [String: Any]) -> Data? {
      guard JSONSerialization.isValidJSONObject(value) else { return nil }
      return try? JSONSerialization.data(withJSONObject: value)
    }

    /// Sends host settings to Rust when they have changed.
    private func configure() -> Bool {
      let now = Settings(
        mode: world.characterMode, camera: world.characterCamera, speed: world.characterSpeed,
        jump: world.characterJump)
      if now == settings { return false }
      settings = now
      var json: [String: Any] = [:]
      json["characterMode"] = now.mode
      json["characterCamera"] = now.camera
      json["characterSpeed"] = now.speed.flatMap { $0.isFinite ? $0 : nil }
      json["characterJump"] = now.jump.flatMap { $0.isFinite ? $0 : nil }
      guard let bytes = Self.encode(json) else { return true }
      _ = bytes.withUnsafeBytes {
        three_live_kernel_sim_configure(
          memory.handle, $0.bindMemory(to: UInt8.self).baseAddress, $0.count)
      }
      return true
    }

    /// Runs one frame. Returns `false` if the native code failed and the world must be handed over.
    func step(_ dt: Double) -> Bool {
      _ = configure()
      let head = world.headPose
      data[Int(THREE_LIVE_KERNEL_SIM_MOVE_X)] = world.moveX
      data[Int(THREE_LIVE_KERNEL_SIM_MOVE_Z)] = world.moveZ
      data[Int(THREE_LIVE_KERNEL_SIM_SPRINT)] = world.sprint ? 1 : 0
      data[Int(THREE_LIVE_KERNEL_SIM_JUMP)] = world.jumpQueued ? 1 : 0
      memory.setVector(Int(THREE_LIVE_KERNEL_SIM_HEAD_POS), SIMD3<Double>(head.position))
      let o = head.orientation
      memory.setRotation(
        Int(THREE_LIVE_KERNEL_SIM_HEAD_QUAT),
        simd_quatd(
          ix: Double(o.imag.x), iy: Double(o.imag.y), iz: Double(o.imag.z), r: Double(o.real)))
      data[Int(THREE_LIVE_KERNEL_SIM_XR_ACTIVE)] = world.xrActive ? 1 : 0
      data[Int(THREE_LIVE_KERNEL_SIM_RIGID_BODIES_ENABLED)] = world.rigidBodyEnabled ? 1 : 0
      let before = world.timeMs
      let events = three_live_kernel_sim_step(memory.handle, dt, data.baseAddress, data.count)
      if events < 0 { return false }
      world.jumpQueued = data[Int(THREE_LIVE_KERNEL_SIM_JUMP)] != 0
      let character = Int(data[Int(THREE_LIVE_KERNEL_SIM_CHARACTER)])
      world.character = bodies.indices.contains(character) ? bodies[character] : nil
      deliver(before, data[Int(THREE_LIVE_KERNEL_SIM_TIME_MS)], Int(events))
      return true
    }

    /// Passes on events in order, running per-step sound cues between the fixed steps.
    private func deliver(_ before: Double, _ after: Double, _ events: Int) {
      let stepMs = XRSimWorld.step * 1000
      let steps = Int(((after - before) / stepMs).rounded())
      let resetsBefore = resets
      var at = Self.headerLength + bodies.count * Self.bodyLength
      let end = at + events * Self.eventLength
      var s = 1
      while s <= steps {
        let now = s == steps ? after : before + Double(s) * stepMs
        world.timeMs = now
        while at < end, data[at + 7] <= now + 1e-6 {
          deliver(at)
          at += Self.eventLength
          // The delegate restarted the scene, so the remaining events are about the old run.
          if resets != resetsBefore { return }
        }
        SynthAudio.step(world, XRSimWorld.step)
        s += 1
      }
    }

    private func deliver(_ at: Int) {
      let body = bodies[Int(data[at + 1])]
      let otherIndex = Int(data[at + 2])
      let other = bodies.indices.contains(otherIndex) ? bodies[otherIndex] : nil
      let vector = [data[at + 3], data[at + 4], data[at + 5]]
      let amount = data[at + 6]
      let kind = Int32(data[at])
      switch kind {
      case THREE_LIVE_KERNEL_SIM_EVENT_JUMP:
        world.emit("characterjump", ["nodeId": body.name, "position": vector], body: body)
      case THREE_LIVE_KERNEL_SIM_EVENT_LAND:
        world.emit(
          "characterland", ["nodeId": body.name, "position": vector, "fallSpeed": amount],
          body: body)
      case THREE_LIVE_KERNEL_SIM_EVENT_COLLISION:
        world.emit(
          "xrcollision",
          [
            "nodeId": body.name, "otherId": other?.name ?? "ground", "speed": amount,
            "normal": vector,
          ], body: body, other: other)
      case THREE_LIVE_KERNEL_SIM_EVENT_SLEEP:
        world.emit("xrsleep", ["nodeId": body.name, "position": vector], body: body)
      case THREE_LIVE_KERNEL_SIM_EVENT_ZONE_ENTER, THREE_LIVE_KERNEL_SIM_EVENT_ZONE_EXIT:
        let enter = kind == THREE_LIVE_KERNEL_SIM_EVENT_ZONE_ENTER
        let key = other?.key ?? "user"
        if enter {
          occupants[ObjectIdentifier(body), default: []].insert(key)
        } else {
          occupants[ObjectIdentifier(body)]?.remove(key)
        }
        let group = Int(amount)
        world.emit(
          enter ? "xrzoneenter" : "xrzoneexit",
          [
            "zoneId": body.name, "nodeId": other?.name ?? "user",
            "group": Self.groups.indices.contains(group) ? Self.groups[group] : "",
          ], body: body, other: other)
      case THREE_LIVE_KERNEL_SIM_EVENT_CLIP:
        if let name = body.traits.character?.clips[XRSimTraits.clipStates[Int(amount)]] {
          world.delegate?.simCharacterClip(name)
        }
      default:
        break
      }
    }

    /// Writes changed poses and visibility to the session through `place`.
    func applyBodies(_ place: (XRSimWorld.Body, SIMD3<Double>, simd_quatd) -> Void) {
      for (b, l) in zip(bodies, links) {
        b.viewHidden = data[l.at + Int(THREE_LIVE_KERNEL_SIM_VIEW_HIDDEN)] != 0
        let p = memory.vector(l.at)
        let now = SIMD4(p.x, p.y, p.z, data[l.at + Int(THREE_LIVE_KERNEL_SIM_YAW)])
        let rot = memory.rotation(l.at + Int(THREE_LIVE_KERNEL_SIM_ROT))
        if b.lastWritten != now || b.lastWrittenRot != rot {
          place(b, p, memory.rotation(l.at + Int(THREE_LIVE_KERNEL_SIM_WORLD_QUAT)))
          b.lastWritten = now
          b.lastWrittenRot = rot
        }
        let visible = !b.hidden && !b.viewHidden
        if b.lastVisible != visible {
          world.session.setNodeVisible(b.nodeIndex, visible)
          b.lastVisible = visible
        }
      }
    }

    func reset() {
      _ = three_live_kernel_sim_reset(memory.handle, data.baseAddress, data.count)
      resets += 1
      occupants.removeAll()
    }

    func impulse(_ body: XRSimWorld.Body, _ v: SIMD3<Double>) -> Bool {
      guard let i = bodies.firstIndex(where: { $0 === body }) else { return false }
      return three_live_kernel_sim_impulse(
        memory.handle, data.baseAddress, data.count, Int32(i), v.x, v.y, v.z) == 1
    }

    func isSleeping(_ body: XRSimWorld.Body) -> Bool {
      guard let i = bodies.firstIndex(where: { $0 === body }) else { return false }
      return data[links[i].at + Int(THREE_LIVE_KERNEL_SIM_SLEEPING)] != 0
    }

    func cameraRig() -> CharacterController.CameraRig? {
      _ = configure()
      _ = three_live_kernel_sim_update_camera(memory.handle, data.baseAddress, data.count)
      guard let mode = Self.cameraModes[Int(data[Int(THREE_LIVE_KERNEL_SIM_CAMERA_MODE)])] else {
        return nil
      }
      let theta = data[Int(THREE_LIVE_KERNEL_SIM_CAMERA_THETA)]
      return CharacterController.CameraRig(
        mode: mode, target: memory.vector(Int(THREE_LIVE_KERNEL_SIM_CAMERA_TARGET)),
        phiDeg: data[Int(THREE_LIVE_KERNEL_SIM_CAMERA_PHI)],
        distance: data[Int(THREE_LIVE_KERNEL_SIM_CAMERA_DISTANCE)],
        thetaDeg: theta.isNaN ? nil : theta)
    }

    /// Moves the running scene to the Swift systems, which carry on from the same state.
    func handOver() {
      for (b, l) in zip(bodies, links) {
        b.detach()
        let field = { (offset: Int32) in self.data[l.at + Int(offset)] }
        if field(THREE_LIVE_KERNEL_SIM_HAS_STATE) != 0 {
          let st = RigidBodyPhysics.BodyState()
          st.initialized = true
          st.angVel = memory.vector(l.at + Int(THREE_LIVE_KERNEL_SIM_ANGULAR_VEL))
          st.sleeping = field(THREE_LIVE_KERNEL_SIM_SLEEPING) != 0
          st.sleepTicks = Int(field(THREE_LIVE_KERNEL_SIM_SLEEP_TICKS))
          RigidBodyPhysics.restore(b, st)
        }
        if field(THREE_LIVE_KERNEL_SIM_HAS_JOINT) != 0 {
          let js = RigidBodyPhysics.JointState()
          js.initialized = true
          js.targetLocalAnchor = memory.vector(
            l.at + Int(THREE_LIVE_KERNEL_SIM_JOINT_TARGET_ANCHOR))
          js.worldAnchor = memory.vector(l.at + Int(THREE_LIVE_KERNEL_SIM_JOINT_WORLD_ANCHOR))
          js.restLen = field(THREE_LIVE_KERNEL_SIM_JOINT_REST_LENGTH)
          js.angle = field(THREE_LIVE_KERNEL_SIM_JOINT_ANGLE)
          js.omega = field(THREE_LIVE_KERNEL_SIM_JOINT_OMEGA)
          js.slidePos = field(THREE_LIVE_KERNEL_SIM_JOINT_SLIDE_POS)
          js.slideVel = field(THREE_LIVE_KERNEL_SIM_JOINT_SLIDE_VEL)
          js.omegaVec = memory.vector(l.at + Int(THREE_LIVE_KERNEL_SIM_JOINT_OMEGA_VEC))
          RigidBodyPhysics.restore(b, js)
        }
      }
      if let character = world.character {
        let st = CharacterController.State(character)
        st.grounded = data[Int(THREE_LIVE_KERNEL_SIM_GROUNDED)] != 0
        st.vy = data[Int(THREE_LIVE_KERNEL_SIM_FALL_VELOCITY)]
        let clip = Int(data[Int(THREE_LIVE_KERNEL_SIM_CLIP)])
        st.clip = clip >= 0 ? XRSimTraits.clipStates[clip] : nil
        st.cameraEngaged = data[Int(THREE_LIVE_KERNEL_SIM_CAMERA_ENGAGED)] != 0
        CharacterController.restore(world, st)
      }
      HitZones.restore(world, occupants)
      world.accumulator = data[Int(THREE_LIVE_KERNEL_SIM_ACCUMULATOR)]
    }
  #else
    static func create(_ world: XRSimWorld, xr: [Any]) -> XRSimCore? { nil }
    func step(_ dt: Double) -> Bool { false }
    func applyBodies(_ place: (XRSimWorld.Body, SIMD3<Double>, simd_quatd) -> Void) {}
    func reset() {}
    func impulse(_ body: XRSimWorld.Body, _ v: SIMD3<Double>) -> Bool { false }
    func isSleeping(_ body: XRSimWorld.Body) -> Bool { false }
    func cameraRig() -> CharacterController.CameraRig? { nil }
    func handOver() {}
  #endif

  /// Whether the host has turned on a feature that only the Swift code has.
  static func needsSwift(_ world: XRSimWorld) -> Bool {
    HitZones.mode(world) != "off" || Objectives.enabled(world)
  }
}
