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

package com.google.threelive

import java.util.Locale
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Navigation mode for [WalkthroughController] (mirrors `three-live/src/plugins/walkthrough.ts`). */
enum class WalkthroughNavigationMode {
  ORBIT,
  WALKTHROUGH,
  FLY,
}

/** Collision mode for [WalkthroughController]. */
enum class WalkthroughCollisionMode {
  AUTO,
  NONE,
}

/** Arrow-key preset for [WalkthroughController] (parity with Web `arrow-keys`). */
enum class WalkthroughArrowKeysMode {
  TURN,
  LOOK,
  STRAFE,
}

/** Configurable walkthrough actions (18 actions, parity with Web `WalkthroughAction`). */
enum class WalkthroughAction(val wireName: String) {
  FORWARD("forward"),
  BACKWARD("backward"),
  STRAFE_LEFT("strafeLeft"),
  STRAFE_RIGHT("strafeRight"),
  TURN_LEFT("turnLeft"),
  TURN_RIGHT("turnRight"),
  LOOK_UP("lookUp"),
  LOOK_DOWN("lookDown"),
  LEVEL_PITCH("levelPitch"),
  SPRINT("sprint"),
  JUMP("jump"),
  CROUCH("crouch"),
  CROUCH_HOLD("crouchHold"),
  FLY_TOGGLE("flyToggle"),
  FLY_UP("flyUp"),
  FLY_DOWN("flyDown"),
  INTERACT("interact"),
  POINTER_LOCK("pointerLock");

  companion object {
    private val BY_WIRE_NAME: Map<String, WalkthroughAction> =
      values().associateBy { it.wireName }

    fun fromWireName(raw: String): WalkthroughAction? = BY_WIRE_NAME[raw]
  }
}

/** Live first-person walker pose. */
data class WalkthroughPose(
  var x: Double = 0.0,
  var y: Double = 0.0,
  var z: Double = 0.0,
  var yawDeg: Double = 0.0,
  var pitchDeg: Double = 0.0,
  var eyeHeight: Double = 1.68,
  var grounded: Boolean = true,
  var crouching: Boolean = false,
  var flying: Boolean = false,
  var vy: Double = 0.0,
) {
  fun eyePosition(): DoubleArray = doubleArrayOf(x, y + eyeHeight, z)

  fun forwardVector(): DoubleArray {
    val yaw = Math.toRadians(yawDeg)
    val pitch = Math.toRadians(pitchDeg)
    val cp = cos(pitch)
    return doubleArrayOf(-sin(yaw) * cp, sin(pitch), -cos(yaw) * cp)
  }
}

/** Animated tap-to-glide floor ring state. */
data class WalkthroughFloorRingState(
  var active: Boolean = false,
  var x: Double = 0.0,
  var y: Double = 0.0,
  var z: Double = 0.0,
  var progress: Double = 0.0,
  var radius: Double = 0.28,
)

/** Ray filter for [WalkthroughController.raycast], mirroring `raycastWalkthroughScene`. */
enum class WalkthroughRayFilter {
  WALKABLE,
  WALL,
  SOLID,
  ALL,
}

/** Closest-hit result from [WalkthroughController.raycast]. */
data class WalkthroughRayHit(
  val distance: Double,
  val pointX: Double,
  val pointY: Double,
  val pointZ: Double,
  val normalX: Double,
  val normalY: Double,
  val normalZ: Double,
  val meshName: String,
  val nodeIndex: Int,
  val walkable: Boolean,
)

/**
 * Triangle-mesh collider backed by a local-space flat-array 8-bin SAH BVH
 * ([PlanarMirrorOcclusionBvh]), keeping merged `Batch_*` meshes exact and sub-ms.
 */
class WalkthroughMeshCollider
@JvmOverloads
constructor(
  val name: String,
  val nodeIndex: Int = -1,
  val bvh: PlanarMirrorOcclusionBvh,
  var worldMatrix: DoubleArray = doubleArrayOf(
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
  ),
  val navigable: Boolean? = null,
  val colliderMode: String? = null,
  val isBatched: Boolean = false,
  val isDoor: Boolean = false,
  val interactive: Boolean = false,
  var visible: Boolean = true,
  explicitWalkable: Boolean = false,
) {
  val explicitWalkable: Boolean =
    navigable != false && (explicitWalkable || navigable == true)

  @JvmOverloads
  constructor(
    name: String,
    positions: FloatArray,
    indices: IntArray? = null,
    nodeIndex: Int = -1,
    worldMatrix: DoubleArray = doubleArrayOf(
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      0.0, 0.0, 0.0, 1.0,
    ),
    navigable: Boolean? = null,
    colliderMode: String? = null,
    isBatched: Boolean = false,
    isDoor: Boolean = false,
    interactive: Boolean = false,
    visible: Boolean = true,
    explicitWalkable: Boolean = false,
  ) : this(
    name = name,
    nodeIndex = nodeIndex,
    bvh = PlanarMirrorOcclusionBvh(positions, indices),
    worldMatrix = worldMatrix,
    navigable = navigable,
    colliderMode = colliderMode,
    isBatched = isBatched,
    isDoor = isDoor,
    interactive = interactive,
    visible = visible,
    explicitWalkable = explicitWalkable,
  )
}

/** Axis-aligned local-space box collider attached to an optional glTF node. */
data class WalkthroughBoxCollider(
  val name: String,
  val nodeIndex: Int = -1,
  val minX: Double,
  val minY: Double,
  val minZ: Double,
  val maxX: Double,
  val maxY: Double,
  val maxZ: Double,
  val walkable: Boolean = true,
  val interactive: Boolean = false,
  val isDoor: Boolean = false,
  val explicitWalkable: Boolean = false,
)

/** Configuration for [WalkthroughController] (matches web defaults). */
data class WalkthroughConfig
@JvmOverloads
constructor(
  var eyeHeight: Double = 1.68,
  var crouchHeight: Double = 1.05,
  var walkSpeed: Double = 1.4,
  var sprintMultiplier: Double = 2.0,
  var walkDamping: Double = 10.0,
  var walkFov: Double = 75.0,
  var gravity: Double = 9.81,
  var jumpVelocity: Double = 4.2,
  var stepHeight: Double = 0.42,
  var capsuleRadius: Double = 0.30,
  var collisionMode: WalkthroughCollisionMode = WalkthroughCollisionMode.AUTO,
  var autoOpenDoors: Boolean = false,
  var doorOpenRadius: Double = 1.6,
  var interactRange: Double = 2.5,
  var autoCrouch: Boolean = true,
  var arrowKeys: WalkthroughArrowKeysMode = WalkthroughArrowKeysMode.TURN,
  var turnSpeedDegPerSec: Double = 85.0,
  /** Optional explicit per-mesh triangle cap (`null` = 10,000 untagged / 250,000 `Batch_*`; `<= 0` = unlimited). */
  var collisionMaxMeshTris: Int? = null,
)

private val CAMERA_START_UNIT_REGEX =
  Regex("(?:deg|rad|mm|cm|m)$", RegexOption.IGNORE_CASE)

/**
 * Native first-person walkthrough controller for Android (cross-platform parity with
 * `three-live/walkthrough`, excluding desktop-only Pointer Lock).
 */
class WalkthroughController
@JvmOverloads
constructor(
  private val session: XRLiveRuntimeSession? = null,
  val config: WalkthroughConfig = WalkthroughConfig(),
) {
  var mode: WalkthroughNavigationMode = WalkthroughNavigationMode.WALKTHROUGH
    private set

  val pose: WalkthroughPose = WalkthroughPose(eyeHeight = config.eyeHeight)
  val floorRing: WalkthroughFloorRingState = WalkthroughFloorRingState()

  /** When `true`, an immersive XR session owns locomotion and walkthrough yields cleanly. */
  var xrActive: Boolean = false

  private val colliders = ArrayList<WalkthroughBoxCollider>()
  private val meshColliders = ArrayList<WalkthroughMeshCollider>()
  private val keysDown = HashSet<String>()
  private var customKeyBindings: Map<WalkthroughAction, List<String>> = emptyMap()
  private var resolvedBindings: Map<WalkthroughAction, List<String>> = emptyMap()
  private var resolvedCanonicalBindings: Map<WalkthroughAction, List<String>> = emptyMap()
  private var cachedArrowKeysMode: WalkthroughArrowKeysMode = config.arrowKeys
  private var moveForward = 0.0
  private var moveRight = 0.0
  private var moveUp = 0.0
  private var lookYawInput = 0.0
  private var lookPitchInput = 0.0
  private var sprintInput = false
  private var crouchToggle = false
  private var autoCrouched = false
  private var lastTargetEyeHeight = config.eyeHeight
  private var needsSettleStep = false
  private var velX = 0.0
  private var velZ = 0.0

  // Glide state
  private var glideActive = false
  private var glideIsPoseTransition = false
  private var glideStartX = 0.0
  private var glideStartY = 0.0
  private var glideStartZ = 0.0
  private var glideTargetX = 0.0
  private var glideTargetY = 0.0
  private var glideTargetZ = 0.0
  private var glideStartYaw = 0.0
  private var glideTargetYaw: Double? = null
  private var glideStartPitch = 0.0
  private var glideTargetPitch: Double? = null
  private var glideElapsed = 0.0
  private var glideDuration = 0.6

  private var hasInitializedPose = false

  // Moving-platform riding state
  private var supportingNodeIndex = -1
  private var supportingNodePrevPos: DoubleArray? = null

  // Auto-open doors state
  private val openedDoors = HashSet<Int>()

  init {
    config.turnSpeedDegPerSec = clampTurnSpeed(config.turnSpeedDegPerSec)
    rebuildBindings()
  }

  /**
   * Moves the controller to a first-person camera pose defined by world-space eye coordinates.
   * Returns `false` if [mode] is not [WalkthroughNavigationMode.WALKTHROUGH] or
   * [WalkthroughNavigationMode.FLY], or if the eye coordinates are non-finite. Cuts immediately
   * when [duration] is `<= 0` or non-finite, when changing mode, before a pose has been
   * initialized, or when already at the target pose; otherwise glides for [duration] clamped to
   * `[0.05, 4.0]` seconds.
   */
  @JvmOverloads
  fun goToPose(
    eyeX: Double,
    eyeY: Double,
    eyeZ: Double,
    targetX: Double? = null,
    targetY: Double? = null,
    targetZ: Double? = null,
    yawDeg: Double? = null,
    pitchDeg: Double? = null,
    eyeHeight: Double? = null,
    fovDeg: Double? = null,
    lensShift: Double? = null,
    mode: WalkthroughNavigationMode = WalkthroughNavigationMode.WALKTHROUGH,
    duration: Double = 0.0,
  ): Boolean {
    if (mode != WalkthroughNavigationMode.WALKTHROUGH && mode != WalkthroughNavigationMode.FLY) {
      return false
    }
    if (!eyeX.isFinite() || !eyeY.isFinite() || !eyeZ.isFinite()) return false
    val clampedEyeHeight = eyeHeight?.takeIf { it.isFinite() && it > 0.0 }?.coerceIn(0.2, 4.0)
    if (clampedEyeHeight != null) {
      config.eyeHeight = clampedEyeHeight
      config.crouchHeight = max(0.2, min(max(0.2, config.eyeHeight - 0.1), config.crouchHeight))
      pose.eyeHeight = if (pose.crouching) config.crouchHeight else config.eyeHeight
      lastTargetEyeHeight = pose.eyeHeight
    }
    val willCrouch = pose.crouching && mode != WalkthroughNavigationMode.FLY
    val effectiveEyeHeight = if (willCrouch) config.crouchHeight else config.eyeHeight
    val footY = eyeY - effectiveEyeHeight

    var resolvedYaw = yawDeg?.takeIf { it.isFinite() }?.let { if (it == 0.0) 0.0 else it }
    var resolvedPitch =
      pitchDeg?.takeIf { it.isFinite() }?.coerceIn(-85.0, 85.0)?.let { if (it == 0.0) 0.0 else it }
    if (
      (resolvedYaw == null || resolvedPitch == null) &&
        targetX != null &&
        targetX.isFinite() &&
        targetY != null &&
        targetY.isFinite() &&
        targetZ != null &&
        targetZ.isFinite()
    ) {
      val dx = targetX - eyeX
      val dy = targetY - eyeY
      val dz = targetZ - eyeZ
      val horiz = kotlin.math.hypot(dx, dz)
      if (dx * dx + dy * dy + dz * dz > 1e-12) {
        if (resolvedYaw == null && horiz > 1e-6) {
          val y = Math.toDegrees(kotlin.math.atan2(-dx, -dz))
          resolvedYaw = if (y == 0.0) 0.0 else y
        }
        if (resolvedPitch == null) {
          val p = Math.toDegrees(kotlin.math.atan2(dy, horiz)).coerceIn(-85.0, 85.0)
          resolvedPitch = if (p == 0.0) 0.0 else p
        }
      }
    }

    val changingMode = (this.mode != mode)
    val samePose =
      hasInitializedPose &&
        pose.x == eyeX &&
        pose.y == footY &&
        pose.z == eyeZ &&
        (resolvedYaw == null || pose.yawDeg == resolvedYaw) &&
        (resolvedPitch == null || pose.pitchDeg == resolvedPitch)
    val clampedDuration =
      if (duration.isFinite() && duration > 0.0) duration.coerceIn(0.05, 4.0) else 0.0
    if (clampedDuration <= 0.0 || changingMode || !hasInitializedPose || samePose) {
      teleportTo(eyeX, footY, eyeZ, resolvedYaw, resolvedPitch)
      if (changingMode) setNavigationMode(mode)
      pose.eyeHeight = effectiveEyeHeight
      lastTargetEyeHeight = effectiveEyeHeight
      pose.grounded = (mode != WalkthroughNavigationMode.FLY)
    } else {
      glideStartX = pose.x
      glideStartY = pose.y
      glideStartZ = pose.z
      glideTargetX = eyeX
      glideTargetY = footY
      glideTargetZ = eyeZ
      glideStartYaw = pose.yawDeg
      glideTargetYaw = resolvedYaw
      glideStartPitch = pose.pitchDeg
      glideTargetPitch = resolvedPitch
      glideElapsed = 0.0
      glideDuration = clampedDuration
      glideActive = true
      glideIsPoseTransition = true
      floorRing.active = false
    }
    if (clampedEyeHeight != null && !pose.crouching) {
      pose.eyeHeight = config.eyeHeight
      lastTargetEyeHeight = config.eyeHeight
    }
    hasInitializedPose = true
    fovDeg?.let { fov ->
      if (fov.isFinite() && fov > 0.0) {
        inheritsOrbitFov = false
        val clamped = fov.coerceIn(12.0, 110.0)
        config.walkFov = clamped
        if (this.mode != WalkthroughNavigationMode.ORBIT) onWalkFovChanged?.invoke(clamped)
      }
    }
    val rawShift = (lensShift?.takeIf { it.isFinite() } ?: 0.0).coerceIn(-0.35, 0.35)
    val nextShift = if (rawShift == 0.0) 0.0 else rawShift
    if (abs(nextShift - this.lensShift) > 1e-6 || (lensShift != null && lensShift.isFinite())) {
      this.lensShift = nextShift
      onLensShiftChanged?.invoke(nextShift)
    }
    return true
  }

  /** Invoked when a pose transition updates vertical lens shift in `[-0.35, 0.35]` (`0.0` when omitted). */
  var onLensShiftChanged: ((Double) -> Unit)? = null

  /** Current vertical architectural lens shift (`[-0.35, 0.35]`). */
  var lensShift: Double = 0.0
    private set

  /** Invoked when [walkFov] changes while in WALKTHROUGH or FLY mode (`null` = inherit orbit FOV). */
  var onWalkFovChanged: ((Double?) -> Unit)? = null

  /** `true` when `walk-fov` is configured to inherit the host orbit FOV (`"inherit"`/`"none"`/`"off"`). */
  var inheritsOrbitFov: Boolean = false
    private set

  var walkFov: Double
    get() = config.walkFov
    set(value) {
      inheritsOrbitFov = false
      val clamped = max(12.0, min(110.0, if (value.isFinite() && value > 0.0) value else 75.0))
      config.walkFov = clamped
      if (mode != WalkthroughNavigationMode.ORBIT) {
        onWalkFovChanged?.invoke(clamped)
      }
    }

  /**
   * Updates walk/fly vertical FOV live (`null` inherits/restores orbit FOV) without altering
   * navigation mode or resetting the walker pose.
   */
  fun applyWalkFov(fov: Double?) {
    if (fov != null) {
      walkFov = fov
    } else {
      inheritsOrbitFov = true
      if (mode != WalkthroughNavigationMode.ORBIT) {
        onWalkFovChanged?.invoke(null)
      }
    }
  }

  fun setArrowKeys(arrowKeysMode: WalkthroughArrowKeysMode) {
    config.arrowKeys = arrowKeysMode
    cachedArrowKeysMode = arrowKeysMode
    rebuildBindings()
  }

  fun getArrowKeys(): WalkthroughArrowKeysMode = config.arrowKeys

  fun setTurnSpeed(degPerSec: Double) {
    config.turnSpeedDegPerSec = clampTurnSpeed(degPerSec)
  }

  fun getTurnSpeed(): Double = clampTurnSpeed(config.turnSpeedDegPerSec)

  /**
   * Merges partial key-binding overrides on top of the active [WalkthroughConfig.arrowKeys] preset
   * defaults. Passing an empty list disables an action; passing `null` clears all custom overrides.
   */
  fun setKeyBindings(overrides: Map<WalkthroughAction, List<String>>?) {
    val next = HashMap<WalkthroughAction, List<String>>()
    if (overrides != null) {
      for ((action, rawCodes) in overrides) {
        val clean = ArrayList<String>(rawCodes.size)
        for (raw in rawCodes) {
          val trimmed = raw.trim()
          if (trimmed.isNotEmpty() && !clean.contains(trimmed)) {
            clean.add(trimmed)
          }
        }
        next[action] = clean
      }
    }
    customKeyBindings = next
    rebuildBindings()
  }

  /** Returns a defensive copy of the resolved key bindings for all 18 walkthrough actions. */
  fun getKeyBindings(): Map<WalkthroughAction, List<String>> {
    syncBindingsIfNeeded()
    val copy = LinkedHashMap<WalkthroughAction, List<String>>(WalkthroughAction.values().size)
    for (action in WalkthroughAction.values()) {
      copy[action] = ArrayList(resolvedBindings[action].orEmpty())
    }
    return copy
  }

  /** Levels vertical pitch back to `0°` (cancels active pose transitions, preserves tap-to-glide). */
  fun levelPitch() {
    if (xrActive) return
    cancelPoseTransition()
    pose.pitchDeg = 0.0
  }

  /** Sets continuous right-stick / gamepad look input (`[-1..1]` for yaw & pitch). */
  fun setLookInput(yaw: Double, pitch: Double) {
    lookYawInput = max(-1.0, min(1.0, if (yaw.isFinite()) yaw else 0.0))
    lookPitchInput = max(-1.0, min(1.0, if (pitch.isFinite()) pitch else 0.0))
    if (abs(lookYawInput) > 1e-3 || abs(lookPitchInput) > 1e-3) {
      cancelPoseTransition()
    }
  }

  private fun cancelPoseTransition() {
    if (glideActive && glideIsPoseTransition) {
      glideActive = false
      glideIsPoseTransition = false
      glideTargetYaw = null
      glideTargetPitch = null
    }
  }

  private fun syncBindingsIfNeeded() {
    if (cachedArrowKeysMode != config.arrowKeys) {
      cachedArrowKeysMode = config.arrowKeys
      rebuildBindings()
    }
  }

  private fun rebuildBindings() {
    val base = presetKeyBindings(config.arrowKeys)
    val nextResolved = HashMap<WalkthroughAction, List<String>>(WalkthroughAction.values().size)
    val nextCanon = HashMap<WalkthroughAction, List<String>>(WalkthroughAction.values().size)
    for (action in WalkthroughAction.values()) {
      val codes = customKeyBindings[action] ?: base[action].orEmpty()
      nextResolved[action] = codes
      nextCanon[action] = codes.map { canonicalKeyCode(it) }.filter { it.isNotEmpty() }
    }
    resolvedBindings = nextResolved
    resolvedCanonicalBindings = nextCanon
  }

  private fun isAltHeld(): Boolean =
    keysDown.contains("alt") || keysDown.contains("altleft") || keysDown.contains("altright")

  private fun isCodeBoundTo(pressedCanon: String, action: WalkthroughAction): Boolean {
    val codes = resolvedCanonicalBindings[action] ?: return false
    for (b in codes) {
      if (keyMatches(pressedCanon, b)) return true
    }
    return false
  }

  private fun canAltRemapTo(target: WalkthroughAction): Boolean {
    val custom = customKeyBindings[target] ?: return true
    return custom.isNotEmpty()
  }

  private fun isActionActive(action: WalkthroughAction, altTurnMod: Boolean): Boolean {
    val codes = resolvedCanonicalBindings[action].orEmpty()
    for (b in codes) {
      val held = keysDown.any { keyMatches(it, b) }
      if (!held) continue
      if (altTurnMod) {
        if ((action == WalkthroughAction.TURN_LEFT && b == "arrowleft" && canAltRemapTo(WalkthroughAction.STRAFE_LEFT)) ||
            (action == WalkthroughAction.TURN_RIGHT && b == "arrowright" && canAltRemapTo(WalkthroughAction.STRAFE_RIGHT)) ||
            (action == WalkthroughAction.FORWARD && b == "arrowup" && canAltRemapTo(WalkthroughAction.LOOK_UP)) ||
            (action == WalkthroughAction.BACKWARD && b == "arrowdown" && canAltRemapTo(WalkthroughAction.LOOK_DOWN))) {
          continue
        }
      }
      return true
    }
    if (altTurnMod) {
      if (action == WalkthroughAction.STRAFE_LEFT &&
          canAltRemapTo(WalkthroughAction.STRAFE_LEFT) &&
          keysDown.contains("arrowleft") &&
          resolvedCanonicalBindings[WalkthroughAction.TURN_LEFT]?.contains("arrowleft") == true) {
        return true
      }
      if (action == WalkthroughAction.STRAFE_RIGHT &&
          canAltRemapTo(WalkthroughAction.STRAFE_RIGHT) &&
          keysDown.contains("arrowright") &&
          resolvedCanonicalBindings[WalkthroughAction.TURN_RIGHT]?.contains("arrowright") == true) {
        return true
      }
      if (action == WalkthroughAction.LOOK_UP &&
          canAltRemapTo(WalkthroughAction.LOOK_UP) &&
          keysDown.contains("arrowup") &&
          resolvedCanonicalBindings[WalkthroughAction.FORWARD]?.contains("arrowup") == true) {
        return true
      }
      if (action == WalkthroughAction.LOOK_DOWN &&
          canAltRemapTo(WalkthroughAction.LOOK_DOWN) &&
          keysDown.contains("arrowdown") &&
          resolvedCanonicalBindings[WalkthroughAction.BACKWARD]?.contains("arrowdown") == true) {
        return true
      }
    }
    return false
  }

  /**
   * Applies a partial map of changed walkthrough attributes (`"walk-fov"`, `"walk-speed"`,
   * `"eye-height"`, `"crouch-height"`, `"auto-crouch"`, `"collision"`, `"jump-speed"`,
   * `"gravity"`, `"interact-distance"`, `"auto-open-doors"`, `"camera-start"`, `"navigation"`).
   * Only keys present in [attrs] are updated: changing non-mode attributes such as `"walk-fov"`
   * never resets [mode] to `ORBIT` or resets [pose] to `camera-start` (parity with Web & iOS).
   */
  fun applyAttributes(attrs: Map<String, String?>) {
    val normalized = HashMap<String, String?>(attrs.size)
    for ((k, v) in attrs) {
      normalized[k.trim().lowercase(Locale.US)] = v
    }

    var fovDirty = false

    val hasEye = normalized.containsKey("eye-height")
    val hasCrouch = normalized.containsKey("crouch-height")
    if (hasEye || hasCrouch) {
      val prevCrouch = config.crouchHeight
      if (hasEye) {
        config.eyeHeight = parseLengthMeters(normalized["eye-height"], 1.68, 0.4, 4.0)
        config.crouchHeight = max(0.35, min(max(0.4, config.eyeHeight - 0.1), config.crouchHeight))
      }
      if (hasCrouch) {
        val defCrouch = min(1.05, max(0.4, config.eyeHeight * 0.64))
        config.crouchHeight =
          parseLengthMeters(normalized["crouch-height"], defCrouch, 0.35, max(0.4, config.eyeHeight - 0.1))
      }
      if (!pose.crouching) {
        pose.eyeHeight = config.eyeHeight
      } else if (config.crouchHeight != prevCrouch) {
        pose.eyeHeight = config.crouchHeight
      }
      if (!pose.flying && config.collisionMode == WalkthroughCollisionMode.AUTO && config.autoCrouch) {
        val headroom = measureHeadroom(pose.x, pose.y, pose.z)
        if (headroom < config.eyeHeight + 0.12) {
          pose.eyeHeight = min(pose.eyeHeight, max(0.45, headroom - 0.12))
        }
      }
      lastTargetEyeHeight = pose.eyeHeight
    }
    if (normalized.containsKey("walk-speed")) {
      config.walkSpeed = parseSpeedMps(normalized["walk-speed"], 1.4)
    }
    if (normalized.containsKey("arrow-keys")) {
      setArrowKeys(parseArrowKeysMode(normalized["arrow-keys"]))
    }
    if (normalized.containsKey("turn-speed")) {
      setTurnSpeed(parseTurnSpeedDeg(normalized["turn-speed"]))
    }
    if (normalized.containsKey("key-bindings")) {
      val s = normalized["key-bindings"]?.trim() ?: ""
      if (s.isEmpty()) {
        setKeyBindings(null)
      } else {
        val obj = MiniJson.parseObjectOrNull(s)
        if (obj != null) {
          val parsed = HashMap<WalkthroughAction, List<String>>()
          for ((k, v) in obj) {
            val action = WalkthroughAction.fromWireName(k) ?: continue
            val arr = MiniJson.asList(v) ?: continue
            parsed[action] = arr.mapNotNull { it as? String }
          }
          setKeyBindings(parsed)
        }
      }
    }
    if (normalized.containsKey("walk-fov")) {
      val s = normalized["walk-fov"]?.trim()?.lowercase(Locale.US) ?: ""
      if (s == "inherit" || s == "none" || s == "off") {
        inheritsOrbitFov = true
      } else if (s.isNotEmpty()) {
        inheritsOrbitFov = false
        val numStr = (if (s.endsWith("deg")) s.dropLast(3) else s).trim()
        val fn = numStr.toDoubleOrNull()
        config.walkFov =
          if (fn != null && fn.isFinite() && fn > 0.0) max(12.0, min(110.0, fn)) else 75.0
      } else {
        inheritsOrbitFov = false
        config.walkFov = 75.0
      }
      fovDirty = true
    }
    if (normalized.containsKey("jump-speed")) {
      val s = normalized["jump-speed"]?.trim() ?: ""
      if (s.isEmpty()) {
        config.jumpVelocity = 4.2
      } else {
        val jn = s.toDoubleOrNull()
        if (jn != null && jn.isFinite()) config.jumpVelocity = max(0.0, min(15.0, jn))
      }
    }
    if (normalized.containsKey("gravity")) {
      val s = normalized["gravity"]?.trim() ?: ""
      if (s.isEmpty()) {
        config.gravity = 9.81
      } else {
        val gn = s.toDoubleOrNull()
        if (gn != null && gn.isFinite()) config.gravity = max(0.0, min(30.0, gn))
      }
    }
    if (normalized.containsKey("interact-distance")) {
      config.interactRange = parseLengthMeters(normalized["interact-distance"], 2.5, 0.5, 12.0)
    }
    if (normalized.containsKey("auto-open-doors")) {
      val raw = normalized["auto-open-doors"]?.trim()?.lowercase(Locale.US)
      if (raw == null || raw == "false" || raw == "off" || raw == "0") {
        config.autoOpenDoors = false
      } else {
        config.autoOpenDoors = true
        config.doorOpenRadius = parseLengthMeters(raw, 1.6, 0.5, 6.0)
      }
    }
    if (normalized.containsKey("auto-crouch")) {
      val raw = normalized["auto-crouch"]?.trim()?.lowercase(Locale.US)
      config.autoCrouch = raw == null || (raw != "false" && raw != "off" && raw != "0")
      if (!config.autoCrouch && autoCrouched) {
        autoCrouched = false
        syncBindingsIfNeeded()
        val holdCrouch = isActionActive(WalkthroughAction.CROUCH_HOLD, altTurnMod = false)
        if (!crouchToggle && !holdCrouch && hasStandingHeadroom()) {
          pose.crouching = false
          pose.eyeHeight = config.eyeHeight
          lastTargetEyeHeight = pose.eyeHeight
        }
      }
    }
    if (normalized.containsKey("collision")) {
      val raw = normalized["collision"]?.trim()?.lowercase(Locale.US)
      config.collisionMode =
        if (raw == "none") WalkthroughCollisionMode.NONE else WalkthroughCollisionMode.AUTO
    }
    if (normalized.containsKey("collision-max-mesh-tris")) {
      val s = normalized["collision-max-mesh-tris"]?.trim() ?: ""
      val n = if (s.isEmpty()) null else s.toDoubleOrNull()
      config.collisionMaxMeshTris =
        when {
          n == null || !n.isFinite() -> null
          n <= 0.0 -> 0
          n >= Int.MAX_VALUE.toDouble() -> Int.MAX_VALUE
          else -> maxOf(1, n.toInt())
        }
      if (mode != WalkthroughNavigationMode.ORBIT) needsSettleStep = true
    }
    if (normalized.containsKey("camera-start")) {
      val rawStart = normalized["camera-start"]
      if (rawStart != null) applyCameraStart(rawStart)
    }
    val wasOrbit = (mode == WalkthroughNavigationMode.ORBIT)
    if (normalized.containsKey("navigation")) {
      val rawNav = normalized["navigation"]?.trim()?.lowercase(Locale.US)
      val next =
        when (rawNav) {
          "fly" -> WalkthroughNavigationMode.FLY
          "walkthrough" -> WalkthroughNavigationMode.WALKTHROUGH
          else -> WalkthroughNavigationMode.ORBIT
        }
      setNavigationMode(next)
    }
    // Emit live FOV after navigation settles so ORBIT -> WALK emits the new FOV once
    // and WALK -> ORBIT does not emit a stale live walk FOV right before exiting.
    val enteredWalkFromOrbit = wasOrbit && mode != WalkthroughNavigationMode.ORBIT
    if (fovDirty && mode != WalkthroughNavigationMode.ORBIT && !enteredWalkFromOrbit) {
      onWalkFovChanged?.invoke(if (inheritsOrbitFov) null else config.walkFov)
    }
  }

  private fun parseLengthMeters(
    raw: String?,
    fallback: Double,
    minVal: Double,
    maxVal: Double,
  ): Double {
    val s = raw?.trim()?.lowercase(Locale.US) ?: return fallback
    if (s.isEmpty()) return fallback
    val (numStr, scale) =
      when {
        s.endsWith("mm") -> s.dropLast(2) to 0.001
        s.endsWith("cm") -> s.dropLast(2) to 0.01
        s.endsWith("ft") -> s.dropLast(2) to 0.3048
        s.endsWith("in") -> s.dropLast(2) to 0.0254
        s.endsWith("m") -> s.dropLast(1) to 1.0
        else -> s to 1.0
      }
    val v = numStr.toDoubleOrNull() ?: return fallback
    if (!v.isFinite()) return fallback
    return max(minVal, min(maxVal, v * scale))
  }

  private fun parseSpeedMps(raw: String?, fallback: Double): Double {
    val s = raw?.filter { !it.isWhitespace() }?.lowercase(Locale.US) ?: return fallback
    if (s.isEmpty()) return fallback
    val (numStr, scale) =
      when {
        s.endsWith("m/s") -> s.dropLast(3) to 1.0
        s.endsWith("mps") -> s.dropLast(3) to 1.0
        s.endsWith("ft/s") -> s.dropLast(4) to 0.3048
        s.endsWith("fps") -> s.dropLast(3) to 0.3048
        s.endsWith("km/h") -> s.dropLast(4) to (1.0 / 3.6)
        s.endsWith("kph") -> s.dropLast(3) to (1.0 / 3.6)
        else -> s to 1.0
      }
    val v = numStr.toDoubleOrNull() ?: return fallback
    if (!v.isFinite() || v <= 0.0) return fallback
    return max(0.2, min(20.0, v * scale))
  }

  /**
   * Seeds the first-person heading (and optionally pitch) from an active orbit camera in model
   * space, undoing any turntable yaw so Orbit -> Walk/Fly faces the same horizontal direction.
   */
  @JvmOverloads
  fun seedFromOrbit(orbit: OrbitCameraState, includePitch: Boolean = false) {
    if (hasInitializedPose) return
    val rawYaw = Math.toDegrees(orbit.theta - orbit.turntableRad)
    if (rawYaw.isFinite()) {
      pose.yawDeg = if (rawYaw == 0.0) 0.0 else rawYaw
    }
    if (includePitch && orbit.phi.isFinite()) {
      // `OrbitCameraState.phi` is elevation above horizon; looking down (+phi) maps to -pitch.
      val rawPitch = (-Math.toDegrees(orbit.phi)).coerceIn(-85.0, 85.0)
      pose.pitchDeg = if (rawPitch == 0.0) 0.0 else rawPitch
    } else {
      pose.pitchDeg = 0.0
    }
    hasInitializedPose = true
  }

  /**
   * Switches navigation mode, optionally seeding heading (and pitch for [WalkthroughNavigationMode.FLY])
   * from [fromOrbit] when entering Walk/Fly before a pose has been initialized.
   */
  @JvmOverloads
  fun setNavigationMode(
    newMode: WalkthroughNavigationMode,
    fromOrbit: OrbitCameraState? = null,
  ) {
    val wasOrbit = (mode == WalkthroughNavigationMode.ORBIT)
    mode = newMode
    pose.flying = (newMode == WalkthroughNavigationMode.FLY)
    if (mode != WalkthroughNavigationMode.ORBIT && !hasInitializedPose && fromOrbit != null) {
      seedFromOrbit(fromOrbit, includePitch = (mode == WalkthroughNavigationMode.FLY))
    }
    if (pose.flying) {
      pose.grounded = false
      pose.vy = 0.0
      pose.crouching = false
      crouchToggle = false
      autoCrouched = false
    }
    if (mode == WalkthroughNavigationMode.ORBIT) {
      keysDown.clear()
    }
    lastTargetEyeHeight = if (pose.crouching) config.crouchHeight else config.eyeHeight
    needsSettleStep = (mode != WalkthroughNavigationMode.ORBIT)
    if (wasOrbit && mode != WalkthroughNavigationMode.ORBIT) {
      onWalkFovChanged?.invoke(if (inheritsOrbitFov) null else config.walkFov)
    } else if (!wasOrbit && mode == WalkthroughNavigationMode.ORBIT) {
      onWalkFovChanged?.invoke(null)
    }
  }

  fun getNavigationMode(): WalkthroughNavigationMode = mode

  fun setFlightMode(enabled: Boolean) {
    val wasOrbit = (mode == WalkthroughNavigationMode.ORBIT)
    pose.flying = enabled
    if (enabled) {
      mode = WalkthroughNavigationMode.FLY
      pose.grounded = false
      pose.vy = 0.0
      pose.crouching = false
      crouchToggle = false
      autoCrouched = false
      if (wasOrbit) {
        onWalkFovChanged?.invoke(if (inheritsOrbitFov) null else config.walkFov)
      }
    } else if (mode == WalkthroughNavigationMode.FLY) {
      mode = WalkthroughNavigationMode.WALKTHROUGH
    }
    lastTargetEyeHeight = if (pose.crouching) config.crouchHeight else config.eyeHeight
    if (mode != WalkthroughNavigationMode.ORBIT) needsSettleStep = true
  }

  fun setCrouching(enabled: Boolean) {
    if (pose.flying) return
    crouchToggle = enabled
    if (enabled) {
      pose.crouching = true
    } else if (hasStandingHeadroom()) {
      autoCrouched = false
      pose.crouching = false
    } else if (config.autoCrouch) {
      autoCrouched = true
      pose.crouching = true
    }
    lastTargetEyeHeight = if (pose.crouching) config.crouchHeight else config.eyeHeight
    if (mode != WalkthroughNavigationMode.ORBIT) needsSettleStep = true
  }

  private fun isContinuousKey(canon: String): Boolean =
    CONTINUOUS_ACTIONS.any { isCodeBoundTo(canon, it) }

  /**
   * Returns `true` only while walk/fly mode has active input, velocity, glide, floor ring,
   * airborne physics, crouch eye-height transition, settle tick, or animated platform carry so
   * host render loops can sleep at idle (matches Web `WalkthroughController.needsContinuousFrame()`).
   */
  fun needsContinuousFrame(): Boolean {
    if (mode == WalkthroughNavigationMode.ORBIT || xrActive) return false
    if (needsSettleStep || glideActive || floorRing.active) return true
    if (keysDown.any {
        (it != "alt" && it != "altleft" && it != "altright") || isContinuousKey(it)
      }) {
      return true
    }
    if (abs(moveForward) > 1e-4 || abs(moveRight) > 1e-4 || abs(moveUp) > 1e-4 ||
        abs(lookYawInput) > 1e-3 || abs(lookPitchInput) > 1e-3) {
      return true
    }
    if (sqrt(velX * velX + velZ * velZ) > 1e-4 || abs(pose.vy) > 1e-4) return true
    if (!pose.flying) {
      if (config.collisionMode != WalkthroughCollisionMode.NONE &&
          !pose.grounded &&
          config.gravity > 0.0) {
        return true
      }
      if (abs(pose.eyeHeight - lastTargetEyeHeight) > 1e-4) return true
      val s = session
      if (supportingNodeIndex >= 0 &&
          s != null &&
          !s.isLifecyclePaused &&
          (s.animationDuration > 0.0 || s.clampedAnimations.values.any { it.running })) {
        return true
      }
    }
    return false
  }

  fun jump(): Boolean {
    if (xrActive || mode != WalkthroughNavigationMode.WALKTHROUGH || pose.flying || !pose.grounded) {
      return false
    }
    pose.vy = config.jumpVelocity
    pose.grounded = false
    supportingNodeIndex = -1
    supportingNodePrevPos = null
    return true
  }

  @JvmOverloads
  fun teleportTo(
    x: Double,
    y: Double,
    z: Double,
    yawDeg: Double? = null,
    pitchDeg: Double? = null,
  ) {
    pose.x = x
    pose.y = y
    pose.z = z
    if (yawDeg != null && yawDeg.isFinite()) pose.yawDeg = yawDeg
    if (pitchDeg != null && pitchDeg.isFinite()) pose.pitchDeg = max(-85.0, min(85.0, pitchDeg))
    pose.vy = 0.0
    velX = 0.0
    velZ = 0.0
    glideActive = false
    glideIsPoseTransition = false
    glideTargetYaw = null
    glideTargetPitch = null
    floorRing.active = false
    supportingNodeIndex = -1
    supportingNodePrevPos = null
    hasInitializedPose = true
    if (mode != WalkthroughNavigationMode.ORBIT) needsSettleStep = true
  }

  /** Parses `"x y z"` or `"x,y,z"` (with optional 4th/5th yaw/pitch degrees). */
  fun applyCameraStart(raw: String): Boolean {
    val tokens =
      raw
        .replace(',', ' ')
        .trim()
        .split(Regex("\\s+"))
        .mapNotNull { it.replace(CAMERA_START_UNIT_REGEX, "").toDoubleOrNull() }
        .filter { it.isFinite() }
    if (tokens.size < 3) return false
    teleportTo(
      x = tokens[0],
      y = tokens[1],
      z = tokens[2],
      yawDeg = tokens.getOrNull(3),
      pitchDeg = tokens.getOrNull(4),
    )
    hasInitializedPose = true
    return true
  }

  /** Applies drag-look delta in degrees (pitch clamped to `[-85, +85]`). */
  fun applyLookDelta(dxDeg: Double, dyDeg: Double) {
    if (xrActive) return
    if ((dxDeg.isFinite() && abs(dxDeg) > 1e-6) || (dyDeg.isFinite() && abs(dyDeg) > 1e-6)) {
      cancelPoseTransition()
      hasInitializedPose = true
    }
    if (dxDeg.isFinite()) pose.yawDeg += dxDeg
    if (dyDeg.isFinite()) pose.pitchDeg = max(-85.0, min(85.0, pose.pitchDeg + dyDeg))
  }

  fun addBoxCollider(collider: WalkthroughBoxCollider) {
    colliders.add(collider)
  }

  /** Registers a triangle-mesh collider accelerated by a flat-array 8-bin SAH BVH. */
  @JvmOverloads
  fun addMeshCollider(
    collider: WalkthroughMeshCollider,
    explicitWalkable: Boolean = false,
  ) {
    val c =
      if (explicitWalkable && !collider.explicitWalkable && collider.navigable != false) {
        WalkthroughMeshCollider(
          name = collider.name,
          nodeIndex = collider.nodeIndex,
          bvh = collider.bvh,
          worldMatrix = collider.worldMatrix,
          navigable = collider.navigable,
          colliderMode = collider.colliderMode,
          isBatched = collider.isBatched,
          isDoor = collider.isDoor,
          interactive = collider.interactive,
          visible = collider.visible,
          explicitWalkable = true,
        )
      } else {
        collider
      }
    meshColliders.add(c)
  }

  /** Number of registered box colliders. */
  val boxColliderCount: Int
    get() = colliders.size

  /** Number of registered SAH BVH triangle-mesh colliders. */
  val meshColliderCount: Int
    get() = meshColliders.size

  fun clearColliders() {
    colliders.clear()
    meshColliders.clear()
  }

  /** `true` when any non-internal box or mesh collider explicitly opts in as walkable. */
  val hasExplicitWalkable: Boolean
    get() =
      colliders.any { !it.name.startsWith("__") && it.explicitWalkable } ||
        meshColliders.any {
          !it.name.startsWith("__") && (it.explicitWalkable || it.navigable == true)
        }

  /**
   * Closest-hit raycast across registered SAH BVH mesh colliders (visited near-to-far by world
   * AABB, with filter-aware `bestT` pruning so closer walls never hide farther walkable floors)
   * and box colliders. Mirrors `raycastWalkthroughScene` in `walkthrough.ts`.
   * Pass [strictWalkable] `= true` for tap-to-glide / hover picking so untagged furniture is
   * rejected whenever the scene declares any explicit walkable surface.
   */
  @JvmOverloads
  fun raycast(
    ox: Double,
    oy: Double,
    oz: Double,
    rawDx: Double,
    rawDy: Double,
    rawDz: Double,
    maxDistance: Double,
    filter: WalkthroughRayFilter = WalkthroughRayFilter.ALL,
    collisionMaxMeshTris: Int? = null,
    strictWalkable: Boolean = false,
  ): WalkthroughRayHit? =
    raycastInternal(
      ox, oy, oz, rawDx, rawDy, rawDz, 1e-5, maxDistance, filter, collisionMaxMeshTris, true,
      strictWalkable,
    )

  /** Tap-to-glide walkable raycast applying explicit-walkable opt-in filtering when present. */
  @JvmOverloads
  fun raycastGlideWalkable(
    ox: Double,
    oy: Double,
    oz: Double,
    rawDx: Double,
    rawDy: Double,
    rawDz: Double,
    maxDistance: Double,
    collisionMaxMeshTris: Int? = null,
  ): WalkthroughRayHit? =
    raycast(
      ox, oy, oz, rawDx, rawDy, rawDz, maxDistance, WalkthroughRayFilter.WALKABLE,
      collisionMaxMeshTris, strictWalkable = true,
    )

  private fun raycastInternal(
    ox: Double,
    oy: Double,
    oz: Double,
    rawDx: Double,
    rawDy: Double,
    rawDz: Double,
    minDistance: Double,
    maxDistance: Double,
    filter: WalkthroughRayFilter,
    collisionMaxMeshTris: Int? = null,
    includeBoxes: Boolean,
    strictWalkable: Boolean = false,
  ): WalkthroughRayHit? {
    val dLen = sqrt(rawDx * rawDx + rawDy * rawDy + rawDz * rawDz)
    if (!(ox + oy + oz).isFinite() || !dLen.isFinite() || !(dLen >= 1e-9) ||
      !minDistance.isFinite() || !(maxDistance > minDistance)
    ) {
      return null
    }
    val dx = rawDx / dLen; val dy = rawDy / dLen; val dz = rawDz / dLen
    val wInvX = MirrorOccMath.safeInv(dx)
    val wInvY = MirrorOccMath.safeInv(dy)
    val wInvZ = MirrorOccMath.safeInv(dz)
    var bestT = maxDistance
    var best: WalkthroughRayHit? = null
    val effectiveCapParam = collisionMaxMeshTris ?: config.collisionMaxMeshTris
    val explicitCap = effectiveCapParam != null
    val baseCap =
      when {
        effectiveCapParam == null -> DEFAULT_COLLISION_MAX_MESH_TRIS
        effectiveCapParam <= 0 -> Int.MAX_VALUE
        else -> effectiveCapParam
      }

    val enforceExplicit = strictWalkable && hasExplicitWalkable
    fun classifyWalkable(ny: Double, nav: Boolean?, explicit: Boolean): Boolean =
      when {
        nav == false -> false
        nav == true || explicit -> ny > 0.25
        enforceExplicit -> false
        else -> ny > WALKABLE_NORMAL_Y
      }
    fun passesFilter(ny: Double, walkable: Boolean): Boolean =
      when (filter) {
        WalkthroughRayFilter.WALKABLE -> walkable
        WalkthroughRayFilter.WALL -> abs(ny) <= WALKABLE_NORMAL_Y
        WalkthroughRayFilter.SOLID, WalkthroughRayFilter.ALL -> true
      }

    if (meshColliders.isNotEmpty()) {
      val candIdx = IntArray(meshColliders.size)
      val candT = DoubleArray(meshColliders.size)
      val candMode = arrayOfNulls<String>(meshColliders.size)
      val candWm = arrayOfNulls<DoubleArray>(meshColliders.size)
      var nCands = 0
      for (i in meshColliders.indices) {
        val mc = meshColliders[i]
        if (mc.name.startsWith("__")) continue
        val mode = mc.colliderMode?.trim()?.lowercase(Locale.ROOT)
        val isOnly = mode == "only" || mode == "proxy" || mode == "invisible"
        val isVisible =
          if (mc.nodeIndex >= 0 && session != null && mc.nodeIndex < session.nodeCount) {
            session.isEffectivelyVisible(mc.nodeIndex)
          } else {
            mc.visible
          }
        if (!isVisible && !isOnly) continue
        if (filter != WalkthroughRayFilter.ALL && (mode == "false" || mode == "none" || mode == "off")) continue
        val mcExplicit = mc.explicitWalkable || mc.navigable == true
        if (filter == WalkthroughRayFilter.WALKABLE &&
            (mc.navigable == false || (enforceExplicit && !mcExplicit))) continue
        if (mc.isDoor && mc.nodeIndex >= 0) {
          val tr = session?.nodeTransform(mc.nodeIndex)
          if (tr != null && abs(tr.rotation[1]) > 0.25f) continue
        }
        val lb = mc.bvh.localBounds ?: continue
        val wm = liveWorldMatrix(mc)
        if (wm.size < 16) continue
        val wb = MirrorOccMath.transformAabb(lb, wm) ?: continue
        val tEntry =
          MirrorOccMath.rayAabbHitT(
            wb[0], wb[1], wb[2], wb[3], wb[4], wb[5],
            ox, oy, oz, wInvX, wInvY, wInvZ, minDistance, bestT,
          )
        if (tEntry < Double.POSITIVE_INFINITY && tEntry <= bestT) {
          candIdx[nCands] = i
          candT[nCands] = tEntry
          candMode[nCands] = mode
          candWm[nCands] = wm
          nCands++
        }
      }
      // Insertion sort near-to-far (typically small candidate count).
      for (i in 1 until nCands) {
        val ki = candIdx[i]; val kt = candT[i]; val km = candMode[i]; val kw = candWm[i]
        var j = i - 1
        while (j >= 0 && candT[j] > kt) {
          candIdx[j + 1] = candIdx[j]; candT[j + 1] = candT[j]; candMode[j + 1] = candMode[j]; candWm[j + 1] = candWm[j]; j--
        }
        candIdx[j + 1] = ki; candT[j + 1] = kt; candMode[j + 1] = km; candWm[j + 1] = kw
      }
      val wn = DoubleArray(3)
      for (ci in 0 until nCands) {
        if (candT[ci] > bestT) break
        val mc = meshColliders[candIdx[ci]]
        val wm = candWm[ci] ?: continue
        val invM = MirrorOccMath.invertAffineMat4(wm) ?: continue
        val lox = invM[0] * ox + invM[1] * oy + invM[2] * oz + invM[3]
        val loy = invM[4] * ox + invM[5] * oy + invM[6] * oz + invM[7]
        val loz = invM[8] * ox + invM[9] * oy + invM[10] * oz + invM[11]
        val ldx = invM[0] * dx + invM[1] * dy + invM[2] * dz
        val ldy = invM[4] * dx + invM[5] * dy + invM[6] * dz
        val ldz = invM[8] * dx + invM[9] * dy + invM[10] * dz
        fun toWorldNormal(lnx: Double, lny: Double, lnz: Double): Boolean {
          var nx = invM[0] * lnx + invM[4] * lny + invM[8] * lnz
          var ny = invM[1] * lnx + invM[5] * lny + invM[9] * lnz
          var nz = invM[2] * lnx + invM[6] * lny + invM[10] * lnz
          val nl = sqrt(nx * nx + ny * ny + nz * nz)
          if (!(nl > 0.0 && nl.isFinite())) return false
          nx /= nl; ny /= nl; nz /= nl
          if (nx * dx + ny * dy + nz * dz > 0.0) { nx = -nx; ny = -ny; nz = -nz }
          wn[0] = nx; wn[1] = ny; wn[2] = nz
          return true
        }
        val mode = candMode[ci]
        val isExplicitExact = mode == "true" || mode == "mesh" || mode == "only" || mode == "proxy" || mode == "invisible"
        val isBatch = mc.isBatched || mc.name.startsWith("Batch_")
        val effCap = if (!explicitCap && isBatch) max(baseCap, DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS) else baseCap
        val useBox = (mode == "box" || mode == "obb") || (!isExplicitExact && mc.bvh.triCount > effCap)
        val lb = mc.bvh.localBounds
        if (useBox && lb != null) {
          val bh = intersectLocalBox(lox, loy, loz, ldx, ldy, ldz, lb, minDistance, bestT)
          if (bh != null && toWorldNormal(bh[1], bh[2], bh[3])) {
            val wk = classifyWalkable(wn[1], mc.navigable, mc.explicitWalkable)
            if (passesFilter(wn[1], wk)) {
              bestT = bh[0]
              best = WalkthroughRayHit(
                bestT, ox + dx * bestT, oy + dy * bestT, oz + dz * bestT,
                wn[0], wn[1], wn[2], mc.name, mc.nodeIndex, wk,
              )
            }
          }
          continue
        }
        var accNx = 0.0; var accNy = 1.0; var accNz = 0.0; var accWk = false
        val hit =
          mc.bvh.raycastClosest(
            lox, loy, loz, ldx, ldy, ldz, minDistance, bestT, PlanarMirrorOccluderCullMode.DOUBLE,
          ) { _, lnx, lny, lnz ->
            if (!toWorldNormal(lnx, lny, lnz)) return@raycastClosest false
            val wk = classifyWalkable(wn[1], mc.navigable, mc.explicitWalkable)
            if (!passesFilter(wn[1], wk)) return@raycastClosest false
            accNx = wn[0]; accNy = wn[1]; accNz = wn[2]; accWk = wk
            true
          }
        if (hit != null) {
          bestT = hit.distance
          best = WalkthroughRayHit(
            bestT, ox + dx * bestT, oy + dy * bestT, oz + dz * bestT,
            accNx, accNy, accNz, mc.name, mc.nodeIndex, accWk,
          )
        }
      }
    }

    if (includeBoxes) {
      for (c in colliders) {
        val boxWalkable = c.walkable && (!enforceExplicit || c.explicitWalkable)
        if (filter == WalkthroughRayFilter.WALKABLE && !boxWalkable) continue
        if (c.isDoor && c.nodeIndex >= 0) {
          val tr = session?.nodeTransform(c.nodeIndex)
          if (tr != null && abs(tr.rotation[1]) > 0.25f) continue
        }
        val b = worldBounds(c)
        val bh = intersectLocalBox(ox, oy, oz, dx, dy, dz, b, minDistance, bestT) ?: continue
        var nx = bh[1]; var ny = bh[2]; var nz = bh[3]
        if (nx * dx + ny * dy + nz * dz > 0.0) { nx = -nx; ny = -ny; nz = -nz }
        val wk = boxWalkable && ny > WALKABLE_NORMAL_Y
        if (passesFilter(ny, wk)) {
          bestT = bh[0]
          best = WalkthroughRayHit(
            bestT, ox + dx * bestT, oy + dy * bestT, oz + dz * bestT,
            nx, ny, nz, c.name, c.nodeIndex, wk,
          )
        }
      }
    }
    return best
  }

  private fun intersectLocalBox(
    ox: Double, oy: Double, oz: Double,
    dx: Double, dy: Double, dz: Double,
    b: DoubleArray, minT: Double, maxT: Double,
  ): DoubleArray? {
    var tMin = Double.NEGATIVE_INFINITY
    var tMax = maxT
    var enterAxis = 0
    var enterSign = 1.0
    var exitAxis = -1
    var exitSign = 1.0
    for (a in 0 until 3) {
      val o = if (a == 0) ox else if (a == 1) oy else oz
      val d = if (a == 0) dx else if (a == 1) dy else dz
      val mn = b[a]; val mx = b[a + 3]
      if (abs(d) < 1e-30) {
        if (o < mn || o > mx) return null
        continue
      }
      val inv = 1.0 / d
      var t0 = (mn - o) * inv; var t1 = (mx - o) * inv
      var s0 = -1.0; var s1 = 1.0
      if (t0 > t1) { val tmp = t0; t0 = t1; t1 = tmp; s0 = 1.0; s1 = -1.0 }
      if (t0 > tMin) { tMin = t0; enterAxis = a; enterSign = s0 }
      if (t1 < tMax) { tMax = t1; exitAxis = a; exitSign = s1 }
      if (tMin > tMax) return null
    }
    if (tMin > minT && tMin < maxT) {
      return doubleArrayOf(
        tMin,
        if (enterAxis == 0) enterSign else 0.0,
        if (enterAxis == 1) enterSign else 0.0,
        if (enterAxis == 2) enterSign else 0.0,
      )
    }
    if (exitAxis >= 0 && tMax > minT && tMax < maxT) {
      return doubleArrayOf(
        tMax,
        if (exitAxis == 0) exitSign else 0.0,
        if (exitAxis == 1) exitSign else 0.0,
        if (exitAxis == 2) exitSign else 0.0,
      )
    }
    return null
  }

  /**
   * Populates SAH BVH triangle-mesh colliders (falling back to world-scaled box colliders for
   * explicit `collider: "box"`/`"obb"` overrides or JSON-only [GltfSceneIndex] instances without
   * binary mesh buffers) from every visible (or `collider: "only"`) mesh node in [index],
   * respecting de-normalized glTF `POSITION` accessors (`KHR_mesh_quantization` safe) and full
   * ancestor transforms. Nodes with `xr.collider == false` are skipped.
   */
  @JvmOverloads
  fun addCollidersFromSceneIndex(
    index: GltfSceneIndex,
    bindToSession: Boolean = session != null && index.nodeCount == session.nodeCount,
  ): Int {
    var added = 0
    for (i in 0 until index.nodeCount) {
      val name = index.nodeNames.getOrNull(i) ?: "node_$i"
      if (name.startsWith("__")) continue
      if (!index.isNodeColliderEnabled(i)) continue
      val colliderOnly = index.isNodeColliderOnly(i)
      val isVisible = index.isNodeEffectivelyVisible(i)
      if (!isVisible && !colliderOnly) continue
      val colliderMode = index.colliderModeOfNode(i)?.trim()?.lowercase(Locale.ROOT)
      val isExplicitWalkable = index.isNodeExplicitWalkable(i)

      if (colliderMode != "box" && colliderMode != "obb") {
        val bvh = index.collisionBvhForNode(i)
        val rawWm = if (bvh != null) index.computeNodeWorldMatrix(i, includeHidden = colliderOnly) else null
        val worldMat = if (rawWm != null) sanitizeAffineMat4(rawWm) else null
        if (bvh != null && worldMat != null) {
          addMeshCollider(
            WalkthroughMeshCollider(
              name = name,
              nodeIndex = if (bindToSession) i else -1,
              bvh = bvh,
              worldMatrix = worldMat,
              navigable = index.navigableHintOfNode(i),
              colliderMode = colliderMode,
              isBatched = name.startsWith("Batch_"),
              isDoor = index.isNodeDoor(i),
              interactive = index.isNodeInteractive(i),
              visible = isVisible,
              explicitWalkable = isExplicitWalkable,
            ),
            explicitWalkable = isExplicitWalkable,
          )
          added++
          continue
        }
      }

      val wb = index.computeNodeWorldBounds(i, includeHidden = colliderOnly) ?: continue
      if (wb.any { !it.isFinite() }) continue
      val tr0 = if (bindToSession) nodeWorldTranslation(i) else null
      val ox = tr0?.get(0) ?: 0.0
      val oy = tr0?.get(1) ?: 0.0
      val oz = tr0?.get(2) ?: 0.0
      addBoxCollider(
        WalkthroughBoxCollider(
          name = name,
          nodeIndex = if (tr0 != null) i else -1,
          minX = wb[0] - ox,
          minY = wb[1] - oy,
          minZ = wb[2] - oz,
          maxX = wb[3] - ox,
          maxY = wb[4] - oy,
          maxZ = wb[5] - oz,
          walkable = index.isNodeWalkable(i),
          interactive = index.isNodeInteractive(i),
          isDoor = index.isNodeDoor(i),
          explicitWalkable = isExplicitWalkable,
        )
      )
      added++
    }
    return added
  }

  /** Sets continuous joystick / touch movement input (`[-1..1]`). */
  @JvmOverloads
  fun setMoveInput(forward: Double, right: Double, up: Double = 0.0, sprint: Boolean = false) {
    moveForward = max(-1.0, min(1.0, if (forward.isFinite()) forward else 0.0))
    moveRight = max(-1.0, min(1.0, if (right.isFinite()) right else 0.0))
    moveUp = max(-1.0, min(1.0, if (up.isFinite()) up else 0.0))
    sprintInput = sprint
    if (abs(moveForward) > 1e-3 || abs(moveRight) > 1e-3) {
      glideActive = false
      glideIsPoseTransition = false
      glideTargetYaw = null
      glideTargetPitch = null
      floorRing.active = false
    }
  }

  /**
   * Handles attached-keyboard key press/release (supports Web `KeyboardEvent.code` strings such as
   * `"KeyW"`, `"ArrowLeft"`, `"AltLeft"`, `"PageUp"`, `"Home"`, and legacy lowercase names `"w"`,
   * `"arrowleft"`, `"shift"`, `"control"`, `"space"`, `" "`).
   */
  fun setKeyDown(key: String, down: Boolean) {
    syncBindingsIfNeeded()
    val k = canonicalKeyCode(key)
    if (k.isEmpty()) return
    if (!down) {
      if (keysDown.remove(k) && mode != WalkthroughNavigationMode.ORBIT) {
        needsSettleStep = true
      }
      return
    }
    if (xrActive || mode == WalkthroughNavigationMode.ORBIT) return
    val wasDown = keysDown.contains(k)
    keysDown.add(k)
    if (!wasDown) {
      if (isCodeBoundTo(k, WalkthroughAction.FLY_TOGGLE)) setFlightMode(!pose.flying)
      if (isCodeBoundTo(k, WalkthroughAction.CROUCH) && !pose.flying) setCrouching(!crouchToggle)
      if (isCodeBoundTo(k, WalkthroughAction.JUMP) && !pose.flying) jump()
      if (isCodeBoundTo(k, WalkthroughAction.INTERACT) && !pose.flying) interact()
      if (isCodeBoundTo(k, WalkthroughAction.LEVEL_PITCH)) levelPitch()
    }
    val altTurnMod = config.arrowKeys == WalkthroughArrowKeysMode.TURN && isAltHeld()
    val isDivertedToStrafe =
      altTurnMod &&
        ((k == "arrowleft" &&
            canAltRemapTo(WalkthroughAction.STRAFE_LEFT) &&
            resolvedCanonicalBindings[WalkthroughAction.TURN_LEFT]?.contains("arrowleft") == true) ||
          (k == "arrowright" &&
            canAltRemapTo(WalkthroughAction.STRAFE_RIGHT) &&
            resolvedCanonicalBindings[WalkthroughAction.TURN_RIGHT]?.contains("arrowright") == true))
    val isDivertedToPitch =
      altTurnMod &&
        ((k == "arrowup" &&
            canAltRemapTo(WalkthroughAction.LOOK_UP) &&
            resolvedCanonicalBindings[WalkthroughAction.FORWARD]?.contains("arrowup") == true) ||
          (k == "arrowdown" &&
            canAltRemapTo(WalkthroughAction.LOOK_DOWN) &&
            resolvedCanonicalBindings[WalkthroughAction.BACKWARD]?.contains("arrowdown") == true))
    val isMoveKey =
      isDivertedToStrafe ||
        (!isDivertedToPitch &&
          (isCodeBoundTo(k, WalkthroughAction.FORWARD) || isCodeBoundTo(k, WalkthroughAction.BACKWARD))) ||
        isCodeBoundTo(k, WalkthroughAction.STRAFE_LEFT) ||
        isCodeBoundTo(k, WalkthroughAction.STRAFE_RIGHT)
    if (isMoveKey) {
      glideActive = false
      glideIsPoseTransition = false
      glideTargetYaw = null
      glideTargetPitch = null
      floorRing.active = false
    } else if (isDivertedToPitch ||
        isCodeBoundTo(k, WalkthroughAction.TURN_LEFT) ||
        isCodeBoundTo(k, WalkthroughAction.TURN_RIGHT) ||
        isCodeBoundTo(k, WalkthroughAction.LOOK_UP) ||
        isCodeBoundTo(k, WalkthroughAction.LOOK_DOWN)) {
      cancelPoseTransition()
    }
  }

  /**
   * Starts a smooth tap-to-glide transition to `(x, y, z)` and activates the floor ring indicator.
   * Rejects unusable crawlspace targets (`< minAutoCrouchHeadroom`) when collision & auto-crouch are active.
   */
  @JvmOverloads
  fun glideTo(x: Double, y: Double, z: Double, duration: Double = 0.6) {
    if (xrActive) return
    val minCrawl = min(0.85, config.crouchHeight + 0.12)
    if (config.collisionMode == WalkthroughCollisionMode.AUTO &&
        config.autoCrouch &&
        measureHeadroom(x, y, z) < minCrawl) {
      return
    }
    glideStartX = pose.x
    glideStartY = pose.y
    glideStartZ = pose.z
    glideTargetX = x
    glideTargetY = y
    glideTargetZ = z
    glideTargetYaw = null
    glideTargetPitch = null
    glideElapsed = 0.0
    glideDuration = max(0.05, if (duration.isFinite()) duration else 0.6)
    glideActive = true
    glideIsPoseTransition = false
    floorRing.active = true
    floorRing.x = x
    floorRing.y = y
    floorRing.z = z
    floorRing.progress = 0.0
  }

  /** Raycasts from the walker's eye along the look vector and dispatches `select` on an interactive target. */
  fun interact(): Int? {
    if (xrActive) return null
    val origin = pose.eyePosition()
    val f = pose.forwardVector()
    val len = sqrt(f[0] * f[0] + f[1] * f[1] + f[2] * f[2])
    if (len < 1e-9) return null
    val dir = doubleArrayOf(f[0] / len, f[1] / len, f[2] / len)
    var bestDist = config.interactRange
    var bestNode: Int? = null

    for (c in colliders) {
      if (!c.interactive || c.nodeIndex < 0) continue
      val b = worldBounds(c)
      val t = rayAABB(origin, dir, b)
      if (t != null && t >= 0.0 && t <= bestDist) {
        bestDist = t
        bestNode = c.nodeIndex
      }
    }
    for (mc in meshColliders) {
      if (!mc.interactive || mc.nodeIndex < 0) continue
      val isVisible =
        if (session != null && mc.nodeIndex < session.nodeCount) {
          session.isEffectivelyVisible(mc.nodeIndex)
        } else {
          mc.visible
        }
      if (!isVisible) continue
      val lb = mc.bvh.localBounds ?: continue
      val wb = MirrorOccMath.transformAabb(lb, liveWorldMatrix(mc)) ?: continue
      val t = rayAABB(origin, dir, wb)
      if (t != null && t >= 0.0 && t <= bestDist) {
        bestDist = t
        bestNode = mc.nodeIndex
      }
    }
    if (bestNode != null) {
      session?.dispatchSelect(bestNode)
    }
    return bestNode
  }

  /** Advances walkthrough physics, turning/looking, damping, stairs, moving-platform riding, glide, and auto-open doors. */
  @JvmOverloads
  fun step(dt: Double, yawInput: Double = 0.0, pitchInput: Double = 0.0) {
    if (xrActive || mode == WalkthroughNavigationMode.ORBIT || !dt.isFinite() || dt <= 0.0) return
    hasInitializedPose = true
    needsSettleStep = false
    syncBindingsIfNeeded()
    val clampedDt = min(dt, 0.1)
    val altTurnMod = config.arrowKeys == WalkthroughArrowKeysMode.TURN && isAltHeld()

    // 1. Carry walker along supporting moving platform (e.g. elevator cab).
    if (supportingNodeIndex >= 0) {
      val curPos = nodeWorldTranslation(supportingNodeIndex)
      val prev = supportingNodePrevPos
      if (curPos != null && prev != null) {
        pose.x += curPos[0] - prev[0]
        pose.y += curPos[1] - prev[1]
        pose.z += curPos[2] - prev[2]
      }
      supportingNodePrevPos = curPos
    }

    // 2. Smooth eye-height interpolation for crouch / stand with auto-crouch headroom safety.
    val standNeeded = config.eyeHeight + 0.12
    var headroom = Double.POSITIVE_INFINITY
    if (!pose.flying &&
        config.collisionMode == WalkthroughCollisionMode.AUTO &&
        (config.autoCrouch || pose.crouching)) {
      headroom = measureHeadroom(pose.x, pose.y, pose.z)
      if (config.autoCrouch && glideActive) {
        val destH = measureHeadroom(glideTargetX, glideTargetY, glideTargetZ)
        if (destH < headroom) headroom = destH
      }
    }
    if (!pose.flying) {
      val wantCrouch = crouchToggle || isActionActive(WalkthroughAction.CROUCH_HOLD, altTurnMod = false)
      if (config.autoCrouch && headroom < standNeeded) {
        autoCrouched = true
        pose.crouching = true
      } else {
        if (autoCrouched && headroom >= standNeeded) {
          autoCrouched = false
        }
        if (wantCrouch) {
          pose.crouching = true
        } else if (pose.crouching && headroom >= standNeeded) {
          pose.crouching = false
        }
      }
      var targetEye = if (pose.crouching) config.crouchHeight else config.eyeHeight
      if (config.autoCrouch && headroom < standNeeded) {
        targetEye = min(targetEye, max(0.45, headroom - 0.12))
      }
      lastTargetEyeHeight = targetEye
      val eyeAlpha = 1.0 - exp(-12.0 * clampedDt)
      pose.eyeHeight += (targetEye - pose.eyeHeight) * eyeAlpha
      if (abs(pose.eyeHeight - targetEye) <= 1e-4) {
        pose.eyeHeight = targetEye
      }
    }

    // 2b. Smooth keyboard / right-stick yaw & pitch rotation (cancels pose transitions, preserves tap-to-glide).
    var yawAxis = lookYawInput + (if (yawInput.isFinite()) yawInput else 0.0)
    var pitchAxis = lookPitchInput + (if (pitchInput.isFinite()) pitchInput else 0.0)
    if (isActionActive(WalkthroughAction.TURN_LEFT, altTurnMod)) yawAxis += 1.0
    if (isActionActive(WalkthroughAction.TURN_RIGHT, altTurnMod)) yawAxis -= 1.0
    if (isActionActive(WalkthroughAction.LOOK_UP, altTurnMod)) pitchAxis += 1.0
    if (isActionActive(WalkthroughAction.LOOK_DOWN, altTurnMod)) pitchAxis -= 1.0
    yawAxis = max(-1.0, min(1.0, yawAxis))
    pitchAxis = max(-1.0, min(1.0, pitchAxis))
    if (abs(yawAxis) > 1e-6 || abs(pitchAxis) > 1e-6) {
      cancelPoseTransition()
      val turnSpeed = clampTurnSpeed(config.turnSpeedDegPerSec)
      if (abs(yawAxis) > 1e-6) {
        pose.yawDeg += yawAxis * turnSpeed * clampedDt
      }
      if (abs(pitchAxis) > 1e-6) {
        pose.pitchDeg = max(-85.0, min(85.0, pose.pitchDeg + pitchAxis * turnSpeed * 0.75 * clampedDt))
      }
    }

    // Cancel tap-to-glide / pose transition if active keyboard movement (e.g. Alt+ArrowLeft strafe) is held.
    if (glideActive &&
        (isActionActive(WalkthroughAction.FORWARD, altTurnMod) ||
            isActionActive(WalkthroughAction.BACKWARD, altTurnMod) ||
            isActionActive(WalkthroughAction.STRAFE_LEFT, altTurnMod) ||
            isActionActive(WalkthroughAction.STRAFE_RIGHT, altTurnMod))) {
      glideActive = false
      glideIsPoseTransition = false
      glideTargetYaw = null
      glideTargetPitch = null
      floorRing.active = false
    }

    // 3. Tap-to-glide & pose transition interpolation.
    if (glideActive) {
      glideElapsed += clampedDt
      val t = min(1.0, glideElapsed / glideDuration)
      val ease = 1.0 - (1.0 - t).pow(3.0)
      pose.x = glideStartX + (glideTargetX - glideStartX) * ease
      pose.y = glideStartY + (glideTargetY - glideStartY) * ease
      pose.z = glideStartZ + (glideTargetZ - glideStartZ) * ease
      val ty = glideTargetYaw
      if (ty != null) {
        var delta = (ty - glideStartYaw) % 360.0
        if (delta > 180.0) delta -= 360.0
        if (delta < -180.0) delta += 360.0
        pose.yawDeg = glideStartYaw + delta * ease
      }
      val tp = glideTargetPitch
      if (tp != null) {
        pose.pitchDeg = max(-85.0, min(85.0, glideStartPitch + (tp - glideStartPitch) * ease))
      }
      floorRing.progress = t
      if (t >= 1.0) {
        glideActive = false
        glideIsPoseTransition = false
        glideTargetYaw = null
        glideTargetPitch = null
        floorRing.active = false
      }
      checkAutoOpenDoors()
      return
    }

    // 4. Combine keyboard + touch/joystick axes.
    var fwd = moveForward
    var rgt = moveRight
    var up = moveUp
    if (isActionActive(WalkthroughAction.FORWARD, altTurnMod)) fwd += 1.0
    if (isActionActive(WalkthroughAction.BACKWARD, altTurnMod)) fwd -= 1.0
    if (isActionActive(WalkthroughAction.STRAFE_RIGHT, altTurnMod)) rgt += 1.0
    if (isActionActive(WalkthroughAction.STRAFE_LEFT, altTurnMod)) rgt -= 1.0
    if (pose.flying) {
      if (isActionActive(WalkthroughAction.FLY_UP, altTurnMod = false)) up += 1.0
      if (isActionActive(WalkthroughAction.FLY_DOWN, altTurnMod = false)) up -= 1.0
    }
    fwd = max(-1.0, min(1.0, fwd))
    rgt = max(-1.0, min(1.0, rgt))
    up = max(-1.0, min(1.0, up))

    val sprinting = sprintInput || isActionActive(WalkthroughAction.SPRINT, altTurnMod = false)
    val maxSpeed = config.walkSpeed * (if (sprinting) config.sprintMultiplier else 1.0)
    val yaw = Math.toRadians(pose.yawDeg)
    val fwdX = -sin(yaw)
    val fwdZ = -cos(yaw)
    val rgtX = cos(yaw)
    val rgtZ = -sin(yaw)
    var wishX = fwdX * fwd + rgtX * rgt
    var wishZ = fwdZ * fwd + rgtZ * rgt
    val wishLen = sqrt(wishX * wishX + wishZ * wishZ)
    if (wishLen > 1.0) {
      wishX /= wishLen
      wishZ /= wishLen
    }

    val damp = 1.0 - exp(-max(0.5, config.walkDamping) * clampedDt)
    velX += (wishX * maxSpeed - velX) * damp
    velZ += (wishZ * maxSpeed - velZ) * damp
    if (sqrt(velX * velX + velZ * velZ) < 1e-4 && wishLen < 1e-4) {
      velX = 0.0
      velZ = 0.0
    }

    if (pose.flying) {
      pose.x += velX * clampedDt
      pose.z += velZ * clampedDt
      pose.y += up * maxSpeed * clampedDt
      pose.grounded = false
      pose.vy = 0.0
      checkAutoOpenDoors()
      return
    }

    // 5. Horizontal movement with wall collision, auto-duck under low headers, sliding, and stair step-up.
    val dx = velX * clampedDt
    val dz = velZ * clampedDt
    if (abs(dx) > 1e-7 || abs(dz) > 1e-7) {
      val nextX = pose.x + dx
      val nextZ = pose.z + dz
      if (config.collisionMode == WalkthroughCollisionMode.NONE ||
          canMoveHorizontally(nextX, pose.y, nextZ, headroom)) {
        pose.x = nextX
        pose.z = nextZ
      } else {
        val stepY = findStepUpFloorY(nextX, nextZ, pose.y)
        if (stepY != null) {
          pose.x = nextX
          pose.z = nextZ
          pose.y = stepY
          pose.grounded = true
          pose.vy = 0.0
        } else {
          if (canMoveHorizontally(nextX, pose.y, pose.z, headroom)) pose.x = nextX else velX = 0.0
          if (canMoveHorizontally(pose.x, pose.y, nextZ, headroom)) pose.z = nextZ else velZ = 0.0
        }
      }
    }

    // 6. Gravity & ground/stair/platform support check.
    pose.vy -= config.gravity * clampedDt
    val proposedY = pose.y + pose.vy * clampedDt
    val support =
      if (config.collisionMode == WalkthroughCollisionMode.AUTO) {
        findSupportFloor(pose.x, pose.z, pose.y + config.stepHeight)
      } else {
        null
      }
    if (support != null && proposedY <= support.first + 0.02 && pose.vy <= 0.0) {
      pose.y = support.first
      pose.vy = 0.0
      pose.grounded = true
      if (support.second != supportingNodeIndex) {
        supportingNodeIndex = support.second
        supportingNodePrevPos =
          if (support.second >= 0) nodeWorldTranslation(support.second) else null
      }
    } else {
      pose.y = proposedY
      pose.grounded = false
      supportingNodeIndex = -1
      supportingNodePrevPos = null
    }

    checkAutoOpenDoors()
  }

  private fun sanitizeAffineMat4(m: DoubleArray): DoubleArray? {
    if (m.size < 16) return null
    for (i in 0 until 16) {
      if (!m[i].isFinite()) return null
    }
    if (abs(m[3]) > 1e-5 || abs(m[7]) > 1e-5 || abs(m[11]) > 1e-5 || abs(m[15] - 1.0) > 1e-5) {
      return null
    }
    val copy = m.copyOf(16)
    copy[3] = 0.0
    copy[7] = 0.0
    copy[11] = 0.0
    copy[15] = 1.0
    return copy
  }

  private fun liveWorldMatrix(mc: WalkthroughMeshCollider): DoubleArray {
    val s = session
    if (mc.nodeIndex >= 0 && s != null && mc.nodeIndex < s.nodeCount) {
      val live = DoubleArray(16)
      if (s.nodeSceneMatrix(mc.nodeIndex, live)) {
        val clean = sanitizeAffineMat4(live)
        if (clean != null) return clean
      }
    }
    return mc.worldMatrix
  }

  private fun nodeWorldTranslation(nodeIndex: Int): DoubleArray? {
    val s = session ?: return null
    if (nodeIndex < 0) return null
    val tr = s.nodeTransform(nodeIndex) ?: return null
    return doubleArrayOf(
      tr.translation[0].toDouble(),
      tr.translation[1].toDouble(),
      tr.translation[2].toDouble(),
    )
  }

  private fun worldBounds(c: WalkthroughBoxCollider): DoubleArray {
    val tr = if (c.nodeIndex >= 0) nodeWorldTranslation(c.nodeIndex) else null
    return if (tr != null) {
      doubleArrayOf(
        c.minX + tr[0], c.minY + tr[1], c.minZ + tr[2],
        c.maxX + tr[0], c.maxY + tr[1], c.maxZ + tr[2],
      )
    } else {
      doubleArrayOf(c.minX, c.minY, c.minZ, c.maxX, c.maxY, c.maxZ)
    }
  }

  private fun isBlockedHorizontally(
    x: Double,
    y: Double,
    z: Double,
    headY: Double? = null,
  ): Boolean {
    val r = config.capsuleRadius
    val footClear = y + config.stepHeight + 0.02
    val effHeadY = headY ?: (y + pose.eyeHeight + 0.12)
    for (c in colliders) {
      if (c.isDoor && c.nodeIndex >= 0) {
        val tr = session?.nodeTransform(c.nodeIndex)
        if (tr != null && abs(tr.rotation[1]) > 0.25f) continue
      }
      val b = worldBounds(c)
      if (b[4] <= footClear || b[1] >= effHeadY) continue
      if (x + r > b[0] && x - r < b[3] && z + r > b[2] && z - r < b[5]) {
        return true
      }
    }
    if (meshColliders.isNotEmpty() && effHeadY > footClear) {
      val y0 = min(effHeadY - 0.02, footClear + 0.05)
      val y1 = max(y0, effHeadY - 0.1)
      val heights =
        when {
          y1 > y0 + 0.35 -> doubleArrayOf(y0, 0.5 * (y0 + y1), y1)
          y1 > y0 + 0.05 -> doubleArrayOf(y0, y1)
          else -> doubleArrayOf(y0)
        }
      for (py in heights) {
        var di = 0
        while (di < HORIZ_PROBE_DIRS.size) {
          if (raycastInternal(
              x, py, z, HORIZ_PROBE_DIRS[di], 0.0, HORIZ_PROBE_DIRS[di + 1],
              1e-5, r, WalkthroughRayFilter.WALL, includeBoxes = false,
            ) != null
          ) {
            return true
          }
          di += 2
        }
      }
    }
    return false
  }

  private fun canMoveHorizontally(
    x: Double,
    y: Double,
    z: Double,
    curHeadroom: Double,
  ): Boolean {
    val standNeeded = config.eyeHeight + 0.12
    val crouchHeadY = y + config.crouchHeight + 0.12
    var effHeadY = y + pose.eyeHeight + 0.12
    if (config.autoCrouch && curHeadroom < standNeeded) {
      autoCrouched = true
      pose.crouching = true
      effHeadY = min(effHeadY, min(crouchHeadY, y + max(0.45, curHeadroom - 0.02)))
    }
    if (!isBlockedHorizontally(x, y, z, effHeadY)) {
      return true
    }
    if (config.autoCrouch && effHeadY > crouchHeadY + 1e-4) {
      val minCrawl = min(0.85, config.crouchHeight + 0.12)
      val minDuckHeadroom = max(minCrawl, config.crouchHeight + 0.06)
      val destH = measureHeadroom(x, y, z)
      if (destH >= minDuckHeadroom && !isBlockedHorizontally(x, y, z, crouchHeadY)) {
        autoCrouched = true
        pose.crouching = true
        return true
      }
    }
    return false
  }

  private fun findStepUpFloorY(x: Double, z: Double, currentY: Double): Double? {
    val maxStepY = currentY + config.stepHeight
    var bestY: Double? = null
    for (c in colliders) {
      if (!c.walkable) continue
      val b = worldBounds(c)
      if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] > currentY && b[4] <= maxStepY) {
        if (bestY == null || b[4] > bestY) bestY = b[4]
      }
    }
    if (meshColliders.isNotEmpty()) {
      val pad = 0.02
      val hit = raycastInternal(
        x, maxStepY + pad, z, 0.0, -1.0, 0.0,
        pad - 1e-6, config.stepHeight + pad, WalkthroughRayFilter.WALKABLE, includeBoxes = false,
      )
      if (hit != null) {
        val hy = min(hit.pointY, maxStepY)
        if (hy > currentY && (bestY == null || hy > bestY)) bestY = hy
      }
    }
    if (bestY == null) return null
    val stepHeadroom = measureHeadroom(x, bestY, z)
    return if (canMoveHorizontally(x, bestY, z, stepHeadroom)) bestY else null
  }

  private fun findSupportFloor(x: Double, z: Double, maxY: Double): Pair<Double, Int>? {
    var best: Pair<Double, Int>? = null
    for (c in colliders) {
      if (!c.walkable) continue
      val b = worldBounds(c)
      if (x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5] && b[4] <= maxY) {
        if (best == null || b[4] > best.first) best = b[4] to c.nodeIndex
      }
    }
    if (meshColliders.isNotEmpty()) {
      val pad = 0.02
      val hit = raycastInternal(
        x, maxY + pad, z, 0.0, -1.0, 0.0,
        pad - 1e-4, 100.0 + pad, WalkthroughRayFilter.WALKABLE, includeBoxes = false,
      )
      if (hit != null) {
        val hy = min(hit.pointY, maxY)
        if (best == null || hy > best.first) best = hy to hit.nodeIndex
      }
    }
    return best
  }

  /** Measures vertical clearance above `(x, y, z)` (`Double.POSITIVE_INFINITY` when unobstructed). */
  fun measureHeadroom(x: Double, y: Double, z: Double): Double {
    if (config.collisionMode != WalkthroughCollisionMode.AUTO) return Double.POSITIVE_INFINITY
    val r = config.capsuleRadius
    val originY = y + min(0.15, config.eyeHeight * 0.25)
    val stepTop = y + config.stepHeight + 0.02
    var best = Double.POSITIVE_INFINITY
    for (c in colliders) {
      if (c.isDoor && c.nodeIndex >= 0) {
        val tr = session?.nodeTransform(c.nodeIndex)
        if (tr != null && abs(tr.rotation[1]) > 0.25f) continue
      }
      val b = worldBounds(c)
      // Skip floor/rugs below feet, climbable stair treads, and floor-grounded walls/columns.
      if (b[4] <= originY) continue
      if (c.walkable && b[4] <= stepTop) continue
      if (b[1] < originY) continue
      if (x + r > b[0] && x - r < b[3] && z + r > b[2] && z - r < b[5]) {
        val clearance = max(0.0, b[1] - y)
        if (clearance < best) best = clearance
      }
    }
    if (meshColliders.isNotEmpty()) {
      val meshOriginY = y + min(config.stepHeight + 0.02, config.eyeHeight * 0.45)
      val hit = raycastInternal(
        x, meshOriginY, z, 0.0, 1.0, 0.0,
        1e-5, 20.0, WalkthroughRayFilter.SOLID, includeBoxes = false,
      )
      if (hit != null) {
        val clearance = max(0.0, hit.pointY - y)
        if (clearance < best) best = clearance
      }
    }
    return best
  }

  private fun hasStandingHeadroom(): Boolean =
    measureHeadroom(pose.x, pose.y, pose.z) >= config.eyeHeight + 0.12

  private fun checkAutoOpenDoors() {
    val s = session ?: return
    if (!config.autoOpenDoors) return
    val r2 = config.doorOpenRadius * config.doorOpenRadius
    for (c in colliders) {
      if (!c.isDoor || c.nodeIndex < 0 || openedDoors.contains(c.nodeIndex)) continue
      val b = worldBounds(c)
      val cx = (b[0] + b[3]) * 0.5
      val cz = (b[2] + b[5]) * 0.5
      val dx = pose.x - cx
      val dz = pose.z - cz
      if (dx * dx + dz * dz <= r2) {
        openedDoors.add(c.nodeIndex)
        s.dispatchSelect(c.nodeIndex)
      }
    }
    for (mc in meshColliders) {
      if (!mc.isDoor || mc.nodeIndex < 0 || openedDoors.contains(mc.nodeIndex)) continue
      val lb = mc.bvh.localBounds ?: continue
      val wb = MirrorOccMath.transformAabb(lb, liveWorldMatrix(mc)) ?: continue
      val cx = (wb[0] + wb[3]) * 0.5
      val cz = (wb[2] + wb[5]) * 0.5
      val dx = pose.x - cx
      val dz = pose.z - cz
      if (dx * dx + dz * dz <= r2) {
        openedDoors.add(mc.nodeIndex)
        s.dispatchSelect(mc.nodeIndex)
      }
    }
  }

  private fun rayAABB(origin: DoubleArray, dir: DoubleArray, b: DoubleArray): Double? {
    var tmin = 0.0
    var tmax = Double.POSITIVE_INFINITY
    for (i in 0 until 3) {
      val d = dir[i]
      if (abs(d) < 1e-9) {
        if (origin[i] < b[i] || origin[i] > b[i + 3]) return null
      } else {
        val inv = 1.0 / d
        var t1 = (b[i] - origin[i]) * inv
        var t2 = (b[i + 3] - origin[i]) * inv
        if (t1 > t2) {
          val tmp = t1
          t1 = t2
          t2 = tmp
        }
        tmin = max(tmin, t1)
        tmax = min(tmax, t2)
        if (tmin > tmax) return null
      }
    }
    return tmin
  }

  companion object {
    const val DEFAULT_COLLISION_MAX_MESH_TRIS = 10_000
    const val DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS = 250_000
    private const val WALKABLE_NORMAL_Y = 0.65
    private val HORIZ_PROBE_DIRS = doubleArrayOf(
      1.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, -1.0,
      0.7071067811865476, 0.7071067811865476,
      -0.7071067811865476, 0.7071067811865476,
      0.7071067811865476, -0.7071067811865476,
      -0.7071067811865476, -0.7071067811865476,
    )
    private val CONTINUOUS_ACTIONS = listOf(
      WalkthroughAction.FORWARD,
      WalkthroughAction.BACKWARD,
      WalkthroughAction.STRAFE_LEFT,
      WalkthroughAction.STRAFE_RIGHT,
      WalkthroughAction.TURN_LEFT,
      WalkthroughAction.TURN_RIGHT,
      WalkthroughAction.LOOK_UP,
      WalkthroughAction.LOOK_DOWN,
      WalkthroughAction.FLY_UP,
      WalkthroughAction.FLY_DOWN,
      WalkthroughAction.SPRINT,
      WalkthroughAction.CROUCH_HOLD,
    )

    private fun clampTurnSpeed(raw: Double): Double =
      if (raw.isFinite()) max(15.0, min(360.0, raw)) else 85.0

    private fun parseArrowKeysMode(raw: String?): WalkthroughArrowKeysMode =
      when (raw?.trim()?.lowercase(Locale.US)) {
        "look" -> WalkthroughArrowKeysMode.LOOK
        "strafe" -> WalkthroughArrowKeysMode.STRAFE
        else -> WalkthroughArrowKeysMode.TURN
      }

    private fun parseTurnSpeedDeg(raw: String?): Double {
      var s = raw?.filter { !it.isWhitespace() }?.lowercase(Locale.US) ?: return 85.0
      if (s.isEmpty()) return 85.0
      s =
        when {
          s.endsWith("deg/s") -> s.dropLast(5)
          s.endsWith("dps") -> s.dropLast(3)
          s.endsWith("deg") -> s.dropLast(3)
          else -> s
        }
      val v = s.toDoubleOrNull() ?: return 85.0
      return clampTurnSpeed(v)
    }

    private fun presetKeyBindings(
      mode: WalkthroughArrowKeysMode
    ): Map<WalkthroughAction, List<String>> =
      mapOf(
        WalkthroughAction.FORWARD to
          if (mode == WalkthroughArrowKeysMode.LOOK) listOf("KeyW") else listOf("KeyW", "ArrowUp"),
        WalkthroughAction.BACKWARD to
          if (mode == WalkthroughArrowKeysMode.LOOK) listOf("KeyS") else listOf("KeyS", "ArrowDown"),
        WalkthroughAction.STRAFE_LEFT to
          if (mode == WalkthroughArrowKeysMode.STRAFE) listOf("KeyA", "ArrowLeft") else listOf("KeyA"),
        WalkthroughAction.STRAFE_RIGHT to
          if (mode == WalkthroughArrowKeysMode.STRAFE) listOf("KeyD", "ArrowRight") else listOf("KeyD"),
        WalkthroughAction.TURN_LEFT to
          if (mode == WalkthroughArrowKeysMode.STRAFE) emptyList() else listOf("ArrowLeft"),
        WalkthroughAction.TURN_RIGHT to
          if (mode == WalkthroughArrowKeysMode.STRAFE) emptyList() else listOf("ArrowRight"),
        WalkthroughAction.LOOK_UP to
          if (mode == WalkthroughArrowKeysMode.LOOK) listOf("ArrowUp", "PageUp") else listOf("PageUp"),
        WalkthroughAction.LOOK_DOWN to
          if (mode == WalkthroughArrowKeysMode.LOOK) listOf("ArrowDown", "PageDown") else listOf("PageDown"),
        WalkthroughAction.LEVEL_PITCH to listOf("Home"),
        WalkthroughAction.SPRINT to listOf("ShiftLeft", "ShiftRight"),
        WalkthroughAction.JUMP to listOf("Space"),
        WalkthroughAction.CROUCH to listOf("KeyC"),
        WalkthroughAction.CROUCH_HOLD to listOf("ControlLeft", "ControlRight"),
        WalkthroughAction.FLY_TOGGLE to listOf("KeyF"),
        WalkthroughAction.FLY_UP to listOf("Space", "KeyE"),
        WalkthroughAction.FLY_DOWN to listOf("ControlLeft", "ControlRight", "KeyQ"),
        WalkthroughAction.INTERACT to listOf("KeyE"),
        WalkthroughAction.POINTER_LOCK to listOf("KeyP"),
      )

    private fun canonicalKeyCode(raw: String): String {
      if (raw == " ") return "space"
      val s = raw.trim().lowercase(Locale.US)
      if (s.isEmpty()) return ""
      if (s == "ctrl") return "control"
      if (s == "option") return "alt"
      if (s.length == 1 && s[0] in 'a'..'z') return "key${s[0]}"
      return s
    }

    private fun keyMatches(pressedCanon: String, boundCanon: String): Boolean {
      if (pressedCanon == boundCanon) return true
      if ((pressedCanon == "shift" && (boundCanon == "shiftleft" || boundCanon == "shiftright")) ||
          (boundCanon == "shift" && (pressedCanon == "shiftleft" || pressedCanon == "shiftright"))) {
        return true
      }
      if ((pressedCanon == "control" &&
              (boundCanon == "controlleft" || boundCanon == "controlright")) ||
          (boundCanon == "control" &&
              (pressedCanon == "controlleft" || pressedCanon == "controlright"))) {
        return true
      }
      if ((pressedCanon == "alt" && (boundCanon == "altleft" || boundCanon == "altright")) ||
          (boundCanon == "alt" && (pressedCanon == "altleft" || pressedCanon == "altright"))) {
        return true
      }
      return false
    }
  }
}
