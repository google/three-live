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

/// Axis-aligned local-space box collider attached to an optional glTF node.
public struct WalkthroughBoxCollider: Sendable, Equatable {
  public var name: String
  public var nodeIndex: Int
  public var min: SIMD3<Double>
  public var max: SIMD3<Double>
  public var walkable: Bool
  public var interactive: Bool
  public var isDoor: Bool

  public init(
    name: String,
    nodeIndex: Int = -1,
    min: SIMD3<Double>,
    max: SIMD3<Double>,
    walkable: Bool = true,
    interactive: Bool = false,
    isDoor: Bool = false
  ) {
    self.name = name
    self.nodeIndex = nodeIndex
    self.min = min
    self.max = max
    self.walkable = walkable
    self.interactive = interactive
    self.isDoor = isDoor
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

  // Named camera bookmarks (synced from session.cameraBookmarks or set via setBookmarks)
  private var bookmarks: [CameraBookmark] = []
  public private(set) var activeBookmarkIndex: Int?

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
    if let s = session {
      self.bookmarks = s.cameraBookmarks
    }
    rebuildBindings()
  }

  public func getBookmarks() -> [CameraBookmark] { bookmarks }

  public func setBookmarks(_ newBookmarks: [CameraBookmark]) {
    bookmarks = Array(newBookmarks.prefix(64))
    if let active = activeBookmarkIndex, active >= bookmarks.count {
      activeBookmarkIndex = nil
    }
  }

  /// Navigates to a named camera bookmark (case-insensitive). Returns `false` if not found.
  @discardableResult
  public func goToBookmark(named name: String, instant: Bool = false, duration: Double = 0.6) -> Bool {
    let needle = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard let idx = bookmarks.firstIndex(where: { $0.name.lowercased() == needle }) else {
      return false
    }
    return goToBookmark(at: idx, instant: instant, duration: duration)
  }

  /// Navigates to a camera bookmark by 0-based index. Returns `false` if out of range.
  @discardableResult
  public func goToBookmark(at index: Int, instant: Bool = false, duration: Double = 0.6) -> Bool {
    guard index >= 0, index < bookmarks.count else { return false }
    let bm = bookmarks[index]
    activeBookmarkIndex = index
    if instant {
      teleportTo(
        x: bm.position.x,
        y: bm.position.y,
        z: bm.position.z,
        yawDeg: bm.yawDeg,
        pitchDeg: bm.pitchDeg
      )
    } else {
      glideStart = pose.position
      glideTarget = bm.position
      glideStartYaw = pose.yawDeg
      glideTargetYaw = bm.yawDeg
      glideStartPitch = pose.pitchDeg
      glideTargetPitch = bm.pitchDeg
      glideElapsed = 0
      glideDuration = max(0.05, duration.isFinite ? duration : 0.6)
      glideActive = true
      glideIsBookmark = true
      floorRing.active = false
    }
    return true
  }

  /// Invoked when `walkFov` changes while in `.walkthrough` or `.fly` mode (`nil` = inherit orbit FOV).
  public var onWalkFovChanged: ((Double?) -> Void)?
  /// `true` when `walk-fov` is configured to inherit the host orbit FOV (`"inherit"`/`"none"`/`"off"`).
  public private(set) var inheritsOrbitFov: Bool = false

  public var walkFov: Double {
    get { config.walkFov }
    set {
      inheritsOrbitFov = false
      let clamped = max(35.0, min(110.0, (newValue.isFinite && newValue > 0) ? newValue : 75.0))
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
          config.walkFov = max(35.0, min(110.0, fn))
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

  public func setNavigationMode(_ newMode: WalkthroughNavigationMode) {
    let wasOrbit = (mode == .orbit)
    mode = newMode
    pose.flying = (newMode == .fly)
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
    return true
  }

  /// Applies drag-look delta in degrees (pitch clamped to `[-85, +85]`).
  public func applyLookDelta(dxDeg: Double, dyDeg: Double) {
    guard !xrActive else { return }
    if (dxDeg.isFinite && abs(dxDeg) > 1e-6) || (dyDeg.isFinite && abs(dyDeg) > 1e-6) {
      cancelBookmarkTransition()
    }
    if dxDeg.isFinite { pose.yawDeg += dxDeg }
    if dyDeg.isFinite { pose.pitchDeg = max(-85.0, min(85.0, pose.pitchDeg + dyDeg)) }
  }

  /// Registers a box collider (floor, stair tread, wall, door, or moving elevator platform).
  public func addBoxCollider(_ collider: WalkthroughBoxCollider) {
    colliders.append(collider)
  }

  public func clearColliders() {
    colliders.removeAll()
  }

  /// Populates world-scaled box colliders from every visible (or `collider: "only"`) mesh node in
  /// `session`, using de-normalized glTF `POSITION` accessor bounds (`KHR_mesh_quantization` safe)
  /// transformed by each node's full scene matrix (hierarchy, rotation, scale, and dequantization
  /// center/scale). Nodes with `xr.collider == "false"` are skipped.
  @discardableResult
  public func addColliders(from session: XRLiveRuntimeSession) -> Int {
    var added = 0
    for i in 0..<session.nodeCount {
      let name = session.nodeName(at: i) ?? "node_\(i)"
      if name.hasPrefix("__") { continue }
      let t = session.traits(at: i)
      if t?.collider == "false" { continue }
      guard (session.isEffectivelyVisible(i) || t?.collider == "only"),
        let local = session.localBounds(forNode: i)
      else { continue }
      let m = session.sceneMatrix(of: i)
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
          walkable: t?.navigable != "blocked",
          interactive: t?.interact != nil,
          isDoor: t?.interact == "door"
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
    if let hitNode = bestNode {
      session?.dispatchSelect(nodeIndex: hitNode)
    }
    return bestNode
  }

  /// Advances walkthrough physics, turning/looking, damping, stairs, moving-platform riding, glide, and auto-open doors.
  public func step(dt: Double, yawInput: Double = 0, pitchInput: Double = 0) {
    guard !xrActive, mode != .orbit, dt.isFinite, dt > 0 else { return }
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
