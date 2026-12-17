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
  case occluded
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
    maxRenderbufferSize: Int = 2048,
    occlusionIndex: PlanarMirrorOcclusionIndex? = nil,
    occlusionCheck: Bool = false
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
      var gate = Self.evaluateGate(
        cameraPosition: cameraPosition,
        mirrorCenter: surface.worldCenter,
        mirrorNormal: surface.worldNormal,
        options: surface.options,
        visible: surface.visible,
        isStereoXR: isStereoXR
      )
      if gate.active, (surface.options.occlusionCheck || occlusionCheck), let occ = occlusionIndex {
        if occ.isMirrorOccluded(
          mirrorId: surface.id,
          eye: cameraPosition,
          center: surface.worldCenter,
          quad: surface.quad,
          dirtyThreshold: surface.options.dirtyThreshold,
          externalRevision: sceneRevision
        ) {
          gate = PlanarMirrorGateResult(
            active: false,
            distance: gate.distance,
            signedDistance: gate.signedDistance,
            reflectionWeight: 0.0,
            fallbackReason: .occluded
          )
        }
      }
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

// MARK: - Accelerated 5-Ray Planar-Mirror Occlusion (SAH BLAS + TLAS, Last-Blocker & Dirty Cache)

/// Face-culling mode matching Three.js `FrontSide` / `BackSide` / `DoubleSide`.
public enum PlanarMirrorOccluderCullMode: Int, Codable, Equatable, Sendable {
  case front = 0
  case back = 1
  case double = 2
}

/// Per-material-slot opacity and face-culling override for multi-material occluder meshes.
public struct PlanarMirrorOccluderSlot: Equatable, Sendable {
  public var opaque: Bool
  public var cullMode: PlanarMirrorOccluderCullMode

  public init(opaque: Bool, cullMode: PlanarMirrorOccluderCullMode = .front) {
    self.opaque = opaque
    self.cullMode = cullMode
  }
}

/// Cumulative diagnostic counters for `PlanarMirrorOcclusionIndex`.
public struct PlanarMirrorOcclusionStats: Equatable, Sendable {
  public var queries: Int = 0
  public var cacheHits: Int = 0
  public var blockerHits: Int = 0
  public var raysCast: Int = 0
  public var meshTests: Int = 0
  public var triTests: Int = 0
  public var bvhBuilds: Int = 0
  public var tlasBuilds: Int = 0

  public init() {}
}

internal enum MirrorOccConst {
  static let quadOffsets: [(Double, Double)] = [
    (0.0, 0.0), (-0.375, -0.375), (0.375, -0.375), (-0.375, 0.375), (0.375, 0.375),
  ]
  static let rayNear: Double = 0.01
  static let rayMargin: Double = 0.02
  static let minDist: Double = 0.03
  static let bvhLeafTris: Int = 8
  static let bvhMinTris: Int = 16
  static let bvhMaxDepth: Int = 28
  static let bvhBins: Int = 8
  static let tlasMinMeshes: Int = 16
  static let tlasLeafItems: Int = 4
  static let aabbEps: Double = 1e-5

  @inline(__always)
  static func padMin(_ v: Double) -> Float {
    Float(v - Swift.max(aabbEps, Swift.abs(v) * 2e-7))
  }

  @inline(__always)
  static func padMax(_ v: Double) -> Float {
    Float(v + Swift.max(aabbEps, Swift.abs(v) * 2e-7))
  }

  @inline(__always)
  static func safeInv(_ d: SIMD3<Double>) -> SIMD3<Double> {
    SIMD3<Double>(
      Swift.abs(d.x) >= 1e-30 ? 1.0 / d.x : 0.0,
      Swift.abs(d.y) >= 1e-30 ? 1.0 / d.y : 0.0,
      Swift.abs(d.z) >= 1e-30 ? 1.0 / d.z : 0.0
    )
  }

  @inline(__always)
  static func rayAabbHitT(
    minX: Double, minY: Double, minZ: Double,
    maxX: Double, maxY: Double, maxZ: Double,
    ro: SIMD3<Double>, inv: SIMD3<Double>, tMin: Double, tMax: Double
  ) -> Double {
    var lo = tMin
    var hi = tMax
    if inv.x != 0.0 {
      let t1 = (minX - ro.x) * inv.x
      let t2 = (maxX - ro.x) * inv.x
      let xl = t1 < t2 ? t1 : t2
      let xh = t1 > t2 ? t1 : t2
      if xl > lo { lo = xl }
      if xh < hi { hi = xh }
      if lo > hi { return .infinity }
    } else if ro.x < minX || ro.x > maxX {
      return .infinity
    }
    if inv.y != 0.0 {
      let t1 = (minY - ro.y) * inv.y
      let t2 = (maxY - ro.y) * inv.y
      let yl = t1 < t2 ? t1 : t2
      let yh = t1 > t2 ? t1 : t2
      if yl > lo { lo = yl }
      if yh < hi { hi = yh }
      if lo > hi { return .infinity }
    } else if ro.y < minY || ro.y > maxY {
      return .infinity
    }
    if inv.z != 0.0 {
      let t1 = (minZ - ro.z) * inv.z
      let t2 = (maxZ - ro.z) * inv.z
      let zl = t1 < t2 ? t1 : t2
      let zh = t1 > t2 ? t1 : t2
      if zl > lo { lo = zl }
      if zh < hi { hi = zh }
      if lo > hi { return .infinity }
    } else if ro.z < minZ || ro.z > maxZ {
      return .infinity
    }
    return lo <= hi ? lo : .infinity
  }

  /// Builds a flat-array 8-bin SAH BVH over `count` finite AABBs (`boxes` = 6 doubles per item).
  static func buildFlatSahBvh(
    boxes: [Double], count: Int, leafMax: Int, maxDepth: Int
  ) -> (bounds: [Float], meta: [Int], order: [Int]) {
    var order = Array(0..<count)
    if count == 0 { return ([], [], []) }
    let maxNodes = Swift.max(1, count * 2)
    var bounds: [Float] = [0, 0, 0, 0, 0, 0]
    var meta: [Int] = [0, 0]
    bounds.reserveCapacity(Swift.min(count, 256) * 12)
    meta.reserveCapacity(Swift.min(count, 256) * 4)
    var stack: [(Int, Int, Int, Int)] = [(0, 0, count, 0)]
    stack.reserveCapacity(maxDepth * 2 + 4)

    var binCnt = Array(repeating: 0, count: bvhBins)
    var binMin = Array(repeating: 0.0, count: bvhBins * 3)
    var binMax = Array(repeating: 0.0, count: bvhBins * 3)
    var lCntArr = Array(repeating: 0, count: bvhBins - 1)
    var lCostArr = Array(repeating: 0.0, count: bvhBins - 1)

    while let (ni, start, len, depth) = stack.popLast() {
      let end = start + len
      var mnX = Double.infinity, mnY = Double.infinity, mnZ = Double.infinity
      var mxX = -Double.infinity, mxY = -Double.infinity, mxZ = -Double.infinity
      var cMnX = Double.infinity, cMnY = Double.infinity, cMnZ = Double.infinity
      var cMxX = -Double.infinity, cMxY = -Double.infinity, cMxZ = -Double.infinity
      for i in start..<end {
        let bo = order[i] * 6
        let x0 = boxes[bo], y0 = boxes[bo + 1], z0 = boxes[bo + 2]
        let x1 = boxes[bo + 3], y1 = boxes[bo + 4], z1 = boxes[bo + 5]
        if x0 < mnX { mnX = x0 }
        if y0 < mnY { mnY = y0 }
        if z0 < mnZ { mnZ = z0 }
        if x1 > mxX { mxX = x1 }
        if y1 > mxY { mxY = y1 }
        if z1 > mxZ { mxZ = z1 }
        let cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1), cz = 0.5 * (z0 + z1)
        if cx < cMnX { cMnX = cx }
        if cy < cMnY { cMnY = cy }
        if cz < cMnZ { cMnZ = cz }
        if cx > cMxX { cMxX = cx }
        if cy > cMxY { cMxY = cy }
        if cz > cMxZ { cMxZ = cz }
      }
      let nbo = ni * 6
      bounds[nbo] = padMin(mnX)
      bounds[nbo + 1] = padMin(mnY)
      bounds[nbo + 2] = padMin(mnZ)
      bounds[nbo + 3] = padMax(mxX)
      bounds[nbo + 4] = padMax(mxY)
      bounds[nbo + 5] = padMax(mxZ)

      let nodeCount = meta.count / 2
      if len <= leafMax || depth >= maxDepth || nodeCount + 2 > maxNodes {
        meta[ni * 2] = start
        meta[ni * 2 + 1] = len
        continue
      }

      var bestAxis = -1
      var bestSplit = 0
      var bestCost = Double.infinity
      var bestCMin = 0.0
      var bestScale = 0.0

      for axis in 0..<3 {
        let cMin = axis == 0 ? cMnX : (axis == 1 ? cMnY : cMnZ)
        let cMax = axis == 0 ? cMxX : (axis == 1 ? cMxY : cMxZ)
        let ext = cMax - cMin
        if !(ext > 1e-7) { continue }
        let scale = Double(bvhBins) / ext
        for b in 0..<bvhBins {
          binCnt[b] = 0
          let o = b * 3
          binMin[o] = .infinity; binMin[o + 1] = .infinity; binMin[o + 2] = .infinity
          binMax[o] = -.infinity; binMax[o + 1] = -.infinity; binMax[o + 2] = -.infinity
        }
        for i in start..<end {
          let bo = order[i] * 6
          let c = 0.5 * (boxes[bo + axis] + boxes[bo + axis + 3])
          let bi = Swift.max(0, Swift.min(bvhBins - 1, Int((c - cMin) * scale)))
          binCnt[bi] += 1
          let o = bi * 3
          if boxes[bo] < binMin[o] { binMin[o] = boxes[bo] }
          if boxes[bo + 1] < binMin[o + 1] { binMin[o + 1] = boxes[bo + 1] }
          if boxes[bo + 2] < binMin[o + 2] { binMin[o + 2] = boxes[bo + 2] }
          if boxes[bo + 3] > binMax[o] { binMax[o] = boxes[bo + 3] }
          if boxes[bo + 4] > binMax[o + 1] { binMax[o + 1] = boxes[bo + 4] }
          if boxes[bo + 5] > binMax[o + 2] { binMax[o + 2] = boxes[bo + 5] }
        }
        var lCnt = 0
        var lx0 = Double.infinity, ly0 = Double.infinity, lz0 = Double.infinity
        var lx1 = -Double.infinity, ly1 = -Double.infinity, lz1 = -Double.infinity
        for s in 0..<(bvhBins - 1) {
          let c = binCnt[s]
          if c > 0 {
            lCnt += c
            let o = s * 3
            if binMin[o] < lx0 { lx0 = binMin[o] }
            if binMin[o + 1] < ly0 { ly0 = binMin[o + 1] }
            if binMin[o + 2] < lz0 { lz0 = binMin[o + 2] }
            if binMax[o] > lx1 { lx1 = binMax[o] }
            if binMax[o + 1] > ly1 { ly1 = binMax[o + 1] }
            if binMax[o + 2] > lz1 { lz1 = binMax[o + 2] }
          }
          lCntArr[s] = lCnt
          if lCnt > 0 {
            let dx = lx1 - lx0, dy = ly1 - ly0, dz = lz1 - lz0
            lCostArr[s] = (dx * dy + dy * dz + dz * dx) * Double(lCnt)
          } else {
            lCostArr[s] = 0.0
          }
        }
        var rCnt = 0
        var rx0 = Double.infinity, ry0 = Double.infinity, rz0 = Double.infinity
        var rx1 = -Double.infinity, ry1 = -Double.infinity, rz1 = -Double.infinity
        for s in stride(from: bvhBins - 1, through: 1, by: -1) {
          let c = binCnt[s]
          if c > 0 {
            rCnt += c
            let o = s * 3
            if binMin[o] < rx0 { rx0 = binMin[o] }
            if binMin[o + 1] < ry0 { ry0 = binMin[o + 1] }
            if binMin[o + 2] < rz0 { rz0 = binMin[o + 2] }
            if binMax[o] > rx1 { rx1 = binMax[o] }
            if binMax[o + 1] > ry1 { ry1 = binMax[o + 1] }
            if binMax[o + 2] > rz1 { rz1 = binMax[o + 2] }
          }
          let lc = lCntArr[s - 1]
          if lc > 0 && rCnt > 0 {
            let dx = rx1 - rx0, dy = ry1 - ry0, dz = rz1 - rz0
            let cost = lCostArr[s - 1] + (dx * dy + dy * dz + dz * dx) * Double(rCnt)
            if cost < bestCost {
              bestCost = cost
              bestAxis = axis
              bestSplit = s - 1
              bestCMin = cMin
              bestScale = scale
            }
          }
        }
      }

      var mid = start
      if bestAxis >= 0 {
        var i = start
        var j = end
        while i < j {
          let bo = order[i] * 6
          let c = 0.5 * (boxes[bo + bestAxis] + boxes[bo + bestAxis + 3])
          let bi = Swift.max(0, Swift.min(bvhBins - 1, Int((c - bestCMin) * bestScale)))
          if bi <= bestSplit {
            i += 1
          } else {
            j -= 1
            order.swapAt(i, j)
          }
        }
        mid = i
      }

      if mid <= start || mid >= end {
        meta[ni * 2] = start
        meta[ni * 2 + 1] = len
        continue
      }
      let left = nodeCount
      bounds.append(contentsOf: repeatElement(Float(0), count: 12))
      meta.append(contentsOf: [0, 0, 0, 0])
      meta[ni * 2] = left
      meta[ni * 2 + 1] = 0
      stack.append((left + 1, mid, end - mid, depth + 1))
      stack.append((left, start, mid - start, depth + 1))
    }
    return (bounds, meta, order)
  }

  static func invertAffine(_ m: simd_double4x4) -> [Double]? {
    if m[0][3] != 0 || m[1][3] != 0 || m[2][3] != 0 || m[3][3] != 1 { return nil }
    let a00 = m[0][0], a10 = m[0][1], a20 = m[0][2]
    let a01 = m[1][0], a11 = m[1][1], a21 = m[1][2]
    let a02 = m[2][0], a12 = m[2][1], a22 = m[2][2]
    let tx = m[3][0], ty = m[3][1], tz = m[3][2]
    let c00 = a11 * a22 - a12 * a21
    let c01 = a12 * a20 - a10 * a22
    let c02 = a10 * a21 - a11 * a20
    let det = a00 * c00 + a01 * c01 + a02 * c02
    if !det.isFinite || Swift.abs(det) <= 1e-24 { return nil }
    let id = 1.0 / det
    if !id.isFinite { return nil }
    let r00 = c00 * id, r01 = (a02 * a21 - a01 * a22) * id, r02 = (a01 * a12 - a02 * a11) * id
    let r10 = c01 * id, r11 = (a00 * a22 - a02 * a20) * id, r12 = (a02 * a10 - a00 * a12) * id
    let r20 = c02 * id, r21 = (a01 * a20 - a00 * a21) * id, r22 = (a00 * a11 - a01 * a10) * id
    return [
      r00, r01, r02, -(r00 * tx + r01 * ty + r02 * tz),
      r10, r11, r12, -(r10 * tx + r11 * ty + r12 * tz),
      r20, r21, r22, -(r20 * tx + r21 * ty + r22 * tz),
    ]
  }

  static func transformAabb(_ lb: (SIMD3<Double>, SIMD3<Double>), _ m: simd_double4x4) -> (min: SIMD3<Double>, max: SIMD3<Double>)? {
    let c = 0.5 * (lb.0 + lb.1)
    let h = 0.5 * (lb.1 - lb.0)
    let wx = m[0][0] * c.x + m[1][0] * c.y + m[2][0] * c.z + m[3][0]
    let wy = m[0][1] * c.x + m[1][1] * c.y + m[2][1] * c.z + m[3][1]
    let wz = m[0][2] * c.x + m[1][2] * c.y + m[2][2] * c.z + m[3][2]
    let ex = Swift.abs(m[0][0]) * h.x + Swift.abs(m[1][0]) * h.y + Swift.abs(m[2][0]) * h.z + aabbEps
    let ey = Swift.abs(m[0][1]) * h.x + Swift.abs(m[1][1]) * h.y + Swift.abs(m[2][1]) * h.z + aabbEps
    let ez = Swift.abs(m[0][2]) * h.x + Swift.abs(m[1][2]) * h.y + Swift.abs(m[2][2]) * h.z + aabbEps
    let mn = SIMD3<Double>(wx - ex, wy - ey, wz - ez)
    let mx = SIMD3<Double>(wx + ex, wy + ey, wz + ez)
    guard mn.x.isFinite && mn.y.isFinite && mn.z.isFinite && mx.x.isFinite && mx.y.isFinite && mx.z.isFinite else {
      return nil
    }
    return (min: mn, max: mx)
  }
}

/// Closest-hit result from `PlanarMirrorOcclusionBvh.raycastClosest`.
public struct BvhRayHit: Sendable, Equatable {
  public let distance: Double
  public let localNormal: SIMD3<Double>

  public init(distance: Double, localNormal: SIMD3<Double>) {
    self.distance = distance
    self.localNormal = localNormal
  }
}

/// Local-space flat-array 8-bin SAH triangle BVH (BLAS) shared by planar-mirror
/// occlusion probes (`anyHitLocal`) and walkthrough collision (`raycastClosest`).
public final class PlanarMirrorOcclusionBvh: @unchecked Sendable {
  private let tris: [Float] // 9 floats per tri: v0, e1, e2
  private let matSlots: [UInt16]?
  private let bounds: [Float]
  private let meta: [Int]
  public let triCount: Int
  public let nodeCount: Int
  public let localBounds: (min: SIMD3<Double>, max: SIMD3<Double>)?

  public init(positions: [Float], indices: [UInt32]? = nil, materialSlots: [UInt16]? = nil) {
    let vCount = positions.count / 3
    let triCap = indices.map { $0.count / 3 } ?? (vCount / 3)
    var rawTris: [Float] = []
    rawTris.reserveCapacity(triCap * 9)
    var rawSlots: [UInt16]? = materialSlots != nil ? [] : nil
    rawSlots?.reserveCapacity(triCap)
    var boxes: [Double] = []
    if triCap >= MirrorOccConst.bvhMinTris { boxes.reserveCapacity(triCap * 6) }
    var mn = SIMD3<Double>(repeating: .infinity)
    var mx = SIMD3<Double>(repeating: -.infinity)
    var tLen = 0

    for t in 0..<triCap {
      let ia: Int, ib: Int, ic: Int
      if let ix = indices {
        ia = Int(ix[t * 3]); ib = Int(ix[t * 3 + 1]); ic = Int(ix[t * 3 + 2])
      } else {
        ia = t * 3; ib = t * 3 + 1; ic = t * 3 + 2
      }
      if ia >= vCount || ib >= vCount || ic >= vCount { continue }
      let ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2]
      let bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2]
      let cx = positions[ic * 3], cy = positions[ic * 3 + 1], cz = positions[ic * 3 + 2]
      if !(ax + ay + az + bx + by + bz + cx + cy + cz).isFinite { continue }
      rawTris.append(contentsOf: [ax, ay, az, bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az])
      if let src = materialSlots {
        rawSlots?.append(t < src.count ? src[t] : 0)
      }
      let x0 = Double(Swift.min(ax, Swift.min(bx, cx)))
      let y0 = Double(Swift.min(ay, Swift.min(by, cy)))
      let z0 = Double(Swift.min(az, Swift.min(bz, cz)))
      let x1 = Double(Swift.max(ax, Swift.max(bx, cx)))
      let y1 = Double(Swift.max(ay, Swift.max(by, cy)))
      let z1 = Double(Swift.max(az, Swift.max(bz, cz)))
      mn = SIMD3<Double>(Swift.min(mn.x, x0), Swift.min(mn.y, y0), Swift.min(mn.z, z0))
      mx = SIMD3<Double>(Swift.max(mx.x, x1), Swift.max(mx.y, y1), Swift.max(mx.z, z1))
      if triCap >= MirrorOccConst.bvhMinTris {
        boxes.append(contentsOf: [x0, y0, z0, x1, y1, z1])
      }
      tLen += 1
    }

    self.triCount = tLen
    if tLen == 0 {
      self.tris = []
      self.matSlots = nil
      self.bounds = []
      self.meta = []
      self.nodeCount = 0
      self.localBounds = nil
      return
    }
    self.localBounds = (min: mn, max: mx)
    if tLen >= MirrorOccConst.bvhMinTris && boxes.count == tLen * 6 {
      let built = MirrorOccConst.buildFlatSahBvh(
        boxes: boxes, count: tLen,
        leafMax: MirrorOccConst.bvhLeafTris, maxDepth: MirrorOccConst.bvhMaxDepth
      )
      var ordTris = Array(repeating: Float(0), count: tLen * 9)
      var ordSlots: [UInt16]? = rawSlots != nil ? Array(repeating: 0, count: tLen) : nil
      for i in 0..<tLen {
        let src = built.order[i]
        let so = src * 9, doff = i * 9
        for k in 0..<9 { ordTris[doff + k] = rawTris[so + k] }
        if let rs = rawSlots { ordSlots?[i] = rs[src] }
      }
      self.tris = ordTris
      self.matSlots = ordSlots
      self.bounds = built.bounds
      self.meta = built.meta
      self.nodeCount = built.meta.count / 2
    } else {
      self.tris = rawTris
      self.matSlots = rawSlots
      self.bounds = []
      self.meta = []
      self.nodeCount = 0
    }
  }

  private func anyHitRange(
    start: Int, end: Int,
    ro: SIMD3<Double>, rd: SIMD3<Double>, tMin: Double, tMax: Double,
    defaultCull: PlanarMirrorOccluderCullMode,
    slots: [PlanarMirrorOccluderSlot]?,
    triTests: inout Int
  ) -> Bool {
    for ti in start..<end {
      let cull: PlanarMirrorOccluderCullMode
      if let sl = slots, let ms = matSlots {
        let si = Int(ms[ti])
        guard si < sl.count && sl[si].opaque else { continue }
        cull = sl[si].cullMode
      } else {
        cull = defaultCull
      }
      triTests += 1
      let o = ti * 9
      let e1x = Double(tris[o + 3]), e1y = Double(tris[o + 4]), e1z = Double(tris[o + 5])
      let e2x = Double(tris[o + 6]), e2y = Double(tris[o + 7]), e2z = Double(tris[o + 8])
      let px = rd.y * e2z - rd.z * e2y
      let py = rd.z * e2x - rd.x * e2z
      let pz = rd.x * e2y - rd.y * e2x
      let det = e1x * px + e1y * py + e1z * pz
      let sign: Double
      let absDet: Double
      switch cull {
      case .front:
        if !(det > 0.0) { continue }
        sign = 1.0; absDet = det
      case .back:
        if !(det < 0.0) { continue }
        sign = -1.0; absDet = -det
      case .double:
        if det > 0.0 { sign = 1.0; absDet = det }
        else if det < 0.0 { sign = -1.0; absDet = -det }
        else { continue }
      }
      let bEps = 1e-7 * absDet
      let dx = ro.x - Double(tris[o]), dy = ro.y - Double(tris[o + 1]), dz = ro.z - Double(tris[o + 2])
      let u = sign * (dx * px + dy * py + dz * pz)
      if !(u >= -bEps && u <= absDet + bEps) { continue }
      let qx = dy * e1z - dz * e1y
      let qy = dz * e1x - dx * e1z
      let qz = dx * e1y - dy * e1x
      let v = sign * (rd.x * qx + rd.y * qy + rd.z * qz)
      if !(v >= -bEps && u + v <= absDet + bEps) { continue }
      let t = sign * (e2x * qx + e2y * qy + e2z * qz)
      if t >= tMin * absDet && t <= tMax * absDet { return true }
    }
    return false
  }

  func anyHitLocal(
    ro: SIMD3<Double>, rd: SIMD3<Double>, tMin: Double, tMax: Double,
    defaultCull: PlanarMirrorOccluderCullMode,
    slots: [PlanarMirrorOccluderSlot]?,
    stack: inout [Int],
    triTests: inout Int
  ) -> Bool {
    if triCount == 0 { return false }
    if bounds.isEmpty {
      return anyHitRange(
        start: 0, end: triCount, ro: ro, rd: rd, tMin: tMin, tMax: tMax,
        defaultCull: defaultCull, slots: slots, triTests: &triTests
      )
    }
    let inv = MirrorOccConst.safeInv(rd)
    if !MirrorOccConst.rayAabbHitT(
      minX: Double(bounds[0]), minY: Double(bounds[1]), minZ: Double(bounds[2]),
      maxX: Double(bounds[3]), maxY: Double(bounds[4]), maxZ: Double(bounds[5]),
      ro: ro, inv: inv, tMin: tMin, tMax: tMax
    ).isFinite {
      return false
    }
    stack.removeAll(keepingCapacity: true)
    stack.append(0)
    while let ni = stack.popLast() {
      let first = meta[ni * 2]
      let cnt = meta[ni * 2 + 1]
      if cnt > 0 {
        if anyHitRange(
          start: first, end: first + cnt, ro: ro, rd: rd, tMin: tMin, tMax: tMax,
          defaultCull: defaultCull, slots: slots, triTests: &triTests
        ) {
          return true
        }
        continue
      }
      let right = first + 1
      let lo = first * 6, roff = right * 6
      let tl = MirrorOccConst.rayAabbHitT(
        minX: Double(bounds[lo]), minY: Double(bounds[lo + 1]), minZ: Double(bounds[lo + 2]),
        maxX: Double(bounds[lo + 3]), maxY: Double(bounds[lo + 4]), maxZ: Double(bounds[lo + 5]),
        ro: ro, inv: inv, tMin: tMin, tMax: tMax
      )
      let tr = MirrorOccConst.rayAabbHitT(
        minX: Double(bounds[roff]), minY: Double(bounds[roff + 1]), minZ: Double(bounds[roff + 2]),
        maxX: Double(bounds[roff + 3]), maxY: Double(bounds[roff + 4]), maxZ: Double(bounds[roff + 5]),
        ro: ro, inv: inv, tMin: tMin, tMax: tMax
      )
      if tl < tr {
        if tr.isFinite { stack.append(right) }
        stack.append(first)
      } else if tr.isFinite {
        if tl.isFinite { stack.append(first) }
        stack.append(right)
      }
    }
    return false
  }

  /// Finds the closest hit in `(tMin, tMax)` using near-child-first SAH traversal.
  /// `bestT` shrinks only when `accept` returns `true` so filtered walkthrough rays
  /// (e.g. walkable floors behind closer vertical walls) never prune valid hits.
  public func raycastClosest(
    origin ro: SIMD3<Double>,
    direction rd: SIMD3<Double>,
    tMin: Double = 1e-5,
    tMax: Double,
    cull: PlanarMirrorOccluderCullMode = .double,
    where accept: (Double, SIMD3<Double>) -> Bool = { _, _ in true }
  ) -> BvhRayHit? {
    var unused = 0
    return raycastClosestCounting(
      origin: ro, direction: rd, tMin: tMin, tMax: tMax, cull: cull,
      triTests: &unused, where: accept
    )
  }

  public func raycastClosestCounting(
    origin ro: SIMD3<Double>,
    direction rd: SIMD3<Double>,
    tMin: Double = 1e-5,
    tMax: Double,
    cull: PlanarMirrorOccluderCullMode = .double,
    triTests: inout Int,
    where accept: (Double, SIMD3<Double>) -> Bool = { _, _ in true }
  ) -> BvhRayHit? {
    if triCount == 0 || !(tMax > tMin)
      || !(ro.x + ro.y + ro.z + rd.x + rd.y + rd.z).isFinite
    {
      return nil
    }
    var bestT = tMax
    var bestHit: BvhRayHit? = nil

    func testRange(_ start: Int, _ end: Int) {
      for ti in start..<end {
        triTests += 1
        let o = ti * 9
        let e1x = Double(tris[o + 3]), e1y = Double(tris[o + 4]), e1z = Double(tris[o + 5])
        let e2x = Double(tris[o + 6]), e2y = Double(tris[o + 7]), e2z = Double(tris[o + 8])
        let px = rd.y * e2z - rd.z * e2y
        let py = rd.z * e2x - rd.x * e2z
        let pz = rd.x * e2y - rd.y * e2x
        let det = e1x * px + e1y * py + e1z * pz
        let sign: Double
        let absDet: Double
        switch cull {
        case .front:
          guard det > 0 else { continue }
          sign = 1.0; absDet = det
        case .back:
          guard det < 0 else { continue }
          sign = -1.0; absDet = -det
        case .double:
          if det > 0 { sign = 1.0; absDet = det }
          else if det < 0 { sign = -1.0; absDet = -det }
          else { continue }
        }
        let bEps = 1e-7 * absDet
        let sx = ro.x - Double(tris[o])
        let sy = ro.y - Double(tris[o + 1])
        let sz = ro.z - Double(tris[o + 2])
        let u = sign * (sx * px + sy * py + sz * pz)
        guard u >= -bEps && u <= absDet + bEps else { continue }
        let qx = sy * e1z - sz * e1y
        let qy = sz * e1x - sx * e1z
        let qz = sx * e1y - sy * e1x
        let v = sign * (rd.x * qx + rd.y * qy + rd.z * qz)
        guard v >= -bEps && u + v <= absDet + bEps else { continue }
        let dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / absDet
        guard dist > tMin && dist < bestT else { continue }
        let lnx = e1y * e2z - e1z * e2y
        let lny = e1z * e2x - e1x * e2z
        let lnz = e1x * e2y - e1y * e2x
        let nl = (lnx * lnx + lny * lny + lnz * lnz).squareRoot()
        guard nl > 0 && nl.isFinite else { continue }
        let nrm = SIMD3<Double>(lnx / nl, lny / nl, lnz / nl)
        if !accept(dist, nrm) { continue }
        bestT = dist
        bestHit = BvhRayHit(distance: dist, localNormal: nrm)
      }
    }

    if bounds.isEmpty {
      testRange(0, triCount)
      return bestHit
    }
    let inv = MirrorOccConst.safeInv(rd)
    let rootT = MirrorOccConst.rayAabbHitT(
      minX: Double(bounds[0]), minY: Double(bounds[1]), minZ: Double(bounds[2]),
      maxX: Double(bounds[3]), maxY: Double(bounds[4]), maxZ: Double(bounds[5]),
      ro: ro, inv: inv, tMin: tMin, tMax: bestT
    )
    if !(rootT < .infinity && rootT <= bestT) { return nil }
    var stack: [(node: Int, t: Double)] = []
    stack.reserveCapacity(32)
    stack.append((node: 0, t: rootT))
    while let item = stack.popLast() {
      if !(item.t < .infinity && item.t <= bestT) { continue }
      let first = meta[item.node * 2]
      let cnt = meta[item.node * 2 + 1]
      if cnt > 0 {
        testRange(first, first + cnt)
        continue
      }
      let right = first + 1
      let lo = first * 6, roff = right * 6
      let tl = MirrorOccConst.rayAabbHitT(
        minX: Double(bounds[lo]), minY: Double(bounds[lo + 1]), minZ: Double(bounds[lo + 2]),
        maxX: Double(bounds[lo + 3]), maxY: Double(bounds[lo + 4]), maxZ: Double(bounds[lo + 5]),
        ro: ro, inv: inv, tMin: tMin, tMax: bestT
      )
      let tr = MirrorOccConst.rayAabbHitT(
        minX: Double(bounds[roff]), minY: Double(bounds[roff + 1]), minZ: Double(bounds[roff + 2]),
        maxX: Double(bounds[roff + 3]), maxY: Double(bounds[roff + 4]), maxZ: Double(bounds[roff + 5]),
        ro: ro, inv: inv, tMin: tMin, tMax: bestT
      )
      let hitL = tl < .infinity && tl <= bestT
      let hitR = tr < .infinity && tr <= bestT
      if hitL && hitR {
        if tl < tr {
          stack.append((node: right, t: tr))
          stack.append((node: first, t: tl))
        } else {
          stack.append((node: first, t: tl))
          stack.append((node: right, t: tr))
        }
      } else if hitL {
        stack.append((node: first, t: tl))
      } else if hitR {
        stack.append((node: right, t: tr))
      }
    }
    return bestHit
  }
}

/// World-placed opaque occluder mesh tracked by `PlanarMirrorOcclusionIndex`.
public struct PlanarMirrorOccluderMesh: Sendable {
  public let id: String
  public let bvh: PlanarMirrorOcclusionBvh
  public var visible: Bool
  public var noOcclusion: Bool
  public var opaque: Bool
  public var cullMode: PlanarMirrorOccluderCullMode
  public var materialSlots: [PlanarMirrorOccluderSlot]?
  fileprivate var invWorld: [Double]?
  public private(set) var worldBounds: (min: SIMD3<Double>, max: SIMD3<Double>)?

  public init(
    id: String,
    bvh: PlanarMirrorOcclusionBvh,
    worldMatrix: simd_double4x4 = matrix_identity_double4x4,
    visible: Bool = true,
    noOcclusion: Bool = false,
    opaque: Bool = true,
    cullMode: PlanarMirrorOccluderCullMode = .front,
    materialSlots: [PlanarMirrorOccluderSlot]? = nil
  ) {
    self.id = id
    self.bvh = bvh
    self.visible = visible
    self.noOcclusion = noOcclusion
    self.opaque = opaque
    self.cullMode = cullMode
    self.materialSlots = materialSlots
    self.invWorld = nil
    self.worldBounds = nil
    setWorldMatrix(worldMatrix)
  }

  public mutating func setWorldMatrix(_ m: simd_double4x4) {
    self.invWorld = MirrorOccConst.invertAffine(m)
    self.worldBounds = bvh.localBounds.flatMap { MirrorOccConst.transformAabb(($0.min, $0.max), m) }
  }

  fileprivate var isActive: Bool {
    guard visible && !noOcclusion && invWorld != nil && worldBounds != nil else { return false }
    if let sl = materialSlots { return sl.contains(where: { $0.opaque }) }
    return opaque
  }
}

/// Accelerated 5-ray planar-mirror occlusion index mirroring `planar-mirror-core.ts` and
/// `compiler/src/planar_mirror.rs` (dirty cache + cached last blocker + last-open-ray + SAH TLAS/BLAS).
public final class PlanarMirrorOcclusionIndex {
  private struct CacheEntry {
    var valid: Bool = false
    var result: Bool = false
    var eye: SIMD3<Double> = .zero
    var center: SIMD3<Double> = .zero
    var quad: PlanarMirrorQuad? = nil
    var revision: Int = 0
    var externalRevision: Int = 0
    var lastOpenRay: Int = 0
    var lastBlocker: Int? = nil
    var rayBlockers: [Int?] = [nil, nil, nil, nil, nil]
  }

  private struct Tlas {
    let bounds: [Float]
    let meta: [Int]
    let meshIndices: [Int]
  }

  private var occluders: [PlanarMirrorOccluderMesh] = []
  private var idToIndex: [String: Int] = [:]
  private var tlas: Tlas? = nil
  private var tlasDirty: Bool = true
  private var revision: Int = 1
  private var caches: [String: CacheEntry] = [:]
  private var blasStack: [Int] = []
  private var tlasStack: [Int] = []
  public private(set) var stats = PlanarMirrorOcclusionStats()

  public init() {
    blasStack.reserveCapacity(64)
    tlasStack.reserveCapacity(64)
  }

  public func setOccluders(_ occluders: [PlanarMirrorOccluderMesh]) {
    self.occluders = occluders
    idToIndex.removeAll(keepingCapacity: true)
    for (i, o) in occluders.enumerated() { idToIndex[o.id] = i }
    stats.bvhBuilds += occluders.count
    tlas = nil
    tlasDirty = true
    revision &+= 1
    for key in caches.keys {
      caches[key]?.valid = false
      caches[key]?.lastBlocker = nil
      caches[key]?.rayBlockers = [nil, nil, nil, nil, nil]
    }
  }

  /// Populates this occlusion index from mesh nodes in `session`, honoring 64-hop ancestor
  /// `noOcclusion` inheritance (with explicit child `false` override) and skipping
  /// `EXT_mesh_gpu_instancing` foliage/cutout/translucent/dense-scatter nodes (matching Web/Rust).
  @discardableResult
  public func loadOccluders(from session: XRLiveRuntimeSession) -> Int {
    var list: [PlanarMirrorOccluderMesh] = []
    var usedIds: Set<String> = []
    for i in 0..<session.nodeCount {
      let rawName = session.nodeName(at: i) ?? "node_\(i)"
      if rawName.hasPrefix("__") { continue }
      if session.isInstancedFoliageNode(i) { continue }
      guard let bvh = session.collisionBvh(forNode: i) else { continue }
      let m = session.sceneMatrix(of: i)
      let world = simd_double4x4(
        SIMD4<Double>(Double(m.columns.0.x), Double(m.columns.0.y), Double(m.columns.0.z), Double(m.columns.0.w)),
        SIMD4<Double>(Double(m.columns.1.x), Double(m.columns.1.y), Double(m.columns.1.z), Double(m.columns.1.w)),
        SIMD4<Double>(Double(m.columns.2.x), Double(m.columns.2.y), Double(m.columns.2.z), Double(m.columns.2.w)),
        SIMD4<Double>(Double(m.columns.3.x), Double(m.columns.3.y), Double(m.columns.3.z), Double(m.columns.3.w))
      )
      let id = usedIds.contains(rawName) ? "\(rawName)#\(i)" : rawName
      let noOcc = session.isNodeNoOcclusion(i)
      let isVis = session.isEffectivelyVisible(i)
      let isOpaque = session.isNodeMirrorOccluderOpaque(i)
      let cull: PlanarMirrorOccluderCullMode = session.isNodeDoubleSided(i) ? .double : .front
      if session.isGpuInstancedNode(i) {
        guard let instMats = session.gpuInstanceMatrices(forNode: i), !instMats.isEmpty else {
          continue
        }
        for (instIdx, instLocal) in instMats.enumerated() {
          let baseId = "\(rawName)#inst\(instIdx)"
          let instId = usedIds.contains(baseId) ? "\(rawName)#\(i)_inst\(instIdx)" : baseId
          usedIds.insert(instId)
          list.append(
            PlanarMirrorOccluderMesh(
              id: instId,
              bvh: bvh,
              worldMatrix: world * instLocal,
              visible: isVis,
              noOcclusion: noOcc,
              opaque: isOpaque,
              cullMode: cull
            )
          )
        }
        continue
      }
      usedIds.insert(id)
      list.append(
        PlanarMirrorOccluderMesh(
          id: id,
          bvh: bvh,
          worldMatrix: world,
          visible: isVis,
          noOcclusion: noOcc,
          opaque: isOpaque,
          cullMode: cull
        )
      )
    }
    setOccluders(list)
    return list.count
  }

  @discardableResult
  public func setOccluderVisible(_ id: String, visible: Bool) -> Bool {
    guard let i = idToIndex[id] else { return false }
    if occluders[i].visible != visible {
      occluders[i].visible = visible
      tlasDirty = true
      revision &+= 1
    }
    return true
  }

  @discardableResult
  public func setOccluderOpaque(_ id: String, opaque: Bool) -> Bool {
    guard let i = idToIndex[id] else { return false }
    if occluders[i].opaque != opaque {
      occluders[i].opaque = opaque
      tlasDirty = true
      revision &+= 1
    }
    return true
  }

  @discardableResult
  public func setOccluderNoOcclusion(_ id: String, noOcclusion: Bool) -> Bool {
    guard let i = idToIndex[id] else { return false }
    if occluders[i].noOcclusion != noOcclusion {
      occluders[i].noOcclusion = noOcclusion
      tlasDirty = true
      revision &+= 1
    }
    return true
  }

  @discardableResult
  public func setOccluderTransform(_ id: String, worldMatrix: simd_double4x4) -> Bool {
    guard let i = idToIndex[id] else { return false }
    occluders[i].setWorldMatrix(worldMatrix)
    tlasDirty = true
    revision &+= 1
    return true
  }

  @discardableResult
  public func setOccluderMaterialSlot(
    _ id: String, slotIndex: Int, slot: PlanarMirrorOccluderSlot
  ) -> Bool {
    guard let i = idToIndex[id], var slots = occluders[i].materialSlots,
      slotIndex >= 0, slotIndex < slots.count
    else { return false }
    if slots[slotIndex] != slot {
      slots[slotIndex] = slot
      occluders[i].materialSlots = slots
      tlasDirty = true
      revision &+= 1
    }
    return true
  }

  public func invalidate() {
    revision &+= 1
  }

  public func clear() {
    occluders.removeAll()
    idToIndex.removeAll()
    caches.removeAll()
    tlas = nil
    tlasDirty = true
    revision &+= 1
    stats = PlanarMirrorOcclusionStats()
  }

  private func ensureTlas() {
    guard tlasDirty else { return }
    tlasDirty = false
    var active: [Int] = []
    var boxes: [Double] = []
    for (i, o) in occluders.enumerated() where o.isActive {
      if let wb = o.worldBounds {
        active.append(i)
        boxes.append(contentsOf: [wb.min.x, wb.min.y, wb.min.z, wb.max.x, wb.max.y, wb.max.z])
      }
    }
    if active.count <= MirrorOccConst.tlasMinMeshes {
      tlas = nil
      return
    }
    let built = MirrorOccConst.buildFlatSahBvh(
      boxes: boxes, count: active.count,
      leafMax: MirrorOccConst.tlasLeafItems, maxDepth: MirrorOccConst.bvhMaxDepth
    )
    tlas = Tlas(
      bounds: built.bounds, meta: built.meta,
      meshIndices: built.order.map { active[$0] }
    )
    stats.tlasBuilds += 1
  }

  private func testMeshRay(
    index: Int, eye: SIMD3<Double>, rd: SIMD3<Double>, invRay: SIMD3<Double>, far: Double
  ) -> Bool {
    let o = occluders[index]
    guard o.isActive, let wb = o.worldBounds, let inv = o.invWorld else { return false }
    if !MirrorOccConst.rayAabbHitT(
      minX: wb.min.x, minY: wb.min.y, minZ: wb.min.z,
      maxX: wb.max.x, maxY: wb.max.y, maxZ: wb.max.z,
      ro: eye, inv: invRay, tMin: MirrorOccConst.rayNear, tMax: far
    ).isFinite {
      return false
    }
    stats.meshTests += 1
    let roL = SIMD3<Double>(
      inv[0] * eye.x + inv[1] * eye.y + inv[2] * eye.z + inv[3],
      inv[4] * eye.x + inv[5] * eye.y + inv[6] * eye.z + inv[7],
      inv[8] * eye.x + inv[9] * eye.y + inv[10] * eye.z + inv[11]
    )
    let rdL = SIMD3<Double>(
      inv[0] * rd.x + inv[1] * rd.y + inv[2] * rd.z,
      inv[4] * rd.x + inv[5] * rd.y + inv[6] * rd.z,
      inv[8] * rd.x + inv[9] * rd.y + inv[10] * rd.z
    )
    return o.bvh.anyHitLocal(
      ro: roL, rd: rdL, tMin: MirrorOccConst.rayNear, tMax: far,
      defaultCull: o.cullMode, slots: o.materialSlots,
      stack: &blasStack, triTests: &stats.triTests
    )
  }

  private func findRayBlocker(
    mirrorId: String, rayBlocker: Int?, lastBlocker: Int?,
    eye: SIMD3<Double>, rd: SIMD3<Double>, far: Double
  ) -> Int? {
    let inv = MirrorOccConst.safeInv(rd)
    let skipA: Int? = rayBlocker.flatMap { i in
      (i >= 0 && i < occluders.count && occluders[i].id != mirrorId && occluders[i].isActive) ? i : nil
    }
    if let ia = skipA, testMeshRay(index: ia, eye: eye, rd: rd, invRay: inv, far: far) {
      stats.blockerHits += 1
      return ia
    }
    let skipB: Int? = lastBlocker.flatMap { i in
      (i != skipA && i >= 0 && i < occluders.count && occluders[i].id != mirrorId && occluders[i].isActive) ? i : nil
    }
    if let ib = skipB, testMeshRay(index: ib, eye: eye, rd: rd, invRay: inv, far: far) {
      stats.blockerHits += 1
      return ib
    }

    ensureTlas()
    if let t = tlas, !t.bounds.isEmpty {
      if MirrorOccConst.rayAabbHitT(
        minX: Double(t.bounds[0]), minY: Double(t.bounds[1]), minZ: Double(t.bounds[2]),
        maxX: Double(t.bounds[3]), maxY: Double(t.bounds[4]), maxZ: Double(t.bounds[5]),
        ro: eye, inv: inv, tMin: MirrorOccConst.rayNear, tMax: far
      ).isFinite {
        tlasStack.removeAll(keepingCapacity: true)
        tlasStack.append(0)
        while let ni = tlasStack.popLast() {
          let first = t.meta[ni * 2]
          let cnt = t.meta[ni * 2 + 1]
          if cnt > 0 {
            for k in first..<(first + cnt) {
              let mi = t.meshIndices[k]
              if mi == skipA || mi == skipB || occluders[mi].id == mirrorId { continue }
              if testMeshRay(index: mi, eye: eye, rd: rd, invRay: inv, far: far) { return mi }
            }
            continue
          }
          let right = first + 1
          let lo = first * 6, roff = right * 6
          let tl = MirrorOccConst.rayAabbHitT(
            minX: Double(t.bounds[lo]), minY: Double(t.bounds[lo + 1]), minZ: Double(t.bounds[lo + 2]),
            maxX: Double(t.bounds[lo + 3]), maxY: Double(t.bounds[lo + 4]), maxZ: Double(t.bounds[lo + 5]),
            ro: eye, inv: inv, tMin: MirrorOccConst.rayNear, tMax: far
          )
          let tr = MirrorOccConst.rayAabbHitT(
            minX: Double(t.bounds[roff]), minY: Double(t.bounds[roff + 1]), minZ: Double(t.bounds[roff + 2]),
            maxX: Double(t.bounds[roff + 3]), maxY: Double(t.bounds[roff + 4]), maxZ: Double(t.bounds[roff + 5]),
            ro: eye, inv: inv, tMin: MirrorOccConst.rayNear, tMax: far
          )
          if tl < tr {
            if tr.isFinite { tlasStack.append(right) }
            tlasStack.append(first)
          } else if tr.isFinite {
            if tl.isFinite { tlasStack.append(first) }
            tlasStack.append(right)
          }
        }
      }
    } else {
      for mi in 0..<occluders.count {
        if mi == skipA || mi == skipB || occluders[mi].id == mirrorId { continue }
        if testMeshRay(index: mi, eye: eye, rd: rd, invRay: inv, far: far) { return mi }
      }
    }
    return nil
  }

  public func isMirrorOccluded(
    mirrorId: String,
    eye: SIMD3<Double>,
    center: SIMD3<Double>,
    quad: PlanarMirrorQuad? = nil,
    dirtyThreshold: Double = 0.002,
    externalRevision: Int = 0
  ) -> Bool {
    stats.queries += 1
    let thresh = (dirtyThreshold.isFinite && dirtyThreshold > 0.0) ? dirtyThreshold : 0.0
    var entry = caches[mirrorId] ?? CacheEntry()
    if entry.valid && entry.revision == revision && entry.externalRevision == externalRevision
      && entry.center == center && entry.quad == quad
    {
      let diff = eye - entry.eye
      let clean = thresh <= 0.0
        ? (diff.x == 0.0 && diff.y == 0.0 && diff.z == 0.0)
        : (simd_dot(diff, diff) <= thresh * thresh)
      if clean {
        stats.cacheHits += 1
        return entry.result
      }
    }

    var occluded = false
    if !occluders.isEmpty {
      let u = quad.map { $0.pb - $0.pa } ?? .zero
      let v = quad.map { $0.pc - $0.pa } ?? .zero
      let rayCount = quad != nil ? 5 : 1
      let startRay = entry.lastOpenRay < rayCount ? entry.lastOpenRay : 0
      occluded = true
      for step in 0..<rayCount {
        let ri = (startRay + step) % rayCount
        let (su, sv) = MirrorOccConst.quadOffsets[ri]
        let vec = center + u * su + v * sv - eye
        let d = simd_length(vec)
        if d <= MirrorOccConst.minDist {
          entry.lastOpenRay = ri
          occluded = false
          break
        }
        stats.raysCast += 1
        if let hit = findRayBlocker(
          mirrorId: mirrorId, rayBlocker: entry.rayBlockers[ri], lastBlocker: entry.lastBlocker,
          eye: eye, rd: vec / d, far: d - MirrorOccConst.rayMargin
        ) {
          entry.rayBlockers[ri] = hit
          entry.lastBlocker = hit
        } else {
          entry.rayBlockers[ri] = nil
          entry.lastOpenRay = ri
          occluded = false
          break
        }
      }
    }

    entry.valid = true
    entry.result = occluded
    entry.eye = eye
    entry.center = center
    entry.quad = quad
    entry.revision = revision
    entry.externalRevision = externalRevision
    caches[mirrorId] = entry
    return occluded
  }
}
