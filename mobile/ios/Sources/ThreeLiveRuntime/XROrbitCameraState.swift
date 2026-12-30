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

// Platform-neutral orbit camera matching the web `ThreeView` camera (and the Android
// `OrbitCameraState`): azimuth θ and elevation φ around a target, eased toward drag / pinch
// targets, orbit limits, a turntable auto-rotate that spins the model about the camera target,
// and `camera-change` reporting at 1° / 0.02-zoom granularity. Defaults are `<model-viewer>`'s:
// `camera-orbit="0deg 75deg 105%"`, `field-of-view="30deg"`, `rotation-per-second="auto"` (π/32
// rad/s), where 100% is the ideal distance `boundsRadius / sin(fov / 2)`.

import Foundation
import simd
#if canImport(UIKit) && !os(watchOS)
import UIKit
#endif

/// Camera options using the `<three-live>` attribute grammar. `nil` keeps the default. Orbit `phi`
/// is the polar angle from +Y (`90deg` = level), like `<model-viewer>`.
public struct XRCameraOptions: Sendable, Equatable {
  public var cameraOrbit: String?
  public var cameraTarget: String?
  public var minCameraOrbit: String?
  public var maxCameraOrbit: String?
  public var fieldOfView: String?
  /// `min-field-of-view` / `max-field-of-view` (`nil` keeps the current limits; 12° / 30° by
  /// default, like `<model-viewer>`).
  public var minFieldOfView: String?
  public var maxFieldOfView: String?
  /// `zoom-sensitivity` multiplier for pinch and `zoom(steps:)` (`nil` keeps the current value, 1).
  public var zoomSensitivity: Double?
  public var cameraControls: Bool {
    didSet { explicitCameraControls = cameraControls }
  }
  public var autoRotate: Bool {
    didSet { explicitAutoRotate = autoRotate }
  }
  public var autoRotateDelay: TimeInterval
  public var rotationPerSecond: String?
  /// `"auto"` / `"relative"` (default distance `1.05 × boundsRadius / sin(fov / 2)`, like
  /// `<model-viewer>`) or `"absolute"` (`3.0m`, also the 100% reference for `%` radii and zoom).
  public var distanceMode: String?
  /// `orientation` (`"roll pitch yaw"`, radians unless `deg`) and `scale` (`"x y z"`), applied to
  /// the model like `<model-viewer>` (scale, then a YXZ Euler rotation). `nil` keeps identity.
  public var orientation: String?
  public var scale: String?
  /// `pan-sensitivity` (`nil` keeps the current value, 1), `disable-pan`, and `disable-zoom`.
  public var panSensitivity: Double?
  public var disablePan: Bool {
    didSet { explicitDisablePan = disablePan }
  }
  public var disableZoom: Bool {
    didSet { explicitDisableZoom = disableZoom }
  }
  /// `skybox-height` (`"1.5m"`; `nil` / `0` = no grounded skybox), see `XRGroundedSkybox`.
  public var skyboxHeight: String?

  internal var explicitCameraControls: Bool?
  internal var explicitAutoRotate: Bool?
  internal var explicitDisablePan: Bool?
  internal var explicitDisableZoom: Bool?

  public init(
    cameraOrbit: String? = nil, cameraTarget: String? = nil, minCameraOrbit: String? = nil,
    maxCameraOrbit: String? = nil, fieldOfView: String? = nil, cameraControls: Bool? = nil,
    autoRotate: Bool? = nil, autoRotateDelay: TimeInterval = 3, rotationPerSecond: String? = nil,
    distanceMode: String? = nil, minFieldOfView: String? = nil, maxFieldOfView: String? = nil,
    zoomSensitivity: Double? = nil, orientation: String? = nil, scale: String? = nil,
    panSensitivity: Double? = nil, disablePan: Bool? = nil, disableZoom: Bool? = nil,
    skyboxHeight: String? = nil
  ) {
    self.cameraOrbit = cameraOrbit
    self.cameraTarget = cameraTarget
    self.minCameraOrbit = minCameraOrbit
    self.maxCameraOrbit = maxCameraOrbit
    self.fieldOfView = fieldOfView
    self.cameraControls = cameraControls ?? true
    self.autoRotate = autoRotate ?? false
    self.autoRotateDelay = autoRotateDelay
    self.rotationPerSecond = rotationPerSecond
    self.distanceMode = distanceMode
    self.minFieldOfView = minFieldOfView
    self.maxFieldOfView = maxFieldOfView
    self.zoomSensitivity = zoomSensitivity
    self.orientation = orientation
    self.scale = scale
    self.panSensitivity = panSensitivity
    self.disablePan = disablePan ?? false
    self.disableZoom = disableZoom ?? false
    self.skyboxHeight = skyboxHeight
    self.explicitCameraControls = cameraControls
    self.explicitAutoRotate = autoRotate
    self.explicitDisablePan = disablePan
    self.explicitDisableZoom = disableZoom
  }

  public static func == (lhs: XRCameraOptions, rhs: XRCameraOptions) -> Bool {
    lhs.cameraOrbit == rhs.cameraOrbit
      && lhs.cameraTarget == rhs.cameraTarget
      && lhs.minCameraOrbit == rhs.minCameraOrbit
      && lhs.maxCameraOrbit == rhs.maxCameraOrbit
      && lhs.fieldOfView == rhs.fieldOfView
      && lhs.minFieldOfView == rhs.minFieldOfView
      && lhs.maxFieldOfView == rhs.maxFieldOfView
      && lhs.zoomSensitivity == rhs.zoomSensitivity
      && lhs.cameraControls == rhs.cameraControls
      && lhs.autoRotate == rhs.autoRotate
      && lhs.autoRotateDelay == rhs.autoRotateDelay
      && lhs.rotationPerSecond == rhs.rotationPerSecond
      && lhs.distanceMode == rhs.distanceMode
      && lhs.orientation == rhs.orientation
      && lhs.scale == rhs.scale
      && lhs.panSensitivity == rhs.panSensitivity
      && lhs.disablePan == rhs.disablePan
      && lhs.disableZoom == rhs.disableZoom
      && lhs.skyboxHeight == rhs.skyboxHeight
  }
}

/// Scene-authored camera option defaults parsed from glTF
/// `scenes[scene].extras.threeLive.cameraOptions` (e.g. lowered from `THREE.OrbitControls`).
/// Explicit host `XRCameraOptions` take precedence over these defaults.
public struct XRSceneCameraOptions: Sendable, Equatable {
  public var cameraOrbit: String?
  public var cameraTarget: String?
  public var fieldOfView: String?
  public var minFieldOfView: String?
  public var maxFieldOfView: String?
  public var minCameraOrbit: String?
  public var maxCameraOrbit: String?
  public var autoRotate: Bool?
  public var rotationPerSecond: String?
  public var cameraControls: Bool?
  public var disablePan: Bool?
  public var disableZoom: Bool?

  public init(
    cameraOrbit: String? = nil,
    cameraTarget: String? = nil,
    fieldOfView: String? = nil,
    minFieldOfView: String? = nil,
    maxFieldOfView: String? = nil,
    minCameraOrbit: String? = nil,
    maxCameraOrbit: String? = nil,
    autoRotate: Bool? = nil,
    rotationPerSecond: String? = nil,
    cameraControls: Bool? = nil,
    disablePan: Bool? = nil,
    disableZoom: Bool? = nil
  ) {
    self.cameraOrbit = cameraOrbit
    self.cameraTarget = cameraTarget
    self.fieldOfView = fieldOfView
    self.minFieldOfView = minFieldOfView
    self.maxFieldOfView = maxFieldOfView
    self.minCameraOrbit = minCameraOrbit
    self.maxCameraOrbit = maxCameraOrbit
    self.autoRotate = autoRotate
    self.rotationPerSecond = rotationPerSecond
    self.cameraControls = cameraControls
    self.disablePan = disablePan
    self.disableZoom = disableZoom
  }

  /// Converts scene defaults into standalone `XRCameraOptions`.
  public func toCameraOptions() -> XRCameraOptions {
    XRCameraOptions(
      cameraOrbit: cameraOrbit,
      cameraTarget: cameraTarget,
      minCameraOrbit: minCameraOrbit,
      maxCameraOrbit: maxCameraOrbit,
      fieldOfView: fieldOfView,
      cameraControls: cameraControls ?? true,
      autoRotate: autoRotate ?? false,
      rotationPerSecond: rotationPerSecond,
      minFieldOfView: minFieldOfView,
      maxFieldOfView: maxFieldOfView,
      disablePan: disablePan ?? false,
      disableZoom: disableZoom ?? false
    )
  }

  /// Applies these scene defaults underneath optional `host` options: when `host` is `nil`,
  /// every scene default applies; when `host` is provided, only explicitly set host fields
  /// override scene defaults, while unset string and boolean fields inherit scene defaults.
  public func applyAsDefaults(to host: XRCameraOptions?) -> XRCameraOptions {
    guard var resolved = host else { return toCameraOptions() }
    if resolved.cameraOrbit == nil { resolved.cameraOrbit = cameraOrbit }
    if resolved.cameraTarget == nil { resolved.cameraTarget = cameraTarget }
    if resolved.fieldOfView == nil { resolved.fieldOfView = fieldOfView }
    if resolved.minFieldOfView == nil { resolved.minFieldOfView = minFieldOfView }
    if resolved.maxFieldOfView == nil { resolved.maxFieldOfView = maxFieldOfView }
    if resolved.minCameraOrbit == nil { resolved.minCameraOrbit = minCameraOrbit }
    if resolved.maxCameraOrbit == nil { resolved.maxCameraOrbit = maxCameraOrbit }
    if resolved.rotationPerSecond == nil { resolved.rotationPerSecond = rotationPerSecond }
    if resolved.explicitCameraControls == nil, let v = cameraControls {
      resolved.cameraControls = v
    }
    if resolved.explicitAutoRotate == nil, let v = autoRotate {
      resolved.autoRotate = v
    }
    if resolved.explicitDisablePan == nil, let v = disablePan {
      resolved.disablePan = v
    }
    if resolved.explicitDisableZoom == nil, let v = disableZoom {
      resolved.disableZoom = v
    }
    return resolved
  }
}

/// The `camera-change` detail (same fields and rounding as the web viewer).
public struct XRCameraChange: Sendable, Equatable {
  /// Azimuth in whole degrees, 0..359.
  public var theta: Int
  /// Polar angle from +Y in whole degrees (`90` = level), like the web viewer and
  /// `<model-viewer>`.
  public var phi: Int
  /// `idealDistance / distance` (the web viewer's zoom), rounded to 0.01.
  public var zoom: Double
  /// Distance in meters, rounded to 0.01.
  public var distance: Double

  /// As a `camera-orbit` string (`"θdeg φdeg rm"`).
  public var orbit: String { "\(theta)deg \(phi)deg \(distance)m" }
}

/// Pure orbit-camera model. Feed it input, `step` it every frame, then read `eye` / `target`.
public struct XROrbitCameraState: Sendable {
  public private(set) var boundsCenter = SIMD3<Double>(0, 0, 0)
  public private(set) var boundsRadius: Double = 1
  /// Width / height aspect that frames the loaded model without horizontal clipping
  /// (`<model-viewer>` `ModelScene.idealAspect`), used by `effectiveFieldOfViewDeg(aspect:)`.
  public private(set) var idealAspect: Double = 1
  /// Vertical field of view in degrees (`<model-viewer>`'s default `30`), clamped to
  /// `minimumFieldOfViewDeg…maximumFieldOfViewDeg`.
  public private(set) var fieldOfViewDeg: Double = XROrbitCameraState.defaultFieldOfViewDeg
  /// `min-field-of-view` in degrees (`<model-viewer>`'s `12` when unset).
  public private(set) var minimumFieldOfViewDeg: Double =
    XROrbitCameraState.defaultMinFieldOfViewDeg
  /// `max-field-of-view` in degrees. Unset (`auto`) it is the framed default `30`, like
  /// `<model-viewer>`; `effectiveFieldOfViewDeg(aspect:)` widens it on narrow viewports by
  /// `idealAspect`.
  public private(set) var maximumFieldOfViewDeg: Double = XROrbitCameraState.defaultFieldOfViewDeg
  /// Configured, unadjusted framing FOV in degrees (`<model-viewer>` `ModelScene.framedFoVDeg`),
  /// used for `idealDistance` and `computeIdealAspect`.
  public private(set) var framedFieldOfViewDeg: Double = XROrbitCameraState.defaultFieldOfViewDeg
  /// `zoom-sensitivity` (default 1).
  public private(set) var zoomSensitivity: Double = 1
  /// Distance framing mode: `"auto"` / `"relative"` (`1.05 × idealDistance`) or `"absolute"`
  /// (`3.0m`).
  public private(set) var distanceMode: String = "auto"
  public var interactive = true
  public private(set) var theta: Double = XROrbitCameraState.defaultTheta
  /// Elevation above the horizon (radians); `camera-orbit` phi is polar (`90° − phi`).
  public private(set) var phi: Double = XROrbitCameraState.defaultPhi
  public private(set) var distance: Double = 3
  /// Model turntable angle (radians) about +Y through the camera target (`camera-target`, else
  /// `boundsCenter`), like `<model-viewer>`.
  public private(set) var turntable: Double = 0
  /// `orientation` as (roll, pitch, yaw) radians and `scale` per axis.
  public private(set) var modelOrientation = SIMD3<Double>(0, 0, 0)
  public private(set) var modelScale = SIMD3<Double>(1, 1, 1)
  /// `pan-sensitivity` (default 1), `disable-pan`, and `disable-zoom`.
  public private(set) var panSensitivity: Double = 1
  public private(set) var disablePan = false
  public private(set) var disableZoom = false
  /// `skybox-height` in meters (0 = no grounded skybox).
  public private(set) var skyboxHeight: Double = 0
  /// Untransformed model bounds from `setBounds`; `boundsCenter` / `boundsRadius` include the
  /// model transform.
  private var rawBoundsCenter = SIMD3<Double>(0, 0, 0)
  private var rawBoundsRadius: Double = 1
  private var hasExplicitMaxFieldOfView = false

  private var targetTheta = XROrbitCameraState.defaultTheta
  private var targetPhi = XROrbitCameraState.defaultPhi
  private var targetDistance = 3.0
  private var customTarget: SIMD3<Double>?
  private var initialCustomTarget: SIMD3<Double>?
  private var followTarget: SIMD3<Double>?
  /// Follow framing (`phi` radians, distance) kept across `apply(_:)`.
  private var followFrame: (phi: Double, distance: Double)?
  private var minTheta = -Double.infinity
  private var maxTheta = Double.infinity
  private var minPhi = -Self.phiLimit
  private var maxPhi = Self.phiLimit
  private var minDistance: Double?
  private var maxDistance: Double?
  private var autoRotate = false
  private var autoRotateSpeed = XROrbitCameraState.defaultRotationSpeed
  private var autoRotateDelay: TimeInterval = 3
  private var lastInteraction: TimeInterval = -.infinity
  private var initialTheta: Double?
  private var initialPhi: Double?
  private var initialDistance: Double?
  /// `camera-orbit` radius as a percentage of `idealDistance` (`"200%"`); an `auto` radius leaves
  /// both this and `initialDistance` `nil` (the default distance).
  private var initialDistancePercent: Double?
  private var lastReported: (Int, Int, Double)?

  static let phiLimit = Double.pi * 0.48
  /// `<model-viewer>` DEFAULT_CAMERA_ORBIT `0deg 75deg 105%`: θ 0, polar 75° (elevation 15°).
  public static let defaultTheta = 0.0
  public static let defaultPhi = 15 * Double.pi / 180
  public static let defaultRadiusPercent = 105.0
  /// `<model-viewer>` DEFAULT_FOV_DEG (also the default `max-field-of-view`).
  public static let defaultFieldOfViewDeg = 30.0
  /// `<model-viewer>` DEFAULT_MIN_FOV_DEG (the default `min-field-of-view`).
  public static let defaultMinFieldOfViewDeg = 12.0
  /// `<model-viewer>` rotation-per-second `auto` (DEFAULT_ROTATION_SPEED), rad/s.
  public static let defaultRotationSpeed = Double.pi / 32
  /// Smooth Orbit keyboard pan speed as a fraction of viewport height per second (matches Web/Android).
  public static let keyboardPanViewFractionPerSecond = 0.35
  /// Smooth Orbit keyboard multiplicative dolly rate per second (`exp(±rate * dt)`).
  public static let keyboardDollyRatePerSecond = 0.9
  /// Speed multiplier when Shift is held during Orbit keyboard pan/dolly.
  public static let keyboardShiftBoost = 2.5
  /// Precision multiplier when Alt/Option is held during Orbit keyboard pan/dolly.
  public static let keyboardAltPrecision = 0.35
  /// Fixed framing distance for `distanceMode == "absolute"`.
  static let absoluteDistance = 3.0

  public init() {}

  /// Resets all camera state, framing, limits, and targets back to initial defaults.
  public mutating func reset() {
    self = XROrbitCameraState()
  }

  /// Resets the camera pose to the active authored/default framing and target.
  public mutating func resetCamera() {
    followTarget = nil
    followFrame = nil
    turntable = 0
    customTarget = initialCustomTarget
    fieldOfViewDeg = min(maximumFieldOfViewDeg, max(minimumFieldOfViewDeg, framedFieldOfViewDeg))
    targetTheta = clampTheta(initialTheta ?? Self.defaultTheta)
    targetPhi = clampPhi(initialPhi ?? Self.defaultPhi)
    targetDistance = clampDistance(resolvedInitialDistance)
    snap()
  }

  /// Applies every option.
  public mutating func apply(_ o: XRCameraOptions) {
    interactive = o.cameraControls
    autoRotate = o.autoRotate
    if !o.autoRotate {
      turntable = 0
    }
    autoRotateDelay = max(0, o.autoRotateDelay)
    autoRotateSpeed = Self.parseRotationPerSecond(o.rotationPerSecond)
    let fovAuto = o.fieldOfView?.trimmingCharacters(in: .whitespaces).lowercased() == "auto"
    let parsedFov = Self.parseFieldOfView(o.fieldOfView)
    if fovAuto {
      framedFieldOfViewDeg = Self.defaultFieldOfViewDeg
    } else if let f = parsedFov {
      framedFieldOfViewDeg = min(179, max(1, f))
    }
    if let z = o.zoomSensitivity, z.isFinite, z >= 0 { zoomSensitivity = z }
    if let p = o.panSensitivity, p.isFinite, p >= 0 { panSensitivity = p }
    disablePan = o.disablePan
    disableZoom = o.disableZoom
    skyboxHeight = o.skyboxHeight.flatMap { Self.parseMeters($0.trimmingCharacters(in: .whitespaces)) }
      .map { max(0, $0) } ?? 0
    modelOrientation = Self.parseOrientation(o.orientation)
    modelScale = Self.parseScale(o.scale)
    // Like `<model-viewer>`, a new transform updates the bounds but does not re-frame.
    updateTransformedBounds()
    // Limits persist across partial option updates; only set values (or "auto") change them.
    if o.minFieldOfView?.trimmingCharacters(in: .whitespaces).lowercased() == "auto" {
      minimumFieldOfViewDeg = Self.defaultMinFieldOfViewDeg
    } else if let v = Self.parseFieldOfView(o.minFieldOfView) {
      minimumFieldOfViewDeg = min(179, max(1, v))
    }
    if o.maxFieldOfView?.trimmingCharacters(in: .whitespaces).lowercased() == "auto" {
      hasExplicitMaxFieldOfView = false
    } else if let v = Self.parseFieldOfView(o.maxFieldOfView) {
      hasExplicitMaxFieldOfView = true
      maximumFieldOfViewDeg = min(179, max(1, v))
    }
    if !hasExplicitMaxFieldOfView {
      maximumFieldOfViewDeg = max(Self.defaultFieldOfViewDeg, framedFieldOfViewDeg)
    }
    maximumFieldOfViewDeg = max(minimumFieldOfViewDeg, maximumFieldOfViewDeg)
    let baseFov = (fovAuto || parsedFov != nil) ? framedFieldOfViewDeg : fieldOfViewDeg
    fieldOfViewDeg = min(maximumFieldOfViewDeg, max(minimumFieldOfViewDeg, baseFov))
    if let mode = o.distanceMode?.trimmingCharacters(in: .whitespaces).lowercased(),
      mode == "absolute" || mode == "relative" || mode == "auto"
    {
      distanceMode = mode
    } else {
      distanceMode = "auto"
    }
    initialCustomTarget = Self.parseCameraTarget(o.cameraTarget)
    customTarget = initialCustomTarget
    applyLimits(o.minCameraOrbit, o.maxCameraOrbit)
    applyOrbit(o.cameraOrbit)
    // A sim follow camera keeps its framing when host camera options change.
    if let f = followFrame {
      targetPhi = clampPhi(f.phi)
      targetDistance = f.distance
      autoRotate = false
      turntable = 0
    }
  }

  /// Follows `target` (world meters) every frame, overriding `camera-target`, as the web viewer
  /// does for an `xr-live-sim` character; `nil` stops following.
  public mutating func follow(_ target: SIMD3<Double>?) {
    if let t = target, t.x.isFinite, t.y.isFinite, t.z.isFinite {
      followTarget = t
    } else {
      followTarget = nil
      if followFrame != nil {
        followFrame = nil
        targetPhi = clampPhi(initialPhi ?? Self.defaultPhi)
        targetDistance = clampDistance(resolvedInitialDistance)
      }
    }
  }

  /// Eases to a follow framing: `polarDeg` from straight down (the web `setCamera` convention, so
  /// `90` is level), `distance` meters, and optional `thetaDeg` initial azimuth. Bounds distance
  /// limits do not apply (a first-person camera sits 5 cm from its target). Stops auto-rotate.
  public mutating func frameFollow(polarDeg: Double, distance: Double, thetaDeg: Double? = nil) {
    if let td = thetaDeg, td.isFinite { targetTheta = clampTheta(td * .pi / 180) }
    if polarDeg.isFinite { targetPhi = clampPhi((90 - polarDeg) * .pi / 180) }
    if distance.isFinite { targetDistance = min(1e4, max(0.01, distance)) }
    followFrame = (targetPhi, targetDistance)
    autoRotate = false
    turntable = 0
  }

  /// The 100% framing distance (`<model-viewer>` idealCameraDistance): `boundsRadius / sin(fov /
  /// 2)`, or `3.0m` when `distanceMode == "absolute"`. `%` radii and `zoom` are relative to it.
  public var idealDistance: Double {
    if distanceMode == "absolute" { return Self.absoluteDistance }
    return framingRadius / max(0.1, sin(framedFieldOfViewDeg * .pi / 360))
  }

  /// Radius of a sphere about the camera target that encloses the bounds (`<model-viewer>`
  /// measures its framing sphere about the target): `boundsRadius + |camera-target −
  /// boundsCenter|`, an upper bound of the exact vertex radius, or `boundsRadius` without a
  /// `camera-target`.
  public var framingRadius: Double {
    guard let t = customTarget else { return boundsRadius }
    return boundsRadius + simd_length(t - boundsCenter)
  }

  /// The default distance: `105%` of `idealDistance` (`3.0m` when `"absolute"`).
  public var defaultDistance: Double {
    distanceMode == "absolute"
      ? Self.absoluteDistance : idealDistance * Self.defaultRadiusPercent / 100
  }

  /// The authored `camera-orbit` radius (meters or `%` of `idealDistance`), else the default.
  private var resolvedInitialDistance: Double {
    if let d = initialDistance { return d }
    if let pct = initialDistancePercent { return idealDistance * pct / 100 }
    return defaultDistance
  }

  /// Frames the scene after a load (initial orbit radius, else `105%` of `idealDistance`, else
  /// `3.0m` when `distanceMode == "absolute"`) and snaps the easing. Pass `idealAspect` from
  /// `XRLiveRuntimeSession.sceneIdealAspect` or `computeIdealAspect(...)` to widen the vertical
  /// field of view on narrow viewports like `<model-viewer>`.
  public mutating func setBounds(
    center: SIMD3<Double>, radius: Double, idealAspect: Double? = nil
  ) {
    if center.x.isFinite && center.y.isFinite && center.z.isFinite { rawBoundsCenter = center }
    rawBoundsRadius = (radius.isFinite && radius > 1e-6) ? radius : 1
    updateTransformedBounds()
    if let aspect = idealAspect, aspect.isFinite, aspect > 0 {
      self.idealAspect = aspect
    } else {
      self.idealAspect = 1
    }
    turntable = 0
    targetTheta = clampTheta(initialTheta ?? targetTheta)
    targetPhi = clampPhi(initialPhi ?? targetPhi)
    targetDistance = clampDistance(resolvedInitialDistance)
    snap()
  }

  /// Sets `<model-viewer>`'s `idealAspect` (width / height) for narrow-viewport vertical FOV
  /// widening; non-finite or non-positive values fall back to `1`.
  public mutating func setIdealAspect(_ value: Double) {
    idealAspect = (value.isFinite && value > 0) ? value : 1
  }

  /// Whether an explicit `camera-target` is active.
  public var hasCustomTarget: Bool { customTarget != nil }

  /// Vertical field of view (degrees) widened for a viewport of `aspect` (width / height) so the
  /// framed model is not clipped horizontally, matching `<model-viewer>` `ModelScene.adjustedFoV`
  /// and the web viewer (`adjustFovDeg`):
  /// `2 * atan(tan(fieldOfViewDeg / 2) * max(1, idealAspect / aspect))`, capped only at `179°` to
  /// avoid singular projection matrices. `minimumFieldOfViewDeg` stays un-widened.
  public func effectiveFieldOfViewDeg(aspect: Double) -> Double {
    let maxDeg = effectiveMaximumFieldOfViewDeg(aspect: aspect)
    return min(maxDeg, max(minimumFieldOfViewDeg, adjustedFieldOfViewDeg(fieldOfViewDeg, aspect: aspect)))
  }

  /// `maximumFieldOfViewDeg` widened for a narrow viewport of `aspect` (width / height).
  public func effectiveMaximumFieldOfViewDeg(aspect: Double) -> Double {
    max(minimumFieldOfViewDeg, adjustedFieldOfViewDeg(maximumFieldOfViewDeg, aspect: aspect))
  }

  private func adjustedFieldOfViewDeg(_ fovDeg: Double, aspect: Double) -> Double {
    let a = (aspect.isFinite && aspect > 0) ? max(0.01, aspect) : 1.0
    let ideal = (idealAspect.isFinite && idealAspect > 0) ? idealAspect : 1.0
    let clamped = min(179.0, max(1.0, fovDeg))
    let scale = max(1.0, ideal / a)
    if scale <= 1.0 { return clamped }
    let vertical = tan(clamped * .pi / 360) * scale
    return min(179.0, 2 * atan(vertical) * 180 / .pi)
  }

  /// Computes `<model-viewer>`'s `idealAspect` (`ModelScene.updateFraming`) from world-space
  /// `points` (mesh vertices or transformed AABB corners) about `center` for a framing sphere of
  /// `radius` at `framedFovDeg` (default 30°). Returns `1` when `points` is empty or degenerate.
  public static func computeIdealAspect(
    points: [SIMD3<Double>],
    center: SIMD3<Double>,
    radius: Double,
    framedFovDeg: Double = defaultFieldOfViewDeg
  ) -> Double {
    guard !points.isEmpty, radius.isFinite, radius > 1e-6 else { return 1 }
    let fov =
      (framedFovDeg.isFinite && framedFovDeg > 0 && framedFovDeg < 180)
      ? framedFovDeg : defaultFieldOfViewDeg
    let halfRad = fov * .pi / 360
    let tanHalf = tan(halfRad)
    guard tanHalf > 1e-6 else { return 1 }
    let idealDist = radius / max(0.1, sin(halfRad))
    var maxHorizTan = 0.0
    for p in points {
      guard p.x.isFinite && p.y.isFinite && p.z.isFinite else { continue }
      let dx = p.x - center.x
      let dy = p.y - center.y
      let dz = p.z - center.z
      let denom = idealDist - abs(dy)
      if denom > 1e-4 {
        let t = hypot(dx, dz) / denom
        if t > maxHorizTan { maxHorizTan = t }
      }
    }
    return maxHorizTan > 0 ? maxHorizTan / tanHalf : 1
  }

  /// Computes `idealAspect` from a centered axis-aligned box's `halfExtent` and framing `radius`
  /// (fallback when per-mesh geometry bounds are unavailable).
  public static func computeIdealAspectFromBox(
    halfExtent: SIMD3<Double>,
    radius: Double,
    framedFovDeg: Double = defaultFieldOfViewDeg
  ) -> Double {
    let hx = abs(halfExtent.x)
    let hy = abs(halfExtent.y)
    let hz = abs(halfExtent.z)
    guard hx.isFinite && hy.isFinite && hz.isFinite, radius.isFinite, radius > 1e-6 else {
      return 1
    }
    let fov =
      (framedFovDeg.isFinite && framedFovDeg > 0 && framedFovDeg < 180)
      ? framedFovDeg : defaultFieldOfViewDeg
    let halfRad = fov * .pi / 360
    let tanHalf = tan(halfRad)
    guard tanHalf > 1e-6 else { return 1 }
    let idealDist = radius / max(0.1, sin(halfRad))
    let denom = idealDist - hy
    guard denom > 1e-4 else { return 1 }
    let maxHorizTan = hypot(hx, hz) / denom
    return maxHorizTan > 0 ? maxHorizTan / tanHalf : 1
  }

  /// Jumps the eased state to the targets.
  public mutating func snap() {
    theta = targetTheta
    phi = targetPhi
    distance = targetDistance
  }

  /// Orbit drag by a pointer delta in points (0.008 rad / pt, as on web).
  public mutating func drag(dx: Double, dy: Double, now: TimeInterval) {
    guard interactive, dx.isFinite, dy.isFinite else { return }
    lastInteraction = now
    targetTheta = clampTheta(targetTheta - dx * 0.008)
    targetPhi = clampPhi(targetPhi + dy * 0.008)
  }

  /// Pinch zoom: `scale > 1` (fingers apart) moves closer. No-op with `disableZoom`.
  public mutating func pinch(scale: Double, now: TimeInterval) {
    guard interactive, !disableZoom, scale.isFinite, scale > 0 else { return }
    lastInteraction = now
    targetDistance = clampDistance(targetDistance / pow(scale, zoomSensitivity))
  }

  /// `<model-viewer>` `zoom(keyPresses)`: each step moves 10% closer (negative zooms out).
  public mutating func zoom(steps: Double, now: TimeInterval) {
    guard interactive, !disableZoom, steps.isFinite, steps != 0 else { return }
    lastInteraction = now
    targetDistance = clampDistance(
      targetDistance * pow(steps > 0 ? 0.9 : 1.1, abs(steps) * zoomSensitivity))
  }

  /// Marks an interaction (pauses auto-rotate for its delay).
  public mutating func touch(now: TimeInterval) { lastInteraction = now }

  /// Incrementally orbits/zooms the target camera (matching Web `ThreeJsView.nudgeCamera`).
  /// `dPhiDeg` is a polar-angle delta from +Y (negative pitches higher above the horizon).
  /// Respects `interactive` and `disableZoom`.
  public mutating func nudgeOrbit(
    dThetaDeg: Double,
    dPhiDeg: Double,
    distanceScale: Double = 1.0,
    now: TimeInterval
  ) {
    guard interactive else { return }
    var moved = false
    if dThetaDeg.isFinite, dThetaDeg != 0 {
      targetTheta = clampTheta(targetTheta + dThetaDeg * .pi / 180)
      moved = true
    }
    if dPhiDeg.isFinite, dPhiDeg != 0 {
      // `phi` is elevation (90° − polar), so decreasing polar raises elevation.
      targetPhi = clampPhi(targetPhi - dPhiDeg * .pi / 180)
      moved = true
    }
    if !disableZoom, distanceScale.isFinite, distanceScale > 0, distanceScale != 1 {
      targetDistance = clampDistance(targetDistance * distanceScale)
      moved = true
    }
    if moved { lastInteraction = now }
  }

  /// Advances smooth Orbit keyboard pan (`panRight` +1 = right, `panUp` +1 = up) and
  /// multiplicative dolly (`dollyIn` +1 = closer) for `dt` seconds. Respects `interactive`,
  /// `disablePan`, `disableZoom`, and orbit bounds/limits.
  @discardableResult
  public mutating func stepKeyboardOrbit(
    panRight: Double,
    panUp: Double,
    dollyIn: Double,
    dt: TimeInterval,
    viewHeight: Double = 600,
    now: TimeInterval
  ) -> Bool {
    guard interactive, dt.isFinite, dt > 0 else { return false }
    let d = min(0.1, dt)
    var moved = false
    let pr = panRight.isFinite ? panRight : 0
    let pu = panUp.isFinite ? panUp : 0
    if !disablePan, followTarget == nil, (pr != 0 || pu != 0) {
      let h = (viewHeight.isFinite && viewHeight > 0) ? viewHeight : 150
      let px = Self.keyboardPanViewFractionPerSecond * h * d
      pan(dx: -pr * px, dy: pu * px, viewHeight: h, now: now)
      moved = true
    }
    if !disableZoom, dollyIn.isFinite, dollyIn != 0 {
      targetDistance = clampDistance(
        targetDistance * exp(-dollyIn * Self.keyboardDollyRatePerSecond * d))
      lastInteraction = now
      moved = true
    }
    return moved
  }

  /// `<model-viewer>` pan (two-finger drag): moves the target by a screen drag of `dx`, `dy`
  /// points in a view `viewHeight` points tall, clamped to the bounding sphere. No-op with
  /// `disablePan` or without camera controls.
  public mutating func pan(dx: Double, dy: Double, viewHeight: Double, now: TimeInterval) {
    guard interactive, !disablePan, followTarget == nil, dx.isFinite, dy.isFinite else { return }
    lastInteraction = now
    let h = (viewHeight.isFinite && viewHeight > 0) ? viewHeight : 150
    let k = distance * fieldOfViewDeg * 0.018 * panSensitivity / h
    // `phi` is elevation here; `<model-viewer>` uses the polar angle (π/2 − phi).
    let cp = sin(phi)
    let sp = cos(phi)
    let st = sin(theta)
    let ct = cos(theta)
    let delta = SIMD3<Double>(-ct * dx - cp * st * dy, sp * dy, st * dx - cp * ct * dy) * k
    var v = (customTarget ?? boundsCenter) + delta - boundsCenter
    let len = simd_length(v)
    if len > boundsRadius { v *= boundsRadius / len }
    customTarget = boundsCenter + v
  }

  /// Column-major `orientation` / `scale` model matrix (scale, then YXZ Euler rotation).
  public var modelTransformMatrix: simd_float4x4 {
    Self.modelTransformMatrix(orientation: modelOrientation, scale: modelScale)
  }

  /// Model root matrix: the turntable applied after `orientation` / `scale`.
  public var modelRootMatrix: simd_float4x4 { simd_mul(turntableMatrix, modelTransformMatrix) }

  private mutating func updateTransformedBounds() {
    let m = Self.modelTransformMatrix(orientation: modelOrientation, scale: modelScale)
    let c = simd_mul(
      m, SIMD4<Float>(Float(rawBoundsCenter.x), Float(rawBoundsCenter.y), Float(rawBoundsCenter.z), 1))
    boundsCenter = SIMD3<Double>(Double(c.x), Double(c.y), Double(c.z))
    let s = max(abs(modelScale.x), abs(modelScale.y), abs(modelScale.z))
    boundsRadius = max(1e-6, rawBoundsRadius * (s > 0 ? s : 1))
  }

  /// Eases toward the targets (12% per 60 Hz frame) and advances auto-rotate. Returns a change
  /// to report, or `nil`.
  public mutating func step(dt: TimeInterval, now: TimeInterval, pointerDown: Bool = false)
    -> XRCameraChange?
  {
    let d = dt.isFinite ? min(0.25, max(0, dt)) : 0
    if autoRotate && !pointerDown && now - lastInteraction >= autoRotateDelay {
      turntable = (turntable + autoRotateSpeed * d).truncatingRemainder(dividingBy: 2 * .pi)
    }
    let k = 1 - pow(1 - 0.12, d * 60)
    theta += (targetTheta - theta) * k
    phi += (targetPhi - phi) * k
    distance += (targetDistance - distance) * k
    return pollChange()
  }

  /// The current change if θ / φ moved ≥ 1° or zoom ≥ 0.02 since the last report.
  public mutating func pollChange() -> XRCameraChange? {
    let deg = theta * 180 / .pi
    let thetaDeg =
      Int(
        ((deg.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360))
          .rounded()) % 360
    // Report the polar angle (model-viewer `camera-orbit` semantics); `phi` is elevation.
    let phiDeg = Int((90 - phi * 180 / .pi).rounded())
    let zoom = ((idealDistance / distance) * 100).rounded() / 100
    if let (t, p, z) = lastReported, abs(thetaDeg - t) < 1, abs(phiDeg - p) < 1,
      abs(zoom - z) < 0.02
    {
      return nil
    }
    lastReported = (thetaDeg, phiDeg, zoom)
    return XRCameraChange(
      theta: thetaDeg, phi: phiDeg, zoom: zoom, distance: (distance * 100).rounded() / 100)
  }

  /// The orbit target (the follow target, else `camera-target`, else the bounds center).
  public var target: SIMD3<Double> { followTarget ?? customTarget ?? boundsCenter }

  /// `target + distance × (cosφ sinθ, sinφ, cosφ cosθ)`.
  public var eye: SIMD3<Double> {
    target + distance * SIMD3<Double>(cos(phi) * sin(theta), sin(phi), cos(phi) * cos(theta))
  }

  /// Turntable pivot: the camera target (`camera-target`, else `boundsCenter`), so auto-rotate
  /// spins the model in place under the camera like `<model-viewer>`. A follow target is excluded
  /// (following stops auto-rotate).
  public var turntablePivot: SIMD3<Double> { customTarget ?? boundsCenter }

  /// Column-major turntable model matrix (rotation about +Y through `turntablePivot`).
  public var turntableMatrix: simd_float4x4 {
    let c = cos(turntable)
    let s = sin(turntable)
    let cx = turntablePivot.x
    let cz = turntablePivot.z
    return simd_float4x4(
      columns: (
        SIMD4<Float>(Float(c), 0, Float(-s), 0),
        SIMD4<Float>(0, 1, 0, 0),
        SIMD4<Float>(Float(s), 0, Float(c), 0),
        SIMD4<Float>(Float(cx - (c * cx + s * cz)), 0, Float(cz - (-s * cx + c * cz)), 1)
      ))
  }

  /// World ray through normalized device coordinates (`ndc` in −1…1, +Y up) for `aspect`.
  public func viewportRay(ndc: SIMD2<Double>, aspect: Double) -> (
    origin: SIMD3<Double>, direction: SIMD3<Double>
  ) {
    let o = eye
    var f = target - o
    f = simd_length(f) > 1e-12 ? simd_normalize(f) : SIMD3<Double>(0, 0, -1)
    var r = SIMD3<Double>(-f.z, 0, f.x)
    r = simd_length(r) > 1e-12 ? simd_normalize(r) : SIMD3<Double>(1, 0, 0)
    let u = simd_cross(r, f)
    let a = (aspect.isFinite && aspect > 0) ? aspect : 1
    let tanHalf = tan(effectiveFieldOfViewDeg(aspect: a) * .pi / 360)
    let d = simd_normalize(f + r * (ndc.x * tanHalf * a) + u * (ndc.y * tanHalf))
    return (o, d)
  }

  private mutating func applyOrbit(_ s: String?) {
    let parts = s.map(Self.split) ?? []
    if parts.isEmpty {
      let hadInitial =
        initialTheta != nil ||
        initialPhi != nil ||
        initialDistance != nil ||
        initialDistancePercent != nil
      initialTheta = nil
      initialPhi = nil
      initialDistance = nil
      initialDistancePercent = nil
      if hadInitial {
        targetTheta = clampTheta(Self.defaultTheta)
        targetPhi = clampPhi(Self.defaultPhi)
        targetDistance = clampDistance(defaultDistance)
      }
      return
    }
    guard parts.count >= 2 else { return }
    let t = Self.parseAngleDeg(parts[0])
    let p = Self.parseAngleDeg(parts[1])
    // `<model-viewer>`: an `auto` angle is the default orbit (θ 0°, polar 75°).
    let autoTheta = parts[0] == "auto"
    let autoPhi = parts[1] == "auto"
    let r = parts.count > 2 ? parts[2] : nil
    var d: Double?
    if let r = r, !r.hasSuffix("%"), let v = Self.parseMeters(r), v > 0 { d = v }
    // `%` radii are relative to `idealDistance`; an `auto` radius is the default distance
    // (`105%`, or `3m` in absolute mode).
    let autoRadius = r == "auto"
    var pct: Double?
    if let r = r, r.hasSuffix("%"), let v = Double(String(r.dropLast())), v.isFinite, v > 0 {
      pct = v
    }
    guard t != nil || p != nil || d != nil || pct != nil || autoTheta || autoPhi || autoRadius
    else { return }
    // `camera-orbit` phi is polar from +Y (model-viewer); internal `phi` is elevation.
    let thetaDeg: Double? = autoTheta ? 0 : t
    let polarDeg: Double? = autoPhi ? 75 : p
    initialTheta = thetaDeg.map { $0 * .pi / 180 }
    initialPhi = polarDeg.map { (90 - $0) * .pi / 180 }
    initialDistance = d
    initialDistancePercent = pct
    if let v = initialTheta { targetTheta = clampTheta(v) }
    if let v = initialPhi { targetPhi = clampPhi(v) }
    if d != nil || pct != nil || autoRadius {
      targetDistance = clampDistance(resolvedInitialDistance)
    }
  }

  private mutating func applyLimits(_ lo: String?, _ hi: String?) {
    let a = Self.parseOrbitLimit(lo)
    let b = Self.parseOrbitLimit(hi)
    minTheta = a.0.map { $0 * .pi / 180 } ?? -.infinity
    maxTheta = b.0.map { $0 * .pi / 180 } ?? .infinity
    // Polar limits map to inverted elevation limits: max polar -> min elevation.
    minPhi = b.1.map { max(-Self.phiLimit, (90 - $0) * .pi / 180) } ?? -Self.phiLimit
    maxPhi = a.1.map { min(Self.phiLimit, (90 - $0) * .pi / 180) } ?? Self.phiLimit
    minDistance = a.2
    maxDistance = b.2
    targetTheta = clampTheta(targetTheta)
    targetPhi = clampPhi(targetPhi)
    targetDistance = clampDistance(targetDistance)
  }

  private func clampTheta(_ v: Double) -> Double { max(minTheta, min(maxTheta, v)) }
  private func clampPhi(_ v: Double) -> Double { max(minPhi, min(maxPhi, v)) }
  private func clampDistance(_ v: Double) -> Double {
    max(
      minDistance ?? boundsRadius * 0.5,
      min(maxDistance ?? max(boundsRadius * 8, defaultDistance * 2), v))
  }

  // MARK: Attribute parsing (shared grammar with the web element)

  static func split(_ s: String) -> [String] {
    s.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
  }

  /// `"30deg"`, `"0.5rad"` or a bare number (degrees); `auto` / invalid → `nil`.
  public static func parseAngleDeg(_ s: String) -> Double? {
    let t = s.lowercased()
    if t == "auto" { return nil }
    if t.hasSuffix("rad") {
      return Double(t.dropLast(3)).flatMap { $0.isFinite ? $0 * 180 / .pi : nil }
    }
    let body = t.hasSuffix("deg") ? String(t.dropLast(3)) : t
    return Double(body).flatMap { $0.isFinite ? $0 : nil }
  }

  /// `"2.5m"`, `"150cm"`, `"1500mm"` or a bare number.
  public static func parseMeters(_ s: String) -> Double? {
    let t = s.trimmingCharacters(in: .whitespaces).lowercased()
    let v: Double?
    if t.hasSuffix("cm") {
      v = Double(t.dropLast(2)).map { $0 / 100 }
    } else if t.hasSuffix("mm") {
      v = Double(t.dropLast(2)).map { $0 / 1000 }
    } else if t.hasSuffix("m") {
      v = Double(t.dropLast(1))
    } else {
      v = Double(t)
    }
    return v.flatMap { $0.isFinite ? $0 : nil }
  }

  /// `min/max-camera-orbit` → (θ°, φ°, meters).
  public static func parseOrbitLimit(_ s: String?) -> (Double?, Double?, Double?) {
    guard let s = s else { return (nil, nil, nil) }
    let p = split(s)
    return (
      p.count > 0 ? parseAngleDeg(p[0]) : nil,
      p.count > 1 ? parseAngleDeg(p[1]) : nil,
      p.count > 2 && p[2].lowercased() != "auto" ? parseMeters(p[2]) : nil
    )
  }

  /// `camera-target` (`"x y z"`).
  public static func parseCameraTarget(_ s: String?) -> SIMD3<Double>? {
    guard let s = s else { return nil }
    let p = split(s)
    guard p.count >= 3, let x = parseMeters(p[0]), let y = parseMeters(p[1]),
      let z = parseMeters(p[2])
    else { return nil }
    return SIMD3<Double>(x, y, z)
  }

  /// `orientation` (`"roll pitch yaw"`): radians unless suffixed `deg` (the `<model-viewer>`
  /// grammar), as (roll, pitch, yaw) radians.
  public static func parseOrientation(_ s: String?) -> SIMD3<Double> {
    let p = s.map(split) ?? []
    func angle(_ i: Int) -> Double {
      guard i < p.count else { return 0 }
      let t = p[i].lowercased()
      let v: Double? =
        t.hasSuffix("deg")
        ? Double(t.dropLast(3)).map { $0 * .pi / 180 }
        : Double(t.hasSuffix("rad") ? String(t.dropLast(3)) : t)
      return v.flatMap { $0.isFinite ? $0 : nil } ?? 0
    }
    return SIMD3<Double>(angle(0), angle(1), angle(2))
  }

  /// `scale` (`"x y z"`); missing or invalid components are 1.
  public static func parseScale(_ s: String?) -> SIMD3<Double> {
    let p = s.map(split) ?? []
    func f(_ i: Int) -> Double { i < p.count ? (Double(p[i]).flatMap { $0.isFinite ? $0 : nil } ?? 1) : 1 }
    return SIMD3<Double>(f(0), f(1), f(2))
  }

  /// Column-major model matrix for `orientation` (roll, pitch, yaw) and `scale`, matching
  /// three.js `Euler(pitch, yaw, roll, 'YXZ')` applied after the scale.
  public static func modelTransformMatrix(orientation o: SIMD3<Double>, scale s: SIMD3<Double>)
    -> simd_float4x4
  {
    let a = cos(o.y)
    let b = sin(o.y)
    let c = cos(o.z)
    let d = sin(o.z)
    let e = cos(o.x)
    let f = sin(o.x)
    let ce = c * e
    let cf = c * f
    let de = d * e
    let df = d * f
    return simd_float4x4(
      columns: (
        SIMD4<Float>(Float((ce + df * b) * s.x), Float(a * f * s.x), Float((cf * b - de) * s.x), 0),
        SIMD4<Float>(Float((de * b - cf) * s.y), Float(a * e * s.y), Float((df + ce * b) * s.y), 0),
        SIMD4<Float>(Float(a * d * s.z), Float(-b * s.z), Float(a * c * s.z), 0),
        SIMD4<Float>(0, 0, 0, 1)
      ))
  }

  /// `field-of-view`.
  public static func parseFieldOfView(_ s: String?) -> Double? {
    s.flatMap { parseAngleDeg($0.trimmingCharacters(in: .whitespaces)) }
  }

  /// `rotation-per-second` (`"30deg"`, `"0.5rad"`, `"10%"`); `auto` / default π/32 rad/s
  /// (`<model-viewer>`).
  public static func parseRotationPerSecond(_ s: String?) -> Double {
    guard let t = s?.trimmingCharacters(in: .whitespaces), !t.isEmpty else {
      return defaultRotationSpeed
    }
    var numeric = ""
    for ch in t {
      if ch.isNumber || ch == "." || ch == "-" || ch == "+" || ch == "e" || ch == "E" {
        numeric.append(ch)
      } else {
        break
      }
    }
    guard let n = Double(numeric), n.isFinite else { return defaultRotationSpeed }
    if t.hasSuffix("rad") { return n }
    if t.hasSuffix("%") { return n / 100 * 2 * .pi }
    return n * .pi / 180
  }
}

/// Platform-neutral Orbit mode hardware-keyboard controller matching Web `<three-live>`
/// (`WASD + Q/E` smooth pan/dolly, `Shift+Arrows` pan, `Arrows` / `Alt+Arrows` orbit,
/// `+/-`/`PageUp`/`PageDown` zoom, `R`/`Home` reset) while ignoring `Command`/`Control` combos.
public struct XROrbitKeyboardController: Sendable {
  private var keysDown = Set<String>()
  private var shiftHeld = false
  private var altHeld = false

  public var hasHeldKeys: Bool { !keysDown.isEmpty }

  public init() {}

  /// Clears all held keys and modifier state (call on focus loss or mode switch).
  public mutating func clearKeys() {
    keysDown.removeAll()
    shiftHeld = false
    altHeld = false
  }

  /// Canonicalizes a Web `KeyboardEvent.code` or key name into an Orbit key token.
  public static func canonicalCode(_ raw: String) -> String {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch lower {
    case "keyw", "w": return "w"
    case "keys", "s": return "s"
    case "keya", "a": return "a"
    case "keyd", "d": return "d"
    case "keyq", "q": return "q"
    case "keye", "e": return "e"
    case "keyr", "r": return "r"
    case "shiftleft", "shiftright", "shift": return "shift"
    case "altleft", "altright", "alt": return "alt"
    case "arrowleft": return "arrowleft"
    case "arrowright": return "arrowright"
    case "arrowup": return "arrowup"
    case "arrowdown": return "arrowdown"
    case "+", "=", "equal", "numpadadd", "pageup": return "zoomin"
    case "-", "_", "minus", "numpadsubtract", "pagedown": return "zoomout"
    case "home": return "home"
    default: return ""
    }
  }

  private static func isHoldKey(_ k: String) -> Bool {
    k == "w" || k == "s" || k == "a" || k == "d" || k == "q" || k == "e"
  }

  /// Processes a key press or release. Returns `true` if handled by Orbit camera controls.
  /// Always ignores `ctrl` / `meta` (Command) modifier combos on key-down.
  @discardableResult
  public mutating func handleKey(
    _ code: String,
    down: Bool,
    shift: Bool = false,
    alt: Bool = false,
    ctrl: Bool = false,
    meta: Bool = false,
    orbit: inout XROrbitCameraState,
    viewHeight: Double = 600,
    now: TimeInterval
  ) -> Bool {
    let k = Self.canonicalCode(code)
    guard !k.isEmpty else { return false }
    if !down {
      if k == "shift" { shiftHeld = shift }
      if k == "alt" { altHeld = alt }
      if Self.isHoldKey(k) {
        let removed = keysDown.remove(k) != nil
        if keysDown.isEmpty {
          shiftHeld = false
          altHeld = false
        }
        return removed
      }
      return false
    }

    guard !ctrl, !meta else { return false }
    guard orbit.interactive else {
      clearKeys()
      return false
    }

    if k == "shift" {
      shiftHeld = true
      return false
    }
    if k == "alt" {
      altHeld = true
      return false
    }

    if Self.isHoldKey(k) {
      let isDolly = (k == "w" || k == "s")
      if isDolly ? orbit.disableZoom : orbit.disablePan { return false }
      shiftHeld = shift
      altHeld = alt
      keysDown.insert(k)
      return true
    }

    let isArrow =
      k == "arrowleft" || k == "arrowright" || k == "arrowup" || k == "arrowdown"
    if isArrow && shift {
      guard !alt, !orbit.disablePan else { return false }
      let dx = k == "arrowleft" ? -10.0 : (k == "arrowright" ? 10.0 : 0.0)
      let dy = k == "arrowup" ? -10.0 : (k == "arrowdown" ? 10.0 : 0.0)
      orbit.pan(dx: dx, dy: dy, viewHeight: viewHeight, now: now)
      return true
    }

    if !isArrow && alt { return false }

    let dTheta = (isArrow && alt) ? 5.0 : 15.0
    let dPhi = (isArrow && alt) ? 3.0 : 10.0
    switch k {
    case "arrowleft":
      orbit.nudgeOrbit(dThetaDeg: -dTheta, dPhiDeg: 0, distanceScale: 1, now: now)
      return true
    case "arrowright":
      orbit.nudgeOrbit(dThetaDeg: dTheta, dPhiDeg: 0, distanceScale: 1, now: now)
      return true
    case "arrowup":
      orbit.nudgeOrbit(dThetaDeg: 0, dPhiDeg: -dPhi, distanceScale: 1, now: now)
      return true
    case "arrowdown":
      orbit.nudgeOrbit(dThetaDeg: 0, dPhiDeg: dPhi, distanceScale: 1, now: now)
      return true
    case "zoomin":
      guard !orbit.disableZoom else { return false }
      orbit.nudgeOrbit(dThetaDeg: 0, dPhiDeg: 0, distanceScale: 0.88, now: now)
      return true
    case "zoomout":
      guard !orbit.disableZoom else { return false }
      orbit.nudgeOrbit(dThetaDeg: 0, dPhiDeg: 0, distanceScale: 1.12, now: now)
      return true
    case "home", "r":
      orbit.resetCamera()
      orbit.touch(now: now)
      return true
    default:
      return false
    }
  }

  /// Advances held `WASD + Q/E` Orbit pan/dolly smoothly for `dt` seconds.
  @discardableResult
  public mutating func step(
    dt: TimeInterval,
    orbit: inout XROrbitCameraState,
    viewHeight: Double = 600,
    now: TimeInterval
  ) -> Bool {
    guard orbit.interactive else {
      clearKeys()
      return false
    }
    guard !keysDown.isEmpty else { return false }
    var panRight = (keysDown.contains("d") ? 1.0 : 0.0) - (keysDown.contains("a") ? 1.0 : 0.0)
    var panUp = (keysDown.contains("e") ? 1.0 : 0.0) - (keysDown.contains("q") ? 1.0 : 0.0)
    let dollyIn = (keysDown.contains("w") ? 1.0 : 0.0) - (keysDown.contains("s") ? 1.0 : 0.0)
    if panRight != 0 && panUp != 0 {
      let inv = 1.0 / hypot(panRight, panUp)
      panRight *= inv
      panUp *= inv
    }
    let mult =
      shiftHeld
      ? XROrbitCameraState.keyboardShiftBoost
      : (altHeld ? XROrbitCameraState.keyboardAltPrecision : 1.0)
    return orbit.stepKeyboardOrbit(
      panRight: panRight * mult,
      panUp: panUp * mult,
      dollyIn: dollyIn * mult,
      dt: dt,
      viewHeight: viewHeight,
      now: now
    )
  }
}

#if canImport(UIKit) && !os(watchOS)
@available(iOS 13.4, tvOS 13.4, *)
extension XROrbitKeyboardController {
  /// Maps a UIKit `UIKey` (iPadOS / Mac Catalyst hardware keyboard) to a canonical Orbit key code.
  @MainActor
  public static func keyCode(for key: UIKey) -> String? {
    switch key.keyCode {
    case .keyboardW: return "KeyW"
    case .keyboardS: return "KeyS"
    case .keyboardA: return "KeyA"
    case .keyboardD: return "KeyD"
    case .keyboardQ: return "KeyQ"
    case .keyboardE: return "KeyE"
    case .keyboardR: return "KeyR"
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    case .keyboardEqualSign, .keypadPlus: return "Equal"
    case .keyboardHyphen, .keypadHyphen: return "Minus"
    case .keyboardPageUp: return "PageUp"
    case .keyboardPageDown: return "PageDown"
    case .keyboardHome: return "Home"
    case .keyboardLeftShift, .keyboardRightShift: return "ShiftLeft"
    case .keyboardLeftAlt, .keyboardRightAlt: return "AltLeft"
    default: return nil
    }
  }

  /// Processes UIKit `pressesBegan`/`pressesEnded` for iPadOS / Mac Catalyst Orbit camera views.
  @MainActor
  @discardableResult
  public mutating func handlePresses(
    _ presses: Set<UIPress>,
    down: Bool,
    orbit: inout XROrbitCameraState,
    viewHeight: Double,
    now: TimeInterval
  ) -> Bool {
    var anyHandled = false
    for press in presses {
      guard let key = press.key, let code = Self.keyCode(for: key) else { continue }
      let flags = key.modifierFlags
      if handleKey(
        code,
        down: down,
        shift: flags.contains(.shift),
        alt: flags.contains(.alternate),
        ctrl: flags.contains(.control),
        meta: flags.contains(.command),
        orbit: &orbit,
        viewHeight: viewHeight,
        now: now
      ) {
        anyHandled = true
      }
    }
    return anyHandled
  }
}
#endif
