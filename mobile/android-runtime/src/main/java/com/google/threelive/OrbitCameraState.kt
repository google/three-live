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

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan

/**
 * Camera options using the same strings as the `<three-live>` attributes (`camera-orbit`,
 * `camera-target`, `min-camera-orbit`, `max-camera-orbit`, `field-of-view`, `rotation-per-second`).
 * `null` keeps the default. Orbit `phi` is the polar angle from +Y (`90deg` = level), like
 * `<model-viewer>`.
 */
class ThreeLiveCameraOptions private constructor(
  val cameraOrbit: String?,
  val cameraTarget: String?,
  val minCameraOrbit: String?,
  val maxCameraOrbit: String?,
  val fieldOfView: String?,
  val cameraControls: Boolean,
  val autoRotate: Boolean,
  val autoRotateDelayMs: Long,
  val rotationPerSecond: String?,
  val distanceMode: String?,
  /**
   * `min-field-of-view` / `max-field-of-view` (`null` keeps the current limits; 12° / 30° by
   * default, like `<model-viewer>`).
   */
  val minFieldOfView: String?,
  val maxFieldOfView: String?,
  /** `zoom-sensitivity` multiplier for pinch and [OrbitCameraState.zoom] (`null` keeps the current value, 1). */
  val zoomSensitivity: Double?,
  /**
   * `orientation` (`"roll pitch yaw"`, radians unless `deg`) and `scale` (`"x y z"`), applied to
   * the model like `<model-viewer>` (scale, then a YXZ Euler rotation). `null` keeps identity.
   */
  val orientation: String?,
  val scale: String?,
  /** `pan-sensitivity` (`null` keeps the current value, 1), `disable-pan`, and `disable-zoom`. */
  val panSensitivity: Double?,
  val disablePan: Boolean,
  val disableZoom: Boolean,
  /** `skybox-height` (`"1.5m"`; `null` / `0` = no grounded skybox), see [GroundedSkybox]. */
  val skyboxHeight: String?,
  internal val explicitCameraControls: Boolean?,
  internal val explicitAutoRotate: Boolean?,
  internal val explicitDisablePan: Boolean?,
  internal val explicitDisableZoom: Boolean?,
) {
  constructor(
    cameraOrbit: String? = null,
    cameraTarget: String? = null,
    minCameraOrbit: String? = null,
    maxCameraOrbit: String? = null,
    fieldOfView: String? = null,
    cameraControls: Boolean? = null,
    autoRotate: Boolean? = null,
    autoRotateDelayMs: Long = 3000,
    rotationPerSecond: String? = null,
    distanceMode: String? = null,
    minFieldOfView: String? = null,
    maxFieldOfView: String? = null,
    zoomSensitivity: Double? = null,
    orientation: String? = null,
    scale: String? = null,
    panSensitivity: Double? = null,
    disablePan: Boolean? = null,
    disableZoom: Boolean? = null,
    skyboxHeight: String? = null,
  ) : this(
    cameraOrbit = cameraOrbit,
    cameraTarget = cameraTarget,
    minCameraOrbit = minCameraOrbit,
    maxCameraOrbit = maxCameraOrbit,
    fieldOfView = fieldOfView,
    cameraControls = cameraControls ?: true,
    autoRotate = autoRotate ?: false,
    autoRotateDelayMs = autoRotateDelayMs,
    rotationPerSecond = rotationPerSecond,
    distanceMode = distanceMode,
    minFieldOfView = minFieldOfView,
    maxFieldOfView = maxFieldOfView,
    zoomSensitivity = zoomSensitivity,
    orientation = orientation,
    scale = scale,
    panSensitivity = panSensitivity,
    disablePan = disablePan ?: false,
    disableZoom = disableZoom ?: false,
    skyboxHeight = skyboxHeight,
    explicitCameraControls = cameraControls,
    explicitAutoRotate = autoRotate,
    explicitDisablePan = disablePan,
    explicitDisableZoom = disableZoom,
  )

  /**
   * Returns a copy with the given fields replaced. Passing any of [cameraControls], [autoRotate],
   * [disablePan] or [disableZoom] (even with the current value) marks that field as explicitly set
   * by the host, so it overrides scene defaults in [ThreeLiveSceneCameraOptions.applyAsDefaults]
   * — matching iOS `XRCameraOptions`, where any assignment marks the field explicit. Omitted (`null`)
   * booleans keep both their value and explicit state.
   */
  fun copy(
    cameraOrbit: String? = this.cameraOrbit,
    cameraTarget: String? = this.cameraTarget,
    minCameraOrbit: String? = this.minCameraOrbit,
    maxCameraOrbit: String? = this.maxCameraOrbit,
    fieldOfView: String? = this.fieldOfView,
    cameraControls: Boolean? = null,
    autoRotate: Boolean? = null,
    autoRotateDelayMs: Long = this.autoRotateDelayMs,
    rotationPerSecond: String? = this.rotationPerSecond,
    distanceMode: String? = this.distanceMode,
    minFieldOfView: String? = this.minFieldOfView,
    maxFieldOfView: String? = this.maxFieldOfView,
    zoomSensitivity: Double? = this.zoomSensitivity,
    orientation: String? = this.orientation,
    scale: String? = this.scale,
    panSensitivity: Double? = this.panSensitivity,
    disablePan: Boolean? = null,
    disableZoom: Boolean? = null,
    skyboxHeight: String? = this.skyboxHeight,
  ): ThreeLiveCameraOptions =
    ThreeLiveCameraOptions(
      cameraOrbit = cameraOrbit,
      cameraTarget = cameraTarget,
      minCameraOrbit = minCameraOrbit,
      maxCameraOrbit = maxCameraOrbit,
      fieldOfView = fieldOfView,
      cameraControls = cameraControls ?: this.cameraControls,
      autoRotate = autoRotate ?: this.autoRotate,
      autoRotateDelayMs = autoRotateDelayMs,
      rotationPerSecond = rotationPerSecond,
      distanceMode = distanceMode,
      minFieldOfView = minFieldOfView,
      maxFieldOfView = maxFieldOfView,
      zoomSensitivity = zoomSensitivity,
      orientation = orientation,
      scale = scale,
      panSensitivity = panSensitivity,
      disablePan = disablePan ?: this.disablePan,
      disableZoom = disableZoom ?: this.disableZoom,
      skyboxHeight = skyboxHeight,
      explicitCameraControls = cameraControls ?: this.explicitCameraControls,
      explicitAutoRotate = autoRotate ?: this.explicitAutoRotate,
      explicitDisablePan = disablePan ?: this.explicitDisablePan,
      explicitDisableZoom = disableZoom ?: this.explicitDisableZoom,
    )

  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is ThreeLiveCameraOptions) return false
    return cameraOrbit == other.cameraOrbit &&
      cameraTarget == other.cameraTarget &&
      minCameraOrbit == other.minCameraOrbit &&
      maxCameraOrbit == other.maxCameraOrbit &&
      fieldOfView == other.fieldOfView &&
      cameraControls == other.cameraControls &&
      autoRotate == other.autoRotate &&
      autoRotateDelayMs == other.autoRotateDelayMs &&
      rotationPerSecond == other.rotationPerSecond &&
      distanceMode == other.distanceMode &&
      minFieldOfView == other.minFieldOfView &&
      maxFieldOfView == other.maxFieldOfView &&
      zoomSensitivity == other.zoomSensitivity &&
      orientation == other.orientation &&
      scale == other.scale &&
      panSensitivity == other.panSensitivity &&
      disablePan == other.disablePan &&
      disableZoom == other.disableZoom &&
      skyboxHeight == other.skyboxHeight
  }

  override fun hashCode(): Int {
    var result = cameraOrbit?.hashCode() ?: 0
    result = 31 * result + (cameraTarget?.hashCode() ?: 0)
    result = 31 * result + (minCameraOrbit?.hashCode() ?: 0)
    result = 31 * result + (maxCameraOrbit?.hashCode() ?: 0)
    result = 31 * result + (fieldOfView?.hashCode() ?: 0)
    result = 31 * result + cameraControls.hashCode()
    result = 31 * result + autoRotate.hashCode()
    result = 31 * result + autoRotateDelayMs.hashCode()
    result = 31 * result + (rotationPerSecond?.hashCode() ?: 0)
    result = 31 * result + (distanceMode?.hashCode() ?: 0)
    result = 31 * result + (minFieldOfView?.hashCode() ?: 0)
    result = 31 * result + (maxFieldOfView?.hashCode() ?: 0)
    result = 31 * result + (zoomSensitivity?.hashCode() ?: 0)
    result = 31 * result + (orientation?.hashCode() ?: 0)
    result = 31 * result + (scale?.hashCode() ?: 0)
    result = 31 * result + (panSensitivity?.hashCode() ?: 0)
    result = 31 * result + disablePan.hashCode()
    result = 31 * result + disableZoom.hashCode()
    result = 31 * result + (skyboxHeight?.hashCode() ?: 0)
    return result
  }

  override fun toString(): String =
    "ThreeLiveCameraOptions(cameraOrbit=$cameraOrbit, cameraTarget=$cameraTarget, " +
      "minCameraOrbit=$minCameraOrbit, maxCameraOrbit=$maxCameraOrbit, " +
      "cameraControls=$cameraControls, autoRotate=$autoRotate, " +
      "rotationPerSecond=$rotationPerSecond, disablePan=$disablePan, disableZoom=$disableZoom)"
}

/**
 * Scene-authored camera option defaults parsed from glTF
 * `scenes[scene].extras.threeLive.cameraOptions` (e.g. lowered from `THREE.OrbitControls`).
 * Explicit host [ThreeLiveCameraOptions] take precedence over these defaults.
 */
data class ThreeLiveSceneCameraOptions(
  val cameraTarget: String? = null,
  val minCameraOrbit: String? = null,
  val maxCameraOrbit: String? = null,
  val autoRotate: Boolean? = null,
  val rotationPerSecond: String? = null,
  val cameraControls: Boolean? = null,
  val disablePan: Boolean? = null,
  val disableZoom: Boolean? = null,
  val cameraOrbit: String? = null,
  val fieldOfView: String? = null,
  val minFieldOfView: String? = null,
  val maxFieldOfView: String? = null,
) {
  /** Converts scene defaults into standalone [ThreeLiveCameraOptions]. */
  fun toCameraOptions(): ThreeLiveCameraOptions =
    ThreeLiveCameraOptions(
      cameraOrbit = cameraOrbit,
      cameraTarget = cameraTarget,
      minCameraOrbit = minCameraOrbit,
      maxCameraOrbit = maxCameraOrbit,
      fieldOfView = fieldOfView,
      cameraControls = cameraControls ?: true,
      autoRotate = autoRotate ?: false,
      rotationPerSecond = rotationPerSecond,
      minFieldOfView = minFieldOfView,
      maxFieldOfView = maxFieldOfView,
      disablePan = disablePan ?: false,
      disableZoom = disableZoom ?: false,
    )

  /**
   * Applies these scene defaults underneath optional [host] options: when [host] is `null`, every
   * scene default applies; when [host] is provided, only explicitly set host fields override scene
   * defaults, while unset string and boolean fields inherit scene defaults.
   */
  fun applyAsDefaults(host: ThreeLiveCameraOptions?): ThreeLiveCameraOptions {
    if (host == null) return toCameraOptions()
    return ThreeLiveCameraOptions(
      cameraOrbit = host.cameraOrbit ?: cameraOrbit,
      cameraTarget = host.cameraTarget ?: cameraTarget,
      minCameraOrbit = host.minCameraOrbit ?: minCameraOrbit,
      maxCameraOrbit = host.maxCameraOrbit ?: maxCameraOrbit,
      fieldOfView = host.fieldOfView ?: fieldOfView,
      cameraControls = host.explicitCameraControls ?: cameraControls ?: host.cameraControls,
      autoRotate = host.explicitAutoRotate ?: autoRotate ?: host.autoRotate,
      autoRotateDelayMs = host.autoRotateDelayMs,
      rotationPerSecond = host.rotationPerSecond ?: rotationPerSecond,
      distanceMode = host.distanceMode,
      minFieldOfView = host.minFieldOfView ?: minFieldOfView,
      maxFieldOfView = host.maxFieldOfView ?: maxFieldOfView,
      zoomSensitivity = host.zoomSensitivity,
      orientation = host.orientation,
      scale = host.scale,
      panSensitivity = host.panSensitivity,
      disablePan = host.explicitDisablePan ?: disablePan ?: host.disablePan,
      disableZoom = host.explicitDisableZoom ?: disableZoom ?: host.disableZoom,
      skyboxHeight = host.skyboxHeight,
    )
  }
}

/** The `camera-change` detail: the same fields and rounding as the web viewer. */
data class ThreeLiveCameraChange(
  /** Azimuth in whole degrees, 0..359. */
  val theta: Int,
  /** Polar angle from +Y in whole degrees (`90` = level), like the web viewer and `<model-viewer>`. */
  val phi: Int,
  /** `idealDistance / distance` (the web viewer's zoom), rounded to 0.01. */
  val zoom: Double,
  /** Distance to the target in meters, rounded to 0.01. */
  val distance: Double,
) {
  /** The value as a `camera-orbit` string (`"θdeg φdeg rm"`). */
  val orbit: String
    get() = "${theta}deg ${phi}deg ${distance}m"
}

/**
 * Pure orbit-camera model matching the web `ThreeView` camera: azimuth θ and elevation φ around a
 * target, smoothed toward drag / pinch targets, with orbit limits, a turntable auto-rotate that
 * spins the model (not the camera) about the camera target, and change reporting at 1° / 0.02 zoom
 * granularity. Defaults are `<model-viewer>`'s: `camera-orbit="0deg 75deg 105%"`,
 * `field-of-view="30deg"` and `rotation-per-second="auto"` (π/32 rad/s), where 100% is the ideal
 * distance `boundsRadius / sin(fov / 2)` ([idealDistance]).
 *
 * Renderers own one instance, feed it input and [step] it every frame, then read [eye] / [target].
 */
class OrbitCameraState {
  /** Scene bounding-sphere center (used when no `camera-target` is set). */
  var boundsCenter: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0)
    private set

  /** Scene bounding-sphere radius (drives default distance and zoom limits). */
  var boundsRadius: Double = 1.0
    private set

  /**
   * Width / height aspect that frames the loaded model without horizontal clipping
   * (`<model-viewer>` `ModelScene.idealAspect`), used by [effectiveFieldOfViewDeg].
   */
  var idealAspect: Double = 1.0
    private set

  /**
   * Vertical field of view in degrees (`<model-viewer>`'s default `30`), clamped to
   * [minimumFieldOfViewDeg]..[maximumFieldOfViewDeg].
   */
  var fieldOfViewDeg: Double = DEFAULT_FOV_DEG
    private set

  /** `min-field-of-view` in degrees (`<model-viewer>`'s `12` when unset). */
  var minimumFieldOfViewDeg: Double = DEFAULT_MIN_FOV_DEG
    private set

  /**
   * `max-field-of-view` in degrees. Unset (`auto`) it is the framed default `30`, like
   * `<model-viewer>`; [effectiveFieldOfViewDeg] widens it on narrow viewports by [idealAspect].
   */
  var maximumFieldOfViewDeg: Double = DEFAULT_FOV_DEG
    private set

  /**
   * Configured, unadjusted framing FOV in degrees (`<model-viewer>` `ModelScene.framedFoVDeg`),
   * used for [idealDistance] and `computeIdealAspect`.
   */
  var framedFieldOfViewDeg: Double = DEFAULT_FOV_DEG
    private set

  /** `zoom-sensitivity` (default 1). */
  var zoomSensitivity: Double = 1.0
    private set

  /**
   * Distance framing mode: `"auto"` / `"relative"` (default distance `1.05 × boundsRadius / sin(fov
   * / 2)`, like `<model-viewer>`) or `"absolute"` (`3.0m`, also the 100% reference for `%` radii and
   * zoom).
   */
  var distanceMode: String = "auto"
    private set

  /** Whether drag / pinch input moves the camera. */
  var interactive: Boolean = true

  /** Current (smoothed) azimuth, elevation and distance. */
  var theta: Double = DEFAULT_THETA
    private set

  var phi: Double = DEFAULT_PHI
    private set

  var distance: Double = DEFAULT_DISTANCE
    private set

  /**
   * Turntable rotation of the model around the vertical axis through [turntablePivot] (the camera
   * target), radians.
   */
  var turntableRad: Double = 0.0
    private set

  /** `orientation` as (roll, pitch, yaw) radians and `scale` per axis. */
  var modelOrientation: DoubleArray = doubleArrayOf(0.0, 0.0, 0.0)
    private set

  var modelScale: DoubleArray = doubleArrayOf(1.0, 1.0, 1.0)
    private set

  /** `pan-sensitivity` (default 1), `disable-pan`, and `disable-zoom`. */
  var panSensitivity: Double = 1.0
    private set

  var disablePan: Boolean = false
    private set

  var disableZoom: Boolean = false
    private set

  /** `skybox-height` in meters (0 = no grounded skybox). */
  var skyboxHeight: Double = 0.0
    private set

  /** Untransformed bounds from [setBounds]; [boundsCenter] / [boundsRadius] include the transform. */
  private var rawBoundsCenter = doubleArrayOf(0.0, 0.0, 0.0)
  private var rawBoundsRadius = 1.0
  private var hasExplicitMaxFieldOfView = false

  private var targetTheta = DEFAULT_THETA
  private var targetPhi = DEFAULT_PHI
  private var targetDistance = DEFAULT_DISTANCE
  private var customTarget: DoubleArray? = null
  private var initialCustomTarget: DoubleArray? = null
  private var followTarget: DoubleArray? = null
  /** Follow framing (`phi` radians, distance) kept across [applyOptions]. */
  private var followFrame: DoubleArray? = null

  private var minTheta = Double.NEGATIVE_INFINITY
  private var maxTheta = Double.POSITIVE_INFINITY
  private var minPhi = -PHI_LIMIT
  private var maxPhi = PHI_LIMIT
  private var minDistance: Double? = null
  private var maxDistance: Double? = null

  private var autoRotate = false
  private var autoRotateSpeed = DEFAULT_ROTATION_SPEED
  private var autoRotateDelayMs = 3000L
  private var lastInteractionMs = Long.MIN_VALUE / 2

  private var initialTheta: Double? = null
  private var initialPhi: Double? = null
  private var initialDistance: Double? = null
  /**
   * `camera-orbit` radius as a percentage of [idealDistance] (`"200%"`); an `auto` radius leaves
   * both this and [initialDistance] `null` (the default distance).
   */
  private var initialDistancePercent: Double? = null

  private var lastTheta = Int.MIN_VALUE
  private var lastPhi = Int.MIN_VALUE
  private var lastZoom = Double.NaN

  /** Resets all camera state, framing, limits, and targets back to initial defaults. */
  fun reset() {
    rawBoundsCenter = doubleArrayOf(0.0, 0.0, 0.0)
    rawBoundsRadius = 1.0
    boundsCenter = doubleArrayOf(0.0, 0.0, 0.0)
    boundsRadius = 1.0
    idealAspect = 1.0
    fieldOfViewDeg = DEFAULT_FOV_DEG
    minimumFieldOfViewDeg = DEFAULT_MIN_FOV_DEG
    maximumFieldOfViewDeg = DEFAULT_FOV_DEG
    framedFieldOfViewDeg = DEFAULT_FOV_DEG
    hasExplicitMaxFieldOfView = false
    zoomSensitivity = 1.0
    distanceMode = "auto"
    interactive = true
    theta = DEFAULT_THETA
    phi = DEFAULT_PHI
    distance = DEFAULT_DISTANCE
    turntableRad = 0.0
    modelOrientation = doubleArrayOf(0.0, 0.0, 0.0)
    modelScale = doubleArrayOf(1.0, 1.0, 1.0)
    panSensitivity = 1.0
    disablePan = false
    disableZoom = false
    skyboxHeight = 0.0
    targetTheta = DEFAULT_THETA
    targetPhi = DEFAULT_PHI
    targetDistance = DEFAULT_DISTANCE
    customTarget = null
    initialCustomTarget = null
    followTarget = null
    followFrame = null
    minTheta = Double.NEGATIVE_INFINITY
    maxTheta = Double.POSITIVE_INFINITY
    minPhi = -PHI_LIMIT
    maxPhi = PHI_LIMIT
    minDistance = null
    maxDistance = null
    autoRotate = false
    autoRotateSpeed = DEFAULT_ROTATION_SPEED
    autoRotateDelayMs = 3000L
    lastInteractionMs = Long.MIN_VALUE / 2
    initialTheta = null
    initialPhi = null
    initialDistance = null
    initialDistancePercent = null
    lastTheta = Int.MIN_VALUE
    lastPhi = Int.MIN_VALUE
    lastZoom = Double.NaN
  }

  /** Resets the camera pose to the active authored/default framing and target. */
  fun resetCamera() {
    followTarget = null
    followFrame = null
    turntableRad = 0.0
    customTarget = initialCustomTarget?.copyOf()
    fieldOfViewDeg = framedFieldOfViewDeg.coerceIn(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    targetTheta = clampTheta(initialTheta ?: DEFAULT_THETA)
    targetPhi = clampPhi(initialPhi ?: DEFAULT_PHI)
    targetDistance = clampDistance(resolvedInitialDistance)
    snap()
  }

  /** Applies every option; orbit strings follow the `<three-live>` attribute grammar. */
  fun applyOptions(options: ThreeLiveCameraOptions) {
    interactive = options.cameraControls
    autoRotate = options.autoRotate
    if (!options.autoRotate) {
      turntableRad = 0.0
    }
    autoRotateDelayMs = max(0L, options.autoRotateDelayMs)
    autoRotateSpeed = parseRotationPerSecond(options.rotationPerSecond)
    val fovAuto = options.fieldOfView?.trim()?.equals("auto", ignoreCase = true) == true
    val parsedFov = parseFieldOfView(options.fieldOfView)
    if (fovAuto) {
      framedFieldOfViewDeg = DEFAULT_FOV_DEG
    } else {
      parsedFov?.let { framedFieldOfViewDeg = it.coerceIn(1.0, 179.0) }
    }
    options.zoomSensitivity?.takeIf { it.isFinite() && it >= 0.0 }?.let { zoomSensitivity = it }
    options.panSensitivity?.takeIf { it.isFinite() && it >= 0.0 }?.let { panSensitivity = it }
    disablePan = options.disablePan
    disableZoom = options.disableZoom
    skyboxHeight = options.skyboxHeight?.trim()?.let { parseMeters(it) }?.coerceAtLeast(0.0) ?: 0.0
    modelOrientation = parseOrientation(options.orientation)
    modelScale = parseScale(options.scale)
    // Like `<model-viewer>`, a new transform updates the bounds but does not re-frame.
    updateTransformedBounds()
    // Limits persist across partial option updates; only set values (or "auto") change them.
    if (options.minFieldOfView?.trim()?.equals("auto", ignoreCase = true) == true) {
      minimumFieldOfViewDeg = DEFAULT_MIN_FOV_DEG
    } else {
      parseFieldOfView(options.minFieldOfView)?.let { minimumFieldOfViewDeg = it.coerceIn(1.0, 179.0) }
    }
    if (options.maxFieldOfView?.trim()?.equals("auto", ignoreCase = true) == true) {
      hasExplicitMaxFieldOfView = false
    } else {
      parseFieldOfView(options.maxFieldOfView)?.let {
        hasExplicitMaxFieldOfView = true
        maximumFieldOfViewDeg = it.coerceIn(1.0, 179.0)
      }
    }
    if (!hasExplicitMaxFieldOfView) {
      maximumFieldOfViewDeg = maxOf(DEFAULT_FOV_DEG, framedFieldOfViewDeg)
    }
    maximumFieldOfViewDeg = maxOf(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    val baseFov = if (fovAuto || parsedFov != null) framedFieldOfViewDeg else fieldOfViewDeg
    fieldOfViewDeg = baseFov.coerceIn(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    distanceMode =
      options.distanceMode?.trim()?.lowercase()?.takeIf {
        it == "absolute" || it == "relative" || it == "auto"
      } ?: "auto"
    initialCustomTarget = parseCameraTarget(options.cameraTarget)
    customTarget = initialCustomTarget?.copyOf()
    applyOrbitLimits(options.minCameraOrbit, options.maxCameraOrbit)
    applyCameraOrbit(options.cameraOrbit)
    // A sim follow camera keeps its framing when host camera options change.
    followFrame?.let { f ->
      targetPhi = clampPhi(f[0])
      targetDistance = f[1]
      autoRotate = false
      turntableRad = 0.0
    }
  }

  /**
   * The 100% framing distance (`<model-viewer>` idealCameraDistance): `boundsRadius / sin(fov / 2)`,
   * or `3.0m` when `distanceMode == "absolute"`. `%` radii and zoom are relative to it.
   */
  val idealDistance: Double
    get() =
      if (distanceMode == "absolute") DEFAULT_DISTANCE
      else framingRadius / max(0.1, sin(Math.toRadians(framedFieldOfViewDeg) / 2))

  /**
   * Radius of a sphere about the camera target that encloses the bounds (`<model-viewer>` measures
   * its framing sphere about the target): `boundsRadius + |camera-target − boundsCenter|`, an upper
   * bound of the exact vertex radius, or [boundsRadius] without a `camera-target`.
   */
  val framingRadius: Double
    get() {
      val t = customTarget ?: return boundsRadius
      val dx = t[0] - boundsCenter[0]
      val dy = t[1] - boundsCenter[1]
      val dz = t[2] - boundsCenter[2]
      return boundsRadius + Math.sqrt(dx * dx + dy * dy + dz * dz)
    }

  /** The default distance: `105%` of [idealDistance] (`3.0m` when `"absolute"`). */
  val defaultDistance: Double
    get() =
      if (distanceMode == "absolute") DEFAULT_DISTANCE
      else idealDistance * DEFAULT_RADIUS_PERCENT / 100.0

  /** The authored `camera-orbit` radius (meters or `%` of [idealDistance]), else the default. */
  private val resolvedInitialDistance: Double
    get() =
      initialDistance
        ?: initialDistancePercent?.let { idealDistance * it / 100.0 }
        ?: defaultDistance

  /**
   * Sets the scene bounds after a model loads and frames it like the web viewer: the initial orbit
   * radius (if any), else `105%` of [idealDistance], else `3.0m` when `distanceMode == "absolute"`,
   * snapping the smoothed state. Pass [idealAspect] from [GltfSceneIndex.computeIdealAspect] or
   * [computeIdealAspect] to widen the vertical field of view on narrow viewports like
   * `<model-viewer>`.
   */
  @JvmOverloads
  fun setBounds(center: DoubleArray, radius: Double, idealAspect: Double = 1.0) {
    if (center.size >= 3 && center.all { it.isFinite() }) {
      rawBoundsCenter = doubleArrayOf(center[0], center[1], center[2])
    }
    rawBoundsRadius = if (radius.isFinite() && radius > 1e-6) radius else 1.0
    updateTransformedBounds()
    this.idealAspect = if (idealAspect.isFinite() && idealAspect > 0.0) idealAspect else 1.0
    turntableRad = 0.0
    targetTheta = clampTheta(initialTheta ?: targetTheta)
    targetPhi = clampPhi(initialPhi ?: targetPhi)
    targetDistance = clampDistance(resolvedInitialDistance)
    snap()
  }

  /**
   * Sets `<model-viewer>`'s `idealAspect` (width / height) for narrow-viewport vertical FOV
   * widening; non-finite or non-positive values fall back to `1.0`.
   */
  fun setIdealAspect(value: Double) {
    idealAspect = if (value.isFinite() && value > 0.0) value else 1.0
  }

  /** Whether an explicit `camera-target` is active. */
  val hasCustomTarget: Boolean
    get() = customTarget != null

  /**
   * Vertical field of view (degrees) widened for a viewport of [aspect] (width / height) so the
   * framed model is not clipped horizontally, matching `<model-viewer>` `ModelScene.adjustedFoV`
   * and the web viewer (`adjustFovDeg`):
   * `2 * atan(tan(fieldOfViewDeg / 2) * max(1, idealAspect / aspect))`, capped only at `179°` to
   * avoid singular projection matrices. [minimumFieldOfViewDeg] stays un-widened.
   */
  fun effectiveFieldOfViewDeg(aspect: Double): Double =
    adjustedFieldOfViewDeg(fieldOfViewDeg, aspect)
      .coerceIn(minimumFieldOfViewDeg, effectiveMaximumFieldOfViewDeg(aspect))

  /** [maximumFieldOfViewDeg] widened for a narrow viewport of [aspect] (width / height). */
  fun effectiveMaximumFieldOfViewDeg(aspect: Double): Double =
    maxOf(minimumFieldOfViewDeg, adjustedFieldOfViewDeg(maximumFieldOfViewDeg, aspect))

  private fun adjustedFieldOfViewDeg(fovDeg: Double, aspect: Double): Double {
    val a = if (aspect.isFinite() && aspect > 0.0) max(0.01, aspect) else 1.0
    val ideal = if (idealAspect.isFinite() && idealAspect > 0.0) idealAspect else 1.0
    val clamped = fovDeg.coerceIn(1.0, 179.0)
    val scale = max(1.0, ideal / a)
    if (scale <= 1.0) return clamped
    val vertical = tan(Math.toRadians(clamped) / 2.0) * scale
    return min(179.0, 2.0 * Math.toDegrees(atan(vertical)))
  }

  /** Jumps the smoothed state to the targets (no easing). */
  fun snap() {
    theta = targetTheta
    phi = targetPhi
    distance = targetDistance
  }

  /** Orbit drag by a pointer delta in pixels (0.008 rad / px, as on web). */
  fun drag(dxPx: Double, dyPx: Double, nowMs: Long) {
    if (!interactive || !dxPx.isFinite() || !dyPx.isFinite()) return
    lastInteractionMs = nowMs
    targetTheta = clampTheta(targetTheta - dxPx * DRAG_RAD_PER_PX)
    targetPhi = clampPhi(targetPhi + dyPx * DRAG_RAD_PER_PX)
  }

  /** Pinch zoom: a [scaleFactor] above 1 (fingers apart) moves the camera closer. No-op with [disableZoom]. */
  fun pinch(scaleFactor: Double, nowMs: Long) {
    if (!interactive || disableZoom || !scaleFactor.isFinite() || scaleFactor <= 0.0) return
    lastInteractionMs = nowMs
    targetDistance = clampDistance(targetDistance / scaleFactor.pow(zoomSensitivity))
  }

  /** `<model-viewer>` `zoom(keyPresses)`: each step moves 10% closer (negative zooms out). */
  fun zoom(steps: Double, nowMs: Long) {
    if (!interactive || disableZoom || !steps.isFinite() || steps == 0.0) return
    lastInteractionMs = nowMs
    targetDistance =
      clampDistance(targetDistance * (if (steps > 0) 0.9 else 1.1).pow(abs(steps) * zoomSensitivity))
  }

  /** Marks user interaction (e.g. a tap) so auto-rotate pauses for its delay. */
  fun touch(nowMs: Long) {
    lastInteractionMs = nowMs
  }

  /**
   * Incrementally orbits/zooms the target camera (matching Web `ThreeJsView.nudgeCamera` and iOS
   * `XROrbitCameraState.nudgeOrbit`). [dPhiDeg] is a polar-angle delta from +Y (negative pitches
   * higher above the horizon). Respects [interactive] and [disableZoom].
   */
  @JvmOverloads
  fun nudgeOrbit(
    dThetaDeg: Double,
    dPhiDeg: Double,
    distanceScale: Double = 1.0,
    nowMs: Long,
  ) {
    if (!interactive) return
    var moved = false
    if (dThetaDeg.isFinite() && dThetaDeg != 0.0) {
      targetTheta = clampTheta(targetTheta + Math.toRadians(dThetaDeg))
      moved = true
    }
    if (dPhiDeg.isFinite() && dPhiDeg != 0.0) {
      // `phi` is elevation (90° − polar), so decreasing polar raises elevation.
      targetPhi = clampPhi(targetPhi - Math.toRadians(dPhiDeg))
      moved = true
    }
    if (!disableZoom && distanceScale.isFinite() && distanceScale > 0.0 && distanceScale != 1.0) {
      targetDistance = clampDistance(targetDistance * distanceScale)
      moved = true
    }
    if (moved) lastInteractionMs = nowMs
  }

  /**
   * Advances smooth Orbit keyboard pan ([panRight] +1 = right, [panUp] +1 = up) and multiplicative
   * dolly ([dollyIn] +1 = closer) for [dtSeconds] seconds. Respects [interactive], [disablePan],
   * [disableZoom], and orbit bounds/limits.
   */
  @JvmOverloads
  fun stepKeyboardOrbit(
    panRight: Double,
    panUp: Double,
    dollyIn: Double,
    dtSeconds: Double,
    viewHeightPx: Double = 600.0,
    nowMs: Long,
  ): Boolean {
    if (!interactive || !dtSeconds.isFinite() || dtSeconds <= 0.0) return false
    val dt = dtSeconds.coerceAtMost(0.1)
    var moved = false
    val pr = if (panRight.isFinite()) panRight else 0.0
    val pu = if (panUp.isFinite()) panUp else 0.0
    if (!disablePan && followTarget == null && (pr != 0.0 || pu != 0.0)) {
      val h = if (viewHeightPx.isFinite() && viewHeightPx > 0.0) viewHeightPx else 150.0
      val px = KEYBOARD_PAN_VIEW_FRAC_PER_SEC * h * dt
      pan(-pr * px, pu * px, h, nowMs)
      moved = true
    }
    if (!disableZoom && dollyIn.isFinite() && dollyIn != 0.0) {
      targetDistance = clampDistance(targetDistance * exp(-dollyIn * KEYBOARD_DOLLY_RATE_PER_SEC * dt))
      lastInteractionMs = nowMs
      moved = true
    }
    return moved
  }

  /**
   * `<model-viewer>` pan (two-finger drag): moves the target by a screen drag of [dxPx], [dyPx] in a
   * view [viewHeightPx] tall, clamped to the bounding sphere. No-op with [disablePan] or without
   * camera controls.
   */
  fun pan(dxPx: Double, dyPx: Double, viewHeightPx: Double, nowMs: Long) {
    if (!interactive || disablePan || followTarget != null || !dxPx.isFinite() || !dyPx.isFinite()) {
      return
    }
    lastInteractionMs = nowMs
    val h = if (viewHeightPx.isFinite() && viewHeightPx > 0) viewHeightPx else 150.0
    val k = distance * fieldOfViewDeg * PAN_SENSITIVITY * panSensitivity / h
    // `phi` is elevation here; `<model-viewer>` uses the polar angle (π/2 − phi).
    val cp = sin(phi)
    val sp = cos(phi)
    val st = sin(theta)
    val ct = cos(theta)
    val t = customTarget ?: boundsCenter
    val c = boundsCenter
    var vx = t[0] + (-ct * dxPx - cp * st * dyPx) * k - c[0]
    var vy = t[1] + sp * dyPx * k - c[1]
    var vz = t[2] + (st * dxPx - cp * ct * dyPx) * k - c[2]
    val len = Math.sqrt(vx * vx + vy * vy + vz * vz)
    if (len > boundsRadius) {
      val f = boundsRadius / len
      vx *= f
      vy *= f
      vz *= f
    }
    customTarget = doubleArrayOf(c[0] + vx, c[1] + vy, c[2] + vz)
  }

  private val scratchTurntable = FloatArray(16)
  private val scratchTransform = FloatArray(16)

  /** Column-major `orientation` / `scale` model matrix (scale, then YXZ Euler rotation). */
  fun modelTransformMatrix(out: FloatArray = FloatArray(16)): FloatArray =
    modelTransformMatrix(modelOrientation, modelScale, out)

  /** Model root matrix: the turntable applied after `orientation` / `scale`. */
  fun modelRootMatrix(out: FloatArray = FloatArray(16)): FloatArray {
    val t = turntableMatrix(scratchTurntable)
    val m = modelTransformMatrix(scratchTransform)
    for (col in 0 until 4) {
      for (row in 0 until 4) {
        var sum = 0f
        for (k in 0 until 4) sum += t[k * 4 + row] * m[col * 4 + k]
        out[col * 4 + row] = sum
      }
    }
    return out
  }

  private fun updateTransformedBounds() {
    val m = modelTransformMatrix(scratchTransform)
    val r = rawBoundsCenter
    boundsCenter =
      doubleArrayOf(
        (m[0] * r[0] + m[4] * r[1] + m[8] * r[2]).toDouble(),
        (m[1] * r[0] + m[5] * r[1] + m[9] * r[2]).toDouble(),
        (m[2] * r[0] + m[6] * r[1] + m[10] * r[2]).toDouble(),
      )
    val s = maxOf(abs(modelScale[0]), abs(modelScale[1]), abs(modelScale[2]))
    boundsRadius = max(1e-6, rawBoundsRadius * (if (s > 0) s else 1.0))
  }

  /**
   * Advances smoothing by [dtSeconds] (the web eases 12% per 60 Hz frame) and auto-rotate. Returns
   * a change to report, or `null` when the reported values did not move.
   */
  fun step(dtSeconds: Double, nowMs: Long, pointerDown: Boolean = false): ThreeLiveCameraChange? {
    val dt = if (dtSeconds.isFinite()) dtSeconds.coerceIn(0.0, 0.25) else 0.0
    if (autoRotate && !pointerDown && nowMs - lastInteractionMs >= autoRotateDelayMs) {
      turntableRad = (turntableRad + autoRotateSpeed * dt) % (2 * PI)
    }
    val k = 1.0 - (1.0 - EASE_PER_FRAME).pow(dt * 60.0)
    theta += (targetTheta - theta) * k
    phi += (targetPhi - phi) * k
    distance += (targetDistance - distance) * k
    return pollChange()
  }

  /** Returns the current reported values if they moved by ≥ 1° or ≥ 0.02 zoom since last time. */
  fun pollChange(): ThreeLiveCameraChange? {
    val thetaDeg = ((Math.toDegrees(theta) % 360 + 360) % 360).roundToInt() % 360
    // Report the polar angle (model-viewer `camera-orbit` semantics); `phi` is elevation.
    val phiDeg = (90.0 - Math.toDegrees(phi)).roundToInt()
    val zoom = ((idealDistance / distance) * 100).roundToInt() / 100.0
    val moved =
      lastTheta == Int.MIN_VALUE ||
        abs(thetaDeg - lastTheta) >= 1 ||
        abs(phiDeg - lastPhi) >= 1 ||
        !(abs(zoom - lastZoom) < 0.02)
    if (!moved) return null
    lastTheta = thetaDeg
    lastPhi = phiDeg
    lastZoom = zoom
    return ThreeLiveCameraChange(thetaDeg, phiDeg, zoom, (distance * 100).roundToInt() / 100.0)
  }

  /**
   * Follows [target] (world meters) every frame, overriding `camera-target`, as the web viewer does
   * for an `xr-live-sim` character; `null` stops following.
   */
  fun follow(target: DoubleArray?) {
    followTarget =
      target
        ?.takeIf { it.size >= 3 && it[0].isFinite() && it[1].isFinite() && it[2].isFinite() }
        ?.copyOf(3)
    if (followTarget == null && followFrame != null) {
      followFrame = null
      targetPhi = clampPhi(initialPhi ?: DEFAULT_PHI)
      targetDistance = clampDistance(resolvedInitialDistance)
    }
  }

  /**
   * Eases to a follow framing: [polarDeg] from straight down (the web `setCamera` convention, so
   * `90` is level), [distanceMeters], and optional [thetaDeg] initial azimuth. Distance limits from
   * the scene bounds do not apply (a first-person camera sits 5 cm from its target). Stops
   * auto-rotate.
   */
  @JvmOverloads
  fun frameFollow(polarDeg: Double, distanceMeters: Double, thetaDeg: Double = Double.NaN) {
    if (thetaDeg.isFinite()) targetTheta = clampTheta(Math.toRadians(thetaDeg))
    if (polarDeg.isFinite()) targetPhi = clampPhi(Math.toRadians(90.0 - polarDeg))
    if (distanceMeters.isFinite()) targetDistance = distanceMeters.coerceIn(0.01, 1e4)
    followFrame = doubleArrayOf(targetPhi, targetDistance)
    autoRotate = false
    turntableRad = 0.0
  }

  /** The orbit target: the follow target, else `camera-target`, else the bounds center. */
  fun target(out: DoubleArray = DoubleArray(3)): DoubleArray {
    val c = followTarget ?: customTarget ?: boundsCenter
    out[0] = c[0]
    out[1] = c[1]
    out[2] = c[2]
    return out
  }

  /** Eye position: `target + distance × (cosφ sinθ, sinφ, cosφ cosθ)`. */
  fun eye(out: DoubleArray = DoubleArray(3)): DoubleArray {
    target(out)
    out[0] += distance * cos(phi) * sin(theta)
    out[1] += distance * sin(phi)
    out[2] += distance * cos(phi) * cos(theta)
    return out
  }

  /**
   * World-space ray from the eye through normalized device coordinates ([ndcX], [ndcY] in -1..1, +Y
   * up) for a viewport of the given [aspect] (width / height). Writes [origin] and unit [dir].
   */
  fun viewportRay(
    ndcX: Double,
    ndcY: Double,
    aspect: Double,
    origin: DoubleArray,
    dir: DoubleArray,
  ) {
    eye(origin)
    val t = target()
    var fx = t[0] - origin[0]
    var fy = t[1] - origin[1]
    var fz = t[2] - origin[2]
    val fl = Math.sqrt(fx * fx + fy * fy + fz * fz).takeIf { it > 1e-12 } ?: 1.0
    fx /= fl
    fy /= fl
    fz /= fl
    // right = forward × worldUp(0,1,0); up = right × forward.
    var rx = -fz
    var rz = fx
    val rl = Math.sqrt(rx * rx + rz * rz).takeIf { it > 1e-12 } ?: 1.0
    rx /= rl
    rz /= rl
    val ux = -rz * fy
    val uy = rz * fx - rx * fz
    val uz = rx * fy
    val a = if (aspect.isFinite() && aspect > 0) aspect else 1.0
    val tanHalf = tan(Math.toRadians(effectiveFieldOfViewDeg(a)) / 2)
    val sx = ndcX * tanHalf * a
    val sy = ndcY * tanHalf
    var dx = fx + rx * sx + ux * sy
    var dy = fy + uy * sy
    var dz = fz + rz * sx + uz * sy
    val dl = Math.sqrt(dx * dx + dy * dy + dz * dz)
    dx /= dl
    dy /= dl
    dz /= dl
    dir[0] = dx
    dir[1] = dy
    dir[2] = dz
  }

  /**
   * Turntable pivot: the camera target (`camera-target`, else [boundsCenter]), so auto-rotate spins
   * the model in place under the camera like `<model-viewer>`. A follow target is excluded
   * (following stops auto-rotate).
   */
  val turntablePivot: DoubleArray
    get() = (customTarget ?: boundsCenter).copyOf()

  /** Column-major model matrix of the turntable (rotation about +Y through [turntablePivot]). */
  fun turntableMatrix(out: FloatArray = FloatArray(16)): FloatArray {
    val c = cos(turntableRad)
    val s = sin(turntableRad)
    val pivot = customTarget ?: boundsCenter
    val cx = pivot[0]
    val cz = pivot[2]
    out.fill(0f)
    out[0] = c.toFloat()
    out[2] = (-s).toFloat()
    out[5] = 1f
    out[8] = s.toFloat()
    out[10] = c.toFloat()
    out[12] = (cx - (c * cx + s * cz)).toFloat()
    out[14] = (cz - (-s * cx + c * cz)).toFloat()
    out[15] = 1f
    return out
  }

  private fun applyCameraOrbit(orbit: String?) {
    val parts = orbit?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() }
    if (parts == null || parts.isEmpty()) {
      val hadInitial =
        initialTheta != null ||
          initialPhi != null ||
          initialDistance != null ||
          initialDistancePercent != null
      initialTheta = null
      initialPhi = null
      initialDistance = null
      initialDistancePercent = null
      if (hadInitial) {
        targetTheta = clampTheta(DEFAULT_THETA)
        targetPhi = clampPhi(DEFAULT_PHI)
        targetDistance = clampDistance(defaultDistance)
      }
      return
    }
    if (parts.size < 2) return
    val t = parseAngleDeg(parts[0])
    val p = parseAngleDeg(parts[1])
    // `<model-viewer>`: an `auto` angle is the default orbit (θ 0°, polar 75°).
    val autoTheta = parts[0] == "auto"
    val autoPhi = parts[1] == "auto"
    val r = parts.getOrNull(2)
    val d = r?.takeIf { !it.endsWith("%") }?.let { parseMeters(it) }?.takeIf { it > 0 }
    // `%` radii are relative to [idealDistance]; an `auto` radius is the default distance (`105%`,
    // or `3m` in absolute mode).
    val autoRadius = r == "auto"
    val pct =
      r?.takeIf { it.endsWith("%") }
        ?.removeSuffix("%")
        ?.toDoubleOrNull()
        ?.takeIf { it.isFinite() && it > 0 }
    if (
      t == null && p == null && d == null && pct == null && !autoTheta && !autoPhi && !autoRadius
    ) {
      return
    }
    initialTheta = if (autoTheta) DEFAULT_THETA else t?.let { Math.toRadians(it) }
    // `camera-orbit` phi is polar from +Y (model-viewer); internal `phi` is elevation.
    initialPhi = if (autoPhi) DEFAULT_PHI else p?.let { Math.toRadians(90.0 - it) }
    initialDistance = d
    initialDistancePercent = pct
    initialTheta?.let { targetTheta = clampTheta(it) }
    initialPhi?.let { targetPhi = clampPhi(it) }
    if (d != null || pct != null || autoRadius) {
      targetDistance = clampDistance(resolvedInitialDistance)
    }
  }

  private fun applyOrbitLimits(minOrbit: String?, maxOrbit: String?) {
    val lo = parseOrbitLimit(minOrbit)
    val hi = parseOrbitLimit(maxOrbit)
    minTheta = lo[0]?.let { Math.toRadians(it) } ?: Double.NEGATIVE_INFINITY
    maxTheta = hi[0]?.let { Math.toRadians(it) } ?: Double.POSITIVE_INFINITY
    // Polar limits map to inverted elevation limits: max polar -> min elevation.
    minPhi = hi[1]?.let { max(-PHI_LIMIT, Math.toRadians(90.0 - it)) } ?: -PHI_LIMIT
    maxPhi = lo[1]?.let { min(PHI_LIMIT, Math.toRadians(90.0 - it)) } ?: PHI_LIMIT
    minDistance = lo[2]
    maxDistance = hi[2]
    targetTheta = clampTheta(targetTheta)
    targetPhi = clampPhi(targetPhi)
    targetDistance = clampDistance(targetDistance)
  }

  private fun clampTheta(v: Double): Double = max(minTheta, min(maxTheta, v))

  private fun clampPhi(v: Double): Double = max(minPhi, min(maxPhi, v))

  private fun clampDistance(v: Double): Double {
    val lo = minDistance ?: (boundsRadius * 0.5)
    val hi = maxDistance ?: max(boundsRadius * 8.0, defaultDistance * 2.0)
    return max(lo, min(hi, v))
  }

  companion object {
    /** `<model-viewer>` DEFAULT_CAMERA_ORBIT `0deg 75deg 105%`: θ 0, polar 75° (elevation 15°). */
    const val DEFAULT_THETA = 0.0
    const val DEFAULT_PHI = 15.0 * PI / 180.0
    const val DEFAULT_RADIUS_PERCENT = 105.0
    /** `<model-viewer>` DEFAULT_FOV_DEG (also the default `max-field-of-view`). */
    const val DEFAULT_FOV_DEG = 30.0
    /** `<model-viewer>` DEFAULT_MIN_FOV_DEG (the default `min-field-of-view`). */
    const val DEFAULT_MIN_FOV_DEG = 12.0
    /** `<model-viewer>` rotation-per-second `auto` (DEFAULT_ROTATION_SPEED), rad/s. */
    const val DEFAULT_ROTATION_SPEED = PI / 32

    /**
     * Computes `<model-viewer>`'s `idealAspect` (`ModelScene.updateFraming`) from flat world-space
     * `[x0, y0, z0, ...]` [points] (mesh vertices or transformed AABB corners) about [center] for a
     * framing sphere of [radius] at [framedFovDeg] (default 30°). Returns `1.0` when [points] is
     * empty or degenerate.
     */
    @JvmStatic
    @JvmOverloads
    fun computeIdealAspect(
      points: DoubleArray,
      center: DoubleArray,
      radius: Double,
      framedFovDeg: Double = DEFAULT_FOV_DEG,
    ): Double {
      if (points.size < 3 || center.size < 3 || !radius.isFinite() || radius <= 1e-6) return 1.0
      val cx = center[0]
      val cy = center[1]
      val cz = center[2]
      if (!cx.isFinite() || !cy.isFinite() || !cz.isFinite()) return 1.0
      val fov =
        if (framedFovDeg.isFinite() && framedFovDeg > 0.0 && framedFovDeg < 180.0) framedFovDeg
        else DEFAULT_FOV_DEG
      val halfRad = Math.toRadians(fov) / 2.0
      val tanHalf = tan(halfRad)
      if (tanHalf <= 1e-6) return 1.0
      val idealDist = radius / max(0.1, sin(halfRad))
      var maxHorizTan = 0.0
      var i = 0
      while (i + 2 < points.size) {
        val px = points[i]
        val py = points[i + 1]
        val pz = points[i + 2]
        i += 3
        if (!px.isFinite() || !py.isFinite() || !pz.isFinite()) continue
        val denom = idealDist - abs(py - cy)
        if (denom > 1e-4) {
          val t = hypot(px - cx, pz - cz) / denom
          if (t > maxHorizTan) maxHorizTan = t
        }
      }
      return if (maxHorizTan > 0.0) maxHorizTan / tanHalf else 1.0
    }

    /**
     * Computes `idealAspect` from a centered axis-aligned box's half-extents ([halfX], [halfY],
     * [halfZ]) and framing [radius] (fallback when per-mesh geometry bounds are unavailable).
     */
    @JvmStatic
    @JvmOverloads
    fun computeIdealAspectFromBox(
      halfX: Double,
      halfY: Double,
      halfZ: Double,
      radius: Double,
      framedFovDeg: Double = DEFAULT_FOV_DEG,
    ): Double {
      val hx = abs(halfX)
      val hy = abs(halfY)
      val hz = abs(halfZ)
      if (!hx.isFinite() || !hy.isFinite() || !hz.isFinite() || !radius.isFinite() || radius <= 1e-6) {
        return 1.0
      }
      val fov =
        if (framedFovDeg.isFinite() && framedFovDeg > 0.0 && framedFovDeg < 180.0) framedFovDeg
        else DEFAULT_FOV_DEG
      val halfRad = Math.toRadians(fov) / 2.0
      val tanHalf = tan(halfRad)
      if (tanHalf <= 1e-6) return 1.0
      val idealDist = radius / max(0.1, sin(halfRad))
      val denom = idealDist - hy
      if (denom <= 1e-4) return 1.0
      val maxHorizTan = hypot(hx, hz) / denom
      return if (maxHorizTan > 0.0) maxHorizTan / tanHalf else 1.0
    }
    /** Fixed framing distance for `distanceMode == "absolute"`. */
    private const val DEFAULT_DISTANCE = 3.0
    private const val PHI_LIMIT = PI * 0.48
    private const val DRAG_RAD_PER_PX = 0.008
    private const val EASE_PER_FRAME = 0.12
    /** `<model-viewer>` SmoothControls `PAN_SENSITIVITY`. */
    private const val PAN_SENSITIVITY = 0.018
    private val WHITESPACE = Regex("\\s+")

    /** Parses `"30deg"`, `"0.5rad"` or a bare number (degrees); `auto` / invalid → `null`. */
    @JvmStatic
    fun parseAngleDeg(s: String): Double? {
      val t = s.lowercase()
      if (t == "auto") return null
      val v =
        if (t.endsWith("rad")) {
          t.removeSuffix("rad").toDoubleOrNull()?.let { Math.toDegrees(it) }
        } else {
          t.removeSuffix("deg").toDoubleOrNull()
        }
      return v?.takeIf { it.isFinite() }
    }

    /** Parses `"2.5m"`, `"150cm"`, `"1500mm"` or a bare number; invalid → `null`. */
    @JvmStatic
    fun parseMeters(s: String): Double? {
      val t = s.trim().lowercase()
      val v =
        when {
          t.endsWith("cm") -> t.removeSuffix("cm").toDoubleOrNull()?.div(100.0)
          t.endsWith("mm") -> t.removeSuffix("mm").toDoubleOrNull()?.div(1000.0)
          t.endsWith("m") -> t.removeSuffix("m").toDoubleOrNull()
          else -> t.toDoubleOrNull()
        }
      return v?.takeIf { it.isFinite() }
    }

    /** Parses a `min/max-camera-orbit` string into (θ°, φ°, meters), each nullable. */
    @JvmStatic
    fun parseOrbitLimit(s: String?): Array<Double?> {
      val out = arrayOfNulls<Double>(3)
      val parts = s?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: return out
      parts.getOrNull(0)?.let { out[0] = parseAngleDeg(it) }
      parts.getOrNull(1)?.let { out[1] = parseAngleDeg(it) }
      parts.getOrNull(2)?.let { if (it.lowercase() != "auto") out[2] = parseMeters(it) }
      return out
    }

    /** Parses `camera-target` (`"x y z"` with optional `m` suffixes). */
    @JvmStatic
    fun parseCameraTarget(s: String?): DoubleArray? {
      val parts = s?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: return null
      if (parts.size < 3) return null
      val v = parts.take(3).map { parseMeters(it) ?: return null }
      return doubleArrayOf(v[0], v[1], v[2])
    }

    /**
     * Parses `orientation` (`"roll pitch yaw"`): radians unless suffixed `deg` (the
     * `<model-viewer>` grammar), as (roll, pitch, yaw) radians.
     */
    @JvmStatic
    fun parseOrientation(s: String?): DoubleArray {
      val p = s?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: emptyList()
      return DoubleArray(3) { i ->
        val t = p.getOrNull(i)?.lowercase() ?: return@DoubleArray 0.0
        val v =
          if (t.endsWith("deg")) {
            t.removeSuffix("deg").toDoubleOrNull()?.let { Math.toRadians(it) }
          } else {
            t.removeSuffix("rad").toDoubleOrNull()
          }
        v?.takeIf { it.isFinite() } ?: 0.0
      }
    }

    /** Parses `scale` (`"x y z"`); missing or invalid components are 1. */
    @JvmStatic
    fun parseScale(s: String?): DoubleArray {
      val p = s?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: emptyList()
      return DoubleArray(3) { i -> p.getOrNull(i)?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: 1.0 }
    }

    /**
     * Column-major model matrix for `orientation` (roll, pitch, yaw) and `scale`, matching three.js
     * `Euler(pitch, yaw, roll, 'YXZ')` applied after the scale.
     */
    @JvmStatic
    fun modelTransformMatrix(
      orientation: DoubleArray,
      scale: DoubleArray,
      out: FloatArray = FloatArray(16),
    ): FloatArray {
      val a = cos(orientation[1])
      val b = sin(orientation[1])
      val c = cos(orientation[2])
      val d = sin(orientation[2])
      val e = cos(orientation[0])
      val f = sin(orientation[0])
      val ce = c * e
      val cf = c * f
      val de = d * e
      val df = d * f
      out.fill(0f)
      out[0] = ((ce + df * b) * scale[0]).toFloat()
      out[1] = (a * f * scale[0]).toFloat()
      out[2] = ((cf * b - de) * scale[0]).toFloat()
      out[4] = ((de * b - cf) * scale[1]).toFloat()
      out[5] = (a * e * scale[1]).toFloat()
      out[6] = ((df + ce * b) * scale[1]).toFloat()
      out[8] = (a * d * scale[2]).toFloat()
      out[9] = (-b * scale[2]).toFloat()
      out[10] = (a * c * scale[2]).toFloat()
      out[15] = 1f
      return out
    }

    /** Parses `field-of-view` (`"45deg"`, `"0.8rad"`, `"45"`). */
    @JvmStatic fun parseFieldOfView(s: String?): Double? = s?.trim()?.let { parseAngleDeg(it) }

    /**
     * Parses `rotation-per-second` (`"30deg"`, `"0.5rad"`, `"10%"`); `auto` / default π/32 rad/s
     * (`<model-viewer>`).
     */
    @JvmStatic
    fun parseRotationPerSecond(s: String?): Double {
      val t = s?.trim() ?: return DEFAULT_ROTATION_SPEED
      val num = NUMBER_PREFIX.find(t)?.value?.toDoubleOrNull() ?: return DEFAULT_ROTATION_SPEED
      if (!num.isFinite()) return DEFAULT_ROTATION_SPEED
      return when {
        t.endsWith("rad") -> num
        t.endsWith("%") -> num / 100 * 2 * PI
        else -> Math.toRadians(num)
      }
    }

    private val NUMBER_PREFIX = Regex("^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")

    /** Smooth Orbit keyboard pan speed as a fraction of viewport height per second. */
    const val KEYBOARD_PAN_VIEW_FRAC_PER_SEC = 0.35
    /** Smooth Orbit keyboard multiplicative dolly rate per second (`exp(±rate * dt)`). */
    const val KEYBOARD_DOLLY_RATE_PER_SEC = 0.9
    /** Speed multiplier when Shift is held during Orbit keyboard pan/dolly. */
    const val KEYBOARD_SHIFT_BOOST = 2.5
    /** Precision multiplier when Alt is held during Orbit keyboard pan/dolly. */
    const val KEYBOARD_ALT_PRECISION = 0.35
  }
}

/**
 * Pure-Kotlin Orbit mode hardware-keyboard controller matching Web `<three-live>` and iOS
 * `XROrbitKeyboardController` (`WASD + Q/E` smooth pan/dolly, `Shift+Arrows` pan, `Arrows` /
 * `Alt+Arrows` orbit, `+/-`/`PageUp`/`PageDown` zoom, `R`/`Home` reset) while ignoring
 * `Meta`/`Ctrl` modifier combos.
 */
class OrbitKeyboardController {
  private val keysDown = HashSet<String>()
  private var shiftHeld = false
  private var altHeld = false

  val hasHeldKeys: Boolean
    get() = keysDown.isNotEmpty()

  /** Clears all held keys and modifier state (call on focus loss or mode switch). */
  fun clearKeys() {
    keysDown.clear()
    shiftHeld = false
    altHeld = false
  }

  /**
   * Processes a Web `KeyboardEvent.code` or key name press/release. Returns `true` if handled.
   * Always ignores `ctrl` / `meta` modifier combos on key-down.
   */
  @JvmOverloads
  fun handleKey(
    code: String,
    down: Boolean,
    shift: Boolean = false,
    alt: Boolean = false,
    ctrl: Boolean = false,
    meta: Boolean = false,
    orbit: OrbitCameraState,
    viewHeightPx: Double = 600.0,
    nowMs: Long,
  ): Boolean {
    val k = canonicalCode(code)
    if (k.isEmpty()) return false
    if (!down) {
      if (k == "shift") shiftHeld = shift
      if (k == "alt") altHeld = alt
      if (isHoldKey(k)) {
        val removed = keysDown.remove(k)
        if (keysDown.isEmpty()) {
          shiftHeld = false
          altHeld = false
        }
        return removed
      }
      return false
    }

    if (ctrl || meta) return false
    if (!orbit.interactive) {
      clearKeys()
      return false
    }

    if (k == "shift") {
      shiftHeld = true
      return false
    }
    if (k == "alt") {
      altHeld = true
      return false
    }

    if (isHoldKey(k)) {
      val isDolly = k == "w" || k == "s"
      if (if (isDolly) orbit.disableZoom else orbit.disablePan) return false
      shiftHeld = shift
      altHeld = alt
      keysDown.add(k)
      return true
    }

    val isArrow =
      k == "arrowleft" || k == "arrowright" || k == "arrowup" || k == "arrowdown"
    if (isArrow && shift) {
      if (alt || orbit.disablePan) return false
      val dx = if (k == "arrowleft") -10.0 else if (k == "arrowright") 10.0 else 0.0
      val dy = if (k == "arrowup") -10.0 else if (k == "arrowdown") 10.0 else 0.0
      orbit.pan(dx, dy, viewHeightPx, nowMs)
      return true
    }

    if (!isArrow && alt) return false

    val dTheta = if (isArrow && alt) 5.0 else 15.0
    val dPhi = if (isArrow && alt) 3.0 else 10.0
    return when (k) {
      "arrowleft" -> {
        orbit.nudgeOrbit(-dTheta, 0.0, 1.0, nowMs)
        true
      }
      "arrowright" -> {
        orbit.nudgeOrbit(dTheta, 0.0, 1.0, nowMs)
        true
      }
      "arrowup" -> {
        orbit.nudgeOrbit(0.0, -dPhi, 1.0, nowMs)
        true
      }
      "arrowdown" -> {
        orbit.nudgeOrbit(0.0, dPhi, 1.0, nowMs)
        true
      }
      "zoomin" -> {
        if (orbit.disableZoom) return false
        orbit.nudgeOrbit(0.0, 0.0, 0.88, nowMs)
        true
      }
      "zoomout" -> {
        if (orbit.disableZoom) return false
        orbit.nudgeOrbit(0.0, 0.0, 1.12, nowMs)
        true
      }
      "home",
      "r" -> {
        orbit.resetCamera()
        orbit.touch(nowMs)
        true
      }
      else -> false
    }
  }

  /** Processes an Android `KeyEvent.KEYCODE_*` integer without requiring Android framework stubs. */
  @JvmOverloads
  fun handleAndroidKeyCode(
    keyCode: Int,
    down: Boolean,
    shift: Boolean = false,
    alt: Boolean = false,
    ctrl: Boolean = false,
    meta: Boolean = false,
    orbit: OrbitCameraState,
    viewHeightPx: Double = 600.0,
    nowMs: Long,
  ): Boolean {
    val code = androidKeyCodeToWebCode(keyCode) ?: return false
    return handleKey(code, down, shift, alt, ctrl, meta, orbit, viewHeightPx, nowMs)
  }

  /** Advances held `WASD + Q/E` Orbit pan/dolly smoothly for [dtSeconds] seconds. */
  @JvmOverloads
  fun step(
    dtSeconds: Double,
    orbit: OrbitCameraState,
    viewHeightPx: Double = 600.0,
    nowMs: Long,
  ): Boolean {
    if (!orbit.interactive) {
      clearKeys()
      return false
    }
    if (keysDown.isEmpty()) return false
    var panRight = (if (keysDown.contains("d")) 1.0 else 0.0) - (if (keysDown.contains("a")) 1.0 else 0.0)
    var panUp = (if (keysDown.contains("e")) 1.0 else 0.0) - (if (keysDown.contains("q")) 1.0 else 0.0)
    val dollyIn = (if (keysDown.contains("w")) 1.0 else 0.0) - (if (keysDown.contains("s")) 1.0 else 0.0)
    if (panRight != 0.0 && panUp != 0.0) {
      val inv = 1.0 / hypot(panRight, panUp)
      panRight *= inv
      panUp *= inv
    }
    val mult =
      when {
        shiftHeld -> OrbitCameraState.KEYBOARD_SHIFT_BOOST
        altHeld -> OrbitCameraState.KEYBOARD_ALT_PRECISION
        else -> 1.0
      }
    return orbit.stepKeyboardOrbit(
      panRight = panRight * mult,
      panUp = panUp * mult,
      dollyIn = dollyIn * mult,
      dtSeconds = dtSeconds,
      viewHeightPx = viewHeightPx,
      nowMs = nowMs,
    )
  }

  companion object {
    // Verified Android KeyEvent.KEYCODE_* constants (API 1+, android-35/android.jar).
    const val KEYCODE_DPAD_UP = 19
    const val KEYCODE_DPAD_DOWN = 20
    const val KEYCODE_DPAD_LEFT = 21
    const val KEYCODE_DPAD_RIGHT = 22
    const val KEYCODE_A = 29
    const val KEYCODE_D = 32
    const val KEYCODE_E = 33
    const val KEYCODE_Q = 45
    const val KEYCODE_R = 46
    const val KEYCODE_S = 47
    const val KEYCODE_W = 51
    const val KEYCODE_ALT_LEFT = 57
    const val KEYCODE_ALT_RIGHT = 58
    const val KEYCODE_SHIFT_LEFT = 59
    const val KEYCODE_SHIFT_RIGHT = 60
    const val KEYCODE_MINUS = 69
    const val KEYCODE_EQUALS = 70
    const val KEYCODE_PLUS = 81
    const val KEYCODE_PAGE_UP = 92
    const val KEYCODE_PAGE_DOWN = 93
    const val KEYCODE_MOVE_HOME = 122
    const val KEYCODE_NUMPAD_SUBTRACT = 156
    const val KEYCODE_NUMPAD_ADD = 157

    @JvmStatic
    fun androidKeyCodeToWebCode(keyCode: Int): String? =
      when (keyCode) {
        KEYCODE_W -> "KeyW"
        KEYCODE_S -> "KeyS"
        KEYCODE_A -> "KeyA"
        KEYCODE_D -> "KeyD"
        KEYCODE_Q -> "KeyQ"
        KEYCODE_E -> "KeyE"
        KEYCODE_R -> "KeyR"
        KEYCODE_DPAD_LEFT -> "ArrowLeft"
        KEYCODE_DPAD_RIGHT -> "ArrowRight"
        KEYCODE_DPAD_UP -> "ArrowUp"
        KEYCODE_DPAD_DOWN -> "ArrowDown"
        KEYCODE_PLUS,
        KEYCODE_EQUALS,
        KEYCODE_NUMPAD_ADD -> "Equal"
        KEYCODE_MINUS,
        KEYCODE_NUMPAD_SUBTRACT -> "Minus"
        KEYCODE_PAGE_UP -> "PageUp"
        KEYCODE_PAGE_DOWN -> "PageDown"
        KEYCODE_MOVE_HOME -> "Home"
        KEYCODE_SHIFT_LEFT,
        KEYCODE_SHIFT_RIGHT -> "ShiftLeft"
        KEYCODE_ALT_LEFT,
        KEYCODE_ALT_RIGHT -> "AltLeft"
        else -> null
      }

    @JvmStatic
    fun canonicalCode(raw: String): String =
      when (raw.trim().lowercase()) {
        "keyw", "w" -> "w"
        "keys", "s" -> "s"
        "keya", "a" -> "a"
        "keyd", "d" -> "d"
        "keyq", "q" -> "q"
        "keye", "e" -> "e"
        "keyr", "r" -> "r"
        "shiftleft", "shiftright", "shift" -> "shift"
        "altleft", "altright", "alt" -> "alt"
        "arrowleft" -> "arrowleft"
        "arrowright" -> "arrowright"
        "arrowup" -> "arrowup"
        "arrowdown" -> "arrowdown"
        "+", "=", "equal", "numpadadd", "pageup" -> "zoomin"
        "-", "_", "minus", "numpadsubtract", "pagedown" -> "zoomout"
        "home" -> "home"
        else -> ""
      }

    private fun isHoldKey(k: String): Boolean =
      k == "w" || k == "s" || k == "a" || k == "d" || k == "q" || k == "e"
  }
}
