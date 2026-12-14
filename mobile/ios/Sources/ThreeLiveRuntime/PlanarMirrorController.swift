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
// Provides Kooima mirror-quad off-axis frustum projection, Householder planar reflection
// matrices, reflected camera pose computation, Eric Lengyel oblique near-plane clipping
// (both Metal/WebGPU [0, 1] and OpenGL [-1, 1] NDC Z), eye-translation dirty caching,
// sibling PMREM fallback handling (never hiding siblings to a hole), and optional
// depth-separated `maxBounces: 2` pass scheduling for Metal & RealityKit.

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

/// How sibling mirrors should be rendered while capturing a planar mirror pass.
/// Sibling mirrors are NEVER hidden to a hole: Pass 1 swaps siblings to their PMREM
/// fallback material, and optional Pass 2 (`maxBounces: 2`) keeps siblings showing
/// their Pass-1 reflection textures.
public enum PlanarMirrorSiblingMode: String, Codable, Equatable, Sendable {
  case pmremFallback = "pmrem-fallback"
  case pass1Reflection = "pass1-reflection"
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

/// World-space front-face corners of a planar mirror quad (`cross(pb - pa, pc - pa)` faces outward).
public struct PlanarMirrorQuad: Equatable, Sendable {
  public let pa: SIMD3<Double>
  public let pb: SIMD3<Double>
  public let pc: SIMD3<Double>

  public init(pa: SIMD3<Double>, pb: SIMD3<Double>, pc: SIMD3<Double>) {
    self.pa = pa
    self.pb = pb
    self.pc = pc
  }
}

/// Off-axis Kooima virtual camera matrices and frustum distances for a mirror quad.
public struct PlanarMirrorKooimaCamera: Equatable, Sendable {
  public let eye: SIMD3<Double>
  public let viewMatrix: simd_double4x4
  public let projectionMatrix: simd_double4x4
  public let textureMatrix: simd_double4x4
  public let near: Double
  public let far: Double
  public let distanceToPlane: Double

  public init(
    eye: SIMD3<Double>,
    viewMatrix: simd_double4x4,
    projectionMatrix: simd_double4x4,
    textureMatrix: simd_double4x4,
    near: Double,
    far: Double,
    distanceToPlane: Double
  ) {
    self.eye = eye
    self.viewMatrix = viewMatrix
    self.projectionMatrix = projectionMatrix
    self.textureMatrix = textureMatrix
    self.near = near
    self.far = far
    self.distanceToPlane = distanceToPlane
  }
}

/// Registered planar mirror surface tracked by `PlanarMirrorController`.
public struct PlanarMirrorSurface: Equatable, Sendable {
  public let id: String
  public let options: XRLivePlanarMirror
  public var worldCenter: SIMD3<Double>
  public var worldNormal: SIMD3<Double>
  public var visible: Bool
  public var quad: PlanarMirrorQuad?

  public init(
    id: String,
    options: XRLivePlanarMirror,
    worldCenter: SIMD3<Double>,
    worldNormal: SIMD3<Double>,
    visible: Bool = true,
    quad: PlanarMirrorQuad? = nil
  ) {
    self.id = id
    self.options = options
    self.worldCenter = worldCenter
    self.worldNormal = worldNormal
    self.visible = visible
    self.quad = quad
  }
}

/// Per-frame evaluated pass instruction for a registered planar mirror.
public struct PlanarMirrorPassState: Equatable, Sendable {
  public let id: String
  public let options: XRLivePlanarMirror
  public let gate: PlanarMirrorGateResult
  public let reflectedPose: PlanarMirrorReflectedPose?
  public let obliqueProjection: simd_double4x4?
  public let kooimaCamera: PlanarMirrorKooimaCamera?
  public let shouldRedraw: Bool
  public let siblingMode: PlanarMirrorSiblingMode
  public let passIndex: Int

  public init(
    id: String,
    options: XRLivePlanarMirror,
    gate: PlanarMirrorGateResult,
    reflectedPose: PlanarMirrorReflectedPose? = nil,
    obliqueProjection: simd_double4x4? = nil,
    kooimaCamera: PlanarMirrorKooimaCamera? = nil,
    shouldRedraw: Bool = false,
    siblingMode: PlanarMirrorSiblingMode = .pmremFallback,
    passIndex: Int = 1
  ) {
    self.id = id
    self.options = options
    self.gate = gate
    self.reflectedPose = reflectedPose
    self.obliqueProjection = obliqueProjection
    self.kooimaCamera = kooimaCamera
    self.shouldRedraw = shouldRedraw
    self.siblingMode = siblingMode
    self.passIndex = passIndex
  }
}

/// Pure math + state-machine controller for opt-in real-time planar mirrors on iOS / visionOS.
///
/// Mirrors the TypeScript `PlanarMirrorController` in `three-live/src/planar-mirror.ts`:
/// - Zero work / zero allocations when no mirrors are registered (`isDormant == true`).
/// - Kooima mirror-quad off-axis frustum projection when `surface.quad` is provided,
///   with automatic fallback to reflected camera + Eric Lengyel oblique clipping.
/// - Eye-translation dirty cache (`dirtyThreshold`) + explicit `invalidate()` hook.
/// - Sibling PMREM fallback swap during Pass 1 (never hiding sibling mirrors) and optional
///   depth-separated Pass 2 (`maxBounces: 2`) when >= 2 mirrors are active.
public final class PlanarMirrorController {
  /// Maximum planar mirrors tracked per scene to bound GPU render-target memory.
  public static let maxMirrorsPerScene = 8

  private static let biasMatrix = simd_double4x4(
    columns: (
      SIMD4<Double>(0.5, 0.0, 0.0, 0.0),
      SIMD4<Double>(0.0, 0.5, 0.0, 0.0),
      SIMD4<Double>(0.0, 0.0, 0.5, 0.0),
      SIMD4<Double>(0.5, 0.5, 0.5, 1.0)
    ))

  private struct MirrorCacheEntry {
    var hasRendered: Bool = false
    var bounceReady: Bool = false
    var lastEye: SIMD3<Double> = SIMD3<Double>(.nan, .nan, .nan)
    var lastQuad: PlanarMirrorQuad? = nil
    var lastFar: Double = .nan
    var lastSceneRevision: Int = 0
    var lastPeerMask: Int = 0
    var lastKooima: PlanarMirrorKooimaCamera? = nil
  }

  private var surfaces: [PlanarMirrorSurface] = []
  private var cache: [MirrorCacheEntry] = []
  private var lastPassStates: [PlanarMirrorPassState] = []
  private var sceneRevision: Int = 1
  private var lastVisibilityMask: Int = -1
  private var _lastActiveCount: Int = 0
  private var _lastRenderedCount: Int = 0

  public init() {}

  /// Number of registered planar mirrors.
  public var mirrorCount: Int { surfaces.count }

  /// True when no planar mirrors exist in the scene (zero per-frame cost).
  public var isDormant: Bool { surfaces.isEmpty }

  /// Most recent pass evaluations from `evaluateFrame(...)`.
  public var passStates: [PlanarMirrorPassState] { lastPassStates }

  /// Number of unique mirrors displaying live reflections on the last evaluated frame.
  public var lastActiveCount: Int { _lastActiveCount }

  /// Number of passes with `shouldRedraw == true` on the last evaluated frame.
  public var lastRenderedCount: Int { _lastRenderedCount }

  /// Marks all cached mirror reflections dirty so the next `evaluateFrame` schedules redraws.
  public func invalidate() {
    sceneRevision &+= 1
  }

  /// Registers planar mirrors from parsed scene node traits + world transforms (capped at 8).
  public func register(surfaces: [PlanarMirrorSurface]) {
    self.surfaces = Array(surfaces.prefix(Self.maxMirrorsPerScene))
    self.cache = Array(repeating: MirrorCacheEntry(), count: self.surfaces.count)
    self.lastPassStates = []
    self.lastVisibilityMask = -1
    self._lastActiveCount = 0
    self._lastRenderedCount = 0
  }

  /// Clears all registered mirrors and cached pass states.
  public func clear() {
    surfaces.removeAll()
    cache.removeAll()
    lastPassStates.removeAll()
    lastVisibilityMask = -1
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  /// Computes a Kooima generalized off-axis perspective camera for a mirror quad `(pa, pb, pc)`
  /// where `normalize(cross(pb - pa, pc - pa))` is the outward mirror normal `N`.
  ///
  /// Set `depthZeroToOne: true` (default) for Metal/RealityKit `[0, 1]` NDC Z, or `false`
  /// for OpenGL `[-1, 1]` NDC Z.
  public static func computeKooimaMirrorCamera(
    eyePosition: SIMD3<Double>,
    pa: SIMD3<Double>,
    pb: SIMD3<Double>,
    pc: SIMD3<Double>,
    clipBias: Double = 0.003,
    far: Double = 100.0,
    depthZeroToOne: Bool = true
  ) -> PlanarMirrorKooimaCamera? {
    let uEdge = pb - pa
    let vEdge = pc - pa
    let nRaw = simd_cross(uEdge, vEdge)
    let nLen = simd_length(nRaw)
    guard nLen.isFinite, nLen >= 1e-8 else { return nil }
    let n = nRaw / nLen

    let d = simd_dot(eyePosition - pa, n)
    guard d.isFinite, d > 1e-4 else { return nil }

    let pe = eyePosition - (2.0 * d) * n

    let vuRaw = vEdge - simd_dot(vEdge, n) * n
    let vuLen = simd_length(vuRaw)
    guard vuLen.isFinite, vuLen >= 1e-8 else { return nil }
    let vu = vuRaw / vuLen

    let vn = -n
    let vrRaw = simd_cross(vu, vn)
    let vrLen = simd_length(vrRaw)
    guard vrLen.isFinite, vrLen >= 1e-8 else { return nil }
    let vr = vrRaw / vrLen

    let pd = pb + pc - pa
    let corners = [pa - pe, pb - pe, pc - pe, pd - pe]

    let safeBias = clipBias.isFinite ? Swift.max(0.0, clipBias) : 0.0
    let near = Swift.max(0.01, d + safeBias)
    let effFar = (far.isFinite && far > near + 0.05) ? far : (near + 50.0)
    let scale = near / d

    var minR = Double.infinity
    var maxR = -Double.infinity
    var minU = Double.infinity
    var maxU = -Double.infinity
    for c in corners {
      let cr = simd_dot(c, vr)
      let cu = simd_dot(c, vu)
      if cr < minR { minR = cr }
      if cr > maxR { maxR = cr }
      if cu < minU { minU = cu }
      if cu > maxU { maxU = cu }
    }

    let l = minR * scale
    let r = maxR * scale
    let b = minU * scale
    let t = maxU * scale
    guard (r - l) > 1e-6, (t - b) > 1e-6 else { return nil }

    let viewMatrix = simd_double4x4(
      columns: (
        SIMD4<Double>(vr.x, vu.x, vn.x, 0.0),
        SIMD4<Double>(vr.y, vu.y, vn.y, 0.0),
        SIMD4<Double>(vr.z, vu.z, vn.z, 0.0),
        SIMD4<Double>(-simd_dot(vr, pe), -simd_dot(vu, pe), -simd_dot(vn, pe), 1.0)
      ))

    let invRL = 1.0 / (r - l)
    let invTB = 1.0 / (t - b)
    let invFN = 1.0 / (effFar - near)
    let m10 = depthZeroToOne ? (-effFar * invFN) : (-(effFar + near) * invFN)
    let m14 = depthZeroToOne ? (-(effFar * near) * invFN) : (-(2.0 * effFar * near) * invFN)

    let projectionMatrix = simd_double4x4(
      columns: (
        SIMD4<Double>(2.0 * near * invRL, 0.0, 0.0, 0.0),
        SIMD4<Double>(0.0, 2.0 * near * invTB, 0.0, 0.0),
        SIMD4<Double>((r + l) * invRL, (t + b) * invTB, m10, -1.0),
        SIMD4<Double>(0.0, 0.0, m14, 0.0)
      ))

    let textureMatrix = Self.biasMatrix * projectionMatrix * viewMatrix
    return PlanarMirrorKooimaCamera(
      eye: pe,
      viewMatrix: viewMatrix,
      projectionMatrix: projectionMatrix,
      textureMatrix: textureMatrix,
      near: near,
      far: effFar,
      distanceToPlane: d
    )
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
    depthZeroToOne: Bool = true,
    farPlane: Double = 100.0
  ) -> [PlanarMirrorPassState] {
    if surfaces.isEmpty {
      lastPassStates = []
      _lastActiveCount = 0
      _lastRenderedCount = 0
      return []
    }

    var visibilityMask = 0
    for i in 0..<surfaces.count {
      if surfaces[i].visible { visibilityMask |= (1 << i) }
    }
    if lastVisibilityMask != -1 && visibilityMask != lastVisibilityMask {
      sceneRevision &+= 1
    }
    lastVisibilityMask = visibilityMask

    var out: [PlanarMirrorPassState] = []
    out.reserveCapacity(surfaces.count * 2)
    var activeIndices: [Int] = []
    var activeMask = 0
    var anyPass1Redrew = false
    var renderedCount = 0

    // Pass 1: Evaluate all surfaces with sibling PMREM fallback mode.
    for i in 0..<surfaces.count {
      let surface = surfaces[i]
      let gate = Self.evaluateGate(
        cameraPosition: cameraPosition,
        mirrorCenter: surface.worldCenter,
        mirrorNormal: surface.worldNormal,
        options: surface.options,
        visible: surface.visible,
        isStereoXR: isStereoXR
      )
      if !gate.active {
        cache[i].bounceReady = false
        cache[i].lastPeerMask = 0
        out.append(PlanarMirrorPassState(id: surface.id, options: surface.options, gate: gate))
        continue
      }

      let kooima: PlanarMirrorKooimaCamera?
      if let q = surface.quad {
        kooima = Self.computeKooimaMirrorCamera(
          eyePosition: cameraPosition,
          pa: q.pa,
          pb: q.pb,
          pc: q.pc,
          clipBias: surface.options.clipBias,
          far: farPlane,
          depthZeroToOne: depthZeroToOne
        )
      } else {
        kooima = nil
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

      var entry = cache[i]
      let eyeDelta = entry.hasRendered ? simd_length(cameraPosition - entry.lastEye) : Double.infinity
      let isDirty =
        !entry.hasRendered
        || kooima == nil
        || surface.options.dirtyThreshold <= 0.0
        || eyeDelta >= surface.options.dirtyThreshold
        || entry.lastSceneRevision != sceneRevision
        || entry.lastQuad != surface.quad
        || abs(farPlane - entry.lastFar) > 1e-3

      let effectiveKooima = isDirty ? kooima : (entry.lastKooima ?? kooima)
      if isDirty {
        entry.hasRendered = true
        entry.bounceReady = false
        entry.lastEye = cameraPosition
        entry.lastQuad = surface.quad
        entry.lastFar = farPlane
        entry.lastSceneRevision = sceneRevision
        entry.lastKooima = kooima
        cache[i] = entry
        anyPass1Redrew = true
        renderedCount += 1
      }

      out.append(
        PlanarMirrorPassState(
          id: surface.id,
          options: surface.options,
          gate: gate,
          reflectedPose: pose,
          obliqueProjection: oblique,
          kooimaCamera: effectiveKooima,
          shouldRedraw: isDirty,
          siblingMode: .pmremFallback,
          passIndex: 1
        ))
      activeIndices.append(i)
      activeMask |= (1 << i)
    }

    // Pass 2: Optional depth-separated maxBounces: 2 passes when >= 2 mirrors are active.
    if activeIndices.count >= 2 {
      for idx in activeIndices {
        let surface = surfaces[idx]
        guard surface.options.maxBounces >= 2 else { continue }
        let pass1 = out[idx]
        var entry = cache[idx]
        let peerChanged = entry.lastPeerMask != activeMask
        let needsPass2 =
          anyPass1Redrew || !entry.bounceReady || peerChanged || pass1.kooimaCamera == nil
        if needsPass2 {
          entry.bounceReady = true
          entry.lastPeerMask = activeMask
          cache[idx] = entry
          renderedCount += 1
        }
        out.append(
          PlanarMirrorPassState(
            id: surface.id,
            options: surface.options,
            gate: pass1.gate,
            reflectedPose: pass1.reflectedPose,
            obliqueProjection: pass1.obliqueProjection,
            kooimaCamera: pass1.kooimaCamera,
            shouldRedraw: needsPass2,
            siblingMode: .pass1Reflection,
            passIndex: 2
          ))
      }
    } else {
      for idx in activeIndices {
        cache[idx].lastPeerMask = activeMask
        cache[idx].bounceReady = false
      }
    }

    _lastActiveCount = activeIndices.count
    _lastRenderedCount = renderedCount
    lastPassStates = out
    return out
  }
}
