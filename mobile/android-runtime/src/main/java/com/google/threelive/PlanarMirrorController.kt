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

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** Why a planar mirror fell back from live off-axis rendering to PMREM IBL. */
enum class PlanarMirrorFallbackReason {
  HIDDEN,
  XR_STEREO,
  BACK_FACING,
  OUT_OF_RANGE,
  DEGENERATE,
  VRAM_BUDGET,
  OCCLUDED,
}

/**
 * How sibling mirrors should be rendered while capturing a planar mirror pass. Sibling mirrors are
 * NEVER hidden to a hole: depth-terminated passes use either PMREM or a room-neutral
 * `fallbackColor`, and `maxBounces: 2` passes bind perspective-exact depth-2 reflections rendered
 * from `reflect(eye, M1)`.
 */
enum class PlanarMirrorSiblingMode {
  PMREM_FALLBACK,
  NEUTRAL_COLOR,
  PASS1_REFLECTION,
  DEPTH2_REFLECTED,
}

/** Aspect-matched offscreen render-target allocation for a mirror or pooled depth-2 scratch pass. */
data class PlanarMirrorRenderTargetSize(
  val width: Int,
  val height: Int,
  val samples: Int,
  val vramBytes: Int,
  val degraded: Boolean = false,
)

/**
 * Depth-2 sibling sub-pass rendered from the parent mirror's reflected virtual eye
 * (`eye = reflect(reflect(realEye, parent), sibling)`), bound on the sibling while capturing the
 * parent mirror.
 */
data class PlanarMirrorDepth2SiblingPass(
  val siblingId: String,
  val kooimaCamera: PlanarMirrorKooimaCamera? = null,
  val reflectedPose: PlanarMirrorReflectedPose? = null,
  val targetSize: PlanarMirrorRenderTargetSize,
  val fallbackMode: PlanarMirrorSiblingMode = PlanarMirrorSiblingMode.PMREM_FALLBACK,
  val fallbackColor: String? = null,
)

/** Result of evaluating whether a planar mirror should render live or use PMREM fallback. */
data class PlanarMirrorGateResult(
  val active: Boolean,
  val distance: Double,
  val signedDistance: Double,
  val reflectionWeight: Double,
  val fallbackReason: PlanarMirrorFallbackReason? = null,
)

/** Reflected virtual camera pose across a planar mirror (right-handed camera frame). */
data class PlanarMirrorReflectedPose(
  val position: DoubleArray,
  val target: DoubleArray,
  val up: DoubleArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorReflectedPose) return false
    return position.contentEquals(other.position) &&
      target.contentEquals(other.target) &&
      up.contentEquals(other.up)
  }

  override fun hashCode(): Int {
    var result = position.contentHashCode()
    result = 31 * result + target.contentHashCode()
    result = 31 * result + up.contentHashCode()
    return result
  }
}

/** World-space front-face corners of a planar mirror quad (`cross(pb - pa, pc - pa)` faces outward). */
data class PlanarMirrorQuad(
  val pa: DoubleArray,
  val pb: DoubleArray,
  val pc: DoubleArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorQuad) return false
    return pa.contentEquals(other.pa) && pb.contentEquals(other.pb) && pc.contentEquals(other.pc)
  }

  override fun hashCode(): Int {
    var result = pa.contentHashCode()
    result = 31 * result + pb.contentHashCode()
    result = 31 * result + pc.contentHashCode()
    return result
  }
}

/** Off-axis Kooima virtual camera matrices and frustum distances for a mirror quad. */
data class PlanarMirrorKooimaCamera(
  val eye: DoubleArray,
  val viewMatrix: DoubleArray,
  val projectionMatrix: DoubleArray,
  val textureMatrix: DoubleArray,
  val near: Double,
  val far: Double,
  val distanceToPlane: Double,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorKooimaCamera) return false
    return eye.contentEquals(other.eye) &&
      viewMatrix.contentEquals(other.viewMatrix) &&
      projectionMatrix.contentEquals(other.projectionMatrix) &&
      textureMatrix.contentEquals(other.textureMatrix) &&
      near == other.near &&
      far == other.far &&
      distanceToPlane == other.distanceToPlane
  }

  override fun hashCode(): Int {
    var result = eye.contentHashCode()
    result = 31 * result + viewMatrix.contentHashCode()
    result = 31 * result + projectionMatrix.contentHashCode()
    result = 31 * result + textureMatrix.contentHashCode()
    result = 31 * result + near.hashCode()
    result = 31 * result + far.hashCode()
    result = 31 * result + distanceToPlane.hashCode()
    return result
  }
}

/** Registered planar mirror surface tracked by [PlanarMirrorController]. */
data class PlanarMirrorSurface(
  val id: String,
  val options: XRPlanarMirrorTrait,
  val worldCenter: DoubleArray,
  val worldNormal: DoubleArray,
  val visible: Boolean = true,
  val quad: PlanarMirrorQuad? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorSurface) return false
    return id == other.id &&
      options == other.options &&
      worldCenter.contentEquals(other.worldCenter) &&
      worldNormal.contentEquals(other.worldNormal) &&
      visible == other.visible &&
      quad == other.quad
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + options.hashCode()
    result = 31 * result + worldCenter.contentHashCode()
    result = 31 * result + worldNormal.contentHashCode()
    result = 31 * result + visible.hashCode()
    result = 31 * result + (quad?.hashCode() ?: 0)
    return result
  }
}

/** Per-frame evaluated pass instruction for a registered planar mirror. */
data class PlanarMirrorPassState(
  val id: String,
  val options: XRPlanarMirrorTrait,
  val gate: PlanarMirrorGateResult,
  val reflectedPose: PlanarMirrorReflectedPose? = null,
  val obliqueProjection: DoubleArray? = null,
  val kooimaCamera: PlanarMirrorKooimaCamera? = null,
  val shouldRedraw: Boolean = false,
  val siblingMode: PlanarMirrorSiblingMode = PlanarMirrorSiblingMode.PMREM_FALLBACK,
  val passIndex: Int = 1,
  val targetSize: PlanarMirrorRenderTargetSize? = null,
  val depth2SiblingPasses: List<PlanarMirrorDepth2SiblingPass> = emptyList(),
  val fallbackColor: String? = null,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorPassState) return false
    val projEq =
      if (obliqueProjection == null && other.obliqueProjection == null) true
      else if (obliqueProjection != null && other.obliqueProjection != null) {
        obliqueProjection.contentEquals(other.obliqueProjection)
      } else false
    return id == other.id &&
      options == other.options &&
      gate == other.gate &&
      reflectedPose == other.reflectedPose &&
      projEq &&
      kooimaCamera == other.kooimaCamera &&
      shouldRedraw == other.shouldRedraw &&
      siblingMode == other.siblingMode &&
      passIndex == other.passIndex &&
      targetSize == other.targetSize &&
      depth2SiblingPasses == other.depth2SiblingPasses &&
      fallbackColor == other.fallbackColor
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + options.hashCode()
    result = 31 * result + gate.hashCode()
    result = 31 * result + (reflectedPose?.hashCode() ?: 0)
    result = 31 * result + (obliqueProjection?.contentHashCode() ?: 0)
    result = 31 * result + (kooimaCamera?.hashCode() ?: 0)
    result = 31 * result + shouldRedraw.hashCode()
    result = 31 * result + siblingMode.hashCode()
    result = 31 * result + passIndex
    result = 31 * result + (targetSize?.hashCode() ?: 0)
    result = 31 * result + depth2SiblingPasses.hashCode()
    result = 31 * result + (fallbackColor?.hashCode() ?: 0)
    return result
  }
}

/**
 * Pure-Kotlin port of `PlanarMirrorController` (`three-live/src/planar-mirror-core.ts`) for Android
 * / Filament & Jetpack SceneCore hosts.
 *
 * - Zero per-frame cost when no planar mirrors are registered ([isDormant] == `true`).
 * - Aspect-matched RT sizing + LRU eviction of inactive mirror RTs under [maxVramBytes] (64 MiB).
 * - Kooima mirror-quad off-axis projection with Eric Lengyel oblique fallback.
 * - Eye-translation dirty cache (`dirtyThreshold` + [invalidate]) + sibling quad invalidation.
 * - True depth-2 reflected-eye sibling sub-passes (`reflect(reflect(eye, M1), M2)`) when
 *   `maxBounces: 2`, with optional room-neutral `fallbackColor` (never hiding siblings).
 */
class PlanarMirrorController
@JvmOverloads
constructor(
  maxVramBytes: Int = DEFAULT_MAX_VRAM_BYTES,
  maxInactiveFrames: Int = DEFAULT_MAX_INACTIVE_FRAMES,
) {
  val maxVramBytes: Int = max(1, maxVramBytes)
  val maxInactiveFrames: Int = max(0, maxInactiveFrames)

  private class MirrorCacheEntry {
    var hasRendered: Boolean = false
    var lastEyeX: Double = Double.NaN
    var lastEyeY: Double = Double.NaN
    var lastEyeZ: Double = Double.NaN
    var lastQuad: PlanarMirrorQuad? = null
    var lastFar: Double = Double.NaN
    var lastSceneRevision: Int = 0
    var lastPeerSig: String = ""
    var depth2SkippedAvail: Int = -1
    var lastKooima: PlanarMirrorKooimaCamera? = null
    var lastDepth2Passes: List<PlanarMirrorDepth2SiblingPass> = emptyList()
    var allocation: PlanarMirrorRenderTargetSize? = null
    var requestedWidth: Int = 0
    var requestedHeight: Int = 0
    var lastUsedFrame: Int = -1
    var activeThisFrame: Boolean = false
  }

  private class ScratchPoolEntry(
    val size: PlanarMirrorRenderTargetSize,
    val hasMipmaps: Boolean,
    val hasHalfFloat: Boolean,
    var lastUsedFrame: Int,
    var inUse: Boolean,
  )

  private class SiblingCandidate(
    val idx: Int,
    val surface: PlanarMirrorSurface,
    val kooima: PlanarMirrorKooimaCamera?,
    val pose: PlanarMirrorReflectedPose?,
  )

  private val surfaces = mutableListOf<PlanarMirrorSurface>()
  private val cache = mutableListOf<MirrorCacheEntry>()
  private val scratchPool = mutableListOf<ScratchPoolEntry>()
  private var lastPassStates: List<PlanarMirrorPassState> = emptyList()
  private var lastEvictedIds: List<String> = emptyList()
  private var frameSeq: Int = 0
  private var sceneRevision: Int = 1
  private var lastVisibilityMask: Int = -1
  private var allocatedVramBytes: Int = 0
  private var _evictionCount: Int = 0
  private var _lastActiveCount: Int = 0
  private var _lastRenderedCount: Int = 0

  val mirrorCount: Int
    get() = surfaces.size

  val isDormant: Boolean
    get() = surfaces.isEmpty()

  val passStates: List<PlanarMirrorPassState>
    get() = lastPassStates

  /** Mirror IDs whose render targets were evicted during the most recent [evaluateFrame]. */
  val evictedIds: List<String>
    get() = lastEvictedIds

  /** Current aggregate estimated VRAM (bytes) across all allocated mirror & pooled scratch RTs. */
  val vramUsageBytes: Int
    get() = allocatedVramBytes

  /** Cumulative number of mirror / pooled scratch RTs evicted since init/clear/register. */
  val evictionCount: Int
    get() = _evictionCount

  /** Returns the currently allocated aspect-matched RT metadata for mirror [id], if resident. */
  fun allocatedTarget(id: String): PlanarMirrorRenderTargetSize? {
    val idx = surfaces.indexOfFirst { it.id == id }
    return if (idx >= 0) cache[idx].allocation else null
  }

  /** Immediately releases all inactive mirror render targets and idle scratch pool entries. */
  fun releaseInactiveTargets(): List<String> {
    val released = ArrayList<String>()
    for (i in surfaces.indices) {
      if (!cache[i].activeThisFrame && cache[i].allocation != null) {
        releaseAllocation(i, countAsEviction = true)
        released.add(surfaces[i].id)
      }
    }
    for (i in scratchPool.lastIndex downTo 0) {
      if (!scratchPool[i].inUse) {
        allocatedVramBytes = max(0, allocatedVramBytes - scratchPool[i].size.vramBytes)
        scratchPool.removeAt(i)
        _evictionCount++
      }
    }
    return released
  }

  /** Number of unique mirrors displaying live reflections on the last evaluated frame. */
  val lastActiveCount: Int
    get() = _lastActiveCount

  /** Number of render passes (including depth-2 sibling sub-passes) scheduled with redraw on the last frame. */
  val lastRenderedCount: Int
    get() = _lastRenderedCount

  /** Marks all cached mirror reflections dirty so the next [evaluateFrame] schedules redraws. */
  fun invalidate() {
    sceneRevision++
  }

  fun register(newSurfaces: List<PlanarMirrorSurface>) {
    surfaces.clear()
    surfaces.addAll(newSurfaces.take(MAX_MIRRORS_PER_SCENE))
    cache.clear()
    repeat(surfaces.size) { cache.add(MirrorCacheEntry()) }
    scratchPool.clear()
    lastPassStates = emptyList()
    lastEvictedIds = emptyList()
    frameSeq = 0
    lastVisibilityMask = -1
    allocatedVramBytes = 0
    _evictionCount = 0
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  fun clear() {
    surfaces.clear()
    cache.clear()
    scratchPool.clear()
    lastPassStates = emptyList()
    lastEvictedIds = emptyList()
    frameSeq = 0
    lastVisibilityMask = -1
    allocatedVramBytes = 0
    _evictionCount = 0
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  private fun releaseAllocation(idx: Int, countAsEviction: Boolean) {
    val old = cache[idx].allocation
    if (old != null) {
      allocatedVramBytes = max(0, allocatedVramBytes - old.vramBytes)
      cache[idx].allocation = null
      if (countAsEviction) _evictionCount++
    }
    cache[idx].requestedWidth = 0
    cache[idx].requestedHeight = 0
    cache[idx].hasRendered = false
    cache[idx].lastPeerSig = ""
    cache[idx].depth2SkippedAvail = -1
    cache[idx].lastKooima = null
    cache[idx].lastDepth2Passes = emptyList()
  }

  private fun computeAvailableBytes(excludeIdx: Int = -1): Int {
    var freeable = if (excludeIdx >= 0) (cache[excludeIdx].allocation?.vramBytes ?: 0).toLong() else 0L
    for (i in cache.indices) {
      if (i != excludeIdx && !cache[i].activeThisFrame) {
        freeable += (cache[i].allocation?.vramBytes ?: 0).toLong()
      }
    }
    for (e in scratchPool) {
      if (!e.inUse) freeable += e.size.vramBytes.toLong()
    }
    val pinned = max(0L, allocatedVramBytes.toLong() - freeable)
    return max(0L, maxVramBytes.toLong() - pinned).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
  }

  private fun evictLru(neededBytes: Int, excludeIdx: Int, evictedOut: MutableList<String>) {
    while (allocatedVramBytes.toLong() + neededBytes.toLong() > maxVramBytes.toLong()) {
      var bestMirror = -1
      var bestPool = -1
      var bestFrame = Int.MAX_VALUE
      var bestBytes = -1
      for (i in cache.indices) {
        if (i == excludeIdx || cache[i].activeThisFrame) continue
        val alloc = cache[i].allocation ?: continue
        if (cache[i].lastUsedFrame < bestFrame ||
          (cache[i].lastUsedFrame == bestFrame && alloc.vramBytes > bestBytes)
        ) {
          bestFrame = cache[i].lastUsedFrame
          bestBytes = alloc.vramBytes
          bestMirror = i
          bestPool = -1
        }
      }
      for (i in scratchPool.indices) {
        val e = scratchPool[i]
        if (e.inUse) continue
        if (e.lastUsedFrame < bestFrame ||
          (e.lastUsedFrame == bestFrame && e.size.vramBytes > bestBytes)
        ) {
          bestFrame = e.lastUsedFrame
          bestBytes = e.size.vramBytes
          bestMirror = -1
          bestPool = i
        }
      }
      if (bestMirror >= 0) {
        releaseAllocation(bestMirror, countAsEviction = true)
        evictedOut.add(surfaces[bestMirror].id)
      } else if (bestPool >= 0) {
        allocatedVramBytes = max(0, allocatedVramBytes - scratchPool[bestPool].size.vramBytes)
        scratchPool.removeAt(bestPool)
        _evictionCount++
      } else {
        break
      }
    }
  }

  private fun ensurePrimaryAllocation(
    idx: Int,
    hasMipmaps: Boolean,
    hasHalfFloat: Boolean,
    maxRenderbufferSize: Int,
    evictedOut: MutableList<String>,
  ): PlanarMirrorRenderTargetSize? {
    val s = surfaces[idx]
    val ww = s.quad?.let { edgeLen(it.pa, it.pb) } ?: 0.0
    val wh = s.quad?.let { edgeLen(it.pa, it.pc) } ?: 0.0
    val req = computeRenderTargetSize(s.options.resolution, ww, wh, maxRenderbufferSize)
    val reqW = req[0]
    val reqH = req[1]
    var desiredSamples = max(0, min(8, s.options.samples))
    if (max(reqW, reqH) > 1024 && desiredSamples > 4) desiredSamples = 4

    val best =
      computeBestFit(reqW, reqH, desiredSamples, hasMipmaps, hasHalfFloat, computeAvailableBytes(idx))

    val existing = cache[idx].allocation
    if (existing != null) {
      val aspectChanged =
        abs(reqW - cache[idx].requestedWidth) > 4 || abs(reqH - cache[idx].requestedHeight) > 4
      val canUpgrade =
        existing.degraded &&
          best != null &&
          (best.width > existing.width || best.height > existing.height || best.samples > existing.samples)
      if (!aspectChanged && !canUpgrade) {
        cache[idx].lastUsedFrame = frameSeq
        return existing
      }
      releaseAllocation(idx, countAsEviction = false)
    }
    val alloc = best ?: return null
    evictLru(alloc.vramBytes, idx, evictedOut)
    if (allocatedVramBytes.toLong() + alloc.vramBytes.toLong() > maxVramBytes.toLong()) return null
    cache[idx].allocation = alloc
    cache[idx].requestedWidth = reqW
    cache[idx].requestedHeight = reqH
    cache[idx].lastUsedFrame = frameSeq
    allocatedVramBytes += alloc.vramBytes
    return alloc
  }

  private fun acquireScratchAllocation(
    parentIdx: Int,
    sibIdx: Int,
    hasMipmaps: Boolean,
    hasHalfFloat: Boolean,
    maxRenderbufferSize: Int,
    evictedOut: MutableList<String>,
  ): ScratchPoolEntry? {
    val parent = surfaces[parentIdx]
    val sib = surfaces[sibIdx]
    val ww = sib.quad?.let { edgeLen(it.pa, it.pb) } ?: 0.0
    val wh = sib.quad?.let { edgeLen(it.pa, it.pc) } ?: 0.0
    val req =
      computeRenderTargetSize(
        min(parent.options.resolution, sib.options.resolution),
        ww,
        wh,
        maxRenderbufferSize,
      )
    val reqW = req[0]
    val reqH = req[1]
    var desiredSamples = max(0, min(8, min(parent.options.samples, sib.options.samples)))
    if (max(reqW, reqH) > 1024 && desiredSamples > 4) desiredSamples = 4

    val best =
      computeBestFit(reqW, reqH, desiredSamples, hasMipmaps, hasHalfFloat, computeAvailableBytes())
        ?: return null

    for (e in scratchPool) {
      if (!e.inUse && e.size.width == best.width && e.size.height == best.height &&
        e.size.samples == best.samples && e.hasMipmaps == hasMipmaps &&
        e.hasHalfFloat == hasHalfFloat
      ) {
        e.inUse = true
        e.lastUsedFrame = frameSeq
        return e
      }
    }
    evictLru(best.vramBytes, -1, evictedOut)
    if (allocatedVramBytes.toLong() + best.vramBytes.toLong() > maxVramBytes.toLong()) return null
    val entry = ScratchPoolEntry(best, hasMipmaps, hasHalfFloat, frameSeq, inUse = true)
    allocatedVramBytes += best.vramBytes
    scratchPool.add(entry)
    return entry
  }

  private fun evictStaleScratch() {
    if (maxInactiveFrames <= 0) return
    for (i in scratchPool.lastIndex downTo 0) {
      val e = scratchPool[i]
      if (!e.inUse && frameSeq - e.lastUsedFrame >= maxInactiveFrames) {
        allocatedVramBytes = max(0, allocatedVramBytes - e.size.vramBytes)
        scratchPool.removeAt(i)
        _evictionCount++
      }
    }
  }

  /**
   * Evaluates all registered planar mirrors for the current camera frame, performing aspect-matched
   * RT allocation, LRU eviction of inactive mirror RTs, and true depth-2 reflected-eye sibling pass
   * planning (`reflect(reflect(eye, M1), M2)`). Returns an empty list in O(1) when dormant.
   */
  @JvmOverloads
  fun evaluateFrame(
    cameraPosition: DoubleArray,
    cameraForward: DoubleArray,
    cameraUp: DoubleArray,
    projection: DoubleArray,
    isStereoXR: Boolean = false,
    depthZeroToOne: Boolean = true,
    farPlane: Double = 100.0,
    hasMipmaps: Boolean = true,
    hasHalfFloat: Boolean = true,
    maxRenderbufferSize: Int = 2048,
    occlusionIndex: PlanarMirrorOcclusionIndex? = null,
    occlusionCheck: Boolean = false,
  ): List<PlanarMirrorPassState> {
    if (surfaces.isEmpty()) {
      lastPassStates = emptyList()
      lastEvictedIds = emptyList()
      _lastActiveCount = 0
      _lastRenderedCount = 0
      return emptyList()
    }
    require(cameraPosition.size >= 3) { "cameraPosition must have >= 3 elements" }
    require(cameraForward.size >= 3) { "cameraForward must have >= 3 elements" }
    require(cameraUp.size >= 3) { "cameraUp must have >= 3 elements" }
    require(projection.size >= 16) { "projection must have >= 16 elements" }

    frameSeq++
    val evicted = ArrayList<String>()
    var visibilityMask = 0
    for (i in surfaces.indices) {
      if (surfaces[i].visible) visibilityMask = visibilityMask or (1 shl i)
    }
    if (lastVisibilityMask != -1 && visibilityMask != lastVisibilityMask) {
      sceneRevision++
    }
    lastVisibilityMask = visibilityMask

    // Phase 0a: Gate all surfaces before allocation so inactive mirrors are LRU-evictable.
    val gates = ArrayList<PlanarMirrorGateResult>(surfaces.size)
    val gatedIndices = ArrayList<Int>(surfaces.size)
    for (i in surfaces.indices) {
      val surface = surfaces[i]
      var gate =
        evaluateGate(
          cameraPosition = cameraPosition,
          mirrorCenter = surface.worldCenter,
          mirrorNormal = surface.worldNormal,
          options = surface.options,
          visible = surface.visible,
          isStereoXR = isStereoXR,
        )
      if (gate.active && (surface.options.occlusionCheck || occlusionCheck) && occlusionIndex != null) {
        if (
          occlusionIndex.isMirrorOccluded(
            mirrorId = surface.id,
            eye = cameraPosition,
            center = surface.worldCenter,
            quad = surface.quad,
            dirtyThreshold = surface.options.dirtyThreshold,
            externalRevision = sceneRevision,
          )
        ) {
          gate =
            PlanarMirrorGateResult(
              active = false,
              distance = gate.distance,
              signedDistance = gate.signedDistance,
              reflectionWeight = 0.0,
              fallbackReason = PlanarMirrorFallbackReason.OCCLUDED,
            )
        }
      }
      gates.add(gate)
      cache[i].activeThisFrame = gate.active
      if (gate.active) {
        gatedIndices.add(i)
      } else {
        cache[i].lastPeerSig = ""
        cache[i].depth2SkippedAvail = -1
        if (maxInactiveFrames > 0 && cache[i].allocation != null && cache[i].lastUsedFrame >= 0 &&
          frameSeq - cache[i].lastUsedFrame >= maxInactiveFrames
        ) {
          releaseAllocation(i, countAsEviction = true)
          evicted.add(surface.id)
        }
      }
    }

    // Phase 0b: Allocate aspect-matched primary RTs nearest-first, evicting LRU inactive first.
    val allocOrder =
      gatedIndices.sortedWith(compareBy<Int> { gates[it].distance }.thenBy { it })
    val allocs = arrayOfNulls<PlanarMirrorRenderTargetSize>(surfaces.size)
    for (idx in allocOrder) {
      val a = ensurePrimaryAllocation(idx, hasMipmaps, hasHalfFloat, maxRenderbufferSize, evicted)
      if (a != null) {
        allocs[idx] = a
      } else {
        cache[idx].activeThisFrame = false
        cache[idx].lastPeerSig = ""
        cache[idx].depth2SkippedAvail = -1
        val g = gates[idx]
        gates[idx] =
          PlanarMirrorGateResult(
            active = false,
            distance = g.distance,
            signedDistance = g.signedDistance,
            reflectionWeight = 0.0,
            fallbackReason = PlanarMirrorFallbackReason.VRAM_BUDGET,
          )
      }
    }

    val out = ArrayList<PlanarMirrorPassState>(surfaces.size)
    var activeCount = 0
    var renderedCount = 0

    for (i in surfaces.indices) {
      val surface = surfaces[i]
      val gate = gates[i]
      val targetSize = allocs[i]
      if (!gate.active || targetSize == null) {
        out.add(
          PlanarMirrorPassState(
            id = surface.id,
            options = surface.options,
            gate = gate,
            fallbackColor = surface.options.fallbackColor,
          )
        )
        continue
      }
      activeCount++

      val kooima =
        surface.quad?.let { q ->
          computeKooimaMirrorCamera(
            eyePosition = cameraPosition,
            pa = q.pa,
            pb = q.pb,
            pc = q.pc,
            clipBias = surface.options.clipBias,
            far = farPlane,
            depthZeroToOne = depthZeroToOne,
          )
        }
      val pose =
        computeReflectedCameraTransform(
          cameraPosition = cameraPosition,
          cameraForward = cameraForward,
          cameraUp = cameraUp,
          planePoint = surface.worldCenter,
          planeNormal = surface.worldNormal,
        )
      val view = makeLookAtViewMatrix(pose.position, pose.target, pose.up)
      val oblique =
        applyObliqueClipPlane(
          projection = projection,
          view = view,
          planePoint = surface.worldCenter,
          planeNormal = surface.worldNormal,
          clipBias = surface.options.clipBias,
          depthZeroToOne = depthZeroToOne,
        )

      // Identify visible depth-2 sibling candidates before allocating scratch (no churn on cache hit).
      val candidates = ArrayList<SiblingCandidate>()
      if (surface.options.maxBounces >= 2) {
        for (j in surfaces.indices) {
          if (j == i || !surfaces[j].visible) continue
          val sg = gates[j]
          val sib = surfaces[j]
          val eligible =
            sg.active ||
              (sg.fallbackReason == PlanarMirrorFallbackReason.BACK_FACING &&
                sg.distance <= sib.options.maxDistance)
          if (!eligible) continue

          val pq = surface.quad
          val sq = sib.quad
          if (kooima != null && pq != null && sq != null) {
            val k12 =
              computeDepth2SiblingKooimaCamera(
                parentKooima = kooima,
                parentQuad = pq,
                siblingQuad = sq,
                siblingClipBias = sib.options.clipBias,
                far = farPlane,
                depthZeroToOne = depthZeroToOne,
              ) ?: continue
            candidates.add(SiblingCandidate(j, sib, k12, null))
          } else {
            val pn = surface.worldNormal
            val pnLen = sqrt(pn[0] * pn[0] + pn[1] * pn[1] + pn[2] * pn[2])
            val pnx = if (pnLen.isFinite() && pnLen > 1e-8) pn[0] / pnLen else 0.0
            val pny = if (pnLen.isFinite() && pnLen > 1e-8) pn[1] / pnLen else 0.0
            val pnz = if (pnLen.isFinite() && pnLen > 1e-8) pn[2] / pnLen else 1.0
            val inFront =
              (sib.worldCenter[0] - surface.worldCenter[0]) * pnx +
                (sib.worldCenter[1] - surface.worldCenter[1]) * pny +
                (sib.worldCenter[2] - surface.worldCenter[2]) * pnz
            val sn = sib.worldNormal
            val snLen = sqrt(sn[0] * sn[0] + sn[1] * sn[1] + sn[2] * sn[2])
            val nx = if (snLen.isFinite() && snLen > 1e-8) sn[0] / snLen else 0.0
            val ny = if (snLen.isFinite() && snLen > 1e-8) sn[1] / snLen else 0.0
            val nz = if (snLen.isFinite() && snLen > 1e-8) sn[2] / snLen else 1.0
            val dEye =
              (pose.position[0] - sib.worldCenter[0]) * nx +
                (pose.position[1] - sib.worldCenter[1]) * ny +
                (pose.position[2] - sib.worldCenter[2]) * nz
            if (!inFront.isFinite() || inFront <= 1e-4 || !dEye.isFinite() || dEye <= 1e-4) continue
            if (sq != null) {
              val k12 =
                computeKooimaMirrorCamera(
                  eyePosition = pose.position,
                  pa = sq.pa,
                  pb = sq.pb,
                  pc = sq.pc,
                  clipBias = sib.options.clipBias,
                  far = farPlane,
                  depthZeroToOne = depthZeroToOne,
                ) ?: continue
              candidates.add(SiblingCandidate(j, sib, k12, null))
            } else {
              val p12 = computeDepth2ReflectedCameraTransform(pose, sib.worldCenter, sib.worldNormal)
              candidates.add(SiblingCandidate(j, sib, null, p12))
            }
          }
        }
      }
      val peerSig = candidates.joinToString(";") { "${it.idx}:${surfaceSignature(it.surface)}" }

      val entry = cache[i]
      val eyeDelta =
        if (entry.hasRendered) {
          val dx = cameraPosition[0] - entry.lastEyeX
          val dy = cameraPosition[1] - entry.lastEyeY
          val dz = cameraPosition[2] - entry.lastEyeZ
          sqrt(dx * dx + dy * dy + dz * dz)
        } else {
          Double.POSITIVE_INFINITY
        }
      val retryDepth2 =
        entry.depth2SkippedAvail >= 0 &&
          candidates.isNotEmpty() &&
          computeAvailableBytes() > entry.depth2SkippedAvail
      val isDirty =
        !entry.hasRendered ||
          kooima == null ||
          surface.options.dirtyThreshold <= 0.0 ||
          eyeDelta >= surface.options.dirtyThreshold ||
          entry.lastSceneRevision != sceneRevision ||
          entry.lastQuad != surface.quad ||
          abs(farPlane - entry.lastFar) > 1e-3 ||
          (surface.options.maxBounces >= 2 && (entry.lastPeerSig != peerSig || retryDepth2))

      var skippedAvail = -1
      val sibPasses: List<PlanarMirrorDepth2SiblingPass> =
        if (isDirty) {
          val baseAvail = computeAvailableBytes()
          val built = ArrayList<PlanarMirrorDepth2SiblingPass>(candidates.size)
          for (cand in candidates) {
            val scratch =
              acquireScratchAllocation(
                i, cand.idx, hasMipmaps, hasHalfFloat, maxRenderbufferSize, evicted)
            if (scratch == null) {
              skippedAvail = baseAvail
              continue
            }
            val fbCol = cand.surface.options.fallbackColor ?: surface.options.fallbackColor
            built.add(
              PlanarMirrorDepth2SiblingPass(
                siblingId = cand.surface.id,
                kooimaCamera = cand.kooima,
                reflectedPose = cand.pose,
                targetSize = scratch.size,
                fallbackMode =
                  if (fbCol != null) PlanarMirrorSiblingMode.NEUTRAL_COLOR
                  else PlanarMirrorSiblingMode.PMREM_FALLBACK,
                fallbackColor = fbCol,
              )
            )
          }
          for (e in scratchPool) e.inUse = false
          built
        } else {
          entry.lastDepth2Passes
        }

      val effectiveKooima = if (isDirty) kooima else (entry.lastKooima ?: kooima)
      if (isDirty) {
        entry.hasRendered = true
        entry.lastEyeX = cameraPosition[0]
        entry.lastEyeY = cameraPosition[1]
        entry.lastEyeZ = cameraPosition[2]
        entry.lastQuad =
          surface.quad?.let { q ->
            PlanarMirrorQuad(q.pa.copyOf(), q.pb.copyOf(), q.pc.copyOf())
          }
        entry.lastFar = farPlane
        entry.lastSceneRevision = sceneRevision
        entry.lastPeerSig = peerSig
        entry.depth2SkippedAvail = skippedAvail
        entry.lastKooima = kooima
        entry.lastDepth2Passes = sibPasses
        renderedCount += 1 + sibPasses.size
      }

      val hasDepth2 = sibPasses.isNotEmpty()
      val baseMode =
        if (surface.options.fallbackColor != null) PlanarMirrorSiblingMode.NEUTRAL_COLOR
        else PlanarMirrorSiblingMode.PMREM_FALLBACK
      out.add(
        PlanarMirrorPassState(
          id = surface.id,
          options = surface.options,
          gate = gate,
          reflectedPose = pose,
          obliqueProjection = oblique,
          kooimaCamera = effectiveKooima,
          shouldRedraw = isDirty,
          siblingMode = if (hasDepth2) PlanarMirrorSiblingMode.DEPTH2_REFLECTED else baseMode,
          passIndex = if (hasDepth2) 2 else 1,
          targetSize = targetSize,
          depth2SiblingPasses = sibPasses,
          fallbackColor = surface.options.fallbackColor,
        )
      )
    }

    evictStaleScratch()
    _lastActiveCount = activeCount
    _lastRenderedCount = renderedCount
    lastEvictedIds = evicted
    lastPassStates = out
    return out
  }

  companion object {
    /** Maximum planar mirrors tracked per scene to bound GPU render-target memory. */
    const val MAX_MIRRORS_PER_SCENE = 8
    /** Default aggregate VRAM ceiling across all offscreen mirror render targets (64 MiB). */
    const val DEFAULT_MAX_VRAM_BYTES = 64 * 1024 * 1024
    /** Default inactive-frame age before proactive RT eviction (`0` = LRU only). */
    const val DEFAULT_MAX_INACTIVE_FRAMES = 180
    /** Minimum render-target edge length in pixels. */
    const val MIN_RENDER_TARGET_DIM = 64

    private fun edgeLen(a: DoubleArray, b: DoubleArray): Double {
      val dx = b[0] - a[0]
      val dy = b[1] - a[1]
      val dz = b[2] - a[2]
      return sqrt(dx * dx + dy * dy + dz * dz)
    }

    private fun fmtCoord(v: Double): String =
      if (!v.isFinite()) "nan"
      else if (abs(v) < 1e14) Math.round(v * 1e4).toString()
      else v.toString()

    private fun surfaceSignature(s: PlanarMirrorSurface): String {
      val q = s.quad
      if (q != null) {
        return "${fmtCoord(q.pa[0])},${fmtCoord(q.pa[1])},${fmtCoord(q.pa[2])}|${fmtCoord(q.pb[0])},${fmtCoord(q.pb[1])},${fmtCoord(q.pb[2])}|${fmtCoord(q.pc[0])},${fmtCoord(q.pc[1])},${fmtCoord(q.pc[2])}"
      }
      return "nq:${fmtCoord(s.worldCenter[0])},${fmtCoord(s.worldCenter[1])},${fmtCoord(s.worldCenter[2])}|${fmtCoord(s.worldNormal[0])},${fmtCoord(s.worldNormal[1])},${fmtCoord(s.worldNormal[2])}"
    }

    private fun round4Clamped(v: Double, lo: Int, hi: Int): Int {
      if (!v.isFinite()) return hi
      val clamped = (Math.floor(v / 4.0 + 0.5) * 4.0).coerceIn(lo.toDouble(), hi.toDouble())
      return max(lo, min(hi, clamped.roundToInt()))
    }

    /** Computes aspect-matched `[width, height]` RT dimensions aligned to 4-pixel boundaries. */
    @JvmStatic
    @JvmOverloads
    fun computeRenderTargetSize(
      resolution: Int,
      worldWidth: Double,
      worldHeight: Double,
      maxRenderbufferSize: Int = 2048,
      minDim: Int = MIN_RENDER_TARGET_DIM,
    ): IntArray {
      val cap = if (maxRenderbufferSize >= 64) min(2048, maxRenderbufferSize) else 2048
      val base = max(64, min(cap, resolution))
      val floorDim = max(16, min(base, minDim))
      if (worldWidth.isFinite() && worldHeight.isFinite() && worldWidth > 1e-5 && worldHeight > 1e-5) {
        val aspect = worldWidth / worldHeight
        return if (aspect >= 1.0) {
          intArrayOf(base, round4Clamped(base.toDouble() / aspect, floorDim, base))
        } else {
          intArrayOf(round4Clamped(base.toDouble() * aspect, floorDim, base), base)
        }
      }
      return intArrayOf(base, base)
    }

    /** Proportionally halves `[width, height]` on 4-pixel boundaries without dropping below [minDim]. */
    @JvmStatic
    @JvmOverloads
    fun halveRenderTargetSize(
      width: Int,
      height: Int,
      minDim: Int = MIN_RENDER_TARGET_DIM,
    ): IntArray {
      val fw = min(minDim, width)
      val fh = min(minDim, height)
      return intArrayOf(
        round4Clamped(width * 0.5, fw, width),
        round4Clamped(height * 0.5, fh, height),
      )
    }

    /** Estimates GPU VRAM bytes for a mirror render target (matches Web, Rust & iOS). */
    @JvmStatic
    @JvmOverloads
    fun estimateRenderTargetBytes(
      width: Int,
      height: Int,
      samples: Int,
      hasMipmaps: Boolean = true,
      hasHalfFloat: Boolean = true,
    ): Int {
      val bpp = if (hasHalfFloat) 8.0 else 4.0
      val mipMult = if (hasMipmaps) 1.34 else 1.0
      val sc = max(1, samples).toDouble()
      val pixels = max(0, width).toDouble() * max(0, height).toDouble()
      val raw = ceil(pixels * (bpp * mipMult + sc * (bpp + 4.0)))
      if (!raw.isFinite() || raw <= 0.0) return 0
      return raw.coerceAtMost(Int.MAX_VALUE.toDouble()).toInt()
    }

    private fun computeBestFit(
      reqW: Int,
      reqH: Int,
      desiredSamples: Int,
      hasMipmaps: Boolean,
      hasHalfFloat: Boolean,
      availBytes: Int,
    ): PlanarMirrorRenderTargetSize? {
      var w = reqW
      var h = reqH
      var s = desiredSamples
      var est = estimateRenderTargetBytes(w, h, s, hasMipmaps, hasHalfFloat)
      while (est > availBytes) {
        if (s > 0) {
          s = 0
        } else {
          val next = halveRenderTargetSize(w, h, MIN_RENDER_TARGET_DIM)
          if (next[0] == w && next[1] == h) break
          w = next[0]
          h = next[1]
        }
        est = estimateRenderTargetBytes(w, h, s, hasMipmaps, hasHalfFloat)
      }
      if (est > availBytes) return null
      return PlanarMirrorRenderTargetSize(
        width = w,
        height = h,
        samples = s,
        vramBytes = est,
        degraded = w < reqW || h < reqH || s < desiredSamples,
      )
    }

    private fun quadUnitNormal(q: PlanarMirrorQuad): DoubleArray? {
      val ux = q.pb[0] - q.pa[0]; val uy = q.pb[1] - q.pa[1]; val uz = q.pb[2] - q.pa[2]
      val vx = q.pc[0] - q.pa[0]; val vy = q.pc[1] - q.pa[1]; val vz = q.pc[2] - q.pa[2]
      val nx = uy * vz - uz * vy
      val ny = uz * vx - ux * vz
      val nz = ux * vy - uy * vx
      val len = sqrt(nx * nx + ny * ny + nz * nz)
      return if (len.isFinite() && len >= 1e-8) doubleArrayOf(nx / len, ny / len, nz / len) else null
    }

    /** Conservative homogeneous clip-space check for [siblingQuad] inside [parentKooima]'s frustum. */
    @JvmStatic
    @JvmOverloads
    fun isQuadVisibleInMirrorFrustum(
      parentQuad: PlanarMirrorQuad,
      parentKooima: PlanarMirrorKooimaCamera,
      siblingQuad: PlanarMirrorQuad,
      depthZeroToOne: Boolean = true,
    ): Boolean {
      val pn = quadUnitNormal(parentQuad) ?: return false
      val sn = quadUnitNormal(siblingQuad) ?: return false
      val e = parentKooima.eye
      val dEye =
        (e[0] - siblingQuad.pa[0]) * sn[0] +
          (e[1] - siblingQuad.pa[1]) * sn[1] +
          (e[2] - siblingQuad.pa[2]) * sn[2]
      if (!dEye.isFinite() || dEye <= 1e-4) return false

      val pd =
        doubleArrayOf(
          siblingQuad.pb[0] + siblingQuad.pc[0] - siblingQuad.pa[0],
          siblingQuad.pb[1] + siblingQuad.pc[1] - siblingQuad.pa[1],
          siblingQuad.pb[2] + siblingQuad.pc[2] - siblingQuad.pa[2],
        )
      val corners = arrayOf(siblingQuad.pa, siblingQuad.pb, siblingQuad.pc, pd)
      val anyInFront =
        corners.any { c ->
          (c[0] - parentQuad.pa[0]) * pn[0] +
            (c[1] - parentQuad.pa[1]) * pn[1] +
            (c[2] - parentQuad.pa[2]) * pn[2] > 1e-4
        }
      if (!anyInFront) return false

      val vp = mulMat4ColMajor(parentKooima.projectionMatrix, parentKooima.viewMatrix)
      var outL = 0; var outR = 0; var outB = 0; var outT = 0; var outN = 0; var outF = 0
      for (c in corners) {
        val x = vp[0] * c[0] + vp[4] * c[1] + vp[8] * c[2] + vp[12]
        val y = vp[1] * c[0] + vp[5] * c[1] + vp[9] * c[2] + vp[13]
        val z = vp[2] * c[0] + vp[6] * c[1] + vp[10] * c[2] + vp[14]
        val w = vp[3] * c[0] + vp[7] * c[1] + vp[11] * c[2] + vp[15]
        if (!x.isFinite() || !y.isFinite() || !z.isFinite() || !w.isFinite()) return false
        if (x + w < 0.0) outL++
        if (w - x < 0.0) outR++
        if (y + w < 0.0) outB++
        if (w - y < 0.0) outT++
        if ((if (depthZeroToOne) z else (z + w)) < 0.0) outN++
        if (w - z < 0.0) outF++
      }
      return outL < 4 && outR < 4 && outB < 4 && outT < 4 && outN < 4 && outF < 4
    }

    /**
     * Computes the exact depth-2 Kooima camera for [siblingQuad] viewed from [parentKooima].eye
     * (`eye = reflect(reflect(realEye, parent), sibling)`), or `null` when culled/back-facing.
     */
    @JvmStatic
    @JvmOverloads
    fun computeDepth2SiblingKooimaCamera(
      parentKooima: PlanarMirrorKooimaCamera,
      parentQuad: PlanarMirrorQuad,
      siblingQuad: PlanarMirrorQuad,
      siblingClipBias: Double = 0.003,
      far: Double = 100.0,
      depthZeroToOne: Boolean = true,
    ): PlanarMirrorKooimaCamera? {
      if (!isQuadVisibleInMirrorFrustum(parentQuad, parentKooima, siblingQuad, depthZeroToOne)) {
        return null
      }
      return computeKooimaMirrorCamera(
        eyePosition = parentKooima.eye,
        pa = siblingQuad.pa,
        pb = siblingQuad.pb,
        pc = siblingQuad.pc,
        clipBias = siblingClipBias,
        far = far,
        depthZeroToOne = depthZeroToOne,
      )
    }

    /** Reflects an already-reflected parent camera pose across a sibling mirror plane. */
    @JvmStatic
    fun computeDepth2ReflectedCameraTransform(
      parentPose: PlanarMirrorReflectedPose,
      siblingCenter: DoubleArray,
      siblingNormal: DoubleArray,
    ): PlanarMirrorReflectedPose =
      computeReflectedCameraTransform(
        cameraPosition = parentPose.position,
        cameraForward =
          doubleArrayOf(
            parentPose.target[0] - parentPose.position[0],
            parentPose.target[1] - parentPose.position[1],
            parentPose.target[2] - parentPose.position[2],
          ),
        cameraUp = parentPose.up,
        planePoint = siblingCenter,
        planeNormal = siblingNormal,
      )

    private val BIAS_MATRIX =
      doubleArrayOf(
        0.5, 0.0, 0.0, 0.0,
        0.0, 0.5, 0.0, 0.0,
        0.0, 0.0, 0.5, 0.0,
        0.5, 0.5, 0.5, 1.0,
      )

    private fun mulMat4ColMajor(a: DoubleArray, b: DoubleArray): DoubleArray {
      val out = DoubleArray(16)
      for (col in 0 until 4) {
        val b0 = b[col * 4]
        val b1 = b[col * 4 + 1]
        val b2 = b[col * 4 + 2]
        val b3 = b[col * 4 + 3]
        out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
        out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
        out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
        out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
      }
      return out
    }

    /**
     * Computes a Kooima generalized off-axis perspective camera for a mirror quad `(pa, pb, pc)`
     * where `normalize(cross(pb - pa, pc - pa))` is the outward mirror normal `N`.
     */
    @JvmStatic
    fun computeKooimaMirrorCamera(
      eyePosition: DoubleArray,
      pa: DoubleArray,
      pb: DoubleArray,
      pc: DoubleArray,
      clipBias: Double = 0.003,
      far: Double = 100.0,
      depthZeroToOne: Boolean = true,
    ): PlanarMirrorKooimaCamera? {
      require(eyePosition.size >= 3) { "eyePosition must have >= 3 elements" }
      require(pa.size >= 3 && pb.size >= 3 && pc.size >= 3) { "quad corners must have >= 3 elements" }

      val ux = pb[0] - pa[0]
      val uy = pb[1] - pa[1]
      val uz = pb[2] - pa[2]
      val vx = pc[0] - pa[0]
      val vy = pc[1] - pa[1]
      val vz = pc[2] - pa[2]

      var nx = uy * vz - uz * vy
      var ny = uz * vx - ux * vz
      var nz = ux * vy - uy * vx
      val nLen = sqrt(nx * nx + ny * ny + nz * nz)
      if (!nLen.isFinite() || nLen < 1e-8) return null
      nx /= nLen
      ny /= nLen
      nz /= nLen

      val d = (eyePosition[0] - pa[0]) * nx + (eyePosition[1] - pa[1]) * ny + (eyePosition[2] - pa[2]) * nz
      if (!d.isFinite() || d <= 1e-4) return null

      val pex = eyePosition[0] - 2.0 * d * nx
      val pey = eyePosition[1] - 2.0 * d * ny
      val pez = eyePosition[2] - 2.0 * d * nz

      val vDotN = vx * nx + vy * ny + vz * nz
      var vux = vx - vDotN * nx
      var vuy = vy - vDotN * ny
      var vuz = vz - vDotN * nz
      val vuLen = sqrt(vux * vux + vuy * vuy + vuz * vuz)
      if (!vuLen.isFinite() || vuLen < 1e-8) return null
      vux /= vuLen
      vuy /= vuLen
      vuz /= vuLen

      val vnx = -nx
      val vny = -ny
      val vnz = -nz

      var vrx = vuy * vnz - vuz * vny
      var vry = vuz * vnx - vux * vnz
      var vrz = vux * vny - vuy * vnx
      val vrLen = sqrt(vrx * vrx + vry * vry + vrz * vrz)
      if (!vrLen.isFinite() || vrLen < 1e-8) return null
      vrx /= vrLen
      vry /= vrLen
      vrz /= vrLen

      val pdx = pb[0] + pc[0] - pa[0]
      val pdy = pb[1] + pc[1] - pa[1]
      val pdz = pb[2] + pc[2] - pa[2]
      val corners =
        arrayOf(
          doubleArrayOf(pa[0] - pex, pa[1] - pey, pa[2] - pez),
          doubleArrayOf(pb[0] - pex, pb[1] - pey, pb[2] - pez),
          doubleArrayOf(pc[0] - pex, pc[1] - pey, pc[2] - pez),
          doubleArrayOf(pdx - pex, pdy - pey, pdz - pez),
        )

      val safeBias = if (clipBias.isFinite()) max(0.0, clipBias) else 0.0
      val near = max(0.01, d + safeBias)
      val effFar = if (far.isFinite() && far > near + 0.05) far else near + 50.0
      val scale = near / d

      var minR = Double.POSITIVE_INFINITY
      var maxR = Double.NEGATIVE_INFINITY
      var minU = Double.POSITIVE_INFINITY
      var maxU = Double.NEGATIVE_INFINITY
      for (c in corners) {
        val cr = c[0] * vrx + c[1] * vry + c[2] * vrz
        val cu = c[0] * vux + c[1] * vuy + c[2] * vuz
        if (cr < minR) minR = cr
        if (cr > maxR) maxR = cr
        if (cu < minU) minU = cu
        if (cu > maxU) maxU = cu
      }

      val l = minR * scale
      val r = maxR * scale
      val b = minU * scale
      val t = maxU * scale
      if (!(r - l > 1e-6) || !(t - b > 1e-6)) return null

      val viewMatrix =
        doubleArrayOf(
          vrx,
          vux,
          vnx,
          0.0,
          vry,
          vuy,
          vny,
          0.0,
          vrz,
          vuz,
          vnz,
          0.0,
          -(vrx * pex + vry * pey + vrz * pez),
          -(vux * pex + vuy * pey + vuz * pez),
          -(vnx * pex + vny * pey + vnz * pez),
          1.0,
        )

      val invRL = 1.0 / (r - l)
      val invTB = 1.0 / (t - b)
      val invFN = 1.0 / (effFar - near)
      val projectionMatrix = DoubleArray(16)
      projectionMatrix[0] = 2.0 * near * invRL
      projectionMatrix[5] = 2.0 * near * invTB
      projectionMatrix[8] = (r + l) * invRL
      projectionMatrix[9] = (t + b) * invTB
      projectionMatrix[10] =
        if (depthZeroToOne) -effFar * invFN else -(effFar + near) * invFN
      projectionMatrix[11] = -1.0
      projectionMatrix[14] =
        if (depthZeroToOne) -(effFar * near) * invFN else -(2.0 * effFar * near) * invFN

      val pv = mulMat4ColMajor(projectionMatrix, viewMatrix)
      val textureMatrix = mulMat4ColMajor(BIAS_MATRIX, pv)

      return PlanarMirrorKooimaCamera(
        eye = doubleArrayOf(pex, pey, pez),
        viewMatrix = viewMatrix,
        projectionMatrix = projectionMatrix,
        textureMatrix = textureMatrix,
        near = near,
        far = effFar,
        distanceToPlane = d,
      )
    }

    /**
     * Builds the 4x4 column-major Householder reflection matrix across `(planePoint, planeNormal)`.
     * Satisfies `R * R = I` and `det(R) = -1`.
     */
    @JvmStatic
    fun buildReflectionMatrix(planePoint: DoubleArray, planeNormal: DoubleArray): DoubleArray {
      require(planePoint.size >= 3) { "planePoint must have >= 3 elements" }
      require(planeNormal.size >= 3) { "planeNormal must have >= 3 elements" }
      val len =
        sqrt(
          planeNormal[0] * planeNormal[0] +
            planeNormal[1] * planeNormal[1] +
            planeNormal[2] * planeNormal[2]
        )
      val nx = if (len.isFinite() && len > 1e-8) planeNormal[0] / len else 0.0
      val ny = if (len.isFinite() && len > 1e-8) planeNormal[1] / len else 0.0
      val nz = if (len.isFinite() && len > 1e-8) planeNormal[2] / len else 1.0
      val d = -(nx * planePoint[0] + ny * planePoint[1] + nz * planePoint[2])

      return doubleArrayOf(
        1.0 - 2.0 * nx * nx,
        -2.0 * ny * nx,
        -2.0 * nz * nx,
        0.0,
        -2.0 * nx * ny,
        1.0 - 2.0 * ny * ny,
        -2.0 * nz * ny,
        0.0,
        -2.0 * nx * nz,
        -2.0 * ny * nz,
        1.0 - 2.0 * nz * nz,
        0.0,
        -2.0 * nx * d,
        -2.0 * ny * d,
        -2.0 * nz * d,
        1.0,
      )
    }

    /**
     * Computes the reflected virtual camera position, look-at target, and up vector across
     * `(planePoint, planeNormal)`.
     */
    @JvmStatic
    fun computeReflectedCameraTransform(
      cameraPosition: DoubleArray,
      cameraForward: DoubleArray,
      cameraUp: DoubleArray,
      planePoint: DoubleArray,
      planeNormal: DoubleArray,
    ): PlanarMirrorReflectedPose {
      require(cameraPosition.size >= 3) { "cameraPosition must have >= 3 elements" }
      require(cameraForward.size >= 3) { "cameraForward must have >= 3 elements" }
      require(cameraUp.size >= 3) { "cameraUp must have >= 3 elements" }
      require(planePoint.size >= 3) { "planePoint must have >= 3 elements" }
      require(planeNormal.size >= 3) { "planeNormal must have >= 3 elements" }
      val len =
        sqrt(
          planeNormal[0] * planeNormal[0] +
            planeNormal[1] * planeNormal[1] +
            planeNormal[2] * planeNormal[2]
        )
      val nx = if (len.isFinite() && len > 1e-8) planeNormal[0] / len else 0.0
      val ny = if (len.isFinite() && len > 1e-8) planeNormal[1] / len else 0.0
      val nz = if (len.isFinite() && len > 1e-8) planeNormal[2] / len else 1.0

      fun reflectPoint(p: DoubleArray): DoubleArray {
        val dist =
          (p[0] - planePoint[0]) * nx + (p[1] - planePoint[1]) * ny + (p[2] - planePoint[2]) * nz
        return doubleArrayOf(p[0] - 2.0 * dist * nx, p[1] - 2.0 * dist * ny, p[2] - 2.0 * dist * nz)
      }

      fun reflectDir(v: DoubleArray): DoubleArray {
        val dot = v[0] * nx + v[1] * ny + v[2] * nz
        return doubleArrayOf(v[0] - 2.0 * dot * nx, v[1] - 2.0 * dot * ny, v[2] - 2.0 * dot * nz)
      }

      val lookPt =
        doubleArrayOf(
          cameraPosition[0] + cameraForward[0],
          cameraPosition[1] + cameraForward[1],
          cameraPosition[2] + cameraForward[2],
        )
      return PlanarMirrorReflectedPose(
        position = reflectPoint(cameraPosition),
        target = reflectPoint(lookPt),
        up = reflectDir(cameraUp),
      )
    }

    /** Builds a right-handed column-major look-at view matrix. */
    @JvmStatic
    fun makeLookAtViewMatrix(
      eye: DoubleArray,
      target: DoubleArray,
      up: DoubleArray,
    ): DoubleArray {
      require(eye.size >= 3) { "eye must have >= 3 elements" }
      require(target.size >= 3) { "target must have >= 3 elements" }
      require(up.size >= 3) { "up must have >= 3 elements" }
      var fx = target[0] - eye[0]
      var fy = target[1] - eye[1]
      var fz = target[2] - eye[2]
      val fLen = sqrt(fx * fx + fy * fy + fz * fz)
      if (fLen.isFinite() && fLen > 1e-8) {
        fx /= fLen
        fy /= fLen
        fz /= fLen
      } else {
        fx = 0.0
        fy = 0.0
        fz = -1.0
      }
      var sx = fy * up[2] - fz * up[1]
      var sy = fz * up[0] - fx * up[2]
      var sz = fx * up[1] - fy * up[0]
      val sLen = sqrt(sx * sx + sy * sy + sz * sz)
      if (sLen.isFinite() && sLen > 1e-8) {
        sx /= sLen
        sy /= sLen
        sz /= sLen
      } else {
        // Choose fallback up orthogonal to f so cross(f, fallbackUp) is never degenerate.
        val fbX = if (abs(fx) < 0.9) 1.0 else 0.0
        val fbY = if (abs(fx) < 0.9) 0.0 else 1.0
        val fbZ = 0.0
        sx = fy * fbZ - fz * fbY
        sy = fz * fbX - fx * fbZ
        sz = fx * fbY - fy * fbX
        val fbLen = sqrt(sx * sx + sy * sy + sz * sz).coerceAtLeast(1e-8)
        sx /= fbLen
        sy /= fbLen
        sz /= fbLen
      }
      val ux = sy * fz - sz * fy
      val uy = sz * fx - sx * fz
      val uz = sx * fy - sy * fx

      return doubleArrayOf(
        sx,
        ux,
        -fx,
        0.0,
        sy,
        uy,
        -fy,
        0.0,
        sz,
        uz,
        -fz,
        0.0,
        -(sx * eye[0] + sy * eye[1] + sz * eye[2]),
        -(ux * eye[0] + uy * eye[1] + uz * eye[2]),
        fx * eye[0] + fy * eye[1] + fz * eye[2],
        1.0,
      )
    }

    /**
     * Applies Eric Lengyel's oblique near-plane clipping modification to a column-major
     * perspective projection matrix.
     */
    @JvmStatic
    fun applyObliqueClipPlane(
      projection: DoubleArray,
      view: DoubleArray,
      planePoint: DoubleArray,
      planeNormal: DoubleArray,
      clipBias: Double = 0.003,
      depthZeroToOne: Boolean = true,
    ): DoubleArray {
      require(projection.size >= 16) { "projection must have >= 16 elements" }
      require(view.size >= 16) { "view must have >= 16 elements" }
      require(planePoint.size >= 3) { "planePoint must have >= 3 elements" }
      require(planeNormal.size >= 3) { "planeNormal must have >= 3 elements" }
      val out = projection.copyOf()
      val nLen =
        sqrt(
          planeNormal[0] * planeNormal[0] +
            planeNormal[1] * planeNormal[1] +
            planeNormal[2] * planeNormal[2]
        )
      if (!nLen.isFinite() || nLen <= 1e-8) return out
      val nx = planeNormal[0] / nLen
      val ny = planeNormal[1] / nLen
      val nz = planeNormal[2] / nLen

      val px = planePoint[0]
      val py = planePoint[1]
      val pz = planePoint[2]
      val vpx = view[0] * px + view[4] * py + view[8] * pz + view[12]
      val vpy = view[1] * px + view[5] * py + view[9] * pz + view[13]
      val vpz = view[2] * px + view[6] * py + view[10] * pz + view[14]

      var vnx = view[0] * nx + view[4] * ny + view[8] * nz
      var vny = view[1] * nx + view[5] * ny + view[9] * nz
      var vnz = view[2] * nx + view[6] * ny + view[10] * nz
      val vnl = sqrt(vnx * vnx + vny * vny + vnz * vnz)
      if (!vnl.isFinite() || vnl <= 1e-8) return out
      vnx /= vnl
      vny /= vnl
      vnz /= vnl

      val vdRaw = -(vnx * vpx + vny * vpy + vnz * vpz)
      val cx = if (vdRaw > 0.0) -vnx else vnx
      val cy = if (vdRaw > 0.0) -vny else vny
      val cz = if (vdRaw > 0.0) -vnz else vnz
      val cw = (if (vdRaw > 0.0) -vdRaw else vdRaw) - max(0.0, clipBias)

      val m0 = out[0]
      val m5 = out[5]
      val m10 = out[10]
      val m14 = out[14]
      if (
        !m0.isFinite() ||
          !m5.isFinite() ||
          !m10.isFinite() ||
          !m14.isFinite() ||
          abs(m0) < 1e-8 ||
          abs(m5) < 1e-8 ||
          abs(m14) < 1e-8
      ) {
        return out
      }

      fun sgn(v: Double): Double = if (v > 0.0) 1.0 else if (v < 0.0) -1.0 else 0.0
      val qx = (sgn(cx) + out[8]) / m0
      val qy = (sgn(cy) + out[9]) / m5
      val qz = -1.0
      val qw = (1.0 + m10) / m14

      val dotCQ = cx * qx + cy * qy + cz * qz + cw * qw
      // Require strictly positive dotCQ so the far corner lies on the visible side of the plane.
      if (!dotCQ.isFinite() || dotCQ <= 1e-5) return out

      val scale = (if (depthZeroToOne) 1.0 else 2.0) / dotCQ
      out[2] = cx * scale
      out[6] = cy * scale
      out[10] = if (depthZeroToOne) cz * scale else cz * scale + 1.0
      out[14] = cw * scale
      return out
    }

    /** Evaluates whether a planar mirror should render live or fall back to PMREM IBL. */
    @JvmStatic
    fun evaluateGate(
      cameraPosition: DoubleArray,
      mirrorCenter: DoubleArray,
      mirrorNormal: DoubleArray,
      options: XRPlanarMirrorTrait,
      visible: Boolean = true,
      isStereoXR: Boolean = false,
    ): PlanarMirrorGateResult {
      require(cameraPosition.size >= 3) { "cameraPosition must have >= 3 elements" }
      require(mirrorCenter.size >= 3) { "mirrorCenter must have >= 3 elements" }
      require(mirrorNormal.size >= 3) { "mirrorNormal must have >= 3 elements" }
      if (!visible) {
        return PlanarMirrorGateResult(
          active = false,
          distance = Double.POSITIVE_INFINITY,
          signedDistance = 0.0,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.HIDDEN,
        )
      }
      if (isStereoXR) {
        return PlanarMirrorGateResult(
          active = false,
          distance = 0.0,
          signedDistance = 0.0,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.XR_STEREO,
        )
      }
      val nLen =
        sqrt(
          mirrorNormal[0] * mirrorNormal[0] +
            mirrorNormal[1] * mirrorNormal[1] +
            mirrorNormal[2] * mirrorNormal[2]
        )
      if (!nLen.isFinite() || nLen < 1e-6) {
        return PlanarMirrorGateResult(
          active = false,
          distance = Double.POSITIVE_INFINITY,
          signedDistance = 0.0,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.DEGENERATE,
        )
      }
      val nx = mirrorNormal[0] / nLen
      val ny = mirrorNormal[1] / nLen
      val nz = mirrorNormal[2] / nLen
      val dx = cameraPosition[0] - mirrorCenter[0]
      val dy = cameraPosition[1] - mirrorCenter[1]
      val dz = cameraPosition[2] - mirrorCenter[2]
      val signedDistance = dx * nx + dy * ny + dz * nz
      val distance = sqrt(dx * dx + dy * dy + dz * dz)
      if (!signedDistance.isFinite() || !distance.isFinite()) {
        return PlanarMirrorGateResult(
          active = false,
          distance = Double.POSITIVE_INFINITY,
          signedDistance = 0.0,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.DEGENERATE,
        )
      }
      if (signedDistance <= 0.005) {
        return PlanarMirrorGateResult(
          active = false,
          distance = distance,
          signedDistance = signedDistance,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.BACK_FACING,
        )
      }
      if (distance > options.maxDistance) {
        return PlanarMirrorGateResult(
          active = false,
          distance = distance,
          signedDistance = signedDistance,
          reflectionWeight = 0.0,
          fallbackReason = PlanarMirrorFallbackReason.OUT_OF_RANGE,
        )
      }
      val fadeStart = options.maxDistance * 0.85
      val distFade =
        if (distance <= fadeStart) {
          1.0
        } else {
          max(0.0, 1.0 - (distance - fadeStart) / max(1e-4, options.maxDistance - fadeStart))
        }
      val roughnessAtten = max(0.05, 1.0 - options.roughness * 0.85)
      val weight = max(0.0, min(1.0, distFade * roughnessAtten))
      return PlanarMirrorGateResult(
        active = true,
        distance = distance,
        signedDistance = signedDistance,
        reflectionWeight = weight,
        fallbackReason = null,
      )
    }
  }
}

// -----------------------------------------------------------------------------------------------
// Accelerated 5-ray planar-mirror occlusion (SAH BLAS + TLAS, last-blocker & dirty cache)
// -----------------------------------------------------------------------------------------------

/** Face-culling mode matching Three.js `FrontSide` / `BackSide` / `DoubleSide`. */
enum class PlanarMirrorOccluderCullMode {
  FRONT,
  BACK,
  DOUBLE,
}

/** Per-material-slot opacity and face-culling override for multi-material occluder meshes. */
data class PlanarMirrorOccluderSlot(
  val opaque: Boolean,
  val cullMode: PlanarMirrorOccluderCullMode = PlanarMirrorOccluderCullMode.FRONT,
)

/** Cumulative diagnostic counters for [PlanarMirrorOcclusionIndex]. */
data class PlanarMirrorOcclusionStats(
  var queries: Int = 0,
  var cacheHits: Int = 0,
  var blockerHits: Int = 0,
  var raysCast: Int = 0,
  var meshTests: Int = 0,
  var triTests: Int = 0,
  var bvhBuilds: Int = 0,
  var tlasBuilds: Int = 0,
)

internal object MirrorOccMath {
  val QUAD_OFFSETS =
    doubleArrayOf(0.0, 0.0, -0.375, -0.375, 0.375, -0.375, -0.375, 0.375, 0.375, 0.375)
  const val RAY_NEAR = 0.01
  const val RAY_MARGIN = 0.02
  const val MIN_DIST = 0.03
  const val BVH_LEAF_TRIS = 8
  const val BVH_MIN_TRIS = 16
  const val BVH_MAX_DEPTH = 28
  const val BVH_BINS = 8
  const val TLAS_MIN_MESHES = 16
  const val TLAS_LEAF_ITEMS = 4
  const val AABB_EPS = 1e-5

  fun padMin(v: Double): Float = (v - max(AABB_EPS, abs(v) * 2e-7)).toFloat()

  fun padMax(v: Double): Float = (v + max(AABB_EPS, abs(v) * 2e-7)).toFloat()

  fun safeInv(v: Double): Double = if (abs(v) >= 1e-30) 1.0 / v else 0.0

  fun rayAabbHitT(
    minX: Double, minY: Double, minZ: Double,
    maxX: Double, maxY: Double, maxZ: Double,
    roX: Double, roY: Double, roZ: Double,
    invX: Double, invY: Double, invZ: Double,
    tMin: Double, tMax: Double,
  ): Double {
    var lo = tMin
    var hi = tMax
    if (invX != 0.0) {
      val t1 = (minX - roX) * invX
      val t2 = (maxX - roX) * invX
      val xl = if (t1 < t2) t1 else t2
      val xh = if (t1 > t2) t1 else t2
      if (xl > lo) lo = xl
      if (xh < hi) hi = xh
      if (lo > hi) return Double.POSITIVE_INFINITY
    } else if (roX < minX || roX > maxX) {
      return Double.POSITIVE_INFINITY
    }
    if (invY != 0.0) {
      val t1 = (minY - roY) * invY
      val t2 = (maxY - roY) * invY
      val yl = if (t1 < t2) t1 else t2
      val yh = if (t1 > t2) t1 else t2
      if (yl > lo) lo = yl
      if (yh < hi) hi = yh
      if (lo > hi) return Double.POSITIVE_INFINITY
    } else if (roY < minY || roY > maxY) {
      return Double.POSITIVE_INFINITY
    }
    if (invZ != 0.0) {
      val t1 = (minZ - roZ) * invZ
      val t2 = (maxZ - roZ) * invZ
      val zl = if (t1 < t2) t1 else t2
      val zh = if (t1 > t2) t1 else t2
      if (zl > lo) lo = zl
      if (zh < hi) hi = zh
      if (lo > hi) return Double.POSITIVE_INFINITY
    } else if (roZ < minZ || roZ > maxZ) {
      return Double.POSITIVE_INFINITY
    }
    return if (lo <= hi) lo else Double.POSITIVE_INFINITY
  }

  class BuiltBvh(val bounds: FloatArray, val meta: IntArray, val order: IntArray)

  fun buildFlatSahBvh(boxes: DoubleArray, count: Int, leafMax: Int, maxDepth: Int): BuiltBvh {
    val order = IntArray(count) { it }
    if (count == 0) return BuiltBvh(FloatArray(0), IntArray(0), order)
    val maxNodes = max(1, count * 2)
    val bounds = FloatArray(maxNodes * 6)
    val meta = IntArray(maxNodes * 2)
    var nodeCount = 1
    val stack = IntArray(maxDepth * 8 + 32)
    var sp = 0
    stack[sp++] = 0
    stack[sp++] = 0
    stack[sp++] = count
    stack[sp++] = 0

    val binCnt = IntArray(BVH_BINS)
    val binMin = DoubleArray(BVH_BINS * 3)
    val binMax = DoubleArray(BVH_BINS * 3)
    val lCntArr = IntArray(BVH_BINS - 1)
    val lCostArr = DoubleArray(BVH_BINS - 1)

    while (sp > 0) {
      val depth = stack[--sp]
      val len = stack[--sp]
      val start = stack[--sp]
      val ni = stack[--sp]
      val end = start + len

      var mnX = Double.POSITIVE_INFINITY
      var mnY = Double.POSITIVE_INFINITY
      var mnZ = Double.POSITIVE_INFINITY
      var mxX = Double.NEGATIVE_INFINITY
      var mxY = Double.NEGATIVE_INFINITY
      var mxZ = Double.NEGATIVE_INFINITY
      var cMnX = Double.POSITIVE_INFINITY
      var cMnY = Double.POSITIVE_INFINITY
      var cMnZ = Double.POSITIVE_INFINITY
      var cMxX = Double.NEGATIVE_INFINITY
      var cMxY = Double.NEGATIVE_INFINITY
      var cMxZ = Double.NEGATIVE_INFINITY
      for (i in start until end) {
        val bo = order[i] * 6
        val x0 = boxes[bo]; val y0 = boxes[bo + 1]; val z0 = boxes[bo + 2]
        val x1 = boxes[bo + 3]; val y1 = boxes[bo + 4]; val z1 = boxes[bo + 5]
        if (x0 < mnX) mnX = x0; if (y0 < mnY) mnY = y0; if (z0 < mnZ) mnZ = z0
        if (x1 > mxX) mxX = x1; if (y1 > mxY) mxY = y1; if (z1 > mxZ) mxZ = z1
        val cx = 0.5 * (x0 + x1); val cy = 0.5 * (y0 + y1); val cz = 0.5 * (z0 + z1)
        if (cx < cMnX) cMnX = cx; if (cy < cMnY) cMnY = cy; if (cz < cMnZ) cMnZ = cz
        if (cx > cMxX) cMxX = cx; if (cy > cMxY) cMxY = cy; if (cz > cMxZ) cMxZ = cz
      }
      val nbo = ni * 6
      bounds[nbo] = padMin(mnX); bounds[nbo + 1] = padMin(mnY); bounds[nbo + 2] = padMin(mnZ)
      bounds[nbo + 3] = padMax(mxX); bounds[nbo + 4] = padMax(mxY); bounds[nbo + 5] = padMax(mxZ)

      if (len <= leafMax || depth >= maxDepth || nodeCount + 2 > maxNodes) {
        meta[ni * 2] = start
        meta[ni * 2 + 1] = len
        continue
      }

      var bestAxis = -1
      var bestSplit = 0
      var bestCost = Double.POSITIVE_INFINITY
      var bestCMin = 0.0
      var bestScale = 0.0

      for (axis in 0 until 3) {
        val cMin = when (axis) { 0 -> cMnX; 1 -> cMnY; else -> cMnZ }
        val cMax = when (axis) { 0 -> cMxX; 1 -> cMxY; else -> cMxZ }
        val ext = cMax - cMin
        if (!(ext > 1e-7)) continue
        val scale = BVH_BINS.toDouble() / ext
        for (b in 0 until BVH_BINS) {
          binCnt[b] = 0
          val o = b * 3
          binMin[o] = Double.POSITIVE_INFINITY; binMin[o + 1] = Double.POSITIVE_INFINITY; binMin[o + 2] = Double.POSITIVE_INFINITY
          binMax[o] = Double.NEGATIVE_INFINITY; binMax[o + 1] = Double.NEGATIVE_INFINITY; binMax[o + 2] = Double.NEGATIVE_INFINITY
        }
        for (i in start until end) {
          val bo = order[i] * 6
          val c = 0.5 * (boxes[bo + axis] + boxes[bo + axis + 3])
          val bi = ((c - cMin) * scale).toInt().coerceIn(0, BVH_BINS - 1)
          binCnt[bi]++
          val o = bi * 3
          if (boxes[bo] < binMin[o]) binMin[o] = boxes[bo]
          if (boxes[bo + 1] < binMin[o + 1]) binMin[o + 1] = boxes[bo + 1]
          if (boxes[bo + 2] < binMin[o + 2]) binMin[o + 2] = boxes[bo + 2]
          if (boxes[bo + 3] > binMax[o]) binMax[o] = boxes[bo + 3]
          if (boxes[bo + 4] > binMax[o + 1]) binMax[o + 1] = boxes[bo + 4]
          if (boxes[bo + 5] > binMax[o + 2]) binMax[o + 2] = boxes[bo + 5]
        }
        var lCnt = 0
        var lx0 = Double.POSITIVE_INFINITY; var ly0 = Double.POSITIVE_INFINITY; var lz0 = Double.POSITIVE_INFINITY
        var lx1 = Double.NEGATIVE_INFINITY; var ly1 = Double.NEGATIVE_INFINITY; var lz1 = Double.NEGATIVE_INFINITY
        for (s in 0 until BVH_BINS - 1) {
          val c = binCnt[s]
          if (c > 0) {
            lCnt += c
            val o = s * 3
            if (binMin[o] < lx0) lx0 = binMin[o]
            if (binMin[o + 1] < ly0) ly0 = binMin[o + 1]
            if (binMin[o + 2] < lz0) lz0 = binMin[o + 2]
            if (binMax[o] > lx1) lx1 = binMax[o]
            if (binMax[o + 1] > ly1) ly1 = binMax[o + 1]
            if (binMax[o + 2] > lz1) lz1 = binMax[o + 2]
          }
          lCntArr[s] = lCnt
          lCostArr[s] = if (lCnt > 0) {
            val dx = lx1 - lx0; val dy = ly1 - ly0; val dz = lz1 - lz0
            (dx * dy + dy * dz + dz * dx) * lCnt
          } else 0.0
        }
        var rCnt = 0
        var rx0 = Double.POSITIVE_INFINITY; var ry0 = Double.POSITIVE_INFINITY; var rz0 = Double.POSITIVE_INFINITY
        var rx1 = Double.NEGATIVE_INFINITY; var ry1 = Double.NEGATIVE_INFINITY; var rz1 = Double.NEGATIVE_INFINITY
        for (s in BVH_BINS - 1 downTo 1) {
          val c = binCnt[s]
          if (c > 0) {
            rCnt += c
            val o = s * 3
            if (binMin[o] < rx0) rx0 = binMin[o]
            if (binMin[o + 1] < ry0) ry0 = binMin[o + 1]
            if (binMin[o + 2] < rz0) rz0 = binMin[o + 2]
            if (binMax[o] > rx1) rx1 = binMax[o]
            if (binMax[o + 1] > ry1) ry1 = binMax[o + 1]
            if (binMax[o + 2] > rz1) rz1 = binMax[o + 2]
          }
          val lc = lCntArr[s - 1]
          if (lc > 0 && rCnt > 0) {
            val dx = rx1 - rx0; val dy = ry1 - ry0; val dz = rz1 - rz0
            val cost = lCostArr[s - 1] + (dx * dy + dy * dz + dz * dx) * rCnt
            if (cost < bestCost) {
              bestCost = cost; bestAxis = axis; bestSplit = s - 1
              bestCMin = cMin; bestScale = scale
            }
          }
        }
      }

      var mid = start
      if (bestAxis >= 0) {
        var i = start
        var j = end
        while (i < j) {
          val id = order[i]
          val bo = id * 6
          val c = 0.5 * (boxes[bo + bestAxis] + boxes[bo + bestAxis + 3])
          val bi = ((c - bestCMin) * bestScale).toInt().coerceIn(0, BVH_BINS - 1)
          if (bi <= bestSplit) {
            i++
          } else {
            j--
            order[i] = order[j]
            order[j] = id
          }
        }
        mid = i
      }

      if (mid <= start || mid >= end) {
        meta[ni * 2] = start
        meta[ni * 2 + 1] = len
        continue
      }
      val left = nodeCount
      nodeCount += 2
      meta[ni * 2] = left
      meta[ni * 2 + 1] = 0
      val nd = depth + 1
      stack[sp++] = left + 1; stack[sp++] = mid; stack[sp++] = end - mid; stack[sp++] = nd
      stack[sp++] = left; stack[sp++] = start; stack[sp++] = mid - start; stack[sp++] = nd
    }

    return BuiltBvh(bounds.copyOf(nodeCount * 6), meta.copyOf(nodeCount * 2), order)
  }

  fun invertAffineMat4(m: DoubleArray): DoubleArray? {
    if (m.size < 16 || m[3] != 0.0 || m[7] != 0.0 || m[11] != 0.0 || m[15] != 1.0) return null
    val a00 = m[0]; val a10 = m[1]; val a20 = m[2]
    val a01 = m[4]; val a11 = m[5]; val a21 = m[6]
    val a02 = m[8]; val a12 = m[9]; val a22 = m[10]
    val tx = m[12]; val ty = m[13]; val tz = m[14]
    val c00 = a11 * a22 - a12 * a21
    val c01 = a12 * a20 - a10 * a22
    val c02 = a10 * a21 - a11 * a20
    val det = a00 * c00 + a01 * c01 + a02 * c02
    if (!det.isFinite() || abs(det) <= 1e-24) return null
    val id = 1.0 / det
    if (!id.isFinite()) return null
    val r00 = c00 * id; val r01 = (a02 * a21 - a01 * a22) * id; val r02 = (a01 * a12 - a02 * a11) * id
    val r10 = c01 * id; val r11 = (a00 * a22 - a02 * a20) * id; val r12 = (a02 * a10 - a00 * a12) * id
    val r20 = c02 * id; val r21 = (a01 * a20 - a00 * a21) * id; val r22 = (a00 * a11 - a01 * a10) * id
    return doubleArrayOf(
      r00, r01, r02, -(r00 * tx + r01 * ty + r02 * tz),
      r10, r11, r12, -(r10 * tx + r11 * ty + r12 * tz),
      r20, r21, r22, -(r20 * tx + r21 * ty + r22 * tz),
    )
  }

  fun transformAabb(lb: DoubleArray, m: DoubleArray): DoubleArray? {
    val cx = 0.5 * (lb[0] + lb[3]); val cy = 0.5 * (lb[1] + lb[4]); val cz = 0.5 * (lb[2] + lb[5])
    val hx = 0.5 * (lb[3] - lb[0]); val hy = 0.5 * (lb[4] - lb[1]); val hz = 0.5 * (lb[5] - lb[2])
    val wx = m[0] * cx + m[4] * cy + m[8] * cz + m[12]
    val wy = m[1] * cx + m[5] * cy + m[9] * cz + m[13]
    val wz = m[2] * cx + m[6] * cy + m[10] * cz + m[14]
    val ex = abs(m[0]) * hx + abs(m[4]) * hy + abs(m[8]) * hz + AABB_EPS
    val ey = abs(m[1]) * hx + abs(m[5]) * hy + abs(m[9]) * hz + AABB_EPS
    val ez = abs(m[2]) * hx + abs(m[6]) * hy + abs(m[10]) * hz + AABB_EPS
    val wb = doubleArrayOf(wx - ex, wy - ey, wz - ez, wx + ex, wy + ey, wz + ez)
    return if (wb.all { it.isFinite() }) wb else null
  }
}

/** Closest-hit result from [PlanarMirrorOcclusionBvh.raycastClosest]. */
data class BvhRayHit(
  val distance: Double,
  val localNormalX: Double,
  val localNormalY: Double,
  val localNormalZ: Double,
)

/** Local-space flat-array 8-bin SAH triangle BVH (BLAS) shared by mirrors and walkthrough collision. */
class PlanarMirrorOcclusionBvh
@JvmOverloads
constructor(
  positions: FloatArray,
  indices: IntArray? = null,
  materialSlots: IntArray? = null,
) {
  private val tris: FloatArray
  private val matSlots: IntArray?
  private val bounds: FloatArray?
  private val meta: IntArray?
  val triCount: Int
  val nodeCount: Int
  internal val localBounds: DoubleArray?

  init {
    val vCount = positions.size / 3
    val triCap = if (indices != null) indices.size / 3 else vCount / 3
    val rawTris = FloatArray(triCap * 9)
    val rawSlots = if (materialSlots != null) IntArray(triCap) else null
    val boxes = if (triCap >= MirrorOccMath.BVH_MIN_TRIS) DoubleArray(triCap * 6) else null
    var mnX = Double.POSITIVE_INFINITY; var mnY = Double.POSITIVE_INFINITY; var mnZ = Double.POSITIVE_INFINITY
    var mxX = Double.NEGATIVE_INFINITY; var mxY = Double.NEGATIVE_INFINITY; var mxZ = Double.NEGATIVE_INFINITY
    var tLen = 0

    for (t in 0 until triCap) {
      val ia = if (indices != null) indices[t * 3] else t * 3
      val ib = if (indices != null) indices[t * 3 + 1] else t * 3 + 1
      val ic = if (indices != null) indices[t * 3 + 2] else t * 3 + 2
      if (ia < 0 || ib < 0 || ic < 0 || ia >= vCount || ib >= vCount || ic >= vCount) continue
      val ax = positions[ia * 3]; val ay = positions[ia * 3 + 1]; val az = positions[ia * 3 + 2]
      val bx = positions[ib * 3]; val by = positions[ib * 3 + 1]; val bz = positions[ib * 3 + 2]
      val cx = positions[ic * 3]; val cy = positions[ic * 3 + 1]; val cz = positions[ic * 3 + 2]
      if (!(ax + ay + az + bx + by + bz + cx + cy + cz).isFinite()) continue
      val o = tLen * 9
      rawTris[o] = ax; rawTris[o + 1] = ay; rawTris[o + 2] = az
      rawTris[o + 3] = bx - ax; rawTris[o + 4] = by - ay; rawTris[o + 5] = bz - az
      rawTris[o + 6] = cx - ax; rawTris[o + 7] = cy - ay; rawTris[o + 8] = cz - az
      if (rawSlots != null && materialSlots != null) {
        rawSlots[tLen] = if (t < materialSlots.size) materialSlots[t] else 0
      }
      val x0 = min(ax, min(bx, cx)).toDouble()
      val y0 = min(ay, min(by, cy)).toDouble()
      val z0 = min(az, min(bz, cz)).toDouble()
      val x1 = max(ax, max(bx, cx)).toDouble()
      val y1 = max(ay, max(by, cy)).toDouble()
      val z1 = max(az, max(bz, cz)).toDouble()
      if (x0 < mnX) mnX = x0; if (y0 < mnY) mnY = y0; if (z0 < mnZ) mnZ = z0
      if (x1 > mxX) mxX = x1; if (y1 > mxY) mxY = y1; if (z1 > mxZ) mxZ = z1
      if (boxes != null) {
        val bo = tLen * 6
        boxes[bo] = x0; boxes[bo + 1] = y0; boxes[bo + 2] = z0
        boxes[bo + 3] = x1; boxes[bo + 4] = y1; boxes[bo + 5] = z1
      }
      tLen++
    }

    triCount = tLen
    if (tLen == 0) {
      tris = FloatArray(0)
      matSlots = null
      bounds = null
      meta = null
      nodeCount = 0
      localBounds = null
    } else {
      localBounds = doubleArrayOf(mnX, mnY, mnZ, mxX, mxY, mxZ)
      if (tLen >= MirrorOccMath.BVH_MIN_TRIS && boxes != null) {
        val built =
          MirrorOccMath.buildFlatSahBvh(
            boxes, tLen, MirrorOccMath.BVH_LEAF_TRIS, MirrorOccMath.BVH_MAX_DEPTH,
          )
        val ordTris = FloatArray(tLen * 9)
        val ordSlots = if (rawSlots != null) IntArray(tLen) else null
        for (i in 0 until tLen) {
          val src = built.order[i]
          rawTris.copyInto(ordTris, i * 9, src * 9, src * 9 + 9)
          if (ordSlots != null && rawSlots != null) ordSlots[i] = rawSlots[src]
        }
        tris = ordTris
        matSlots = ordSlots
        bounds = built.bounds
        meta = built.meta
        nodeCount = built.meta.size / 2
      } else {
        tris = if (tLen == triCap) rawTris else rawTris.copyOf(tLen * 9)
        matSlots = rawSlots?.let { if (tLen == triCap) it else it.copyOf(tLen) }
        bounds = null
        meta = null
        nodeCount = 0
      }
    }
  }

  private fun anyHitRange(
    start: Int, end: Int,
    roX: Double, roY: Double, roZ: Double,
    rdX: Double, rdY: Double, rdZ: Double,
    tMin: Double, tMax: Double,
    defaultCull: PlanarMirrorOccluderCullMode,
    slots: List<PlanarMirrorOccluderSlot>?,
    stats: PlanarMirrorOcclusionStats,
  ): Boolean {
    for (ti in start until end) {
      val cull =
        if (slots != null && matSlots != null) {
          val si = matSlots[ti]
          if (si < 0 || si >= slots.size || !slots[si].opaque) continue
          slots[si].cullMode
        } else {
          defaultCull
        }
      stats.triTests++
      val o = ti * 9
      val e1x = tris[o + 3].toDouble(); val e1y = tris[o + 4].toDouble(); val e1z = tris[o + 5].toDouble()
      val e2x = tris[o + 6].toDouble(); val e2y = tris[o + 7].toDouble(); val e2z = tris[o + 8].toDouble()
      val px = rdY * e2z - rdZ * e2y
      val py = rdZ * e2x - rdX * e2z
      val pz = rdX * e2y - rdY * e2x
      val det = e1x * px + e1y * py + e1z * pz
      val sign: Double
      val absDet: Double
      when (cull) {
        PlanarMirrorOccluderCullMode.FRONT -> {
          if (!(det > 0.0)) continue
          sign = 1.0; absDet = det
        }
        PlanarMirrorOccluderCullMode.BACK -> {
          if (!(det < 0.0)) continue
          sign = -1.0; absDet = -det
        }
        PlanarMirrorOccluderCullMode.DOUBLE -> {
          if (det > 0.0) { sign = 1.0; absDet = det }
          else if (det < 0.0) { sign = -1.0; absDet = -det }
          else continue
        }
      }
      val bEps = 1e-7 * absDet
      val dx = roX - tris[o].toDouble()
      val dy = roY - tris[o + 1].toDouble()
      val dz = roZ - tris[o + 2].toDouble()
      val u = sign * (dx * px + dy * py + dz * pz)
      if (!(u >= -bEps && u <= absDet + bEps)) continue
      val qx = dy * e1z - dz * e1y
      val qy = dz * e1x - dx * e1z
      val qz = dx * e1y - dy * e1x
      val v = sign * (rdX * qx + rdY * qy + rdZ * qz)
      if (!(v >= -bEps && u + v <= absDet + bEps)) continue
      val t = sign * (e2x * qx + e2y * qy + e2z * qz)
      if (t >= tMin * absDet && t <= tMax * absDet) return true
    }
    return false
  }

  internal fun anyHitLocal(
    roX: Double, roY: Double, roZ: Double,
    rdX: Double, rdY: Double, rdZ: Double,
    tMin: Double, tMax: Double,
    defaultCull: PlanarMirrorOccluderCullMode,
    slots: List<PlanarMirrorOccluderSlot>?,
    stack: IntArray,
    stats: PlanarMirrorOcclusionStats,
  ): Boolean {
    if (triCount == 0) return false
    val b = bounds
    val m = meta
    if (b == null || m == null) {
      return anyHitRange(0, triCount, roX, roY, roZ, rdX, rdY, rdZ, tMin, tMax, defaultCull, slots, stats)
    }
    val invX = MirrorOccMath.safeInv(rdX)
    val invY = MirrorOccMath.safeInv(rdY)
    val invZ = MirrorOccMath.safeInv(rdZ)
    if (!MirrorOccMath.rayAabbHitT(
        b[0].toDouble(), b[1].toDouble(), b[2].toDouble(),
        b[3].toDouble(), b[4].toDouble(), b[5].toDouble(),
        roX, roY, roZ, invX, invY, invZ, tMin, tMax,
      ).isFinite()
    ) {
      return false
    }
    var sp = 0
    stack[sp++] = 0
    while (sp > 0) {
      val ni = stack[--sp]
      val first = m[ni * 2]
      val cnt = m[ni * 2 + 1]
      if (cnt > 0) {
        if (anyHitRange(first, first + cnt, roX, roY, roZ, rdX, rdY, rdZ, tMin, tMax, defaultCull, slots, stats)) {
          return true
        }
        continue
      }
      val right = first + 1
      val lo = first * 6; val roff = right * 6
      val tl = MirrorOccMath.rayAabbHitT(
        b[lo].toDouble(), b[lo + 1].toDouble(), b[lo + 2].toDouble(),
        b[lo + 3].toDouble(), b[lo + 4].toDouble(), b[lo + 5].toDouble(),
        roX, roY, roZ, invX, invY, invZ, tMin, tMax,
      )
      val tr = MirrorOccMath.rayAabbHitT(
        b[roff].toDouble(), b[roff + 1].toDouble(), b[roff + 2].toDouble(),
        b[roff + 3].toDouble(), b[roff + 4].toDouble(), b[roff + 5].toDouble(),
        roX, roY, roZ, invX, invY, invZ, tMin, tMax,
      )
      if (tl < tr) {
        if (tr.isFinite()) stack[sp++] = right
        stack[sp++] = first
      } else if (tr.isFinite()) {
        if (tl.isFinite()) stack[sp++] = first
        stack[sp++] = right
      }
    }
    return false
  }

  /**
   * Finds the closest hit in `(tMin, tMax)` using near-child-first SAH traversal.
   * `bestT` shrinks only when [accept] returns `true` so filtered walkthrough queries
   * (e.g. walkable floors behind closer vertical walls) never prune valid hits.
   */
  @JvmOverloads
  fun raycastClosest(
    roX: Double,
    roY: Double,
    roZ: Double,
    rdX: Double,
    rdY: Double,
    rdZ: Double,
    tMin: Double = 1e-5,
    tMax: Double,
    cull: PlanarMirrorOccluderCullMode = PlanarMirrorOccluderCullMode.DOUBLE,
    triTestsOut: IntArray? = null,
    accept: ((Double, Double, Double, Double) -> Boolean)? = null,
  ): BvhRayHit? {
    if (triCount == 0 || !(tMax > tMin) || !(roX + roY + roZ + rdX + rdY + rdZ).isFinite()) return null
    var bestT = tMax
    var bestHit: BvhRayHit? = null
    var tests = 0

    fun testRange(start: Int, end: Int) {
      for (ti in start until end) {
        tests++
        val o = ti * 9
        val e1x = tris[o + 3].toDouble(); val e1y = tris[o + 4].toDouble(); val e1z = tris[o + 5].toDouble()
        val e2x = tris[o + 6].toDouble(); val e2y = tris[o + 7].toDouble(); val e2z = tris[o + 8].toDouble()
        val px = rdY * e2z - rdZ * e2y
        val py = rdZ * e2x - rdX * e2z
        val pz = rdX * e2y - rdY * e2x
        val det = e1x * px + e1y * py + e1z * pz
        val sign: Double
        val absDet: Double
        when (cull) {
          PlanarMirrorOccluderCullMode.FRONT -> {
            if (!(det > 0.0)) continue
            sign = 1.0; absDet = det
          }
          PlanarMirrorOccluderCullMode.BACK -> {
            if (!(det < 0.0)) continue
            sign = -1.0; absDet = -det
          }
          PlanarMirrorOccluderCullMode.DOUBLE -> {
            if (det > 0.0) { sign = 1.0; absDet = det }
            else if (det < 0.0) { sign = -1.0; absDet = -det }
            else continue
          }
        }
        val bEps = 1e-7 * absDet
        val sx = roX - tris[o].toDouble()
        val sy = roY - tris[o + 1].toDouble()
        val sz = roZ - tris[o + 2].toDouble()
        val u = sign * (sx * px + sy * py + sz * pz)
        if (!(u >= -bEps && u <= absDet + bEps)) continue
        val qx = sy * e1z - sz * e1y
        val qy = sz * e1x - sx * e1z
        val qz = sx * e1y - sy * e1x
        val v = sign * (rdX * qx + rdY * qy + rdZ * qz)
        if (!(v >= -bEps && u + v <= absDet + bEps)) continue
        val dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / absDet
        if (!(dist > tMin && dist < bestT)) continue
        val lnx = e1y * e2z - e1z * e2y
        val lny = e1z * e2x - e1x * e2z
        val lnz = e1x * e2y - e1y * e2x
        val nl = sqrt(lnx * lnx + lny * lny + lnz * lnz)
        if (!(nl > 0.0 && nl.isFinite())) continue
        val nx = lnx / nl; val ny = lny / nl; val nz = lnz / nl
        if (accept != null && !accept(dist, nx, ny, nz)) continue
        bestT = dist
        bestHit = BvhRayHit(dist, nx, ny, nz)
      }
    }

    val b = bounds
    val m = meta
    if (b == null || m == null) {
      testRange(0, triCount)
      if (triTestsOut != null && triTestsOut.isNotEmpty()) triTestsOut[0] += tests
      return bestHit
    }
    val invX = MirrorOccMath.safeInv(rdX)
    val invY = MirrorOccMath.safeInv(rdY)
    val invZ = MirrorOccMath.safeInv(rdZ)
    val rootT =
      MirrorOccMath.rayAabbHitT(
        b[0].toDouble(), b[1].toDouble(), b[2].toDouble(),
        b[3].toDouble(), b[4].toDouble(), b[5].toDouble(),
        roX, roY, roZ, invX, invY, invZ, tMin, bestT,
      )
    if (!(rootT < Double.POSITIVE_INFINITY && rootT <= bestT)) return null
    val nStk = IntArray(64)
    val tStk = DoubleArray(64)
    var sp = 0
    nStk[sp] = 0; tStk[sp++] = rootT
    while (sp > 0) {
      val nt = tStk[--sp]
      val ni = nStk[sp]
      if (!(nt < Double.POSITIVE_INFINITY && nt <= bestT)) continue
      val first = m[ni * 2]
      val cnt = m[ni * 2 + 1]
      if (cnt > 0) {
        testRange(first, first + cnt)
        continue
      }
      val right = first + 1
      val lo = first * 6; val roff = right * 6
      val tl =
        MirrorOccMath.rayAabbHitT(
          b[lo].toDouble(), b[lo + 1].toDouble(), b[lo + 2].toDouble(),
          b[lo + 3].toDouble(), b[lo + 4].toDouble(), b[lo + 5].toDouble(),
          roX, roY, roZ, invX, invY, invZ, tMin, bestT,
        )
      val tr =
        MirrorOccMath.rayAabbHitT(
          b[roff].toDouble(), b[roff + 1].toDouble(), b[roff + 2].toDouble(),
          b[roff + 3].toDouble(), b[roff + 4].toDouble(), b[roff + 5].toDouble(),
          roX, roY, roZ, invX, invY, invZ, tMin, bestT,
        )
      val hitL = tl < Double.POSITIVE_INFINITY && tl <= bestT
      val hitR = tr < Double.POSITIVE_INFINITY && tr <= bestT
      if (hitL && hitR) {
        if (tl < tr) {
          if (sp < 64) { nStk[sp] = right; tStk[sp++] = tr }
          if (sp < 64) { nStk[sp] = first; tStk[sp++] = tl }
        } else {
          if (sp < 64) { nStk[sp] = first; tStk[sp++] = tl }
          if (sp < 64) { nStk[sp] = right; tStk[sp++] = tr }
        }
      } else if (hitL && sp < 64) {
        nStk[sp] = first; tStk[sp++] = tl
      } else if (hitR && sp < 64) {
        nStk[sp] = right; tStk[sp++] = tr
      }
    }
    if (triTestsOut != null && triTestsOut.isNotEmpty()) triTestsOut[0] += tests
    return bestHit
  }
}

/** World-placed opaque occluder mesh tracked by [PlanarMirrorOcclusionIndex]. */
class PlanarMirrorOccluderMesh
@JvmOverloads
constructor(
  val id: String,
  val bvh: PlanarMirrorOcclusionBvh,
  worldMatrix: DoubleArray = doubleArrayOf(
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
  ),
  var visible: Boolean = true,
  var noOcclusion: Boolean = false,
  var opaque: Boolean = true,
  var cullMode: PlanarMirrorOccluderCullMode = PlanarMirrorOccluderCullMode.FRONT,
  materialSlots: List<PlanarMirrorOccluderSlot>? = null,
) {
  internal var slots: MutableList<PlanarMirrorOccluderSlot>? = materialSlots?.toMutableList()
  internal var invWorld: DoubleArray? = null
  internal var worldBounds: DoubleArray? = null

  init {
    setWorldMatrix(worldMatrix)
  }

  fun setWorldMatrix(worldMatrix: DoubleArray) {
    invWorld = MirrorOccMath.invertAffineMat4(worldMatrix)
    worldBounds = bvh.localBounds?.let { MirrorOccMath.transformAabb(it, worldMatrix) }
  }

  internal fun isActive(): Boolean {
    if (!visible || noOcclusion || invWorld == null || worldBounds == null) return false
    val sl = slots
    return if (sl != null) sl.any { it.opaque } else opaque
  }
}

/**
 * Accelerated 5-ray planar-mirror occlusion index mirroring `planar-mirror-core.ts`,
 * `compiler/src/planar_mirror.rs`, and `PlanarMirrorController.swift`
 * (dirty cache + cached last blocker + last-open-ray + flat 8-bin SAH TLAS/BLAS).
 */
class PlanarMirrorOcclusionIndex {
  private class CacheEntry {
    var valid = false
    var result = false
    var eyeX = 0.0; var eyeY = 0.0; var eyeZ = 0.0
    var centerX = 0.0; var centerY = 0.0; var centerZ = 0.0
    var quad: PlanarMirrorQuad? = null
    var revision = 0
    var externalRevision = 0
    var lastOpenRay = 0
    var lastBlocker = -1
    val rayBlockers = IntArray(5) { -1 }
  }

  private class Tlas(val bounds: FloatArray, val meta: IntArray, val meshIndices: IntArray)

  private var occluders: List<PlanarMirrorOccluderMesh> = emptyList()
  private val idToIndex = HashMap<String, Int>()
  private var tlas: Tlas? = null
  private var tlasDirty = true
  private var revision = 1
  private val caches = HashMap<String, CacheEntry>()
  private val blasStack = IntArray(MirrorOccMath.BVH_MAX_DEPTH * 2 + 8)
  private val tlasStack = IntArray(MirrorOccMath.BVH_MAX_DEPTH * 2 + 8)
  private val _stats = PlanarMirrorOcclusionStats()

  val stats: PlanarMirrorOcclusionStats
    get() = _stats.copy()

  fun setOccluders(list: List<PlanarMirrorOccluderMesh>) {
    occluders = list.toList()
    idToIndex.clear()
    for (i in occluders.indices) idToIndex[occluders[i].id] = i
    _stats.bvhBuilds += occluders.size
    tlas = null
    tlasDirty = true
    revision++
    for (c in caches.values) {
      c.valid = false
      c.lastBlocker = -1
      c.rayBlockers.fill(-1)
    }
  }

  /**
   * Populates this occlusion index from mesh nodes in [index], honoring 64-hop ancestor
   * `noOcclusion` inheritance (with explicit child `false` override) and skipping
   * `EXT_mesh_gpu_instancing` foliage/cutout/translucent/dense-scatter nodes (matching Web/Rust/iOS).
   */
  fun loadOccludersFromSceneIndex(index: GltfSceneIndex): Int {
    val list = ArrayList<PlanarMirrorOccluderMesh>()
    val usedIds = HashSet<String>()
    for (i in 0 until index.nodeCount) {
      val rawName = index.nodeNames.getOrNull(i) ?: "node_$i"
      if (rawName.startsWith("__")) continue
      if (index.isNodeInstancedFoliage(i)) continue
      val bvh = index.collisionBvhForNode(i) ?: continue
      val wm = index.computeNodeWorldMatrix(i, includeHidden = true) ?: continue
      val noOcc = index.isNodeNoOcclusion(i)
      val vis = index.isNodeEffectivelyVisible(i)
      val opaque = index.isNodeMirrorOccluderOpaque(i)
      val cull =
        if (index.isNodeDoubleSided(i)) PlanarMirrorOccluderCullMode.DOUBLE
        else PlanarMirrorOccluderCullMode.FRONT
      if (index.isNodeGpuInstanced(i)) {
        val instMats = index.gpuInstanceMatricesForNode(i)
        if (instMats.isNullOrEmpty()) continue
        for ((instIdx, instLocal) in instMats.withIndex()) {
          val instWm = XRSpatialMath.mat4Multiply(wm, instLocal, DoubleArray(16))
          val baseId = "$rawName#inst$instIdx"
          val instId = if (usedIds.add(baseId)) baseId else "$rawName#${i}_inst$instIdx"
          list.add(
            PlanarMirrorOccluderMesh(
              id = instId,
              bvh = bvh,
              worldMatrix = instWm,
              visible = vis,
              noOcclusion = noOcc,
              opaque = opaque,
              cullMode = cull,
            )
          )
        }
        continue
      }
      val id = if (usedIds.add(rawName)) rawName else "$rawName#$i"
      list.add(
        PlanarMirrorOccluderMesh(
          id = id,
          bvh = bvh,
          worldMatrix = wm,
          visible = vis,
          noOcclusion = noOcc,
          opaque = opaque,
          cullMode = cull,
        )
      )
    }
    setOccluders(list)
    return list.size
  }

  fun setOccluderVisible(id: String, visible: Boolean): Boolean {
    val i = idToIndex[id] ?: return false
    if (occluders[i].visible != visible) {
      occluders[i].visible = visible
      tlasDirty = true
      revision++
    }
    return true
  }

  fun setOccluderOpaque(id: String, opaque: Boolean): Boolean {
    val i = idToIndex[id] ?: return false
    if (occluders[i].opaque != opaque) {
      occluders[i].opaque = opaque
      tlasDirty = true
      revision++
    }
    return true
  }

  fun setOccluderNoOcclusion(id: String, noOcclusion: Boolean): Boolean {
    val i = idToIndex[id] ?: return false
    if (occluders[i].noOcclusion != noOcclusion) {
      occluders[i].noOcclusion = noOcclusion
      tlasDirty = true
      revision++
    }
    return true
  }

  fun setOccluderTransform(id: String, worldMatrix: DoubleArray): Boolean {
    val i = idToIndex[id] ?: return false
    occluders[i].setWorldMatrix(worldMatrix)
    tlasDirty = true
    revision++
    return true
  }

  fun setOccluderMaterialSlot(id: String, slotIndex: Int, slot: PlanarMirrorOccluderSlot): Boolean {
    val i = idToIndex[id] ?: return false
    val sl = occluders[i].slots ?: return false
    if (slotIndex < 0 || slotIndex >= sl.size) return false
    if (sl[slotIndex] != slot) {
      sl[slotIndex] = slot
      tlasDirty = true
      revision++
    }
    return true
  }

  fun invalidate() {
    revision++
  }

  fun clear() {
    occluders = emptyList()
    idToIndex.clear()
    caches.clear()
    tlas = null
    tlasDirty = true
    revision++
    _stats.queries = 0; _stats.cacheHits = 0; _stats.blockerHits = 0; _stats.raysCast = 0
    _stats.meshTests = 0; _stats.triTests = 0; _stats.bvhBuilds = 0; _stats.tlasBuilds = 0
  }

  private fun ensureTlas() {
    if (!tlasDirty) return
    tlasDirty = false
    val active = ArrayList<Int>(occluders.size)
    for (i in occluders.indices) {
      if (occluders[i].isActive()) active.add(i)
    }
    if (active.size <= MirrorOccMath.TLAS_MIN_MESHES) {
      tlas = null
      return
    }
    val boxes = DoubleArray(active.size * 6)
    for (k in active.indices) {
      val wb = occluders[active[k]].worldBounds!!
      wb.copyInto(boxes, k * 6, 0, 6)
    }
    val built =
      MirrorOccMath.buildFlatSahBvh(
        boxes, active.size, MirrorOccMath.TLAS_LEAF_ITEMS, MirrorOccMath.BVH_MAX_DEPTH,
      )
    val ordered = IntArray(active.size) { active[built.order[it]] }
    tlas = Tlas(built.bounds, built.meta, ordered)
    _stats.tlasBuilds++
  }

  private fun testMeshRay(
    index: Int,
    eyeX: Double, eyeY: Double, eyeZ: Double,
    rdX: Double, rdY: Double, rdZ: Double,
    invX: Double, invY: Double, invZ: Double,
    far: Double,
  ): Boolean {
    val o = occluders[index]
    if (!o.isActive()) return false
    val wb = o.worldBounds ?: return false
    val inv = o.invWorld ?: return false
    if (!MirrorOccMath.rayAabbHitT(
        wb[0], wb[1], wb[2], wb[3], wb[4], wb[5],
        eyeX, eyeY, eyeZ, invX, invY, invZ, MirrorOccMath.RAY_NEAR, far,
      ).isFinite()
    ) {
      return false
    }
    _stats.meshTests++
    val roX = inv[0] * eyeX + inv[1] * eyeY + inv[2] * eyeZ + inv[3]
    val roY = inv[4] * eyeX + inv[5] * eyeY + inv[6] * eyeZ + inv[7]
    val roZ = inv[8] * eyeX + inv[9] * eyeY + inv[10] * eyeZ + inv[11]
    val lRdX = inv[0] * rdX + inv[1] * rdY + inv[2] * rdZ
    val lRdY = inv[4] * rdX + inv[5] * rdY + inv[6] * rdZ
    val lRdZ = inv[8] * rdX + inv[9] * rdY + inv[10] * rdZ
    return o.bvh.anyHitLocal(
      roX, roY, roZ, lRdX, lRdY, lRdZ,
      MirrorOccMath.RAY_NEAR, far, o.cullMode, o.slots, blasStack, _stats,
    )
  }

  private fun findRayBlocker(
    mirrorId: String,
    rayBlocker: Int,
    lastBlocker: Int,
    eyeX: Double, eyeY: Double, eyeZ: Double,
    rdX: Double, rdY: Double, rdZ: Double,
    far: Double,
  ): Int {
    val invX = MirrorOccMath.safeInv(rdX)
    val invY = MirrorOccMath.safeInv(rdY)
    val invZ = MirrorOccMath.safeInv(rdZ)
    val skipA =
      if (rayBlocker in occluders.indices && occluders[rayBlocker].id != mirrorId && occluders[rayBlocker].isActive()) {
        rayBlocker
      } else -1
    if (skipA >= 0 && testMeshRay(skipA, eyeX, eyeY, eyeZ, rdX, rdY, rdZ, invX, invY, invZ, far)) {
      _stats.blockerHits++
      return skipA
    }
    val skipB =
      if (lastBlocker != skipA && lastBlocker in occluders.indices && occluders[lastBlocker].id != mirrorId && occluders[lastBlocker].isActive()) {
        lastBlocker
      } else -1
    if (skipB >= 0 && testMeshRay(skipB, eyeX, eyeY, eyeZ, rdX, rdY, rdZ, invX, invY, invZ, far)) {
      _stats.blockerHits++
      return skipB
    }

    ensureTlas()
    val t = tlas
    if (t != null && t.bounds.isNotEmpty()) {
      val tb = t.bounds; val tm = t.meta; val ti = t.meshIndices
      if (MirrorOccMath.rayAabbHitT(
          tb[0].toDouble(), tb[1].toDouble(), tb[2].toDouble(),
          tb[3].toDouble(), tb[4].toDouble(), tb[5].toDouble(),
          eyeX, eyeY, eyeZ, invX, invY, invZ, MirrorOccMath.RAY_NEAR, far,
        ).isFinite()
      ) {
        var sp = 0
        tlasStack[sp++] = 0
        while (sp > 0) {
          val ni = tlasStack[--sp]
          val first = tm[ni * 2]
          val cnt = tm[ni * 2 + 1]
          if (cnt > 0) {
            for (k in first until first + cnt) {
              val mi = ti[k]
              if (mi == skipA || mi == skipB || occluders[mi].id == mirrorId) continue
              if (testMeshRay(mi, eyeX, eyeY, eyeZ, rdX, rdY, rdZ, invX, invY, invZ, far)) return mi
            }
            continue
          }
          val right = first + 1
          val lo = first * 6; val roff = right * 6
          val tl = MirrorOccMath.rayAabbHitT(
            tb[lo].toDouble(), tb[lo + 1].toDouble(), tb[lo + 2].toDouble(),
            tb[lo + 3].toDouble(), tb[lo + 4].toDouble(), tb[lo + 5].toDouble(),
            eyeX, eyeY, eyeZ, invX, invY, invZ, MirrorOccMath.RAY_NEAR, far,
          )
          val tr = MirrorOccMath.rayAabbHitT(
            tb[roff].toDouble(), tb[roff + 1].toDouble(), tb[roff + 2].toDouble(),
            tb[roff + 3].toDouble(), tb[roff + 4].toDouble(), tb[roff + 5].toDouble(),
            eyeX, eyeY, eyeZ, invX, invY, invZ, MirrorOccMath.RAY_NEAR, far,
          )
          if (tl < tr) {
            if (tr.isFinite()) tlasStack[sp++] = right
            tlasStack[sp++] = first
          } else if (tr.isFinite()) {
            if (tl.isFinite()) tlasStack[sp++] = first
            tlasStack[sp++] = right
          }
        }
      }
    } else {
      for (mi in occluders.indices) {
        if (mi == skipA || mi == skipB || occluders[mi].id == mirrorId) continue
        if (testMeshRay(mi, eyeX, eyeY, eyeZ, rdX, rdY, rdZ, invX, invY, invZ, far)) return mi
      }
    }
    return -1
  }

  @JvmOverloads
  fun isMirrorOccluded(
    mirrorId: String,
    eye: DoubleArray,
    center: DoubleArray,
    quad: PlanarMirrorQuad? = null,
    dirtyThreshold: Double = 0.002,
    externalRevision: Int = 0,
  ): Boolean {
    _stats.queries++
    val ex = eye[0]; val ey = eye[1]; val ez = eye[2]
    val cx = center[0]; val cy = center[1]; val cz = center[2]
    val thresh = if (dirtyThreshold.isFinite() && dirtyThreshold > 0.0) dirtyThreshold else 0.0
    val entry = caches.getOrPut(mirrorId) { CacheEntry() }
    if (
      entry.valid &&
      entry.revision == revision &&
      entry.externalRevision == externalRevision &&
      entry.centerX == cx && entry.centerY == cy && entry.centerZ == cz &&
      entry.quad == quad
    ) {
      val dx = ex - entry.eyeX; val dy = ey - entry.eyeY; val dz = ez - entry.eyeZ
      val clean = if (thresh <= 0.0) (dx == 0.0 && dy == 0.0 && dz == 0.0)
        else (dx * dx + dy * dy + dz * dz <= thresh * thresh)
      if (clean) {
        _stats.cacheHits++
        return entry.result
      }
    }

    var occluded = false
    if (occluders.isNotEmpty()) {
      val ux = if (quad != null) quad.pb[0] - quad.pa[0] else 0.0
      val uy = if (quad != null) quad.pb[1] - quad.pa[1] else 0.0
      val uz = if (quad != null) quad.pb[2] - quad.pa[2] else 0.0
      val vx = if (quad != null) quad.pc[0] - quad.pa[0] else 0.0
      val vy = if (quad != null) quad.pc[1] - quad.pa[1] else 0.0
      val vz = if (quad != null) quad.pc[2] - quad.pa[2] else 0.0
      val rayCount = if (quad != null) 5 else 1
      val startRay = if (entry.lastOpenRay < rayCount) entry.lastOpenRay else 0
      occluded = true
      for (step in 0 until rayCount) {
        val ri = (startRay + step) % rayCount
        val su = MirrorOccMath.QUAD_OFFSETS[ri * 2]
        val sv = MirrorOccMath.QUAD_OFFSETS[ri * 2 + 1]
        val rx = cx + ux * su + vx * sv - ex
        val ry = cy + uy * su + vy * sv - ey
        val rz = cz + uz * su + vz * sv - ez
        val d = sqrt(rx * rx + ry * ry + rz * rz)
        if (d <= MirrorOccMath.MIN_DIST) {
          entry.lastOpenRay = ri
          occluded = false
          break
        }
        val invD = 1.0 / d
        _stats.raysCast++
        val hit = findRayBlocker(
          mirrorId, entry.rayBlockers[ri], entry.lastBlocker,
          ex, ey, ez, rx * invD, ry * invD, rz * invD, d - MirrorOccMath.RAY_MARGIN,
        )
        if (hit >= 0) {
          entry.rayBlockers[ri] = hit
          entry.lastBlocker = hit
        } else {
          entry.rayBlockers[ri] = -1
          entry.lastOpenRay = ri
          occluded = false
          break
        }
      }
    }

    entry.valid = true
    entry.result = occluded
    entry.eyeX = ex; entry.eyeY = ey; entry.eyeZ = ez
    entry.centerX = cx; entry.centerY = cy; entry.centerZ = cz
    entry.quad = quad?.let { PlanarMirrorQuad(it.pa.copyOf(3), it.pb.copyOf(3), it.pc.copyOf(3)) }
    entry.revision = revision
    entry.externalRevision = externalRevision
    return occluded
  }
}
