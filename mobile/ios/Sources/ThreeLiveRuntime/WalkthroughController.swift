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

/// Navigation mode for `WalkthroughController` (mirrors `three-live/src/plugins/walkthrough.ts`).
public enum WalkthroughNavigationMode: String, Sendable, Equatable {
  case orbit
  case walkthrough
  case fly
}

/// Collision mode for `WalkthroughController`.
public enum WalkthroughCollisionMode: String, Sendable, Equatable {
  case auto
  case none
}

/// Arrow-key preset for `WalkthroughController` (parity with Web `arrow-keys`).
public enum WalkthroughArrowKeysMode: String, Sendable, Equatable {
  case turn
  case look
  case strafe
}

/// Configurable walkthrough actions (18 actions, parity with Web `WalkthroughAction`).
public enum WalkthroughAction: String, CaseIterable, Sendable, Hashable {
  case forward
  case backward
  case strafeLeft
  case strafeRight
  case turnLeft
  case turnRight
  case lookUp
  case lookDown
  case levelPitch
  case sprint
  case jump
  case crouch
  case crouchHold
  case flyToggle
  case flyUp
  case flyDown
  case interact
  case pointerLock
}

/// Live first-person walker pose.
public struct WalkthroughPose: Sendable, Equatable {
  public var position: SIMD3<Double>
  public var yawDeg: Double
  public var pitchDeg: Double
  public var eyeHeight: Double
  public var grounded: Bool
  public var crouching: Bool
  public var flying: Bool
  public var vy: Double

  public init(
    position: SIMD3<Double> = .zero,
    yawDeg: Double = 0,
    pitchDeg: Double = 0,
    eyeHeight: Double = 1.68,
    grounded: Bool = true,
    crouching: Bool = false,
    flying: Bool = false,
    vy: Double = 0
  ) {
    self.position = position
    self.yawDeg = yawDeg
    self.pitchDeg = pitchDeg
    self.eyeHeight = eyeHeight
    self.grounded = grounded
    self.crouching = crouching
    self.flying = flying
    self.vy = vy
  }

  public var eyePosition: SIMD3<Double> {
    SIMD3<Double>(position.x, position.y + eyeHeight, position.z)
  }

  public var forwardVector: SIMD3<Double> {
    let yaw = yawDeg * .pi / 180.0
    let pitch = pitchDeg * .pi / 180.0
    let cp = cos(pitch)
    return SIMD3<Double>(-sin(yaw) * cp, sin(pitch), -cos(yaw) * cp)
  }
}

/// Animated click/tap-to-glide floor ring state.
public struct WalkthroughFloorRingState: Sendable, Equatable {
  public var active: Bool
  public var position: SIMD3<Double>
  public var normal: SIMD3<Double>
  public var progress: Double
  public var radius: Double

  public init(
    active: Bool = false,
    position: SIMD3<Double> = .zero,
    normal: SIMD3<Double> = SIMD3<Double>(0, 1, 0),
    progress: Double = 0,
    radius: Double = 0.28
  ) {
    self.active = active
    self.position = position
    self.normal = normal
    self.progress = progress
    self.radius = radius
  }
}

/// Ray filter for `WalkthroughController.raycast`, mirroring `raycastWalkthroughScene`.
public enum WalkthroughRayFilter: Sendable, Equatable {
  case walkable
  case wall
  case solid
  case all
}

/// Closest-hit result from `WalkthroughController.raycast`.
public struct WalkthroughRayHit: Sendable, Equatable {
  public let distance: Double
  public let point: SIMD3<Double>
  public let normal: SIMD3<Double>
  public let meshName: String
  public let nodeIndex: Int
  public let walkable: Bool

  public init(
    distance: Double,
    point: SIMD3<Double>,
    normal: SIMD3<Double>,
    meshName: String,
    nodeIndex: Int,
    walkable: Bool
  ) {
    self.distance = distance
    self.point = point
    self.normal = normal
    self.meshName = meshName
    self.nodeIndex = nodeIndex
    self.walkable = walkable
  }
}

/// Triangle-mesh collider accelerated by a local-space flat-array 8-bin SAH BVH
/// (`PlanarMirrorOcclusionBvh`), avoiding house-spanning box proxies on merged `Batch_*` meshes.
public struct WalkthroughMeshCollider: Sendable {
  public var name: String
  public var nodeIndex: Int
  public var bvh: PlanarMirrorOcclusionBvh
  public var worldMatrix: simd_double4x4
  /// `true` = walkable ramp (`ny > 0.25`), `false` = blocked, `nil` = slope threshold (`ny > 0.65`).
  public var navigable: Bool?
  /// Optional explicit collider override (`"box"`, `"false"`, `"true"`, `"only"`).
  public var colliderMode: String?
  public var isBatched: Bool
  public var isDoor: Bool
  public var interactive: Bool
  public var visible: Bool
  public var explicitWalkable: Bool

  public init(
    name: String,
    nodeIndex: Int = -1,
    bvh: PlanarMirrorOcclusionBvh,
    worldMatrix: simd_double4x4 = matrix_identity_double4x4,
    navigable: Bool? = nil,
    colliderMode: String? = nil,
    isBatched: Bool = false,
    isDoor: Bool = false,
    interactive: Bool = false,
    visible: Bool = true,
    explicitWalkable: Bool = false
  ) {
    self.name = name
    self.nodeIndex = nodeIndex
    self.bvh = bvh
    self.worldMatrix = worldMatrix
    self.navigable = navigable
    self.colliderMode = colliderMode
    self.isBatched = isBatched
    self.isDoor = isDoor
    self.interactive = interactive
    self.visible = visible
    self.explicitWalkable = (navigable == false) ? false : (explicitWalkable || navigable == true)
  }

  public init(
    name: String,
    nodeIndex: Int = -1,
    positions: [Float],
    indices: [UInt32]? = nil,
    worldMatrix: simd_double4x4 = matrix_identity_double4x4,
    navigable: Bool? = nil,
    colliderMode: String? = nil,
    isBatched: Bool = false,
    isDoor: Bool = false,
    interactive: Bool = false,
    visible: Bool = true,
    explicitWalkable: Bool = false
  ) {
    self.init(
      name: name,
      nodeIndex: nodeIndex,
      bvh: PlanarMirrorOcclusionBvh(positions: positions, indices: indices),
      worldMatrix: worldMatrix,
      navigable: navigable,
      colliderMode: colliderMode,
      isBatched: isBatched,
      isDoor: isDoor,
      interactive: interactive,
      visible: visible,
      explicitWalkable: explicitWalkable
    )
  }
}

/// Axis-aligned local-space box collider attached to an optional glTF node.
public struct WalkthroughBoxCollider: Sendable, Equatable {
  public var name: String
  public var nodeIndex: Int
  public var min: SIMD3<Double>
  public var max: SIMD3<Double>
  public var walkable: Bool
  public var interactive: Bool
  public var isDoor: Bool
  public var explicitWalkable: Bool

  public init(
    name: String,
    nodeIndex: Int = -1,
    min: SIMD3<Double>,
    max: SIMD3<Double>,
    walkable: Bool = true,
    interactive: Bool = false,
    isDoor: Bool = false,
    explicitWalkable: Bool = false
  ) {
    self.name = name
    self.nodeIndex = nodeIndex
    self.min = min
    self.max = max
    self.walkable = walkable
    self.interactive = interactive
    self.isDoor = isDoor
    self.explicitWalkable = explicitWalkable
  }
}

/// Configuration for `WalkthroughController` (matches web defaults).
public struct WalkthroughConfig: Sendable, Equatable {
  public var eyeHeight: Double = 1.68
  public var crouchHeight: Double = 1.05
  public var walkSpeed: Double = 1.4
  public var sprintMultiplier: Double = 2.0
  public var walkDamping: Double = 10.0
  public var walkFov: Double = 75.0
  public var gravity: Double = 9.81
  public var jumpVelocity: Double = 4.2
  public var stepHeight: Double = 0.42
  public var capsuleRadius: Double = 0.30
  public var collisionMode: WalkthroughCollisionMode = .auto
  /// Optional explicit per-mesh triangle cap (`nil` = 10,000 untagged / 250,000 `Batch_*`; `<= 0` = unlimited).
  public var collisionMaxMeshTris: Int? = nil
  public var autoCrouch: Bool = true
  public var autoOpenDoors: Bool = false
  public var doorOpenRadius: Double = 1.6
  public var interactRange: Double = 2.5
  public var arrowKeys: WalkthroughArrowKeysMode = .turn
  public var turnSpeedDegPerSec: Double = 85.0

  public init() {}
}

/// Native first-person walkthrough controller for iOS / visionOS
/// (cross-platform parity with `three-live/walkthrough`, excluding desktop-only Pointer Lock).
public final class WalkthroughController {
  public var config: WalkthroughConfig
  public private(set) var mode: WalkthroughNavigationMode = .walkthrough
  public private(set) var pose: WalkthroughPose
  public private(set) var floorRing = WalkthroughFloorRingState()
  /// When `true`, an immersive XR session owns locomotion and walkthrough yields cleanly.
  public var xrActive: Bool = false

  private weak var session: XRLiveRuntimeSession?
  private var colliders: [WalkthroughBoxCollider] = []
  private var meshColliders: [WalkthroughMeshCollider] = []
  /// Default per-mesh triangle limit for untagged non-batched props; `Batch_*` meshes stay exact via SAH BVH.
  public static let defaultCollisionMaxMeshTris: Int = 10_000
  public static let defaultBatchedCollisionMaxMeshTris: Int = 250_000
  private static let walkableNormalY: Double = 0.65
  private static let horizProbeDirs: [(x: Double, z: Double)] = {
    let s = 0.7071067811865476
    return [
      (x: 1.0, z: 0.0), (x: -1.0, z: 0.0), (x: 0.0, z: 1.0), (x: 0.0, z: -1.0),
      (x: s, z: s), (x: -s, z: s), (x: s, z: -s), (x: -s, z: -s),
    ]
  }()
  private var keysDown: Set<String> = []
  private var customKeyBindings: [WalkthroughAction: [String]] = [:]
  private var resolvedBindings: [WalkthroughAction: [String]] = [:]
  private var resolvedCanonicalBindings: [WalkthroughAction: [String]] = [:]
  private var cachedArrowKeysMode: WalkthroughArrowKeysMode = .turn
  private var moveForward: Double = 0
  private var moveRight: Double = 0
  private var moveUp: Double = 0
  private var lookYawInput: Double = 0
  private var lookPitchInput: Double = 0
  private var sprintInput: Bool = false
  private var crouchToggle: Bool = false
  private var autoCrouched: Bool = false
  private var lastTargetEyeHeight: Double = 1.68
  private var needsSettleStep: Bool = false
  private var velocityXZ = SIMD2<Double>(0, 0)

  // Glide animation state
  private var glideActive = false
  private var glideIsBookmark = false
  private var glideStart = SIMD3<Double>.zero
  private var glideTarget = SIMD3<Double>.zero
  private var glideStartYaw: Double = 0
  private var glideTargetYaw: Double?
  private var glideStartPitch: Double = 0
  private var glideTargetPitch: Double?
  private var glideElapsed: Double = 0
  private var glideDuration: Double = 0.6

  private var hasInitializedPose = false

  // Moving-platform riding state
  private var supportingNodeIndex: Int = -1
  private var supportingNodePrevPos: SIMD3<Double>?

  // Auto-open doors state
  private var openedDoors: Set<Int> = []

  public init(session: XRLiveRuntimeSession? = nil, config: WalkthroughConfig = WalkthroughConfig()) {
    self.session = session
    var sanitized = config
    sanitized.turnSpeedDegPerSec = Self.clampTurnSpeed(config.turnSpeedDegPerSec)
    self.config = sanitized
    self.cachedArrowKeysMode = sanitized.arrowKeys
    self.lastTargetEyeHeight = sanitized.eyeHeight
    self.pose = WalkthroughPose(eyeHeight: sanitized.eyeHeight)
    rebuildBindings()
  }

  /// Navigates to a world-space camera pose (`eye` in meters). Returns `false` if `mode == .orbit`
  /// or `eye` contains non-finite coordinates. Missing `yawDeg`/`pitchDeg` are derived from
  /// `target - eye`. Cuts immediately when `duration` is `<= 0`, non-finite, switching modes,
  /// the pose has not been initialized yet, or the target pose matches the current pose; otherwise
  /// glides for `duration` seconds clamped to `[0.05, 4.0]`.
  @discardableResult
  public func goToPose(
    eye: SIMD3<Double>,
    target: SIMD3<Double>? = nil,
    yawDeg: Double? = nil,
    pitchDeg: Double? = nil,
    eyeHeight: Double? = nil,
    fovDeg: Double? = nil,
    lensShift: Double? = nil,
    mode: WalkthroughNavigationMode = .walkthrough,
    duration: Double = 0.0
  ) -> Bool {
    guard mode != .orbit, eye.x.isFinite, eye.y.isFinite, eye.z.isFinite else { return false }
    let hasValidEyeHeight: Bool
    if let eh = eyeHeight, eh.isFinite, eh > 0.0 {
      let clamped = max(CameraBookmark.minEyeHeight, min(CameraBookmark.maxEyeHeight, eh))
      config.eyeHeight = clamped
      config.crouchHeight = max(0.2, min(max(0.2, clamped - 0.1), config.crouchHeight))
      hasValidEyeHeight = true
    } else {
      hasValidEyeHeight = false
    }
    let willCrouch = pose.crouching && mode != .fly
    let effectiveEyeHeight = willCrouch ? config.crouchHeight : config.eyeHeight
    if hasValidEyeHeight {
      pose.eyeHeight = effectiveEyeHeight
      lastTargetEyeHeight = effectiveEyeHeight
    }
    let footPos = SIMD3<Double>(eye.x, eye.y - effectiveEyeHeight, eye.z)

    var resolvedYaw: Double?
    if let y = yawDeg, y.isFinite {
      resolvedYaw = (y == 0.0) ? 0.0 : y
    }
    var resolvedPitch: Double?
    if let p = pitchDeg, p.isFinite {
      let clamped = max(-CameraBookmark.maxPitchDeg, min(CameraBookmark.maxPitchDeg, p))
      resolvedPitch = (clamped == 0.0) ? 0.0 : clamped
    }
    if (resolvedYaw == nil || resolvedPitch == nil),
      let t = target, t.x.isFinite, t.y.isFinite, t.z.isFinite
    {
      let dx = t.x - eye.x
      let dy = t.y - eye.y
      let dz = t.z - eye.z
      let horiz = hypot(dx, dz)
      if dx * dx + dy * dy + dz * dz > 1e-12 {
        if resolvedYaw == nil && horiz > 1e-6 {
          let y = atan2(-dx, -dz) * 180.0 / .pi
          resolvedYaw = (y == 0.0) ? 0.0 : y
        }
        if resolvedPitch == nil {
          let p = max(
            -CameraBookmark.maxPitchDeg,
            min(CameraBookmark.maxPitchDeg, atan2(dy, horiz) * 180.0 / .pi))
          resolvedPitch = (p == 0.0) ? 0.0 : p
        }
      }
    }

    let switchingMode = (self.mode != mode)
    let samePose =
      hasInitializedPose
      && pose.position.x == footPos.x
      && pose.position.y == footPos.y
      && pose.position.z == footPos.z
      && (resolvedYaw == nil || pose.yawDeg == resolvedYaw)
      && (resolvedPitch == nil || pose.pitchDeg == resolvedPitch)
    let clampedDuration =
      (duration.isFinite && duration > 0.0) ? max(0.05, min(4.0, duration)) : 0.0
    if clampedDuration <= 0.0 || switchingMode || !hasInitializedPose || samePose {
      teleportTo(
        x: footPos.x,
        y: footPos.y,
        z: footPos.z,
        yawDeg: resolvedYaw,
        pitchDeg: resolvedPitch
      )
      if switchingMode { setNavigationMode(mode) }
      if hasValidEyeHeight {
        pose.eyeHeight = effectiveEyeHeight
        lastTargetEyeHeight = effectiveEyeHeight
      }
      pose.grounded = (mode != .fly)
    } else {
      glideStart = pose.position
      glideTarget = footPos
      glideStartYaw = pose.yawDeg
      glideTargetYaw = resolvedYaw
      glideStartPitch = pose.pitchDeg
      glideTargetPitch = resolvedPitch
      glideElapsed = 0
      glideDuration = clampedDuration
      glideActive = true
      glideIsBookmark = true
      floorRing.active = false
    }
    hasInitializedPose = true
    if let fov = fovDeg, fov.isFinite, fov > 0.0 {
      inheritsOrbitFov = false
      let clamped = max(CameraBookmark.minFovDeg, min(CameraBookmark.maxFovDeg, fov))
      config.walkFov = clamped
      if self.mode != .orbit { onWalkFovChanged?(clamped) }
    }
    let rawShift = (lensShift?.isFinite == true) ? lensShift! : 0.0
    let clampedShift = max(-CameraBookmark.maxLensShift, min(CameraBookmark.maxLensShift, rawShift))
    let nextShift = (clampedShift == 0.0) ? 0.0 : clampedShift
    if abs(nextShift - self.lensShift) > 1e-6 || lensShift != nil {
      self.lensShift = nextShift
      onLensShiftChanged?(nextShift)
    }
    return true
  }

  /// Invoked when `goToPose` updates vertical lens shift in `[-0.35, 0.35]` (`0.0` when omitted).
  public var onLensShiftChanged: ((Double) -> Void)?
  /// Current pose-applied vertical architectural lens shift (`[-0.35, 0.35]`).
  public private(set) var lensShift: Double = 0.0

  /// Invoked when `walkFov` changes while in `.walkthrough` or `.fly` mode (`nil` = inherit orbit FOV).
  public var onWalkFovChanged: ((Double?) -> Void)?
  /// `true` when `walk-fov` is configured to inherit the host orbit FOV (`"inherit"`/`"none"`/`"off"`).
  public private(set) var inheritsOrbitFov: Bool = false

  public var walkFov: Double {
    get { config.walkFov }
    set {
      inheritsOrbitFov = false
      let clamped = max(12.0, min(110.0, (newValue.isFinite && newValue > 0) ? newValue : 75.0))
      config.walkFov = clamped
      if mode != .orbit {
        onWalkFovChanged?(clamped)
      }
    }
  }

  /// Updates walk/fly vertical FOV live (`nil` inherits/restores orbit FOV) without altering
  /// navigation mode or resetting the walker pose.
  public func setWalkFov(_ fov: Double?) {
    if let value = fov {
      self.walkFov = value
    } else {
      inheritsOrbitFov = true
      if mode != .orbit {
        onWalkFovChanged?(nil)
      }
    }
  }

  public func setArrowKeys(_ arrowKeysMode: WalkthroughArrowKeysMode) {
    config.arrowKeys = arrowKeysMode
    cachedArrowKeysMode = arrowKeysMode
    rebuildBindings()
  }

  public func getArrowKeys() -> WalkthroughArrowKeysMode {
    config.arrowKeys
  }

  public func setTurnSpeed(_ degPerSec: Double) {
    config.turnSpeedDegPerSec = Self.clampTurnSpeed(degPerSec)
  }

  public func getTurnSpeed() -> Double {
    Self.clampTurnSpeed(config.turnSpeedDegPerSec)
  }

  /// Merges partial key-binding overrides on top of the active `arrowKeys` preset defaults.
  /// Passing `[]` disables an action; passing `nil` resets all custom overrides.
  public func setKeyBindings(_ overrides: [WalkthroughAction: [String]]?) {
    var next: [WalkthroughAction: [String]] = [:]
    if let overrides = overrides {
      for (action, rawCodes) in overrides {
        var clean: [String] = []
        for raw in rawCodes {
          let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
          if !trimmed.isEmpty && !clean.contains(trimmed) {
            clean.append(trimmed)
          }
        }
        next[action] = clean
      }
    }
    customKeyBindings = next
    rebuildBindings()
  }

  /// Returns a defensive copy of the resolved key bindings for all 18 walkthrough actions.
  public func getKeyBindings() -> [WalkthroughAction: [String]] {
    syncBindingsIfNeeded()
    var copy: [WalkthroughAction: [String]] = [:]
    copy.reserveCapacity(WalkthroughAction.allCases.count)
    for action in WalkthroughAction.allCases {
      copy[action] = resolvedBindings[action] ?? []
    }
    return copy
  }

  /// Levels vertical pitch back to `0°` (cancels active bookmark transitions, preserves click-to-glide).
  public func levelPitch() {
    guard !xrActive else { return }
    cancelBookmarkTransition()
    pose.pitchDeg = 0
  }

  /// Sets continuous right-stick / gamepad look input (`[-1..1]` for yaw & pitch).
  public func setLookInput(yaw: Double, pitch: Double) {
    lookYawInput = max(-1.0, min(1.0, yaw.isFinite ? yaw : 0))
    lookPitchInput = max(-1.0, min(1.0, pitch.isFinite ? pitch : 0))
    if abs(lookYawInput) > 1e-3 || abs(lookPitchInput) > 1e-3 {
      cancelBookmarkTransition()
    }
  }

  private func cancelBookmarkTransition() {
    if glideActive && glideIsBookmark {
      glideActive = false
      glideIsBookmark = false
      glideTargetYaw = nil
      glideTargetPitch = nil
    }
  }

  private static func clampTurnSpeed(_ raw: Double) -> Double {
    guard raw.isFinite else { return 85.0 }
    return max(15.0, min(360.0, raw))
  }

  private static func parseArrowKeysMode(_ raw: String?) -> WalkthroughArrowKeysMode {
    let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    if s == "look" { return .look }
    if s == "strafe" { return .strafe }
    return .turn
  }

  private static func parseTurnSpeedDeg(_ raw: String?) -> Double {
    guard let raw = raw else { return 85.0 }
    var s = raw.filter { !$0.isWhitespace }.lowercased()
    guard !s.isEmpty else { return 85.0 }
    for suffix in ["deg/s", "dps", "deg"] {
      if s.hasSuffix(suffix) {
        s = String(s.dropLast(suffix.count))
        break
      }
    }
    guard let val = Double(s), val.isFinite else { return 85.0 }
    return clampTurnSpeed(val)
  }

  private static func presetKeyBindings(for mode: WalkthroughArrowKeysMode) -> [WalkthroughAction: [String]] {
    [
      .forward: mode == .look ? ["KeyW"] : ["KeyW", "ArrowUp"],
      .backward: mode == .look ? ["KeyS"] : ["KeyS", "ArrowDown"],
      .strafeLeft: mode == .strafe ? ["KeyA", "ArrowLeft"] : ["KeyA"],
      .strafeRight: mode == .strafe ? ["KeyD", "ArrowRight"] : ["KeyD"],
      .turnLeft: mode == .strafe ? [] : ["ArrowLeft"],
      .turnRight: mode == .strafe ? [] : ["ArrowRight"],
      .lookUp: mode == .look ? ["ArrowUp", "PageUp"] : ["PageUp"],
      .lookDown: mode == .look ? ["ArrowDown", "PageDown"] : ["PageDown"],
      .levelPitch: ["Home"],
      .sprint: ["ShiftLeft", "ShiftRight"],
      .jump: ["Space"],
      .crouch: ["KeyC"],
      .crouchHold: ["ControlLeft", "ControlRight"],
      .flyToggle: ["KeyF"],
      .flyUp: ["Space", "KeyE"],
      .flyDown: ["ControlLeft", "ControlRight", "KeyQ"],
      .interact: ["KeyE"],
      .pointerLock: ["KeyP"],
    ]
  }

  private static func canonicalKeyCode(_ raw: String) -> String {
    if raw == " " { return "space" }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.isEmpty { return "" }
    if s == "ctrl" { return "control" }
    if s == "option" { return "alt" }
    if s.count == 1, let ch = s.first, ch >= "a" && ch <= "z" {
      return "key\(ch)"
    }
    return s
  }

  private static func keyMatches(_ pressedCanon: String, boundCanon: String) -> Bool {
    if pressedCanon == boundCanon { return true }
    if (pressedCanon == "shift" && (boundCanon == "shiftleft" || boundCanon == "shiftright"))
      || (boundCanon == "shift" && (pressedCanon == "shiftleft" || pressedCanon == "shiftright"))
    {
      return true
    }
    if (pressedCanon == "control" && (boundCanon == "controlleft" || boundCanon == "controlright"))
      || (boundCanon == "control" && (pressedCanon == "controlleft" || pressedCanon == "controlright"))
    {
      return true
    }
    if (pressedCanon == "alt" && (boundCanon == "altleft" || boundCanon == "altright"))
      || (boundCanon == "alt" && (pressedCanon == "altleft" || pressedCanon == "altright"))
    {
      return true
    }
    return false
  }

  private func syncBindingsIfNeeded() {
    if cachedArrowKeysMode != config.arrowKeys {
      cachedArrowKeysMode = config.arrowKeys
      rebuildBindings()
    }
  }

  private func rebuildBindings() {
    let base = Self.presetKeyBindings(for: config.arrowKeys)
    var nextResolved: [WalkthroughAction: [String]] = [:]
    var nextCanon: [WalkthroughAction: [String]] = [:]
    for action in WalkthroughAction.allCases {
      let codes = customKeyBindings[action] ?? base[action] ?? []
      nextResolved[action] = codes
      nextCanon[action] = codes.map { Self.canonicalKeyCode($0) }.filter { !$0.isEmpty }
    }
    resolvedBindings = nextResolved
    resolvedCanonicalBindings = nextCanon
  }

  private func isAltHeld() -> Bool {
    keysDown.contains("alt") || keysDown.contains("altleft") || keysDown.contains("altright")
  }

  private func isCodeBoundTo(_ pressedCanon: String, action: WalkthroughAction) -> Bool {
    guard let codes = resolvedCanonicalBindings[action] else { return false }
    for b in codes {
      if Self.keyMatches(pressedCanon, boundCanon: b) { return true }
    }
    return false
  }

  private func canAltRemapTo(_ target: WalkthroughAction) -> Bool {
    guard let custom = customKeyBindings[target] else { return true }
    return !custom.isEmpty
  }

  private func isActionActive(_ action: WalkthroughAction, altTurnMod: Bool) -> Bool {
    let codes = resolvedCanonicalBindings[action] ?? []
    for b in codes {
      let held = keysDown.contains { Self.keyMatches($0, boundCanon: b) }
      if !held { continue }
      if altTurnMod {
        if (action == .turnLeft && b == "arrowleft" && canAltRemapTo(.strafeLeft))
          || (action == .turnRight && b == "arrowright" && canAltRemapTo(.strafeRight))
          || (action == .forward && b == "arrowup" && canAltRemapTo(.lookUp))
          || (action == .backward && b == "arrowdown" && canAltRemapTo(.lookDown))
        {
          continue
        }
      }
      return true
    }
    if altTurnMod {
      if action == .strafeLeft && canAltRemapTo(.strafeLeft) && keysDown.contains("arrowleft")
        && (resolvedCanonicalBindings[.turnLeft]?.contains("arrowleft") ?? false)
      {
        return true
      }
      if action == .strafeRight && canAltRemapTo(.strafeRight) && keysDown.contains("arrowright")
        && (resolvedCanonicalBindings[.turnRight]?.contains("arrowright") ?? false)
      {
        return true
      }
      if action == .lookUp && canAltRemapTo(.lookUp) && keysDown.contains("arrowup")
        && (resolvedCanonicalBindings[.forward]?.contains("arrowup") ?? false)
      {
        return true
      }
      if action == .lookDown && canAltRemapTo(.lookDown) && keysDown.contains("arrowdown")
        && (resolvedCanonicalBindings[.backward]?.contains("arrowdown") ?? false)
      {
        return true
      }
    }
    return false
  }

  /// Applies a partial map of changed walkthrough attributes (`"walk-fov"`, `"walk-speed"`,
  /// `"eye-height"`, `"crouch-height"`, `"auto-crouch"`, `"collision"`, `"jump-speed"`,
  /// `"gravity"`, `"interact-distance"`, `"auto-open-doors"`, `"camera-start"`, `"navigation"`).
  /// Only keys present in `attrs` are updated: changing non-mode attributes such as `"walk-fov"`
  /// never resets `mode` to `.orbit` or resets `pose` to `camera-start` (parity with Web).
  public func applyAttributes(_ attrs: [String: String?]) {
    var normalized: [String: String?] = [:]
    normalized.reserveCapacity(attrs.count)
    for (k, v) in attrs {
      normalized.updateValue(v, forKey: k.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    var fovDirty = false

    let hasEye = normalized.keys.contains("eye-height")
    let hasCrouch = normalized.keys.contains("crouch-height")
    if hasEye || hasCrouch {
      let prevCrouch = config.crouchHeight
      if let rawEye = normalized["eye-height"] {
        config.eyeHeight = Self.parseLengthMeters(rawEye, fallback: 1.68, minVal: 0.4, maxVal: 4.0)
        config.crouchHeight = max(0.35, min(max(0.4, config.eyeHeight - 0.1), config.crouchHeight))
      }
      if let rawCrouch = normalized["crouch-height"] {
        let defCrouch = min(1.05, max(0.4, config.eyeHeight * 0.64))
        config.crouchHeight = Self.parseLengthMeters(
          rawCrouch, fallback: defCrouch, minVal: 0.35, maxVal: max(0.4, config.eyeHeight - 0.1))
      }
      if !pose.crouching {
        pose.eyeHeight = config.eyeHeight
      } else if config.crouchHeight != prevCrouch {
        pose.eyeHeight = config.crouchHeight
      }
      if !pose.flying && config.collisionMode == .auto && config.autoCrouch {
        let headroom = measureHeadroom(x: pose.position.x, y: pose.position.y, z: pose.position.z)
        if headroom < config.eyeHeight + 0.12 {
          pose.eyeHeight = min(pose.eyeHeight, max(0.45, headroom - 0.12))
        }
      }
      lastTargetEyeHeight = pose.eyeHeight
    }
    if let rawSpeed = normalized["walk-speed"] {
      config.walkSpeed = Self.parseSpeedMps(rawSpeed, fallback: 1.4)
    }
    if let rawArrow = normalized["arrow-keys"] {
      setArrowKeys(Self.parseArrowKeysMode(rawArrow))
    }
    if let rawTurnSpeed = normalized["turn-speed"] {
      setTurnSpeed(Self.parseTurnSpeedDeg(rawTurnSpeed))
    }
    if let rawKb = normalized["key-bindings"] {
      let s = rawKb?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if s.isEmpty {
        setKeyBindings(nil)
      } else if let data = s.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any]
      {
        var parsed: [WalkthroughAction: [String]] = [:]
        for (k, v) in obj {
          guard let action = WalkthroughAction(rawValue: k),
            let arr = v as? [Any]
          else { continue }
          parsed[action] = arr.compactMap { $0 as? String }
        }
        setKeyBindings(parsed)
      }
    }
    if let rawFov = normalized["walk-fov"] {
      let s = rawFov?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
      if s == "inherit" || s == "none" || s == "off" {
        inheritsOrbitFov = true
      } else if !s.isEmpty {
        inheritsOrbitFov = false
        let numStr = (s.hasSuffix("deg") ? String(s.dropLast(3)) : s)
          .trimmingCharacters(in: .whitespacesAndNewlines)
        if let fn = Double(numStr), fn.isFinite, fn > 0 {
          config.walkFov = max(12.0, min(110.0, fn))
        } else {
          config.walkFov = 75.0
        }
      } else {
        inheritsOrbitFov = false
        config.walkFov = 75.0
      }
      fovDirty = true
    }
    if let rawJump = normalized["jump-speed"] {
      let s = rawJump?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if s.isEmpty {
        config.jumpVelocity = 4.2
      } else if let jn = Double(s), jn.isFinite {
        config.jumpVelocity = max(0.0, min(15.0, jn))
      }
    }
    if let rawGrav = normalized["gravity"] {
      let s = rawGrav?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if s.isEmpty {
        config.gravity = 9.81
      } else if let gn = Double(s), gn.isFinite {
        config.gravity = max(0.0, min(30.0, gn))
      }
    }
    if let rawInteract = normalized["interact-distance"] {
      config.interactRange = Self.parseLengthMeters(
        rawInteract, fallback: 2.5, minVal: 0.5, maxVal: 12.0)
    }
    if let rawAutoOpen = normalized["auto-open-doors"] {
      if let s = rawAutoOpen?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        if s == "false" || s == "off" || s == "0" {
          config.autoOpenDoors = false
        } else {
          config.autoOpenDoors = true
          config.doorOpenRadius = Self.parseLengthMeters(s, fallback: 1.6, minVal: 0.5, maxVal: 6.0)
        }
      } else {
        config.autoOpenDoors = false
      }
    }
    if let rawAutoCrouch = normalized["auto-crouch"] {
      if let s = rawAutoCrouch?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        config.autoCrouch = (s != "false" && s != "off" && s != "0")
      } else {
        config.autoCrouch = true
      }
      if !config.autoCrouch && autoCrouched {
        autoCrouched = false
        syncBindingsIfNeeded()
        let holdCrouch = isActionActive(.crouchHold, altTurnMod: false)
        if !crouchToggle && !holdCrouch && hasStandingHeadroom() {
          pose.crouching = false
          pose.eyeHeight = config.eyeHeight
          lastTargetEyeHeight = pose.eyeHeight
        }
      }
    }
    if let rawCollision = normalized["collision"] {
      let s = rawCollision?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      config.collisionMode = (s == "none") ? WalkthroughCollisionMode.none : WalkthroughCollisionMode.auto
    }
    if let rawMaxMeshTris = normalized["collision-max-mesh-tris"] {
      let s = rawMaxMeshTris?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if s.isEmpty {
        config.collisionMaxMeshTris = nil
      } else if let n = Double(s), n.isFinite {
        if n <= 0 {
          config.collisionMaxMeshTris = 0
        } else if n >= Double(Int.max) {
          config.collisionMaxMeshTris = Int.max
        } else {
          config.collisionMaxMeshTris = Swift.max(1, Int(n))
        }
      } else {
        config.collisionMaxMeshTris = nil
      }
      if mode != .orbit { needsSettleStep = true }
    }
    if let rawStart = normalized["camera-start"], let startStr = rawStart {
      applyCameraStart(startStr)
    }
    let wasOrbit = (mode == .orbit)
    if let rawNav = normalized["navigation"] {
      let s = rawNav?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let next: WalkthroughNavigationMode =
        (s == "fly") ? .fly : (s == "walkthrough") ? .walkthrough : .orbit
      setNavigationMode(next)
    }
    // Emit live FOV after navigation settles so Orbit -> Walk emits the new FOV once
    // and Walk -> Orbit does not emit a stale live walk FOV right before exiting.
    let enteredWalkFromOrbit = wasOrbit && mode != .orbit
    if fovDirty && mode != .orbit && !enteredWalkFromOrbit {
      onWalkFovChanged?(inheritsOrbitFov ? nil : config.walkFov)
    }
  }

  private static func stripUnitSuffix(_ token: Substring) -> String {
    let str = String(token)
    let lower = str.lowercased()
    for suffix in ["deg", "rad", "mm", "cm", "m"] {
      if lower.hasSuffix(suffix) {
        return String(str.dropLast(suffix.count))
      }
    }
    return str
  }

  private static func parseLengthMeters(
    _ raw: String?, fallback: Double, minVal: Double, maxVal: Double
  ) -> Double {
    guard let raw = raw else { return fallback }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !s.isEmpty else { return fallback }
    let units: [(String, Double)] = [
      ("mm", 0.001), ("cm", 0.01), ("ft", 0.3048), ("in", 0.0254), ("m", 1.0),
    ]
    var numStr = s
    var scale = 1.0
    for (u, factor) in units where s.hasSuffix(u) {
      numStr = String(s.dropLast(u.count)).trimmingCharacters(in: .whitespacesAndNewlines)
      scale = factor
      break
    }
    guard let val = Double(numStr), val.isFinite else { return fallback }
    return max(minVal, min(maxVal, val * scale))
  }

  private static func parseSpeedMps(_ raw: String?, fallback: Double) -> Double {
    guard let raw = raw else { return fallback }
    let s = raw.filter { !$0.isWhitespace }.lowercased()
    guard !s.isEmpty else { return fallback }
    let units: [(String, Double)] = [
      ("m/s", 1.0), ("mps", 1.0), ("ft/s", 0.3048), ("fps", 0.3048),
      ("km/h", 1.0 / 3.6), ("kph", 1.0 / 3.6),
    ]
    var numStr = s
    var scale = 1.0
    for (u, factor) in units where s.hasSuffix(u) {
      numStr = String(s.dropLast(u.count))
      scale = factor
      break
    }
    guard let val = Double(numStr), val.isFinite, val > 0 else { return fallback }
    return max(0.2, min(20.0, val * scale))
  }

  /// Seeds the first-person heading (and optionally pitch) from an active orbit camera in model
  /// space, undoing any turntable yaw so Orbit -> Walk/Fly faces the same horizontal direction.
  public func seedFromOrbit(_ orbit: XROrbitCameraState, includePitch: Bool = false) {
    guard !hasInitializedPose else { return }
    let rawYaw = (orbit.theta - orbit.turntable) * 180.0 / .pi
    if rawYaw.isFinite {
      pose.yawDeg = (rawYaw == 0) ? 0 : rawYaw
    }
    if includePitch && orbit.phi.isFinite {
      // `XROrbitCameraState.phi` is elevation above horizon; looking down (+phi) maps to -pitch.
      let rawPitch = max(-85.0, min(85.0, -orbit.phi * 180.0 / .pi))
      pose.pitchDeg = (rawPitch == 0) ? 0 : rawPitch
    } else {
      pose.pitchDeg = 0
    }
    hasInitializedPose = true
  }

  public func setNavigationMode(_ newMode: WalkthroughNavigationMode) {
    setNavigationMode(newMode, fromOrbit: nil)
  }

  /// Switches navigation mode, optionally seeding heading (and pitch for `.fly`) from the active
  /// orbit camera when entering Walk/Fly before a pose has been initialized.
  public func setNavigationMode(
    _ newMode: WalkthroughNavigationMode,
    fromOrbit orbit: XROrbitCameraState?
  ) {
    let wasOrbit = (mode == .orbit)
    mode = newMode
    pose.flying = (newMode == .fly)
    if mode != .orbit, !hasInitializedPose, let orbit = orbit {
      seedFromOrbit(orbit, includePitch: mode == .fly)
    }
    if pose.flying {
      pose.grounded = false
      pose.vy = 0
      pose.crouching = false
      crouchToggle = false
      autoCrouched = false
    }
    if mode == .orbit {
      keysDown.removeAll()
    }
    lastTargetEyeHeight = pose.crouching ? config.crouchHeight : config.eyeHeight
    needsSettleStep = (mode != .orbit)
    if wasOrbit && mode != .orbit {
      onWalkFovChanged?(inheritsOrbitFov ? nil : config.walkFov)
    } else if !wasOrbit && mode == .orbit {
      onWalkFovChanged?(nil)
    }
  }

  public func getNavigationMode() -> WalkthroughNavigationMode { mode }

  public func setFlightMode(_ enabled: Bool) {
    let wasOrbit = (mode == .orbit)
    pose.flying = enabled
    if enabled {
      mode = .fly
      pose.grounded = false
      pose.vy = 0
      pose.crouching = false
      crouchToggle = false
      autoCrouched = false
      if wasOrbit {
        onWalkFovChanged?(inheritsOrbitFov ? nil : config.walkFov)
      }
    } else if mode == .fly {
      mode = .walkthrough
    }
    lastTargetEyeHeight = pose.crouching ? config.crouchHeight : config.eyeHeight
    if mode != .orbit { needsSettleStep = true }
  }

  public func setCrouching(_ enabled: Bool) {
    if pose.flying { return }
    crouchToggle = enabled
    if enabled {
      pose.crouching = true
    } else if hasStandingHeadroom() {
      autoCrouched = false
      pose.crouching = false
    } else if config.autoCrouch {
      autoCrouched = true
      pose.crouching = true
    }
    lastTargetEyeHeight = pose.crouching ? config.crouchHeight : config.eyeHeight
    if mode != .orbit { needsSettleStep = true }
  }

  private static let continuousActions: [WalkthroughAction] = [
    .forward, .backward, .strafeLeft, .strafeRight,
    .turnLeft, .turnRight, .lookUp, .lookDown,
    .flyUp, .flyDown, .sprint, .crouchHold,
  ]

  private func isContinuousKey(_ canon: String) -> Bool {
    Self.continuousActions.contains { isCodeBoundTo(canon, action: $0) }
  }

  /// Returns `true` only while walk/fly mode has active input, velocity, glide,
  /// floor ring, airborne physics, crouch eye-height transition, settle tick,
  /// or animated platform carry so host render loops can sleep at idle (matches Web).
  public var needsContinuousFrame: Bool {
    if mode == .orbit || xrActive { return false }
    if needsSettleStep || glideActive || floorRing.active { return true }
    if keysDown.contains(where: {
      ($0 != "alt" && $0 != "altleft" && $0 != "altright") || isContinuousKey($0)
    }) {
      return true
    }
    if abs(moveForward) > 1e-4 || abs(moveRight) > 1e-4 || abs(moveUp) > 1e-4 ||
      abs(lookYawInput) > 1e-3 || abs(lookPitchInput) > 1e-3 {
      return true
    }
    if simd_length(velocityXZ) > 1e-4 || abs(pose.vy) > 1e-4 {
      return true
    }
    if !pose.flying {
      if config.collisionMode != .none && !pose.grounded && config.gravity > 0 {
        return true
      }
      if abs(pose.eyeHeight - lastTargetEyeHeight) > 1e-4 {
        return true
      }
      if supportingNodeIndex >= 0, let s = session, !s.isLifecyclePaused,
        s.animationDuration > 0 || s.clampedAnimations.values.contains(where: { $0.running }) {
        return true
      }
    }
    return false
  }

  @discardableResult
  public func jump() -> Bool {
    guard !xrActive, mode == .walkthrough, !pose.flying, pose.grounded else { return false }
    pose.vy = config.jumpVelocity
    pose.grounded = false
    supportingNodeIndex = -1
    supportingNodePrevPos = nil
    return true
  }

  public func teleportTo(
    x: Double, y: Double, z: Double, yawDeg: Double? = nil, pitchDeg: Double? = nil
  ) {
    pose.position = SIMD3<Double>(x, y, z)
    if let yaw = yawDeg, yaw.isFinite { pose.yawDeg = yaw }
    if let pitch = pitchDeg, pitch.isFinite { pose.pitchDeg = max(-85.0, min(85.0, pitch)) }
    pose.vy = 0
    velocityXZ = .zero
    glideActive = false
    glideIsBookmark = false
    glideTargetYaw = nil
    glideTargetPitch = nil
    floorRing.active = false
    supportingNodeIndex = -1
    supportingNodePrevPos = nil
    hasInitializedPose = true
    if mode != .orbit { needsSettleStep = true }
  }

  /// Parses `"x y z"` or `"x,y,z"` (with optional 4th/5th yaw/pitch degrees).
  @discardableResult
  public func applyCameraStart(_ raw: String) -> Bool {
    let tokens = raw
      .replacingOccurrences(of: ",", with: " ")
      .split(whereSeparator: { $0.isWhitespace })
      .compactMap { Double(Self.stripUnitSuffix($0)) }
      .filter { $0.isFinite }
    guard tokens.count >= 3 else { return false }
    teleportTo(
      x: tokens[0],
      y: tokens[1],
      z: tokens[2],
      yawDeg: tokens.count >= 4 ? tokens[3] : nil,
      pitchDeg: tokens.count >= 5 ? tokens[4] : nil
    )
    hasInitializedPose = true
    return true
  }

  /// Applies drag-look delta in degrees (pitch clamped to `[-85, +85]`).
  public func applyLookDelta(dxDeg: Double, dyDeg: Double) {
    guard !xrActive else { return }
    if (dxDeg.isFinite && abs(dxDeg) > 1e-6) || (dyDeg.isFinite && abs(dyDeg) > 1e-6) {
      cancelBookmarkTransition()
      hasInitializedPose = true
    }
    if dxDeg.isFinite { pose.yawDeg += dxDeg }
    if dyDeg.isFinite { pose.pitchDeg = max(-85.0, min(85.0, pose.pitchDeg + dyDeg)) }
  }

  /// Registers a box collider (floor, stair tread, wall, door, or moving elevator platform).
  public func addBoxCollider(_ collider: WalkthroughBoxCollider) {
    colliders.append(collider)
  }

  /// Registers a triangle-mesh collider backed by a flat-array 8-bin SAH BVH.
  public func addMeshCollider(
    _ collider: WalkthroughMeshCollider,
    explicitWalkable: Bool = false
  ) {
    var c = collider
    if explicitWalkable && c.navigable != false {
      c.explicitWalkable = true
    }
    meshColliders.append(c)
  }

  /// Number of registered box colliders.
  public var boxColliderCount: Int { colliders.count }

  /// Number of registered SAH BVH triangle-mesh colliders.
  public var meshColliderCount: Int { meshColliders.count }

  public func clearColliders() {
    colliders.removeAll()
    meshColliders.removeAll()
  }

  /// `true` when any non-internal box or mesh collider explicitly opts in as walkable.
  public var hasExplicitWalkable: Bool {
    colliders.contains(where: { !$0.name.hasPrefix("__") && $0.explicitWalkable })
      || meshColliders.contains(where: {
        !$0.name.hasPrefix("__") && ($0.explicitWalkable || $0.navigable == true)
      })
  }

  /// Returns `true` when `nodeIndex` qualifies as a tap-to-glide / hover walkable surface:
  /// blocked nodes always return `false`; if any non-internal scene node resolves to `"walkable"`,
  /// only nodes resolving to `"walkable"` (including ancestor inheritance) qualify; untagged
  /// scenes allow any non-blocked node.
  public func isNodeGlideWalkable(_ nodeIndex: Int, in session: XRLiveRuntimeSession) -> Bool {
    guard nodeIndex >= 0, nodeIndex < session.nodeCount else { return false }
    let nav = session.effectiveNavigable(at: nodeIndex)
    if nav == "blocked" { return false }
    var sceneHasExplicit = false
    for i in 0..<session.nodeCount {
      let name = session.nodeName(at: i) ?? ""
      if name.hasPrefix("__") { continue }
      if session.localBounds(forNode: i) != nil && session.effectiveNavigable(at: i) == "walkable" {
        sceneHasExplicit = true
        break
      }
    }
    return sceneHasExplicit ? (nav == "walkable") : true
  }

  /// Closest-hit raycast across registered SAH BVH mesh colliders (visited near-to-far by world
  /// AABB, with filter-aware `bestT` pruning so closer walls never hide farther walkable floors)
  /// and box colliders. Mirrors `raycastWalkthroughScene` in `walkthrough.ts`.
  /// Pass `strictWalkable: true` for tap-to-glide / hover picking so untagged furniture is
  /// rejected whenever the scene declares any explicit walkable surface.
  public func raycast(
    origin: SIMD3<Double>,
    direction: SIMD3<Double>,
    maxDistance: Double,
    filter: WalkthroughRayFilter = .all,
    collisionMaxMeshTris: Int? = nil,
    strictWalkable: Bool = false
  ) -> WalkthroughRayHit? {
    return raycastInternal(
      origin: origin, direction: direction, minDistance: 1e-5, maxDistance: maxDistance,
      filter: filter, collisionMaxMeshTris: collisionMaxMeshTris, includeBoxes: true,
      strictWalkable: strictWalkable
    )
  }

  /// Tap-to-glide walkable raycast applying explicit-walkable opt-in filtering when present.
  public func raycastGlideWalkable(
    origin: SIMD3<Double>,
    direction: SIMD3<Double>,
    maxDistance: Double,
    collisionMaxMeshTris: Int? = nil
  ) -> WalkthroughRayHit? {
    return raycast(
      origin: origin, direction: direction, maxDistance: maxDistance,
      filter: .walkable, collisionMaxMeshTris: collisionMaxMeshTris, strictWalkable: true
    )
  }

  private func raycastInternal(
    origin: SIMD3<Double>,
    direction: SIMD3<Double>,
    minDistance: Double,
    maxDistance: Double,
    filter: WalkthroughRayFilter,
    collisionMaxMeshTris: Int? = nil,
    includeBoxes: Bool,
    strictWalkable: Bool = false
  ) -> WalkthroughRayHit? {
    let dLen = (direction.x * direction.x + direction.y * direction.y + direction.z * direction.z).squareRoot()
    guard (origin.x + origin.y + origin.z).isFinite, dLen.isFinite, dLen >= 1e-9,
      minDistance.isFinite, maxDistance > minDistance
    else { return nil }
    let dir = SIMD3<Double>(direction.x / dLen, direction.y / dLen, direction.z / dLen)
    let wInv = MirrorOccConst.safeInv(dir)
    var bestT = maxDistance
    var best: WalkthroughRayHit? = nil
    let effectiveCapParam = collisionMaxMeshTris ?? config.collisionMaxMeshTris
    let explicitCap = effectiveCapParam != nil
    let baseCap: Int = {
      guard let c = effectiveCapParam else { return Self.defaultCollisionMaxMeshTris }
      return c <= 0 ? Int.max : c
    }()

    let enforceExplicit = strictWalkable && hasExplicitWalkable
    func classifyWalkable(_ ny: Double, _ nav: Bool?, _ explicit: Bool) -> Bool {
      if nav == false { return false }
      if nav == true || explicit { return ny > 0.25 }
      if enforceExplicit { return false }
      return ny > Self.walkableNormalY
    }
    func passesFilter(_ ny: Double, _ walkable: Bool) -> Bool {
      switch filter {
      case .walkable: return walkable
      case .wall: return Swift.abs(ny) <= Self.walkableNormalY
      case .solid, .all: return true
      }
    }

    if !meshColliders.isEmpty {
      var cands: [(idx: Int, t: Double, mode: String?, wm: simd_double4x4)] = []
      cands.reserveCapacity(Swift.min(meshColliders.count, 32))
      for i in 0..<meshColliders.count {
        let mc = meshColliders[i]
        if mc.name.hasPrefix("__") { continue }
        let mode = mc.colliderMode?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isOnly = mode == "only" || mode == "proxy" || mode == "invisible"
        let isVisible: Bool
        if mc.nodeIndex >= 0, let s = session, mc.nodeIndex < s.nodeCount {
          isVisible = s.isEffectivelyVisible(mc.nodeIndex)
        } else {
          isVisible = mc.visible
        }
        if !isVisible && !isOnly { continue }
        if filter != .all && (mode == "false" || mode == "none" || mode == "off") { continue }
        let mcExplicit = mc.explicitWalkable || mc.navigable == true
        if filter == .walkable && (mc.navigable == false || (enforceExplicit && !mcExplicit)) { continue }
        if mc.isDoor, mc.nodeIndex >= 0, let s = session, let tr = s.nodeTransform(at: mc.nodeIndex),
          Swift.abs(tr.rotation.imag.y) > 0.25
        {
          continue
        }
        let wm = liveWorldMatrix(of: mc)
        guard let lb = mc.bvh.localBounds,
          let wb = MirrorOccConst.transformAabb((lb.min, lb.max), wm)
        else { continue }
        let tEntry = MirrorOccConst.rayAabbHitT(
          minX: wb.min.x, minY: wb.min.y, minZ: wb.min.z,
          maxX: wb.max.x, maxY: wb.max.y, maxZ: wb.max.z,
          ro: origin, inv: wInv, tMin: minDistance, tMax: bestT
        )
        if tEntry < .infinity && tEntry <= bestT {
          cands.append((idx: i, t: tEntry, mode: mode, wm: wm))
        }
      }
      if cands.count > 1 { cands.sort { $0.t < $1.t } }
      for cand in cands {
        if cand.t > bestT { break }
        let mc = meshColliders[cand.idx]
        guard let invM = MirrorOccConst.invertAffine(cand.wm) else { continue }
        let lo = SIMD3<Double>(
          invM[0] * origin.x + invM[1] * origin.y + invM[2] * origin.z + invM[3],
          invM[4] * origin.x + invM[5] * origin.y + invM[6] * origin.z + invM[7],
          invM[8] * origin.x + invM[9] * origin.y + invM[10] * origin.z + invM[11]
        )
        let ld = SIMD3<Double>(
          invM[0] * dir.x + invM[1] * dir.y + invM[2] * dir.z,
          invM[4] * dir.x + invM[5] * dir.y + invM[6] * dir.z,
          invM[8] * dir.x + invM[9] * dir.y + invM[10] * dir.z
        )
        func toWorldNormal(_ ln: SIMD3<Double>) -> SIMD3<Double>? {
          var nx = invM[0] * ln.x + invM[4] * ln.y + invM[8] * ln.z
          var ny = invM[1] * ln.x + invM[5] * ln.y + invM[9] * ln.z
          var nz = invM[2] * ln.x + invM[6] * ln.y + invM[10] * ln.z
          let nl = (nx * nx + ny * ny + nz * nz).squareRoot()
          guard nl > 0 && nl.isFinite else { return nil }
          nx /= nl; ny /= nl; nz /= nl
          if nx * dir.x + ny * dir.y + nz * dir.z > 0 { nx = -nx; ny = -ny; nz = -nz }
          return SIMD3<Double>(nx, ny, nz)
        }
        let mode = cand.mode
        let isExplicitExact = mode == "true" || mode == "mesh" || mode == "only" || mode == "proxy" || mode == "invisible"
        let isBatch = mc.isBatched || mc.name.hasPrefix("Batch_")
        let effCap = (!explicitCap && isBatch) ? Swift.max(baseCap, Self.defaultBatchedCollisionMaxMeshTris) : baseCap
        let useBox = (mode == "box" || mode == "obb") || (!isExplicitExact && mc.bvh.triCount > effCap)
        if useBox, let lb = mc.bvh.localBounds {
          if let (bt, bln) = Self.intersectLocalBox(
            origin: lo, dir: ld, bmin: lb.min, bmax: lb.max, minT: minDistance, maxT: bestT
          ), let wn = toWorldNormal(bln) {
            let wk = classifyWalkable(wn.y, mc.navigable, mc.explicitWalkable)
            if passesFilter(wn.y, wk) {
              bestT = bt
              best = WalkthroughRayHit(
                distance: bt, point: origin + dir * bt, normal: wn,
                meshName: mc.name, nodeIndex: mc.nodeIndex, walkable: wk
              )
            }
          }
          continue
        }
        var acceptedNormal = SIMD3<Double>(0, 1, 0)
        var acceptedWalkable = false
        if let hit = mc.bvh.raycastClosest(
          origin: lo, direction: ld, tMin: minDistance, tMax: bestT, cull: .double,
          where: { _, ln in
            guard let wn = toWorldNormal(ln) else { return false }
            let wk = classifyWalkable(wn.y, mc.navigable, mc.explicitWalkable)
            guard passesFilter(wn.y, wk) else { return false }
            acceptedNormal = wn
            acceptedWalkable = wk
            return true
          }
        ) {
          bestT = hit.distance
          best = WalkthroughRayHit(
            distance: hit.distance, point: origin + dir * hit.distance, normal: acceptedNormal,
            meshName: mc.name, nodeIndex: mc.nodeIndex, walkable: acceptedWalkable
          )
        }
      }
    }

    if includeBoxes {
      for c in colliders {
        let boxWalkable = c.walkable && (!enforceExplicit || c.explicitWalkable)
        if filter == .walkable && !boxWalkable { continue }
        if c.isDoor, c.nodeIndex >= 0, let s = session, let tr = s.nodeTransform(at: c.nodeIndex),
          Swift.abs(tr.rotation.imag.y) > 0.25
        {
          continue
        }
        let (bmin, bmax) = worldBounds(of: c)
        if let (bt, bn) = Self.intersectLocalBox(
          origin: origin, dir: dir, bmin: bmin, bmax: bmax, minT: minDistance, maxT: bestT
        ) {
          let wn = (bn.x * dir.x + bn.y * dir.y + bn.z * dir.z > 0) ? -bn : bn
          let wk = boxWalkable && wn.y > Self.walkableNormalY
          if passesFilter(wn.y, wk) {
            bestT = bt
            best = WalkthroughRayHit(
              distance: bt, point: origin + dir * bt, normal: wn,
              meshName: c.name, nodeIndex: c.nodeIndex, walkable: wk
            )
          }
        }
      }
    }
    return best
  }

  private static func intersectLocalBox(
    origin: SIMD3<Double>, dir: SIMD3<Double>, bmin: SIMD3<Double>, bmax: SIMD3<Double>,
    minT: Double = 1e-5, maxT: Double
  ) -> (t: Double, normal: SIMD3<Double>)? {
    var tMin = -Double.infinity
    var tMax = maxT
    var enterAxis = 0
    var enterSign = 1.0
    var exitAxis = -1
    var exitSign = 1.0
    for a in 0..<3 {
      let o = origin[a], d = dir[a], mn = bmin[a], mx = bmax[a]
      if Swift.abs(d) < 1e-30 {
        if o < mn || o > mx { return nil }
        continue
      }
      let inv = 1.0 / d
      var t0 = (mn - o) * inv, t1 = (mx - o) * inv
      var s0 = -1.0, s1 = 1.0
      if t0 > t1 { swap(&t0, &t1); s0 = 1.0; s1 = -1.0 }
      if t0 > tMin { tMin = t0; enterAxis = a; enterSign = s0 }
      if t1 < tMax { tMax = t1; exitAxis = a; exitSign = s1 }
      if tMin > tMax { return nil }
    }
    var n = SIMD3<Double>(0, 0, 0)
    if tMin > minT && tMin < maxT {
      n[enterAxis] = enterSign
      return (t: tMin, normal: n)
    }
    if exitAxis >= 0 && tMax > minT && tMax < maxT {
      n[exitAxis] = exitSign
      return (t: tMax, normal: n)
    }
    return nil
  }

  /// Populates SAH BVH triangle-mesh colliders (falling back to world-scaled box colliders for
  /// explicit `collider: "box"`/`"obb"` overrides or bounds-only JSON sessions without binary mesh
  /// buffers) from every visible (or `collider: "only"`) mesh node in `session`, respecting
  /// de-normalized glTF `POSITION` accessors (`KHR_mesh_quantization` safe) and full ancestor
  /// transforms. Nodes with `xr.collider == "false"` are skipped.
  @discardableResult
  public func addColliders(from session: XRLiveRuntimeSession) -> Int {
    var added = 0
    for i in 0..<session.nodeCount {
      let name = session.nodeName(at: i) ?? "node_\(i)"
      if name.hasPrefix("__") { continue }
      let t = session.traits(at: i)
      let colliderMode = t?.collider?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if colliderMode == "false" || colliderMode == "none" || colliderMode == "off" { continue }
      let isVisible = session.isEffectivelyVisible(i)
      let isColliderOnly =
        colliderMode == "only" || colliderMode == "proxy" || colliderMode == "invisible"
      guard isVisible || isColliderOnly else { continue }
      let m = session.sceneMatrix(of: i)
      let nav = session.effectiveNavigable(at: i)
      let navHint: Bool? =
        (nav == "walkable") ? true : (nav == "blocked") ? false : nil
      let isExplicitWalkable = (nav == "walkable")

      if colliderMode != "box" && colliderMode != "obb",
        let bvh = session.collisionBvh(forNode: i),
        let worldMat = Self.toDoubleAffineMat4(m)
      {
        addMeshCollider(
          WalkthroughMeshCollider(
            name: name,
            nodeIndex: (self.session === session) ? i : -1,
            bvh: bvh,
            worldMatrix: worldMat,
            navigable: navHint,
            colliderMode: colliderMode,
            isBatched: name.hasPrefix("Batch_"),
            isDoor: t?.interact == "door",
            interactive: t?.interact != nil,
            visible: isVisible,
            explicitWalkable: isExplicitWalkable
          ),
          explicitWalkable: isExplicitWalkable
        )
        added += 1
        continue
      }

      guard let local = session.localBounds(forNode: i) else { continue }
      var wMin = SIMD3<Double>(Double(m.columns.3.x), Double(m.columns.3.y), Double(m.columns.3.z))
      var wMax = wMin
      let lMin = [Double(local.min.x), Double(local.min.y), Double(local.min.z)]
      let lMax = [Double(local.max.x), Double(local.max.y), Double(local.max.z)]
      let cols = [m.columns.0, m.columns.1, m.columns.2]
      for j in 0..<3 {
        let col = SIMD3<Double>(Double(cols[j].x), Double(cols[j].y), Double(cols[j].z))
        let a = col * lMin[j]
        let b = col * lMax[j]
        wMin = SIMD3<Double>(wMin.x + min(a.x, b.x), wMin.y + min(a.y, b.y), wMin.z + min(a.z, b.z))
        wMax = SIMD3<Double>(wMax.x + max(a.x, b.x), wMax.y + max(a.y, b.y), wMax.z + max(a.z, b.z))
      }
      guard wMin.x.isFinite && wMin.y.isFinite && wMin.z.isFinite
        && wMax.x.isFinite && wMax.y.isFinite && wMax.z.isFinite
      else { continue }
      let tr0 = (self.session === session) ? nodeWorldTranslation(i) : nil
      let cMin = tr0.map { wMin - $0 } ?? wMin
      let cMax = tr0.map { wMax - $0 } ?? wMax
      addBoxCollider(
        WalkthroughBoxCollider(
          name: name,
          nodeIndex: tr0 != nil ? i : -1,
          min: cMin,
          max: cMax,
          walkable: nav != "blocked",
          interactive: t?.interact != nil,
          isDoor: t?.interact == "door",
          explicitWalkable: isExplicitWalkable
        )
      )
      added += 1
    }
    return added
  }

  /// Sets continuous joystick / touch movement input (`[-1..1]`).
  public func setMoveInput(forward: Double, right: Double, up: Double = 0, sprint: Bool = false) {
    moveForward = max(-1.0, min(1.0, forward.isFinite ? forward : 0))
    moveRight = max(-1.0, min(1.0, right.isFinite ? right : 0))
    moveUp = max(-1.0, min(1.0, up.isFinite ? up : 0))
    sprintInput = sprint
    if abs(moveForward) > 1e-3 || abs(moveRight) > 1e-3 {
      glideActive = false
      glideIsBookmark = false
      glideTargetYaw = nil
      glideTargetPitch = nil
      floorRing.active = false
    }
  }

  /// Handles attached-keyboard key press/release (supports Web `KeyboardEvent.code` strings such as
  /// `"KeyW"`, `"ArrowLeft"`, `"AltLeft"`, `"PageUp"`, `"Home"`, and legacy lowercase names `"w"`,
  /// `"arrowleft"`, `"shift"`, `"control"`, `"space"`, `" "`).
  public func setKeyDown(_ key: String, _ down: Bool) {
    syncBindingsIfNeeded()
    let k = Self.canonicalKeyCode(key)
    guard !k.isEmpty else { return }
    if !down {
      if keysDown.remove(k) != nil && mode != .orbit {
        needsSettleStep = true
      }
      return
    }
    guard !xrActive, mode != .orbit else { return }
    let wasDown = keysDown.contains(k)
    keysDown.insert(k)
    if !wasDown {
      if isCodeBoundTo(k, action: .flyToggle) { setFlightMode(!pose.flying) }
      if isCodeBoundTo(k, action: .crouch) && !pose.flying { setCrouching(!crouchToggle) }
      if isCodeBoundTo(k, action: .jump) && !pose.flying { _ = jump() }
      if isCodeBoundTo(k, action: .interact) && !pose.flying { _ = interact() }
      if isCodeBoundTo(k, action: .levelPitch) { levelPitch() }
    }
    let altTurnMod = (config.arrowKeys == .turn) && isAltHeld()
    let isDivertedToStrafe =
      altTurnMod
      && ((k == "arrowleft" && canAltRemapTo(.strafeLeft)
          && (resolvedCanonicalBindings[.turnLeft]?.contains("arrowleft") ?? false))
        || (k == "arrowright" && canAltRemapTo(.strafeRight)
          && (resolvedCanonicalBindings[.turnRight]?.contains("arrowright") ?? false)))
    let isDivertedToPitch =
      altTurnMod
      && ((k == "arrowup" && canAltRemapTo(.lookUp)
          && (resolvedCanonicalBindings[.forward]?.contains("arrowup") ?? false))
        || (k == "arrowdown" && canAltRemapTo(.lookDown)
          && (resolvedCanonicalBindings[.backward]?.contains("arrowdown") ?? false)))
    let isMoveKey =
      isDivertedToStrafe
      || (!isDivertedToPitch && (isCodeBoundTo(k, action: .forward) || isCodeBoundTo(k, action: .backward)))
      || isCodeBoundTo(k, action: .strafeLeft)
      || isCodeBoundTo(k, action: .strafeRight)
    if isMoveKey {
      glideActive = false
      glideIsBookmark = false
      glideTargetYaw = nil
      glideTargetPitch = nil
      floorRing.active = false
    } else if isDivertedToPitch
      || isCodeBoundTo(k, action: .turnLeft)
      || isCodeBoundTo(k, action: .turnRight)
      || isCodeBoundTo(k, action: .lookUp)
      || isCodeBoundTo(k, action: .lookDown)
    {
      cancelBookmarkTransition()
    }
  }

  /// Starts a smooth tap-to-glide transition to `(x, y, z)` and activates the floor ring indicator.
  /// Rejects unusable crawlspace targets (`< minAutoCrouchHeadroom`) when collision & auto-crouch are active.
  public func glideTo(x: Double, y: Double, z: Double, duration: Double = 0.6) {
    guard !xrActive else { return }
    let minCrawl = min(0.85, config.crouchHeight + 0.12)
    if config.collisionMode == .auto && config.autoCrouch && measureHeadroom(x: x, y: y, z: z) < minCrawl {
      return
    }
    glideStart = pose.position
    glideTarget = SIMD3<Double>(x, y, z)
    glideTargetYaw = nil
    glideTargetPitch = nil
    glideElapsed = 0
    glideDuration = max(0.05, duration.isFinite ? duration : 0.6)
    glideActive = true
    glideIsBookmark = false
    floorRing = WalkthroughFloorRingState(
      active: true,
      position: glideTarget,
      normal: SIMD3<Double>(0, 1, 0),
      progress: 0,
      radius: 0.28
    )
  }

  /// Raycasts from the walker's eye along the look vector and dispatches `select` on an interactive target.
  @discardableResult
  public func interact() -> Int? {
    guard !xrActive else { return nil }
    let origin = pose.eyePosition
    let dir = simd_normalize(pose.forwardVector)
    var bestDist = config.interactRange
    var bestNode: Int? = nil

    for c in colliders where c.interactive && c.nodeIndex >= 0 {
      let (bmin, bmax) = worldBounds(of: c)
      if let t = rayAABB(origin: origin, dir: dir, bmin: bmin, bmax: bmax), t >= 0, t <= bestDist {
        bestDist = t
        bestNode = c.nodeIndex
      }
    }
    for mc in meshColliders where mc.interactive && mc.nodeIndex >= 0 {
      let isVisible: Bool
      if let s = session, mc.nodeIndex < s.nodeCount {
        isVisible = s.isEffectivelyVisible(mc.nodeIndex)
      } else {
        isVisible = mc.visible
      }
      if !isVisible { continue }
      guard let lb = mc.bvh.localBounds,
        let wb = MirrorOccConst.transformAabb((lb.min, lb.max), liveWorldMatrix(of: mc))
      else { continue }
      if let t = rayAABB(origin: origin, dir: dir, bmin: wb.min, bmax: wb.max), t >= 0, t <= bestDist {
        bestDist = t
        bestNode = mc.nodeIndex
      }
    }
    if let hitNode = bestNode {
      session?.dispatchSelect(nodeIndex: hitNode)
    }
    return bestNode
  }

  /// Advances walkthrough physics, turning/looking, damping, stairs, moving-platform riding, glide, and auto-open doors.
  public func step(dt: Double, yawInput: Double = 0, pitchInput: Double = 0) {
    guard !xrActive, mode != .orbit, dt.isFinite, dt > 0 else { return }
    hasInitializedPose = true
    needsSettleStep = false
    syncBindingsIfNeeded()
    let clampedDt = min(dt, 0.1)
    let altTurnMod = (config.arrowKeys == .turn) && isAltHeld()

    // 1. Carry walker along supporting moving platform (e.g. elevator cab).
    if supportingNodeIndex >= 0, let curPos = nodeWorldTranslation(supportingNodeIndex) {
      if let prev = supportingNodePrevPos {
        pose.position += (curPos - prev)
      }
      supportingNodePrevPos = curPos
    }

    // 2. Smooth eye-height interpolation for crouch / stand with auto-crouch headroom safety.
    let standNeeded = config.eyeHeight + 0.12
    var headroom = Double.infinity
    if !pose.flying && config.collisionMode == .auto && (config.autoCrouch || pose.crouching) {
      headroom = measureHeadroom(x: pose.position.x, y: pose.position.y, z: pose.position.z)
      if config.autoCrouch && glideActive {
        let destH = measureHeadroom(x: glideTarget.x, y: glideTarget.y, z: glideTarget.z)
        if destH < headroom { headroom = destH }
      }
    }
    if !pose.flying {
      let wantCrouch = crouchToggle || isActionActive(.crouchHold, altTurnMod: false)
      if config.autoCrouch && headroom < standNeeded {
        autoCrouched = true
        pose.crouching = true
      } else {
        if autoCrouched && headroom >= standNeeded {
          autoCrouched = false
        }
        if wantCrouch {
          pose.crouching = true
        } else if pose.crouching && headroom >= standNeeded {
          pose.crouching = false
        }
      }
      var targetEye = pose.crouching ? config.crouchHeight : config.eyeHeight
      if config.autoCrouch && headroom < standNeeded {
        targetEye = min(targetEye, max(0.45, headroom - 0.12))
      }
      lastTargetEyeHeight = targetEye
      let eyeAlpha = 1.0 - exp(-12.0 * clampedDt)
      pose.eyeHeight += (targetEye - pose.eyeHeight) * eyeAlpha
      if abs(pose.eyeHeight - targetEye) <= 1e-4 {
        pose.eyeHeight = targetEye
      }
    }

    // 2b. Smooth keyboard / right-stick yaw & pitch rotation (cancels bookmark transitions, preserves tap-to-glide).
    var yawAxis = lookYawInput + (yawInput.isFinite ? yawInput : 0)
    var pitchAxis = lookPitchInput + (pitchInput.isFinite ? pitchInput : 0)
    if isActionActive(.turnLeft, altTurnMod: altTurnMod) { yawAxis += 1 }
    if isActionActive(.turnRight, altTurnMod: altTurnMod) { yawAxis -= 1 }
    if isActionActive(.lookUp, altTurnMod: altTurnMod) { pitchAxis += 1 }
    if isActionActive(.lookDown, altTurnMod: altTurnMod) { pitchAxis -= 1 }
    yawAxis = max(-1.0, min(1.0, yawAxis))
    pitchAxis = max(-1.0, min(1.0, pitchAxis))
    if abs(yawAxis) > 1e-6 || abs(pitchAxis) > 1e-6 {
      cancelBookmarkTransition()
      let turnSpeed = Self.clampTurnSpeed(config.turnSpeedDegPerSec)
      if abs(yawAxis) > 1e-6 {
        pose.yawDeg += yawAxis * turnSpeed * clampedDt
      }
      if abs(pitchAxis) > 1e-6 {
        pose.pitchDeg = max(-85.0, min(85.0, pose.pitchDeg + pitchAxis * turnSpeed * 0.75 * clampedDt))
      }
    }

    // Cancel tap-to-glide / bookmark if active keyboard movement (e.g. Alt+ArrowLeft strafe) is held.
    if glideActive
      && (isActionActive(.forward, altTurnMod: altTurnMod)
        || isActionActive(.backward, altTurnMod: altTurnMod)
        || isActionActive(.strafeLeft, altTurnMod: altTurnMod)
        || isActionActive(.strafeRight, altTurnMod: altTurnMod))
    {
      glideActive = false
      glideIsBookmark = false
      glideTargetYaw = nil
      glideTargetPitch = nil
      floorRing.active = false
    }

    // 3. Tap-to-glide & bookmark transition interpolation.
    if glideActive {
      glideElapsed += clampedDt
      let t = min(1.0, glideElapsed / glideDuration)
      let ease = 1.0 - pow(1.0 - t, 3.0)
      pose.position = glideStart + (glideTarget - glideStart) * ease
      if let ty = glideTargetYaw {
        var delta = (ty - glideStartYaw).truncatingRemainder(dividingBy: 360.0)
        if delta > 180.0 { delta -= 360.0 }
        if delta < -180.0 { delta += 360.0 }
        pose.yawDeg = glideStartYaw + delta * ease
      }
      if let tp = glideTargetPitch {
        pose.pitchDeg = max(-85.0, min(85.0, glideStartPitch + (tp - glideStartPitch) * ease))
      }
      floorRing.progress = t
      if t >= 1.0 {
        glideActive = false
        glideIsBookmark = false
        glideTargetYaw = nil
        glideTargetPitch = nil
        floorRing.active = false
      }
      checkAutoOpenDoors()
      return
    }

    // 4. Combine keyboard + touch/joystick axes.
    var fwd = moveForward
    var rgt = moveRight
    var up = moveUp
    if isActionActive(.forward, altTurnMod: altTurnMod) { fwd += 1 }
    if isActionActive(.backward, altTurnMod: altTurnMod) { fwd -= 1 }
    if isActionActive(.strafeRight, altTurnMod: altTurnMod) { rgt += 1 }
    if isActionActive(.strafeLeft, altTurnMod: altTurnMod) { rgt -= 1 }
    if pose.flying {
      if isActionActive(.flyUp, altTurnMod: false) { up += 1 }
      if isActionActive(.flyDown, altTurnMod: false) { up -= 1 }
    }
    fwd = max(-1.0, min(1.0, fwd))
    rgt = max(-1.0, min(1.0, rgt))
    up = max(-1.0, min(1.0, up))

    let sprinting = sprintInput || isActionActive(.sprint, altTurnMod: false)
    let maxSpeed = config.walkSpeed * (sprinting ? config.sprintMultiplier : 1.0)
    let yaw = pose.yawDeg * .pi / 180.0
    let forwardXZ = SIMD2<Double>(-sin(yaw), -cos(yaw))
    let rightXZ = SIMD2<Double>(cos(yaw), -sin(yaw))
    var wish = forwardXZ * fwd + rightXZ * rgt
    let wishLen = simd_length(wish)
    if wishLen > 1.0 { wish /= wishLen }
    let targetVel = wish * maxSpeed

    // Exponential damping for smooth start & stop.
    let damp = 1.0 - exp(-max(0.5, config.walkDamping) * clampedDt)
    velocityXZ += (targetVel - velocityXZ) * damp
    if simd_length(velocityXZ) < 1e-4 && wishLen < 1e-4 {
      velocityXZ = .zero
    }

    if pose.flying {
      pose.position.x += velocityXZ.x * clampedDt
      pose.position.z += velocityXZ.y * clampedDt
      pose.position.y += up * maxSpeed * clampedDt
      pose.grounded = false
      pose.vy = 0
      checkAutoOpenDoors()
      return
    }

    // 5. Horizontal movement with wall collision, auto-duck under low headers, sliding, and stair step-up.
    let dx = velocityXZ.x * clampedDt
    let dz = velocityXZ.y * clampedDt
    if abs(dx) > 1e-7 || abs(dz) > 1e-7 {
      let nextX = pose.position.x + dx
      let nextZ = pose.position.z + dz
      if config.collisionMode == .none || canMoveHorizontally(x: nextX, y: pose.position.y, z: nextZ, curHeadroom: headroom) {
        pose.position.x = nextX
        pose.position.z = nextZ
      } else if let stepY = findStepUpFloorY(x: nextX, z: nextZ, currentY: pose.position.y) {
        pose.position.x = nextX
        pose.position.z = nextZ
        pose.position.y = stepY
        pose.grounded = true
        pose.vy = 0
      } else {
        // Slide along X or Z independently.
        if canMoveHorizontally(x: nextX, y: pose.position.y, z: pose.position.z, curHeadroom: headroom) {
          pose.position.x = nextX
        } else {
          velocityXZ.x = 0
        }
        if canMoveHorizontally(x: pose.position.x, y: pose.position.y, z: nextZ, curHeadroom: headroom) {
          pose.position.z = nextZ
        } else {
          velocityXZ.y = 0
        }
      }
    }

    // 6. Gravity & ground/stair/platform support check.
    pose.vy -= config.gravity * clampedDt
    let proposedY = pose.position.y + pose.vy * clampedDt
    if config.collisionMode == .auto,
      let support = findSupportFloor(x: pose.position.x, z: pose.position.z, maxY: pose.position.y + config.stepHeight)
    {
      if proposedY <= support.y + 0.02 && pose.vy <= 0 {
        pose.position.y = support.y
        pose.vy = 0
        pose.grounded = true
        if support.nodeIndex != supportingNodeIndex {
          supportingNodeIndex = support.nodeIndex
          supportingNodePrevPos = support.nodeIndex >= 0 ? nodeWorldTranslation(support.nodeIndex) : nil
        }
      } else {
        pose.position.y = proposedY
        pose.grounded = false
        supportingNodeIndex = -1
        supportingNodePrevPos = nil
      }
    } else {
      pose.position.y = proposedY
      pose.grounded = false
      supportingNodeIndex = -1
      supportingNodePrevPos = nil
    }

    checkAutoOpenDoors()
  }

  private static func toDoubleAffineMat4(_ m: simd_float4x4) -> simd_double4x4? {
    let c0 = m.columns.0
    let c1 = m.columns.1
    let c2 = m.columns.2
    let c3 = m.columns.3
    guard c0.x.isFinite && c0.y.isFinite && c0.z.isFinite && c0.w.isFinite
      && c1.x.isFinite && c1.y.isFinite && c1.z.isFinite && c1.w.isFinite
      && c2.x.isFinite && c2.y.isFinite && c2.z.isFinite && c2.w.isFinite
      && c3.x.isFinite && c3.y.isFinite && c3.z.isFinite && c3.w.isFinite
      && Swift.abs(Double(c0.w)) <= 1e-5 && Swift.abs(Double(c1.w)) <= 1e-5
      && Swift.abs(Double(c2.w)) <= 1e-5 && Swift.abs(Double(c3.w) - 1.0) <= 1e-5
    else { return nil }
    return simd_double4x4(
      SIMD4<Double>(Double(c0.x), Double(c0.y), Double(c0.z), 0.0),
      SIMD4<Double>(Double(c1.x), Double(c1.y), Double(c1.z), 0.0),
      SIMD4<Double>(Double(c2.x), Double(c2.y), Double(c2.z), 0.0),
      SIMD4<Double>(Double(c3.x), Double(c3.y), Double(c3.z), 1.0)
    )
  }

  private func liveWorldMatrix(of mc: WalkthroughMeshCollider) -> simd_double4x4 {
    if mc.nodeIndex >= 0, let s = session, mc.nodeIndex < s.nodeCount,
      let live = Self.toDoubleAffineMat4(s.sceneMatrix(of: mc.nodeIndex))
    {
      return live
    }
    return mc.worldMatrix
  }

  private func nodeWorldTranslation(_ nodeIndex: Int) -> SIMD3<Double>? {
    guard let s = session, nodeIndex >= 0, nodeIndex < s.nodeCount else { return nil }
    let c3 = s.sceneMatrix(of: nodeIndex).columns.3
    return SIMD3<Double>(Double(c3.x), Double(c3.y), Double(c3.z))
  }

  private func worldBounds(of c: WalkthroughBoxCollider) -> (SIMD3<Double>, SIMD3<Double>) {
    if c.nodeIndex >= 0, let tr = nodeWorldTranslation(c.nodeIndex) {
      return (c.min + tr, c.max + tr)
    }
    return (c.min, c.max)
  }

  private func isBlockedHorizontally(
    x: Double, y: Double, z: Double, headY: Double? = nil
  ) -> Bool {
    let r = config.capsuleRadius
    let footClear = y + config.stepHeight + 0.02
    let effHeadY = headY ?? (y + pose.eyeHeight + 0.12)
    for c in colliders {
      // Opened doors (rotated away) stop blocking.
      if c.isDoor, c.nodeIndex >= 0, let s = session, let tr = s.nodeTransform(at: c.nodeIndex),
        abs(tr.rotation.imag.y) > 0.25
      {
        continue
      }
      let (bmin, bmax) = worldBounds(of: c)
      if bmax.y <= footClear || bmin.y >= effHeadY { continue }
      if x + r > bmin.x && x - r < bmax.x && z + r > bmin.z && z - r < bmax.z {
        return true
      }
    }
    if !meshColliders.isEmpty && effHeadY > footClear {
      let y0 = Swift.min(effHeadY - 0.02, footClear + 0.05)
      let y1 = Swift.max(y0, effHeadY - 0.1)
      let heights: [Double]
      if y1 > y0 + 0.35 {
        heights = [y0, 0.5 * (y0 + y1), y1]
      } else if y1 > y0 + 0.05 {
        heights = [y0, y1]
      } else {
        heights = [y0]
      }
      for py in heights {
        let o = SIMD3<Double>(x, py, z)
        for d in Self.horizProbeDirs {
          if raycastInternal(
            origin: o, direction: SIMD3<Double>(d.x, 0, d.z),
            minDistance: 1e-5, maxDistance: r, filter: .wall, includeBoxes: false
          ) != nil {
            return true
          }
        }
      }
    }
    return false
  }

  private func canMoveHorizontally(
    x: Double, y: Double, z: Double, curHeadroom: Double
  ) -> Bool {
    let standNeeded = config.eyeHeight + 0.12
    let crouchHeadY = y + config.crouchHeight + 0.12
    var effHeadY = y + pose.eyeHeight + 0.12
    if config.autoCrouch && curHeadroom < standNeeded {
      autoCrouched = true
      pose.crouching = true
      effHeadY = min(effHeadY, min(crouchHeadY, y + max(0.45, curHeadroom - 0.02)))
    }
    if !isBlockedHorizontally(x: x, y: y, z: z, headY: effHeadY) {
      return true
    }
    if config.autoCrouch && effHeadY > crouchHeadY + 1e-4 {
      let minCrawl = min(0.85, config.crouchHeight + 0.12)
      let minDuckHeadroom = max(minCrawl, config.crouchHeight + 0.06)
      let destH = measureHeadroom(x: x, y: y, z: z)
      if destH >= minDuckHeadroom && !isBlockedHorizontally(x: x, y: y, z: z, headY: crouchHeadY) {
        autoCrouched = true
        pose.crouching = true
        return true
      }
    }
    return false
  }

  private func findStepUpFloorY(x: Double, z: Double, currentY: Double) -> Double? {
    let maxStepY = currentY + config.stepHeight
    var bestY: Double? = nil
    for c in colliders where c.walkable {
      let (bmin, bmax) = worldBounds(of: c)
      if x >= bmin.x && x <= bmax.x && z >= bmin.z && z <= bmax.z {
        if bmax.y > currentY && bmax.y <= maxStepY {
          if bestY == nil || bmax.y > bestY! { bestY = bmax.y }
        }
      }
    }
    if !meshColliders.isEmpty {
      let pad = 0.02
      let o = SIMD3<Double>(x, maxStepY + pad, z)
      if let hit = raycastInternal(
        origin: o, direction: SIMD3<Double>(0, -1, 0),
        minDistance: pad - 1e-6, maxDistance: config.stepHeight + pad,
        filter: .walkable, includeBoxes: false
      ) {
        let hy = Swift.min(hit.point.y, maxStepY)
        if hy > currentY && (bestY == nil || hy > bestY!) {
          bestY = hy
        }
      }
    }
    guard let stepY = bestY else { return nil }
    let stepHeadroom = measureHeadroom(x: x, y: stepY, z: z)
    return canMoveHorizontally(x: x, y: stepY, z: z, curHeadroom: stepHeadroom) ? stepY : nil
  }

  private func findSupportFloor(x: Double, z: Double, maxY: Double) -> (y: Double, nodeIndex: Int)? {
    var best: (y: Double, nodeIndex: Int)? = nil
    for c in colliders where c.walkable {
      let (bmin, bmax) = worldBounds(of: c)
      if x >= bmin.x && x <= bmax.x && z >= bmin.z && z <= bmax.z && bmax.y <= maxY {
        if best == nil || bmax.y > best!.y {
          best = (bmax.y, c.nodeIndex)
        }
      }
    }
    if !meshColliders.isEmpty {
      let pad = 0.02
      let o = SIMD3<Double>(x, maxY + pad, z)
      if let hit = raycastInternal(
        origin: o, direction: SIMD3<Double>(0, -1, 0),
        minDistance: pad - 1e-4, maxDistance: 100.0 + pad,
        filter: .walkable, includeBoxes: false
      ) {
        let hy = Swift.min(hit.point.y, maxY)
        if best == nil || hy > best!.y {
          best = (hy, hit.nodeIndex)
        }
      }
    }
    return best
  }

  /// Measures vertical clearance above `(x, y, z)` (`Double.infinity` when unobstructed or collision is off).
  public func measureHeadroom(x: Double, y: Double, z: Double) -> Double {
    guard config.collisionMode == .auto else { return .infinity }
    let r = config.capsuleRadius
    let originY = y + min(0.15, config.eyeHeight * 0.25)
    let stepTop = y + config.stepHeight + 0.02
    var best = Double.infinity
    for c in colliders {
      if c.isDoor, c.nodeIndex >= 0, let s = session, let tr = s.nodeTransform(at: c.nodeIndex),
        abs(tr.rotation.imag.y) > 0.25
      {
        continue
      }
      let (bmin, bmax) = worldBounds(of: c)
      // Skip floor/rugs below feet, climbable stair treads, and floor-grounded walls/columns.
      if bmax.y <= originY { continue }
      if c.walkable && bmax.y <= stepTop { continue }
      if bmin.y < originY { continue }
      if x + r > bmin.x && x - r < bmax.x && z + r > bmin.z && z - r < bmax.z {
        let clearance = max(0.0, bmin.y - y)
        if clearance < best { best = clearance }
      }
    }
    if !meshColliders.isEmpty {
      let meshOriginY = y + Swift.min(config.stepHeight + 0.02, config.eyeHeight * 0.45)
      if let hit = raycastInternal(
        origin: SIMD3<Double>(x, meshOriginY, z),
        direction: SIMD3<Double>(0, 1, 0),
        minDistance: 1e-5, maxDistance: 20.0, filter: .solid, includeBoxes: false
      ) {
        let clearance = Swift.max(0.0, hit.point.y - y)
        if clearance < best { best = clearance }
      }
    }
    return best
  }

  private func hasStandingHeadroom() -> Bool {
    measureHeadroom(x: pose.position.x, y: pose.position.y, z: pose.position.z) >= config.eyeHeight + 0.12
  }

  private func checkAutoOpenDoors() {
    guard config.autoOpenDoors, let s = session else { return }
    let r2 = config.doorOpenRadius * config.doorOpenRadius
    for c in colliders where c.isDoor && c.nodeIndex >= 0 {
      if openedDoors.contains(c.nodeIndex) { continue }
      let (bmin, bmax) = worldBounds(of: c)
      let center = (bmin + bmax) * 0.5
      let dx = pose.position.x - center.x
      let dz = pose.position.z - center.z
      if dx * dx + dz * dz <= r2 {
        openedDoors.insert(c.nodeIndex)
        s.dispatchSelect(nodeIndex: c.nodeIndex)
      }
    }
    for mc in meshColliders where mc.isDoor && mc.nodeIndex >= 0 {
      if openedDoors.contains(mc.nodeIndex) { continue }
      guard let lb = mc.bvh.localBounds,
        let wb = MirrorOccConst.transformAabb((lb.min, lb.max), liveWorldMatrix(of: mc))
      else { continue }
      let center = (wb.min + wb.max) * 0.5
      let dx = pose.position.x - center.x
      let dz = pose.position.z - center.z
      if dx * dx + dz * dz <= r2 {
        openedDoors.insert(mc.nodeIndex)
        s.dispatchSelect(nodeIndex: mc.nodeIndex)
      }
    }
  }

  private func rayAABB(
    origin: SIMD3<Double>, dir: SIMD3<Double>, bmin: SIMD3<Double>, bmax: SIMD3<Double>
  ) -> Double? {
    var tmin = 0.0
    var tmax = Double.infinity
    for i in 0..<3 {
      let d = dir[i]
      if abs(d) < 1e-9 {
        if origin[i] < bmin[i] || origin[i] > bmax[i] { return nil }
      } else {
        let inv = 1.0 / d
        var t1 = (bmin[i] - origin[i]) * inv
        var t2 = (bmax[i] - origin[i]) * inv
        if t1 > t2 { swap(&t1, &t2) }
        tmin = max(tmin, t1)
        tmax = min(tmax, t2)
        if tmin > tmax { return nil }
      }
    }
    return tmin
  }
}
