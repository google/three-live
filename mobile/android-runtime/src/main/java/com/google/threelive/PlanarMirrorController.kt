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

/** Registered planar mirror surface tracked by [PlanarMirrorController]. */
data class PlanarMirrorSurface(
  val id: String,
  val options: XRPlanarMirrorTrait,
  val worldCenter: DoubleArray,
  val worldNormal: DoubleArray,
  val visible: Boolean = true,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is PlanarMirrorSurface) return false
    return id == other.id &&
      options == other.options &&
      worldCenter.contentEquals(other.worldCenter) &&
      worldNormal.contentEquals(other.worldNormal) &&
      visible == other.visible
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + options.hashCode()
    result = 31 * result + worldCenter.contentHashCode()
    result = 31 * result + worldNormal.contentHashCode()
    result = 31 * result + visible.hashCode()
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
      projEq
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + options.hashCode()
    result = 31 * result + gate.hashCode()
    result = 31 * result + (reflectedPose?.hashCode() ?: 0)
    result = 31 * result + (obliqueProjection?.contentHashCode() ?: 0)
    return result
  }
}

/**
 * Pure-Kotlin port of `PlanarMirrorController` (`three-live/src/planar-mirror.ts`) for Android /
 * Filament & Jetpack SceneCore hosts.
 *
 * - Zero per-frame cost when no planar mirrors are registered ([isDormant] == `true`).
 * - Caps registered mirrors per scene at [MAX_MIRRORS_PER_SCENE] (`8`) to bound GPU memory.
 * - Provides column-major Householder reflection matrices, reflected camera poses, Eric Lengyel
 *   oblique near-plane projection clipping (supporting both Filament/Vulkan `[0, 1]` and OpenGL
 *   `[-1, 1]` NDC Z), and automatic PMREM fallback gating.
 */
class PlanarMirrorController {
  private val surfaces = mutableListOf<PlanarMirrorSurface>()
  private var lastPassStates: List<PlanarMirrorPassState> = emptyList()

  val mirrorCount: Int
    get() = surfaces.size

  val isDormant: Boolean
    get() = surfaces.isEmpty()

  val passStates: List<PlanarMirrorPassState>
    get() = lastPassStates

  fun register(newSurfaces: List<PlanarMirrorSurface>) {
    surfaces.clear()
    surfaces.addAll(newSurfaces.take(MAX_MIRRORS_PER_SCENE))
    lastPassStates = emptyList()
  }

  fun clear() {
    surfaces.clear()
    lastPassStates = emptyList()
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
  ): List<PlanarMirrorPassState> {
    if (surfaces.isEmpty()) {
      lastPassStates = emptyList()
      return emptyList()
    }
    require(cameraPosition.size >= 3) { "cameraPosition must have >= 3 elements" }
    require(cameraForward.size >= 3) { "cameraForward must have >= 3 elements" }
    require(cameraUp.size >= 3) { "cameraUp must have >= 3 elements" }
    require(projection.size >= 16) { "projection must have >= 16 elements" }

    val out = ArrayList<PlanarMirrorPassState>(surfaces.size)
    for (surface in surfaces) {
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
        out.add(PlanarMirrorPassState(surface.id, surface.options, gate))
        continue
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
      out.add(PlanarMirrorPassState(surface.id, surface.options, gate, pose, oblique))
    }
    lastPassStates = out
    return out
  }

  companion object {
    /** Maximum planar mirrors tracked per scene to bound GPU render-target memory. */
    const val MAX_MIRRORS_PER_SCENE = 8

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
