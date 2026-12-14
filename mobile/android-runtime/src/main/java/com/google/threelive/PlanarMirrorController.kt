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
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** Why a planar mirror fell back from live off-axis rendering to PMREM IBL. */
enum class PlanarMirrorFallbackReason {
  HIDDEN,
  XR_STEREO,
  BACK_FACING,
  OUT_OF_RANGE,
  DEGENERATE,
}

/**
 * How sibling mirrors should be rendered while capturing a planar mirror pass. Sibling mirrors are
 * NEVER hidden to a hole: Pass 1 swaps siblings to their PMREM fallback material, and optional
 * Pass 2 (`maxBounces: 2`) keeps siblings displaying their Pass-1 reflection textures.
 */
enum class PlanarMirrorSiblingMode {
  PMREM_FALLBACK,
  PASS1_REFLECTION,
}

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
      passIndex == other.passIndex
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
    return result
  }
}

/**
 * Pure-Kotlin port of `PlanarMirrorController` (`three-live/src/planar-mirror.ts`) for Android /
 * Filament & Jetpack SceneCore hosts.
 *
 * - Zero per-frame cost when no planar mirrors are registered ([isDormant] == `true`).
 * - Caps registered mirrors per scene at [MAX_MIRRORS_PER_SCENE] (`8`) to bound GPU memory.
 * - Provides Kooima mirror-quad off-axis projection (supporting both Filament/Vulkan `[0, 1]` and
 *   OpenGL `[-1, 1]` NDC Z), Householder reflection matrices, Eric Lengyel oblique near-plane
 *   fallback, eye-translation dirty caching (`dirtyThreshold` + [invalidate]), sibling PMREM
 *   fallback handling, and optional depth-separated `maxBounces: 2` pass scheduling.
 */
class PlanarMirrorController {
  private class MirrorCacheEntry {
    var hasRendered: Boolean = false
    var bounceReady: Boolean = false
    var lastEyeX: Double = Double.NaN
    var lastEyeY: Double = Double.NaN
    var lastEyeZ: Double = Double.NaN
    var lastQuad: PlanarMirrorQuad? = null
    var lastFar: Double = Double.NaN
    var lastSceneRevision: Int = 0
    var lastPeerMask: Int = 0
    var lastKooima: PlanarMirrorKooimaCamera? = null
  }

  private val surfaces = mutableListOf<PlanarMirrorSurface>()
  private val cache = mutableListOf<MirrorCacheEntry>()
  private var lastPassStates: List<PlanarMirrorPassState> = emptyList()
  private var sceneRevision: Int = 1
  private var lastVisibilityMask: Int = -1
  private var _lastActiveCount: Int = 0
  private var _lastRenderedCount: Int = 0

  val mirrorCount: Int
    get() = surfaces.size

  val isDormant: Boolean
    get() = surfaces.isEmpty()

  val passStates: List<PlanarMirrorPassState>
    get() = lastPassStates

  /** Number of unique mirrors displaying live reflections on the last evaluated frame. */
  val lastActiveCount: Int
    get() = _lastActiveCount

  /** Number of passes with `shouldRedraw == true` on the last evaluated frame. */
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
    lastPassStates = emptyList()
    lastVisibilityMask = -1
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  fun clear() {
    surfaces.clear()
    cache.clear()
    lastPassStates = emptyList()
    lastVisibilityMask = -1
    _lastActiveCount = 0
    _lastRenderedCount = 0
  }

  /**
   * Evaluates all registered planar mirrors for the current camera frame. Returns an empty list
   * with zero matrix work when [isDormant] is `true`.
   */
  fun evaluateFrame(
    cameraPosition: DoubleArray,
    cameraForward: DoubleArray,
    cameraUp: DoubleArray,
    projection: DoubleArray,
    isStereoXR: Boolean = false,
    depthZeroToOne: Boolean = true,
    farPlane: Double = 100.0,
  ): List<PlanarMirrorPassState> {
    if (surfaces.isEmpty()) {
      lastPassStates = emptyList()
      _lastActiveCount = 0
      _lastRenderedCount = 0
      return emptyList()
    }
    require(cameraPosition.size >= 3) { "cameraPosition must have >= 3 elements" }
    require(cameraForward.size >= 3) { "cameraForward must have >= 3 elements" }
    require(cameraUp.size >= 3) { "cameraUp must have >= 3 elements" }
    require(projection.size >= 16) { "projection must have >= 16 elements" }

    var visibilityMask = 0
    for (i in surfaces.indices) {
      if (surfaces[i].visible) visibilityMask = visibilityMask or (1 shl i)
    }
    if (lastVisibilityMask != -1 && visibilityMask != lastVisibilityMask) {
      sceneRevision++
    }
    lastVisibilityMask = visibilityMask

    val out = ArrayList<PlanarMirrorPassState>(surfaces.size * 2)
    val activeIndices = ArrayList<Int>(surfaces.size)
    var activeMask = 0
    var anyPass1Redrew = false
    var renderedCount = 0

    // Pass 1: Evaluate all surfaces with sibling PMREM fallback mode.
    for (i in surfaces.indices) {
      val surface = surfaces[i]
      val gate =
        evaluateGate(
          cameraPosition = cameraPosition,
          mirrorCenter = surface.worldCenter,
          mirrorNormal = surface.worldNormal,
          options = surface.options,
          visible = surface.visible,
          isStereoXR = isStereoXR,
        )
      if (!gate.active) {
        cache[i].bounceReady = false
        cache[i].lastPeerMask = 0
        out.add(PlanarMirrorPassState(surface.id, surface.options, gate))
        continue
      }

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
      val isDirty =
        !entry.hasRendered ||
          kooima == null ||
          surface.options.dirtyThreshold <= 0.0 ||
          eyeDelta >= surface.options.dirtyThreshold ||
          entry.lastSceneRevision != sceneRevision ||
          entry.lastQuad != surface.quad ||
          abs(farPlane - entry.lastFar) > 1e-3

      val effectiveKooima = if (isDirty) kooima else (entry.lastKooima ?: kooima)
      if (isDirty) {
        entry.hasRendered = true
        entry.bounceReady = false
        entry.lastEyeX = cameraPosition[0]
        entry.lastEyeY = cameraPosition[1]
        entry.lastEyeZ = cameraPosition[2]
        entry.lastQuad =
          surface.quad?.let { q ->
            PlanarMirrorQuad(q.pa.copyOf(), q.pb.copyOf(), q.pc.copyOf())
          }
        entry.lastFar = farPlane
        entry.lastSceneRevision = sceneRevision
        entry.lastKooima = kooima
        anyPass1Redrew = true
        renderedCount++
      }

      out.add(
        PlanarMirrorPassState(
          id = surface.id,
          options = surface.options,
          gate = gate,
          reflectedPose = pose,
          obliqueProjection = oblique,
          kooimaCamera = effectiveKooima,
          shouldRedraw = isDirty,
          siblingMode = PlanarMirrorSiblingMode.PMREM_FALLBACK,
          passIndex = 1,
        )
      )
      activeIndices.add(i)
      activeMask = activeMask or (1 shl i)
    }

    // Pass 2: Optional depth-separated maxBounces: 2 passes when >= 2 mirrors are active.
    if (activeIndices.size >= 2) {
      for (idx in activeIndices) {
        val surface = surfaces[idx]
        if (surface.options.maxBounces < 2) continue
        val pass1 = out[idx]
        val entry = cache[idx]
        val peerChanged = entry.lastPeerMask != activeMask
        val needsPass2 =
          anyPass1Redrew || !entry.bounceReady || peerChanged || pass1.kooimaCamera == null
        if (needsPass2) {
          entry.bounceReady = true
          entry.lastPeerMask = activeMask
          renderedCount++
        }
        out.add(
          PlanarMirrorPassState(
            id = surface.id,
            options = surface.options,
            gate = pass1.gate,
            reflectedPose = pass1.reflectedPose,
            obliqueProjection = pass1.obliqueProjection,
            kooimaCamera = pass1.kooimaCamera,
            shouldRedraw = needsPass2,
            siblingMode = PlanarMirrorSiblingMode.PASS1_REFLECTION,
            passIndex = 2,
          )
        )
      }
    } else {
      for (idx in activeIndices) {
        cache[idx].lastPeerMask = activeMask
        cache[idx].bounceReady = false
      }
    }

    _lastActiveCount = activeIndices.size
    _lastRenderedCount = renderedCount
    lastPassStates = out
    return out
  }

  companion object {
    /** Maximum planar mirrors tracked per scene to bound GPU render-target memory. */
    const val MAX_MIRRORS_PER_SCENE = 8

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
