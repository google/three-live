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

// Platform-neutral (pure Foundation + simd) port of `three-live/src/planar-mirror.ts`.
// Provides Householder planar reflection matrices, reflected camera pose computation,
// Eric Lengyel oblique near-plane projection clipping (both Metal/WebGPU [0, 1] and
// OpenGL [-1, 1] NDC Z), and zero-cost dormant / PMREM fallback gating for Metal & RealityKit.

import Foundation
import simd

/// Why a planar mirror fell back from live off-axis rendering to PMREM IBL.
public enum PlanarMirrorFallbackReason: String, Codable, Equatable, Sendable {
  case hidden
  case xrStereo = "xr-stereo"
  case backFacing = "back-facing"
  case outOfRange = "out-of-range"
  case degenerate
}

/// Result of evaluating whether a planar mirror should execute a live offscreen reflection pass.
public struct PlanarMirrorGateResult: Equatable, Sendable {
  public let active: Bool
  public let distance: Double
  public let signedDistance: Double
  public let reflectionWeight: Double
  public let fallbackReason: PlanarMirrorFallbackReason?

  public init(
    active: Bool,
    distance: Double,
    signedDistance: Double,
    reflectionWeight: Double,
    fallbackReason: PlanarMirrorFallbackReason? = nil
  ) {
    self.active = active
    self.distance = distance
    self.signedDistance = signedDistance
    self.reflectionWeight = reflectionWeight
    self.fallbackReason = fallbackReason
  }
}

/// Reflected virtual camera pose across a planar mirror (right-handed camera frame).
public struct PlanarMirrorReflectedPose: Equatable, Sendable {
  public let position: SIMD3<Double>
  public let target: SIMD3<Double>
  public let up: SIMD3<Double>

  public init(position: SIMD3<Double>, target: SIMD3<Double>, up: SIMD3<Double>) {
    self.position = position
    self.target = target
    self.up = up
  }
}

/// Registered planar mirror surface tracked by `PlanarMirrorController`.
public struct PlanarMirrorSurface: Equatable, Sendable {
  public let id: String
  public let options: XRLivePlanarMirror
  public var worldCenter: SIMD3<Double>
  public var worldNormal: SIMD3<Double>
  public var visible: Bool

  public init(
    id: String,
    options: XRLivePlanarMirror,
    worldCenter: SIMD3<Double>,
    worldNormal: SIMD3<Double>,
    visible: Bool = true
  ) {
    self.id = id
    self.options = options
    self.worldCenter = worldCenter
    self.worldNormal = worldNormal
    self.visible = visible
  }
}

/// Per-frame evaluated pass instruction for a registered planar mirror.
public struct PlanarMirrorPassState: Equatable, Sendable {
  public let id: String
  public let options: XRLivePlanarMirror
  public let gate: PlanarMirrorGateResult
  public let reflectedPose: PlanarMirrorReflectedPose?
  public let obliqueProjection: simd_double4x4?

  public init(
    id: String,
    options: XRLivePlanarMirror,
    gate: PlanarMirrorGateResult,
    reflectedPose: PlanarMirrorReflectedPose? = nil,
    obliqueProjection: simd_double4x4? = nil
  ) {
    self.id = id
    self.options = options
    self.gate = gate
    self.reflectedPose = reflectedPose
    self.obliqueProjection = obliqueProjection
  }
}

/// Pure math + state-machine controller for opt-in real-time planar mirrors on iOS / visionOS.
///
/// Mirrors the TypeScript `PlanarMirrorController` in `three-live/src/planar-mirror.ts`:
/// - Zero work / zero allocations when no mirrors are registered (`isDormant == true`).
/// - Automatic PMREM fallback when a mirror is hidden, back-facing, beyond `maxDistance`,
///   or rendering in stereo XR / Quick Look.
public final class PlanarMirrorController {
  /// Maximum planar mirrors tracked per scene to bound GPU render-target memory.
  public static let maxMirrorsPerScene = 8

  private var surfaces: [PlanarMirrorSurface] = []
  private var lastPassStates: [PlanarMirrorPassState] = []

  public init() {}

  /// Number of registered planar mirrors.
  public var mirrorCount: Int { surfaces.count }

  /// True when no planar mirrors exist in the scene (zero per-frame cost).
  public var isDormant: Bool { surfaces.isEmpty }

  /// Most recent pass evaluations from `evaluateFrame(...)`.
  public var passStates: [PlanarMirrorPassState] { lastPassStates }

  /// Registers planar mirrors from parsed scene node traits + world transforms (capped at 8).
  public func register(surfaces: [PlanarMirrorSurface]) {
    self.surfaces = Array(surfaces.prefix(Self.maxMirrorsPerScene))
    self.lastPassStates = []
  }

  /// Clears all registered mirrors and cached pass states.
  public func clear() {
    surfaces.removeAll()
    lastPassStates.removeAll()
  }

  /// Builds the 4x4 column-major Householder reflection matrix across `(planePoint, planeNormal)`.
  /// Satisfies `R * R = I` and `det(R) = -1`.
  public static func buildReflectionMatrix(
    planePoint: SIMD3<Double>,
    planeNormal: SIMD3<Double>
  ) -> simd_double4x4 {
    let len = simd_length(planeNormal)
    let n = (len.isFinite && len > 1e-8) ? (planeNormal / len) : SIMD3<Double>(0, 0, 1)
    let d = -simd_dot(n, planePoint)

    let c0 = SIMD4<Double>(1 - 2 * n.x * n.x, -2 * n.y * n.x, -2 * n.z * n.x, 0)
    let c1 = SIMD4<Double>(-2 * n.x * n.y, 1 - 2 * n.y * n.y, -2 * n.z * n.y, 0)
    let c2 = SIMD4<Double>(-2 * n.x * n.z, -2 * n.y * n.z, 1 - 2 * n.z * n.z, 0)
    let c3 = SIMD4<Double>(-2 * n.x * d, -2 * n.y * d, -2 * n.z * d, 1)
    return simd_double4x4(columns: (c0, c1, c2, c3))
  }

  /// Computes the reflected virtual camera position, target, and up vector across a mirror plane.
  public static func computeReflectedCameraTransform(
    cameraPosition: SIMD3<Double>,
    cameraForward: SIMD3<Double>,
    cameraUp: SIMD3<Double>,
    planePoint: SIMD3<Double>,
    planeNormal: SIMD3<Double>
  ) -> PlanarMirrorReflectedPose {
    let len = simd_length(planeNormal)
    let n = (len.isFinite && len > 1e-8) ? (planeNormal / len) : SIMD3<Double>(0, 0, 1)

    func reflectPoint(_ p: SIMD3<Double>) -> SIMD3<Double> {
      let dist = simd_dot(p - planePoint, n)
      return p - (2.0 * dist) * n
    }
    func reflectDir(_ v: SIMD3<Double>) -> SIMD3<Double> {
      return v - (2.0 * simd_dot(v, n)) * n
    }

    let pos = reflectPoint(cameraPosition)
    let target = reflectPoint(cameraPosition + cameraForward)
    let up = reflectDir(cameraUp)
    return PlanarMirrorReflectedPose(position: pos, target: target, up: up)
  }

  /// Builds a standard right-handed look-at view matrix (`camera` -> world inverse).
  public static func makeLookAtViewMatrix(
    eye: SIMD3<Double>,
    target: SIMD3<Double>,
    up: SIMD3<Double>
  ) -> simd_double4x4 {
    let fRaw = target - eye
    let fLen = simd_length(fRaw)
    let f = (fLen.isFinite && fLen > 1e-8) ? fRaw / fLen : SIMD3<Double>(0, 0, -1)
    let sRaw = simd_cross(f, up)
    let sLen = simd_length(sRaw)
    let s: SIMD3<Double>
    if sLen.isFinite && sLen > 1e-8 {
      s = sRaw / sLen
    } else {
      let fallbackUp = abs(f.x) < 0.9 ? SIMD3<Double>(1, 0, 0) : SIMD3<Double>(0, 1, 0)
      s = simd_normalize(simd_cross(f, fallbackUp))
    }
    let u = simd_cross(s, f)

    let c0 = SIMD4<Double>(s.x, u.x, -f.x, 0)
    let c1 = SIMD4<Double>(s.y, u.y, -f.y, 0)
    let c2 = SIMD4<Double>(s.z, u.z, -f.z, 0)
    let c3 = SIMD4<Double>(-simd_dot(s, eye), -simd_dot(u, eye), simd_dot(f, eye), 1)
    return simd_double4x4(columns: (c0, c1, c2, c3))
  }

  /// Applies Eric Lengyel's oblique near-plane clipping modification to a perspective projection
  /// matrix so geometry behind the mirror plane is clipped cleanly in the reflected pass.
  ///
  /// Set `depthZeroToOne: true` (default) for Metal/RealityKit `[0, 1]` NDC Z, or `false`
  /// for OpenGL `[-1, 1]` NDC Z.
  public static func applyObliqueClipPlane(
    projection: simd_double4x4,
    view: simd_double4x4,
    planePoint: SIMD3<Double>,
    planeNormal: SIMD3<Double>,
    clipBias: Double = 0.003,
    depthZeroToOne: Bool = true
  ) -> simd_double4x4 {
    var out = projection
    let nLen = simd_length(planeNormal)
    guard nLen.isFinite, nLen > 1e-8 else { return out }
    let wn = planeNormal / nLen

    let vp4 = view * SIMD4<Double>(planePoint.x, planePoint.y, planePoint.z, 1.0)
    let vp = SIMD3<Double>(vp4.x, vp4.y, vp4.z)
    let vn4 = view * SIMD4<Double>(wn.x, wn.y, wn.z, 0.0)
    let vnRaw = SIMD3<Double>(vn4.x, vn4.y, vn4.z)
    let vnLen = simd_length(vnRaw)
    guard vnLen.isFinite, vnLen > 1e-8 else { return out }
    let vn = vnRaw / vnLen

    let vdRaw = -simd_dot(vn, vp)
    let cVec = vdRaw > 0 ? -vn : vn
    let cw = (vdRaw > 0 ? -vdRaw : vdRaw) - Swift.max(0.0, clipBias)

    let m0 = out.columns.0.x
    let m5 = out.columns.1.y
    let m8 = out.columns.2.x
    let m9 = out.columns.2.y
    let m10 = out.columns.2.z
    let m14 = out.columns.3.z
    guard abs(m0) > 1e-8, abs(m5) > 1e-8, abs(m14) > 1e-8 else { return out }

    func sgn(_ v: Double) -> Double { v > 0 ? 1 : (v < 0 ? -1 : 0) }
    let qx = (sgn(cVec.x) + m8) / m0
    let qy = (sgn(cVec.y) + m9) / m5
    let qz = -1.0
    let qw = (1.0 + m10) / m14

    let dotCQ = cVec.x * qx + cVec.y * qy + cVec.z * qz + cw * qw
    // Require strictly positive dotCQ so the far corner lies on the visible side of the plane.
    guard dotCQ.isFinite, dotCQ > 1e-5 else { return out }

    let scale = (depthZeroToOne ? 1.0 : 2.0) / dotCQ
    out.columns.0.z = cVec.x * scale
    out.columns.1.z = cVec.y * scale
    out.columns.2.z = depthZeroToOne ? (cVec.z * scale) : (cVec.z * scale + 1.0)
    out.columns.3.z = cw * scale
    return out
  }

  /// Evaluates whether a planar mirror should render live or fall back to PMREM IBL.
  public static func evaluateGate(
    cameraPosition: SIMD3<Double>,
    mirrorCenter: SIMD3<Double>,
    mirrorNormal: SIMD3<Double>,
    options: XRLivePlanarMirror,
    visible: Bool = true,
    isStereoXR: Bool = false
  ) -> PlanarMirrorGateResult {
    if !visible {
      return PlanarMirrorGateResult(
        active: false, distance: .infinity, signedDistance: 0, reflectionWeight: 0,
        fallbackReason: .hidden)
    }
    if isStereoXR {
      return PlanarMirrorGateResult(
        active: false, distance: 0, signedDistance: 0, reflectionWeight: 0,
        fallbackReason: .xrStereo)
    }
    let nLen = simd_length(mirrorNormal)
    guard nLen.isFinite, nLen >= 1e-6 else {
      return PlanarMirrorGateResult(
        active: false, distance: .infinity, signedDistance: 0, reflectionWeight: 0,
        fallbackReason: .degenerate)
    }
    let n = mirrorNormal / nLen
    let delta = cameraPosition - mirrorCenter
    let signedDistance = simd_dot(delta, n)
    let distance = simd_length(delta)
    guard signedDistance.isFinite, distance.isFinite else {
      return PlanarMirrorGateResult(
        active: false, distance: .infinity, signedDistance: 0, reflectionWeight: 0,
        fallbackReason: .degenerate)
    }
    if signedDistance <= 0.005 {
      return PlanarMirrorGateResult(
        active: false, distance: distance, signedDistance: signedDistance, reflectionWeight: 0,
        fallbackReason: .backFacing)
    }
    if distance > options.maxDistance {
      return PlanarMirrorGateResult(
        active: false, distance: distance, signedDistance: signedDistance, reflectionWeight: 0,
        fallbackReason: .outOfRange)
    }
    let fadeStart = options.maxDistance * 0.85
    let distFade: Double
    if distance <= fadeStart {
      distFade = 1.0
    } else {
      distFade = Swift.max(
        0.0, 1.0 - (distance - fadeStart) / Swift.max(1e-4, options.maxDistance - fadeStart))
    }
    let roughnessAtten = Swift.max(0.05, 1.0 - options.roughness * 0.85)
    let weight = Swift.max(0.0, Swift.min(1.0, distFade * roughnessAtten))
    return PlanarMirrorGateResult(
      active: true, distance: distance, signedDistance: signedDistance, reflectionWeight: weight,
      fallbackReason: nil)
  }

  /// Evaluates all registered planar mirrors for the current camera frame.
  /// Returns an empty array with zero matrix work when `isDormant == true`.
  @discardableResult
  public func evaluateFrame(
    cameraPosition: SIMD3<Double>,
    cameraForward: SIMD3<Double>,
    cameraUp: SIMD3<Double>,
    projection: simd_double4x4,
    isStereoXR: Bool = false,
    depthZeroToOne: Bool = true
  ) -> [PlanarMirrorPassState] {
    if surfaces.isEmpty {
      lastPassStates = []
      return []
    }
    var out: [PlanarMirrorPassState] = []
    out.reserveCapacity(surfaces.count)
    for surface in surfaces {
      let gate = Self.evaluateGate(
        cameraPosition: cameraPosition,
        mirrorCenter: surface.worldCenter,
        mirrorNormal: surface.worldNormal,
        options: surface.options,
        visible: surface.visible,
        isStereoXR: isStereoXR
      )
      if !gate.active {
        out.append(PlanarMirrorPassState(id: surface.id, options: surface.options, gate: gate))
        continue
      }
      let pose = Self.computeReflectedCameraTransform(
        cameraPosition: cameraPosition,
        cameraForward: cameraForward,
        cameraUp: cameraUp,
        planePoint: surface.worldCenter,
        planeNormal: surface.worldNormal
      )
      let view = Self.makeLookAtViewMatrix(eye: pose.position, target: pose.target, up: pose.up)
      let oblique = Self.applyObliqueClipPlane(
        projection: projection,
        view: view,
        planePoint: surface.worldCenter,
        planeNormal: surface.worldNormal,
        clipBias: surface.options.clipBias,
        depthZeroToOne: depthZeroToOne
      )
      out.append(
        PlanarMirrorPassState(
          id: surface.id,
          options: surface.options,
          gate: gate,
          reflectedPose: pose,
          obliqueProjection: oblique
        ))
    }
    lastPassStates = out
    return out
  }
}
