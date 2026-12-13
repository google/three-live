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
data class ThreeLiveCameraOptions(
  val cameraOrbit: String? = null,
  val cameraTarget: String? = null,
  val minCameraOrbit: String? = null,
  val maxCameraOrbit: String? = null,
  val fieldOfView: String? = null,
  val cameraControls: Boolean = true,
  val autoRotate: Boolean = false,
  val autoRotateDelayMs: Long = 3000,
  val rotationPerSecond: String? = null,
  val distanceMode: String? = null,
  /**
   * `min-field-of-view` / `max-field-of-view` (`null` keeps the current limits; 12° / 30° by
   * default, like `<model-viewer>`).
   */
  val minFieldOfView: String? = null,
  val maxFieldOfView: String? = null,
  /** `zoom-sensitivity` multiplier for pinch and [OrbitCameraState.zoom] (`null` keeps the current value, 1). */
  val zoomSensitivity: Double? = null,
)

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

  private var requestedFieldOfViewDeg = DEFAULT_FOV_DEG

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

  private var targetTheta = DEFAULT_THETA
  private var targetPhi = DEFAULT_PHI
  private var targetDistance = DEFAULT_DISTANCE
  private var customTarget: DoubleArray? = null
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

  /** Applies every option; orbit strings follow the `<three-live>` attribute grammar. */
  fun applyOptions(options: ThreeLiveCameraOptions) {
    interactive = options.cameraControls
    autoRotate = options.autoRotate
    if (!options.autoRotate) {
      turntableRad = 0.0
    }
    autoRotateDelayMs = max(0L, options.autoRotateDelayMs)
    autoRotateSpeed = parseRotationPerSecond(options.rotationPerSecond)
    parseFieldOfView(options.fieldOfView)?.let { requestedFieldOfViewDeg = it }
    options.zoomSensitivity?.takeIf { it.isFinite() && it >= 0.0 }?.let { zoomSensitivity = it }
    // Limits persist across partial option updates; only set values change them.
    parseFieldOfView(options.minFieldOfView)?.let { minimumFieldOfViewDeg = it.coerceIn(1.0, 179.0) }
    parseFieldOfView(options.maxFieldOfView)?.let { maximumFieldOfViewDeg = it.coerceIn(1.0, 179.0) }
    maximumFieldOfViewDeg = maxOf(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    fieldOfViewDeg = requestedFieldOfViewDeg.coerceIn(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    distanceMode =
      options.distanceMode?.trim()?.lowercase()?.takeIf {
        it == "absolute" || it == "relative" || it == "auto"
      } ?: "auto"
    customTarget = parseCameraTarget(options.cameraTarget)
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
      else framingRadius / max(0.1, sin(Math.toRadians(fieldOfViewDeg) / 2))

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
      boundsCenter = doubleArrayOf(center[0], center[1], center[2])
    }
    boundsRadius = if (radius.isFinite() && radius > 1e-6) radius else 1.0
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
   * and the web viewer (`computeEffectiveFovDeg`):
   * `2 * atan(tan(fieldOfViewDeg / 2) * max(1, idealAspect / aspect))`, capped at `120°` (or
   * [fieldOfViewDeg] when an explicit `max-field-of-view` exceeds `120°`).
   */
  fun effectiveFieldOfViewDeg(aspect: Double): Double =
    adjustedFieldOfViewDeg(fieldOfViewDeg, aspect)

  /** [maximumFieldOfViewDeg] widened for a narrow viewport of [aspect] (width / height). */
  fun effectiveMaximumFieldOfViewDeg(aspect: Double): Double =
    adjustedFieldOfViewDeg(maximumFieldOfViewDeg, aspect)

  private fun adjustedFieldOfViewDeg(fovDeg: Double, aspect: Double): Double {
    val a = if (aspect.isFinite() && aspect > 0.0) max(0.01, aspect) else 1.0
    val ideal = if (idealAspect.isFinite() && idealAspect > 0.0) idealAspect else 1.0
    val scale = max(1.0, ideal / a)
    if (scale <= 1.0) return fovDeg
    val vertical = tan(Math.toRadians(fovDeg) / 2.0) * scale
    val cap = min(179.0, max(120.0, fovDeg))
    return min(cap, 2.0 * Math.toDegrees(atan(vertical)))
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

  /** Pinch zoom: a [scaleFactor] above 1 (fingers apart) moves the camera closer. */
  fun pinch(scaleFactor: Double, nowMs: Long) {
    if (!interactive || !scaleFactor.isFinite() || scaleFactor <= 0.0) return
    lastInteractionMs = nowMs
    targetDistance = clampDistance(targetDistance / scaleFactor.pow(zoomSensitivity))
  }

  /** `<model-viewer>` `zoom(keyPresses)`: each step moves 10% closer (negative zooms out). */
  fun zoom(steps: Double, nowMs: Long) {
    if (!interactive || !steps.isFinite() || steps == 0.0) return
    lastInteractionMs = nowMs
    targetDistance =
      clampDistance(targetDistance * (if (steps > 0) 0.9 else 1.1).pow(abs(steps) * zoomSensitivity))
  }

  /** Marks user interaction (e.g. a tap) so auto-rotate pauses for its delay. */
  fun touch(nowMs: Long) {
    lastInteractionMs = nowMs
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
    val parts = orbit?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: return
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
    private val WHITESPACE = Regex("\\s+")

    /** Parses `"30deg"`, `"0.5rad"` or a bare number (degrees); `auto` / invalid → `null`. */
    @JvmStatic
    fun parseAngleDeg(s: String): Double? {
      if (s == "auto") return null
      val v =
        if (s.endsWith("rad")) {
          s.removeSuffix("rad").toDoubleOrNull()?.let { Math.toDegrees(it) }
        } else {
          s.removeSuffix("deg").toDoubleOrNull()
        }
      return v?.takeIf { it.isFinite() }
    }

    /** Parses `"2.5m"` or a bare number; invalid → `null`. */
    @JvmStatic
    fun parseMeters(s: String): Double? =
      s.removeSuffix("m").toDoubleOrNull()?.takeIf { it.isFinite() }

    /** Parses a `min/max-camera-orbit` string into (θ°, φ°, meters), each nullable. */
    @JvmStatic
    fun parseOrbitLimit(s: String?): Array<Double?> {
      val out = arrayOfNulls<Double>(3)
      val parts = s?.trim()?.split(WHITESPACE)?.filter { it.isNotEmpty() } ?: return out
      parts.getOrNull(0)?.let { out[0] = parseAngleDeg(it) }
      parts.getOrNull(1)?.let { out[1] = parseAngleDeg(it) }
      parts.getOrNull(2)?.let { if (it != "auto") out[2] = parseMeters(it) }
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
  }
}
