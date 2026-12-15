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
  case vramBudget = "vram-budget"
}

/// How sibling mirrors should be rendered while capturing a planar mirror pass.
/// Sibling mirrors are NEVER hidden to a hole: depth-terminated passes use either
/// the sibling's PMREM material or a room-neutral `fallbackColor`, and `maxBounces: 2`
/// passes bind perspective-exact depth-2 reflections rendered from `reflect(eye, M1)`.
public enum PlanarMirrorSiblingMode: String, Codable, Equatable, Sendable {
  case pmremFallback = "pmrem-fallback"
  case neutralColor = "neutral-color"
  case pass1Reflection = "pass1-reflection"
  case depth2Reflected = "depth2-reflected"
}

/// Aspect-matched offscreen render-target allocation for a mirror or pooled depth-2 scratch pass.
public struct PlanarMirrorRenderTargetSize: Equatable, Sendable {
  public let width: Int
  public let height: Int
  public let samples: Int
  public let vramBytes: Int
  public let degraded: Bool

  public init(width: Int, height: Int, samples: Int, vramBytes: Int, degraded: Bool = false) {
    self.width = width
    self.height = height
    self.samples = samples
    self.vramBytes = vramBytes
    self.degraded = degraded
  }
}

/// Depth-2 sibling sub-pass rendered from the parent mirror's reflected virtual eye
/// (`eye = reflect(reflect(realEye, parent), sibling)`), to be bound on the sibling while
/// rendering the parent mirror.
public struct PlanarMirrorDepth2SiblingPass: Equatable, Sendable {
  public let siblingId: String
  public let kooimaCamera: PlanarMirrorKooimaCamera?
  public let reflectedPose: PlanarMirrorReflectedPose?
  public let targetSize: PlanarMirrorRenderTargetSize
  public let fallbackMode: PlanarMirrorSiblingMode
  public let fallbackColor: String?

  public init(
    siblingId: String,
    kooimaCamera: PlanarMirrorKooimaCamera? = nil,
    reflectedPose: PlanarMirrorReflectedPose? = nil,
    targetSize: PlanarMirrorRenderTargetSize,
    fallbackMode: PlanarMirrorSiblingMode = .pmremFallback,
    fallbackColor: String? = nil
  ) {
    self.siblingId = siblingId
    self.kooimaCamera = kooimaCamera
    self.reflectedPose = reflectedPose
    self.targetSize = targetSize
    self.fallbackMode = fallbackMode
    self.fallbackColor = fallbackColor
  }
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
  public let targetSize: PlanarMirrorRenderTargetSize?
  public let depth2SiblingPasses: [PlanarMirrorDepth2SiblingPass]
  public let fallbackColor: String?

  public init(
    id: String,
    options: XRLivePlanarMirror,
    gate: PlanarMirrorGateResult,
    reflectedPose: PlanarMirrorReflectedPose? = nil,
    obliqueProjection: simd_double4x4? = nil,
    kooimaCamera: PlanarMirrorKooimaCamera? = nil,
    shouldRedraw: Bool = false,
    siblingMode: PlanarMirrorSiblingMode = .pmremFallback,
    passIndex: Int = 1,
    targetSize: PlanarMirrorRenderTargetSize? = nil,
    depth2SiblingPasses: [PlanarMirrorDepth2SiblingPass] = [],
    fallbackColor: String? = nil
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
    self.targetSize = targetSize
    self.depth2SiblingPasses = depth2SiblingPasses
    self.fallbackColor = fallbackColor
  }
}

/// Pure math + state-machine controller for opt-in real-time planar mirrors on iOS / visionOS.
///
/// Mirrors the TypeScript `PlanarMirrorController` in `three-live/src/planar-mirror-core.ts`:
/// - Zero work / zero allocations when no mirrors are registered (`isDormant == true`).
/// - Aspect-matched RT sizing + LRU eviction of inactive mirrors under the 64 MiB VRAM budget.
/// - Kooima mirror-quad off-axis frustum projection with Eric Lengyel oblique fallback.
/// - Eye-translation dirty cache (`dirtyThreshold`) + sibling quad signature invalidation.
/// - True depth-2 reflected-eye sibling sub-passes (`reflect(reflect(eye, M1), M2)`) when
///   `maxBounces: 2`, with optional room-neutral `fallbackColor` (never hiding siblings).
public final class PlanarMirrorController {
  /// Maximum planar mirrors tracked per scene to bound GPU render-target memory.
  public static let maxMirrorsPerScene = 8
  /// Default aggregate VRAM ceiling across all offscreen mirror render targets (64 MiB).
  public static let defaultMaxVramBytes = 64 * 1024 * 1024
  /// Default inactive-frame age before proactive RT eviction (`0` = LRU only).
  public static let defaultMaxInactiveFrames = 180
  /// Minimum render-target edge length in pixels.
  public static let minRenderTargetDim = 64

  private static let biasMatrix = simd_double4x4(
    columns: (
      SIMD4<Double>(0.5, 0.0, 0.0, 0.0),
      SIMD4<Double>(0.0, 0.5, 0.0, 0.0),
      SIMD4<Double>(0.0, 0.0, 0.5, 0.0),
      SIMD4<Double>(0.5, 0.5, 0.5, 1.0)
    ))

  private struct MirrorCacheEntry {
    var hasRendered: Bool = false
    var lastEye: SIMD3<Double> = SIMD3<Double>(.nan, .nan, .nan)
    var lastQuad: PlanarMirrorQuad? = nil
    var lastFar: Double = .nan
    var lastSceneRevision: Int = 0
    var lastPeerSig: String = ""
    var depth2SkippedAvail: Int = -1
    var lastKooima: PlanarMirrorKooimaCamera? = nil
    var lastDepth2Passes: [PlanarMirrorDepth2SiblingPass] = []
    var allocation: PlanarMirrorRenderTargetSize? = nil
    var requestedWidth: Int = 0
    var requestedHeight: Int = 0
    var lastUsedFrame: Int = -1
    var activeThisFrame: Bool = false
  }

  private struct SiblingCandidate {
    let idx: Int
    let surface: PlanarMirrorSurface
    let kooima: PlanarMirrorKooimaCamera?
    let pose: PlanarMirrorReflectedPose?
  }

  private struct ScratchPoolEntry {
    var size: PlanarMirrorRenderTargetSize
    var hasMipmaps: Bool
    var hasHalfFloat: Bool
    var lastUsedFrame: Int
    var inUse: Bool
  }

  public let maxVramBytes: Int
  public let maxInactiveFrames: Int
  private var surfaces: [PlanarMirrorSurface] = []
  private var cache: [MirrorCacheEntry] = []
  private var scratchPool: [ScratchPoolEntry] = []
  private var lastPassStates: [PlanarMirrorPassState] = []
  private var lastEvictedIds: [String] = []
  private var frameSeq: Int = 0
  private var sceneRevision: Int = 1
  private var lastVisibilityMask: Int = -1
  private var allocatedVramBytes: Int = 0
  private var _evictionCount: Int = 0
  private var _lastActiveCount: Int = 0
  private var _lastRenderedCount: Int = 0

  public init(
    maxVramBytes: Int = PlanarMirrorController.defaultMaxVramBytes,
    maxInactiveFrames: Int = PlanarMirrorController.defaultMaxInactiveFrames
  ) {
    self.maxVramBytes = Swift.max(1, maxVramBytes)
    self.maxInactiveFrames = Swift.max(0, maxInactiveFrames)
  }

  /// Number of registered planar mirrors.
  public var mirrorCount: Int { surfaces.count }

  /// True when no planar mirrors exist in the scene (zero per-frame cost).
  public var isDormant: Bool { surfaces.isEmpty }

  /// Most recent pass evaluations from `evaluateFrame(...)`.
  public var passStates: [PlanarMirrorPassState] { lastPassStates }

  /// Mirror IDs whose render targets were evicted during the most recent `evaluateFrame(...)`.
  public var evictedIds: [String] { lastEvictedIds }

  /// Current aggregate estimated VRAM (bytes) across all allocated mirror & pooled scratch RTs.
  public var vramUsageBytes: Int { allocatedVramBytes }

  /// Cumulative number of mirror / pooled scratch render targets evicted since init/clear/register.
  public var evictionCount: Int { _evictionCount }

  /// Returns the currently allocated aspect-matched RT metadata for mirror `id`, if resident.
  public func allocatedTarget(forId id: String) -> PlanarMirrorRenderTargetSize? {
    guard let idx = surfaces.firstIndex(where: { $0.id == id }) else { return nil }
    return cache[idx].allocation
  }

  /// Immediately evicts all inactive mirror render targets and idle scratch pool entries.
  @discardableResult
  public func releaseInactiveTargets() -> [String] {
    var released: [String] = []
    for i in 0..<surfaces.count {
      if !cache[i].activeThisFrame, cache[i].allocation != nil {
        releaseAllocation(at: i, countAsEviction: true)
        released.append(surfaces[i].id)
      }
    }
    for i in stride(from: scratchPool.count - 1, through: 0, by: -1) where !scratchPool[i].inUse {
      allocatedVramBytes = Swift.max(0, allocatedVramBytes - scratchPool[i].size.vramBytes)
      scratchPool.remove(at: i)
      _evictionCount += 1
    }
    return released
  }

  /// Number of unique mirrors displaying live reflections on the last evaluated frame.
  public var lastActiveCount: Int { _lastActiveCount }

  /// Number of render passes (including depth-2 sibling sub-passes) scheduled with redraw on the last frame.
  public var lastRenderedCount: Int { _lastRenderedCount }

  /// Marks all cached mirror reflections dirty so the next `evaluateFrame` schedules redraws.
  public func invalidate() {
    sceneRevision &+= 1
  }

  /// Registers planar mirrors from parsed scene node traits + world transforms (capped at 8).
  public func register(surfaces: [PlanarMirrorSurface]) {
    self.surfaces = Array(surfaces.prefix(Self.maxMirrorsPerScene))
    self.cache = Array(repeating: MirrorCacheEntry(), count: self.surfaces.count)
    self.scratchPool.removeAll()
    self.lastPassStates = []
    self.lastEvictedIds = []
    self.frameSeq = 0
    self.lastVisibilityMask = -1
    self.allocatedVramBytes = 0
    self._evictionCount = 0
    self._lastActiveCount = 0
    self._lastRenderedCount = 0
  }

  /// Clears all registered mirrors and cached pass states.
  public func clear() {
    surfaces.removeAll()
    cache.removeAll()
    scratchPool.removeAll()
    lastPassStates.removeAll()
    lastEvictedIds.removeAll()
    frameSeq = 0
    lastVisibilityMask = -1
    allocatedVramBytes = 0
    _evictionCount = 0
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  private static func round4Clamped(_ value: Double, lo: Int, hi: Int) -> Int {
    guard value.isFinite else { return hi }
    let clamped = Swift.max(Double(lo), Swift.min(Double(hi), (value / 4.0).rounded() * 4.0))
    return Swift.max(lo, Swift.min(hi, Int(clamped)))
  }

  /// Computes aspect-matched `(width, height)` render-target dimensions whose longest edge equals
  /// clamped `resolution` (aligned to 4-pixel boundaries, floored at `minDim`).
  public static func computeRenderTargetSize(
    resolution: Int,
    worldWidth: Double,
    worldHeight: Double,
    maxRenderbufferSize: Int = 2048,
    minDim: Int = minRenderTargetDim
  ) -> (width: Int, height: Int) {
    let cap = maxRenderbufferSize >= 64 ? Swift.min(2048, maxRenderbufferSize) : 2048
    let base = Swift.max(64, Swift.min(cap, resolution))
    let floorDim = Swift.max(16, Swift.min(base, minDim))
    if worldWidth.isFinite && worldHeight.isFinite && worldWidth > 1e-5 && worldHeight > 1e-5 {
      let aspect = worldWidth / worldHeight
      if aspect >= 1.0 {
        return (base, round4Clamped(Double(base) / aspect, lo: floorDim, hi: base))
      } else {
        return (round4Clamped(Double(base) * aspect, lo: floorDim, hi: base), base)
      }
    }
    return (base, base)
  }

  /// Proportionally halves `(width, height)` on 4-pixel boundaries without dropping below `minDim`.
  public static func halveRenderTargetSize(
    width: Int,
    height: Int,
    minDim: Int = minRenderTargetDim
  ) -> (width: Int, height: Int) {
    let fw = Swift.min(minDim, width)
    let fh = Swift.min(minDim, height)
    return (
      round4Clamped(Double(width) * 0.5, lo: fw, hi: width),
      round4Clamped(Double(height) * 0.5, lo: fh, hi: height)
    )
  }

  /// Estimates GPU VRAM bytes for a mirror render target (matches Web & Android formulas).
  public static func estimateRenderTargetBytes(
    width: Int,
    height: Int,
    samples: Int,
    hasMipmaps: Bool = true,
    hasHalfFloat: Bool = true
  ) -> Int {
    let bpp = hasHalfFloat ? 8.0 : 4.0
    let mipMult = hasMipmaps ? 1.34 : 1.0
    let sc = Double(Swift.max(1, samples))
    let pixels = Double(Swift.max(0, width)) * Double(Swift.max(0, height))
    let raw = ceil(pixels * (bpp * mipMult + sc * (bpp + 4.0)))
    let cap = Double(Int.max / 2)
    guard raw.isFinite, raw > 0 else { return 0 }
    return Int(Swift.min(raw, cap))
  }

  private static func computeBestFit(
    reqW: Int,
    reqH: Int,
    desiredSamples: Int,
    hasMipmaps: Bool,
    hasHalfFloat: Bool,
    availBytes: Int
  ) -> PlanarMirrorRenderTargetSize? {
    var w = reqW
    var h = reqH
    var s = desiredSamples
    var est = estimateRenderTargetBytes(
      width: w, height: h, samples: s, hasMipmaps: hasMipmaps, hasHalfFloat: hasHalfFloat)
    while est > availBytes {
      if s > 0 {
        s = 0
      } else {
        let next = halveRenderTargetSize(width: w, height: h, minDim: minRenderTargetDim)
        if next.width == w && next.height == h { break }
        w = next.width
        h = next.height
      }
      est = estimateRenderTargetBytes(
        width: w, height: h, samples: s, hasMipmaps: hasMipmaps, hasHalfFloat: hasHalfFloat)
    }
    guard est <= availBytes else { return nil }
    return PlanarMirrorRenderTargetSize(
      width: w,
      height: h,
      samples: s,
      vramBytes: est,
      degraded: w < reqW || h < reqH || s < desiredSamples
    )
  }

  /// Conservative homogeneous clip-space visibility test for `siblingQuad` viewed through
  /// `parentQuad` from `parentKooima.eye` (`reflect(eye, parent)`).
  public static func isQuadVisibleInMirrorFrustum(
    parentQuad: PlanarMirrorQuad,
    parentKooima: PlanarMirrorKooimaCamera,
    siblingQuad: PlanarMirrorQuad,
    depthZeroToOne: Bool = true
  ) -> Bool {
    let pnRaw = simd_cross(parentQuad.pb - parentQuad.pa, parentQuad.pc - parentQuad.pa)
    let pnLen = simd_length(pnRaw)
    guard pnLen.isFinite, pnLen >= 1e-8 else { return false }
    let pn = pnRaw / pnLen

    let snRaw = simd_cross(siblingQuad.pb - siblingQuad.pa, siblingQuad.pc - siblingQuad.pa)
    let snLen = simd_length(snRaw)
    guard snLen.isFinite, snLen >= 1e-8 else { return false }
    let sn = snRaw / snLen

    let dEye = simd_dot(parentKooima.eye - siblingQuad.pa, sn)
    guard dEye.isFinite, dEye > 1e-4 else { return false }

    let sd = siblingQuad.pb + siblingQuad.pc - siblingQuad.pa
    let corners = [siblingQuad.pa, siblingQuad.pb, siblingQuad.pc, sd]
    guard corners.contains(where: { simd_dot($0 - parentQuad.pa, pn) > 1e-4 }) else { return false }

    let vp = parentKooima.projectionMatrix * parentKooima.viewMatrix
    var outL = 0, outR = 0, outB = 0, outT = 0, outN = 0, outF = 0
    for c in corners {
      let clip = vp * SIMD4<Double>(c.x, c.y, c.z, 1.0)
      guard clip.x.isFinite, clip.y.isFinite, clip.z.isFinite, clip.w.isFinite else { return false }
      if clip.x + clip.w < 0 { outL += 1 }
      if clip.w - clip.x < 0 { outR += 1 }
      if clip.y + clip.w < 0 { outB += 1 }
      if clip.w - clip.y < 0 { outT += 1 }
      if (depthZeroToOne ? clip.z : (clip.z + clip.w)) < 0 { outN += 1 }
      if clip.w - clip.z < 0 { outF += 1 }
    }
    return outL < 4 && outR < 4 && outB < 4 && outT < 4 && outN < 4 && outF < 4
  }

  /// Computes the exact depth-2 Kooima camera for `siblingQuad` viewed from `parentKooima.eye`
  /// (`eye = reflect(reflect(realEye, parent), sibling)`), or `nil` when culled/back-facing.
  public static func computeDepth2SiblingKooimaCamera(
    parentKooima: PlanarMirrorKooimaCamera,
    parentQuad: PlanarMirrorQuad,
    siblingQuad: PlanarMirrorQuad,
    siblingClipBias: Double = 0.003,
    far: Double = 100.0,
    depthZeroToOne: Bool = true
  ) -> PlanarMirrorKooimaCamera? {
    guard
      isQuadVisibleInMirrorFrustum(
        parentQuad: parentQuad,
        parentKooima: parentKooima,
        siblingQuad: siblingQuad,
        depthZeroToOne: depthZeroToOne
      )
    else { return nil }
    return computeKooimaMirrorCamera(
      eyePosition: parentKooima.eye,
      pa: siblingQuad.pa,
      pb: siblingQuad.pb,
      pc: siblingQuad.pc,
      clipBias: siblingClipBias,
      far: far,
      depthZeroToOne: depthZeroToOne
    )
  }

  /// Reflects an already-reflected parent camera pose across a sibling mirror plane (non-quad fallback).
  public static func computeDepth2ReflectedCameraTransform(
    parentPose: PlanarMirrorReflectedPose,
    siblingCenter: SIMD3<Double>,
    siblingNormal: SIMD3<Double>
  ) -> PlanarMirrorReflectedPose {
    computeReflectedCameraTransform(
      cameraPosition: parentPose.position,
      cameraForward: parentPose.target - parentPose.position,
      cameraUp: parentPose.up,
      planePoint: siblingCenter,
      planeNormal: siblingNormal
    )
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

  private func releaseAllocation(at idx: Int, countAsEviction: Bool) {
    if let old = cache[idx].allocation {
      allocatedVramBytes = Swift.max(0, allocatedVramBytes - old.vramBytes)
      cache[idx].allocation = nil
      if countAsEviction { _evictionCount += 1 }
    }
    cache[idx].requestedWidth = 0
    cache[idx].requestedHeight = 0
    cache[idx].hasRendered = false
    cache[idx].lastPeerSig = ""
    cache[idx].depth2SkippedAvail = -1
    cache[idx].lastKooima = nil
    cache[idx].lastDepth2Passes = []
  }

  private func computeAvailableBytes(excluding excludeIdx: Int = -1) -> Int {
    var freeable: Int64 = (excludeIdx >= 0) ? Int64(cache[excludeIdx].allocation?.vramBytes ?? 0) : 0
    for i in 0..<cache.count {
      if i != excludeIdx && !cache[i].activeThisFrame {
        freeable += Int64(cache[i].allocation?.vramBytes ?? 0)
      }
    }
    for e in scratchPool where !e.inUse {
      freeable += Int64(e.size.vramBytes)
    }
    let pinned = Swift.max(Int64(0), Int64(allocatedVramBytes) - freeable)
    return Int(Swift.max(Int64(0), Int64(maxVramBytes) - pinned))
  }

  private func evictLru(neededBytes: Int, excluding excludeIdx: Int, evictedOut: inout [String]) {
    while Int64(allocatedVramBytes) + Int64(neededBytes) > Int64(maxVramBytes) {
      var bestMirror = -1
      var bestPool = -1
      var bestFrame = Int.max
      var bestBytes = -1
      for i in 0..<cache.count {
        if i == excludeIdx || cache[i].activeThisFrame { continue }
        guard let alloc = cache[i].allocation else { continue }
        if cache[i].lastUsedFrame < bestFrame
          || (cache[i].lastUsedFrame == bestFrame && alloc.vramBytes > bestBytes)
        {
          bestFrame = cache[i].lastUsedFrame
          bestBytes = alloc.vramBytes
          bestMirror = i
          bestPool = -1
        }
      }
      for i in 0..<scratchPool.count {
        let e = scratchPool[i]
        if e.inUse { continue }
        if e.lastUsedFrame < bestFrame
          || (e.lastUsedFrame == bestFrame && e.size.vramBytes > bestBytes)
        {
          bestFrame = e.lastUsedFrame
          bestBytes = e.size.vramBytes
          bestMirror = -1
          bestPool = i
        }
      }
      if bestMirror >= 0 {
        releaseAllocation(at: bestMirror, countAsEviction: true)
        evictedOut.append(surfaces[bestMirror].id)
      } else if bestPool >= 0 {
        allocatedVramBytes = Swift.max(0, allocatedVramBytes - scratchPool[bestPool].size.vramBytes)
        scratchPool.remove(at: bestPool)
        _evictionCount += 1
      } else {
        break
      }
    }
  }

  private func ensurePrimaryAllocation(
    at idx: Int,
    hasMipmaps: Bool,
    hasHalfFloat: Bool,
    maxRenderbufferSize: Int,
    evictedOut: inout [String]
  ) -> PlanarMirrorRenderTargetSize? {
    let s = surfaces[idx]
    let ww = s.quad.map { simd_length($0.pb - $0.pa) } ?? 0.0
    let wh = s.quad.map { simd_length($0.pc - $0.pa) } ?? 0.0
    let req = Self.computeRenderTargetSize(
      resolution: s.options.resolution,
      worldWidth: ww,
      worldHeight: wh,
      maxRenderbufferSize: maxRenderbufferSize
    )
    var desiredSamples = Swift.max(0, Swift.min(8, s.options.samples))
    if Swift.max(req.width, req.height) > 1024 && desiredSamples > 4 { desiredSamples = 4 }

    let avail = computeAvailableBytes(excluding: idx)
    let best = Self.computeBestFit(
      reqW: req.width, reqH: req.height, desiredSamples: desiredSamples, hasMipmaps: hasMipmaps,
      hasHalfFloat: hasHalfFloat, availBytes: avail)

    if let existing = cache[idx].allocation {
      let aspectChanged =
        abs(req.width - cache[idx].requestedWidth) > 4
        || abs(req.height - cache[idx].requestedHeight) > 4
      let canUpgrade =
        existing.degraded
        && (best.map {
          $0.width > existing.width || $0.height > existing.height || $0.samples > existing.samples
        } ?? false)
      if !aspectChanged && !canUpgrade {
        cache[idx].lastUsedFrame = frameSeq
        return existing
      }
      releaseAllocation(at: idx, countAsEviction: false)
    }
    guard let alloc = best else { return nil }
    evictLru(neededBytes: alloc.vramBytes, excluding: idx, evictedOut: &evictedOut)
    guard Int64(allocatedVramBytes) + Int64(alloc.vramBytes) <= Int64(maxVramBytes) else {
      return nil
    }
    cache[idx].allocation = alloc
    cache[idx].requestedWidth = req.width
    cache[idx].requestedHeight = req.height
    cache[idx].lastUsedFrame = frameSeq
    allocatedVramBytes += alloc.vramBytes
    return alloc
  }

  private func acquireScratchAllocation(
    parentIdx: Int,
    sibIdx: Int,
    hasMipmaps: Bool,
    hasHalfFloat: Bool,
    maxRenderbufferSize: Int,
    evictedOut: inout [String]
  ) -> PlanarMirrorRenderTargetSize? {
    let parent = surfaces[parentIdx]
    let sib = surfaces[sibIdx]
    let ww = sib.quad.map { simd_length($0.pb - $0.pa) } ?? 0.0
    let wh = sib.quad.map { simd_length($0.pc - $0.pa) } ?? 0.0
    let req = Self.computeRenderTargetSize(
      resolution: Swift.min(parent.options.resolution, sib.options.resolution),
      worldWidth: ww,
      worldHeight: wh,
      maxRenderbufferSize: maxRenderbufferSize
    )
    var desiredSamples = Swift.max(0, Swift.min(8, Swift.min(parent.options.samples, sib.options.samples)))
    if Swift.max(req.width, req.height) > 1024 && desiredSamples > 4 { desiredSamples = 4 }

    guard
      let best = Self.computeBestFit(
        reqW: req.width, reqH: req.height, desiredSamples: desiredSamples, hasMipmaps: hasMipmaps,
        hasHalfFloat: hasHalfFloat, availBytes: computeAvailableBytes())
    else { return nil }

    for k in 0..<scratchPool.count {
      let e = scratchPool[k]
      if !e.inUse && e.size.width == best.width && e.size.height == best.height
        && e.size.samples == best.samples && e.hasMipmaps == hasMipmaps
        && e.hasHalfFloat == hasHalfFloat
      {
        scratchPool[k].inUse = true
        scratchPool[k].lastUsedFrame = frameSeq
        return e.size
      }
    }
    evictLru(neededBytes: best.vramBytes, excluding: -1, evictedOut: &evictedOut)
    guard Int64(allocatedVramBytes) + Int64(best.vramBytes) <= Int64(maxVramBytes) else {
      return nil
    }
    allocatedVramBytes += best.vramBytes
    scratchPool.append(
      ScratchPoolEntry(
        size: best, hasMipmaps: hasMipmaps, hasHalfFloat: hasHalfFloat, lastUsedFrame: frameSeq,
        inUse: true))
    return best
  }

  private func evictStaleScratch() {
    guard maxInactiveFrames > 0 else { return }
    for k in stride(from: scratchPool.count - 1, through: 0, by: -1) {
      let e = scratchPool[k]
      if !e.inUse && frameSeq - e.lastUsedFrame >= maxInactiveFrames {
        allocatedVramBytes = Swift.max(0, allocatedVramBytes - e.size.vramBytes)
        scratchPool.remove(at: k)
        _evictionCount += 1
      }
    }
  }

  private static func fmtCoord(_ v: Double) -> String {
    guard v.isFinite else { return "nan" }
    return abs(v) < 1e14 ? String(Int64((v * 10000.0).rounded())) : String(v)
  }

  private static func surfaceSignature(_ s: PlanarMirrorSurface) -> String {
    if let q = s.quad {
      return [
        q.pa.x, q.pa.y, q.pa.z, q.pb.x, q.pb.y, q.pb.z, q.pc.x, q.pc.y, q.pc.z,
      ].map(fmtCoord).joined(separator: ",")
    }
    return "nq:" + [
      s.worldCenter.x, s.worldCenter.y, s.worldCenter.z,
      s.worldNormal.x, s.worldNormal.y, s.worldNormal.z,
    ].map(fmtCoord).joined(separator: ",")
  }

  /// Evaluates all registered planar mirrors for the current camera frame, performing aspect-matched
  /// RT allocation, LRU eviction of inactive mirror RTs, and true depth-2 reflected-eye sibling pass
  /// planning (`reflect(reflect(eye, M1), M2)`). Returns an empty array with zero work when dormant.
  @discardableResult
  public func evaluateFrame(
    cameraPosition: SIMD3<Double>,
    cameraForward: SIMD3<Double>,
    cameraUp: SIMD3<Double>,
    projection: simd_double4x4,
    isStereoXR: Bool = false,
    depthZeroToOne: Bool = true,
    farPlane: Double = 100.0,
    hasMipmaps: Bool = true,
    hasHalfFloat: Bool = true,
    maxRenderbufferSize: Int = 2048
  ) -> [PlanarMirrorPassState] {
    if surfaces.isEmpty {
      lastPassStates = []
      lastEvictedIds = []
      _lastActiveCount = 0
      _lastRenderedCount = 0
      return []
    }

    frameSeq += 1
    var evicted: [String] = []
    var visibilityMask = 0
    for i in 0..<surfaces.count {
      if surfaces[i].visible { visibilityMask |= (1 << i) }
    }
    if lastVisibilityMask != -1 && visibilityMask != lastVisibilityMask {
      sceneRevision &+= 1
    }
    lastVisibilityMask = visibilityMask

    // Phase 0a: Gate all surfaces before allocation so inactive mirrors are LRU-evictable.
    var gates: [PlanarMirrorGateResult] = []
    gates.reserveCapacity(surfaces.count)
    var gatedIndices: [Int] = []
    gatedIndices.reserveCapacity(surfaces.count)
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
      gates.append(gate)
      cache[i].activeThisFrame = gate.active
      if gate.active {
        gatedIndices.append(i)
      } else {
        cache[i].lastPeerSig = ""
        cache[i].depth2SkippedAvail = -1
        if maxInactiveFrames > 0, cache[i].allocation != nil, cache[i].lastUsedFrame >= 0,
          frameSeq - cache[i].lastUsedFrame >= maxInactiveFrames
        {
          releaseAllocation(at: i, countAsEviction: true)
          evicted.append(surface.id)
        }
      }
    }

    // Phase 0b: Allocate aspect-matched primary RTs nearest-first, evicting LRU inactive first.
    let allocOrder = gatedIndices.sorted { a, b in
      if gates[a].distance != gates[b].distance { return gates[a].distance < gates[b].distance }
      return a < b
    }
    var allocs: [PlanarMirrorRenderTargetSize?] = Array(repeating: nil, count: surfaces.count)
    for idx in allocOrder {
      if let a = ensurePrimaryAllocation(
        at: idx, hasMipmaps: hasMipmaps, hasHalfFloat: hasHalfFloat,
        maxRenderbufferSize: maxRenderbufferSize, evictedOut: &evicted)
      {
        allocs[idx] = a
      } else {
        cache[idx].activeThisFrame = false
        cache[idx].lastPeerSig = ""
        cache[idx].depth2SkippedAvail = -1
        let g = gates[idx]
        gates[idx] = PlanarMirrorGateResult(
          active: false,
          distance: g.distance,
          signedDistance: g.signedDistance,
          reflectionWeight: 0,
          fallbackReason: .vramBudget
        )
      }
    }

    var out: [PlanarMirrorPassState] = []
    out.reserveCapacity(surfaces.count)
    var activeCount = 0
    var renderedCount = 0

    for i in 0..<surfaces.count {
      let surface = surfaces[i]
      let gate = gates[i]
      guard gate.active, let targetSize = allocs[i] else {
        out.append(
          PlanarMirrorPassState(
            id: surface.id,
            options: surface.options,
            gate: gate,
            fallbackColor: surface.options.fallbackColor
          ))
        continue
      }
      activeCount += 1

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

      // Identify visible depth-2 sibling candidates before allocating scratch (no churn on cache hit).
      var candidates: [SiblingCandidate] = []
      if surface.options.maxBounces >= 2 {
        for j in 0..<surfaces.count {
          if j == i || !surfaces[j].visible { continue }
          let sg = gates[j]
          let sib = surfaces[j]
          let eligible =
            sg.active
            || (sg.fallbackReason == .backFacing && sg.distance <= sib.options.maxDistance)
          if !eligible { continue }

          if let k = kooima, let pq = surface.quad, let sq = sib.quad {
            guard
              let k12 = Self.computeDepth2SiblingKooimaCamera(
                parentKooima: k,
                parentQuad: pq,
                siblingQuad: sq,
                siblingClipBias: sib.options.clipBias,
                far: farPlane,
                depthZeroToOne: depthZeroToOne
              )
            else { continue }
            candidates.append(SiblingCandidate(idx: j, surface: sib, kooima: k12, pose: nil))
          } else {
            let pnLen = simd_length(surface.worldNormal)
            let pn = (pnLen.isFinite && pnLen > 1e-8) ? (surface.worldNormal / pnLen) : SIMD3<Double>(0, 0, 1)
            let inFront = simd_dot(sib.worldCenter - surface.worldCenter, pn)
            let snLen = simd_length(sib.worldNormal)
            let sn = (snLen.isFinite && snLen > 1e-8) ? (sib.worldNormal / snLen) : SIMD3<Double>(0, 0, 1)
            let dEye = simd_dot(pose.position - sib.worldCenter, sn)
            guard inFront.isFinite, inFront > 1e-4, dEye.isFinite, dEye > 1e-4 else { continue }
            if let sq = sib.quad {
              guard
                let k12 = Self.computeKooimaMirrorCamera(
                  eyePosition: pose.position,
                  pa: sq.pa,
                  pb: sq.pb,
                  pc: sq.pc,
                  clipBias: sib.options.clipBias,
                  far: farPlane,
                  depthZeroToOne: depthZeroToOne
                )
              else { continue }
              candidates.append(SiblingCandidate(idx: j, surface: sib, kooima: k12, pose: nil))
            } else {
              let p12 = Self.computeDepth2ReflectedCameraTransform(
                parentPose: pose, siblingCenter: sib.worldCenter, siblingNormal: sib.worldNormal)
              candidates.append(SiblingCandidate(idx: j, surface: sib, kooima: nil, pose: p12))
            }
          }
        }
      }
      let peerSig = candidates.map { "\($0.idx):\(Self.surfaceSignature($0.surface))" }.joined(
        separator: ";")

      let prev = cache[i]
      let eyeDelta = prev.hasRendered ? simd_length(cameraPosition - prev.lastEye) : Double.infinity
      let retryDepth2 =
        prev.depth2SkippedAvail >= 0 && !candidates.isEmpty
        && computeAvailableBytes() > prev.depth2SkippedAvail
      let isDirty =
        !prev.hasRendered
        || kooima == nil
        || surface.options.dirtyThreshold <= 0.0
        || eyeDelta >= surface.options.dirtyThreshold
        || prev.lastSceneRevision != sceneRevision
        || prev.lastQuad != surface.quad
        || abs(farPlane - prev.lastFar) > 1e-3
        || (surface.options.maxBounces >= 2 && (prev.lastPeerSig != peerSig || retryDepth2))

      let sibPasses: [PlanarMirrorDepth2SiblingPass]
      var skippedAvail = -1
      if isDirty {
        let baseAvail = computeAvailableBytes()
        var built: [PlanarMirrorDepth2SiblingPass] = []
        built.reserveCapacity(candidates.count)
        for cand in candidates {
          guard
            let scratchSize = acquireScratchAllocation(
              parentIdx: i, sibIdx: cand.idx, hasMipmaps: hasMipmaps, hasHalfFloat: hasHalfFloat,
              maxRenderbufferSize: maxRenderbufferSize, evictedOut: &evicted)
          else {
            skippedAvail = baseAvail
            continue
          }
          let fbCol = cand.surface.options.fallbackColor ?? surface.options.fallbackColor
          built.append(
            PlanarMirrorDepth2SiblingPass(
              siblingId: cand.surface.id,
              kooimaCamera: cand.kooima,
              reflectedPose: cand.pose,
              targetSize: scratchSize,
              fallbackMode: fbCol != nil ? .neutralColor : .pmremFallback,
              fallbackColor: fbCol
            ))
        }
        for k in 0..<scratchPool.count { scratchPool[k].inUse = false }
        sibPasses = built
      } else {
        sibPasses = prev.lastDepth2Passes
      }

      let effectiveKooima = isDirty ? kooima : (prev.lastKooima ?? kooima)
      if isDirty {
        cache[i].hasRendered = true
        cache[i].lastEye = cameraPosition
        cache[i].lastQuad = surface.quad
        cache[i].lastFar = farPlane
        cache[i].lastSceneRevision = sceneRevision
        cache[i].lastPeerSig = peerSig
        cache[i].depth2SkippedAvail = skippedAvail
        cache[i].lastKooima = kooima
        cache[i].lastDepth2Passes = sibPasses
        renderedCount += 1 + sibPasses.count
      }

      let hasDepth2 = !sibPasses.isEmpty
      let baseMode: PlanarMirrorSiblingMode =
        surface.options.fallbackColor != nil ? .neutralColor : .pmremFallback
      out.append(
        PlanarMirrorPassState(
          id: surface.id,
          options: surface.options,
          gate: gate,
          reflectedPose: pose,
          obliqueProjection: oblique,
          kooimaCamera: effectiveKooima,
          shouldRedraw: isDirty,
          siblingMode: hasDepth2 ? .depth2Reflected : baseMode,
          passIndex: hasDepth2 ? 2 : 1,
          targetSize: targetSize,
          depth2SiblingPasses: sibPasses,
          fallbackColor: surface.options.fallbackColor
        ))
    }

    evictStaleScratch()
    _lastActiveCount = activeCount
    _lastRenderedCount = renderedCount
    lastEvictedIds = evicted
    lastPassStates = out
    return out
  }
}
