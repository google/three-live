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
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Cross-platform spatial anchor for mounting a 2D UI panel inside a 3D scene
 * (parity with Web `SpatialPanelAnchor` and iOS/visionOS `XRSpatialPanelAnchor`).
 */
sealed class XRSpatialPanelAnchor {
  /** Floats in front of the viewer's head at [distance] meters plus optional local offset. */
  data class Head(
    val distance: Float = 1.2f,
    val offsetX: Float = 0f,
    val offsetY: Float = 0f,
    val offsetZ: Float = 0f,
    val lazy: Boolean = true,
  ) : XRSpatialPanelAnchor()

  /** Fixed pose in scene/world space (unit quaternion `(qx, qy, qz, qw)`). */
  data class World(
    val x: Float = 0f,
    val y: Float = 1.4f,
    val z: Float = -0.8f,
    val qx: Float = 0f,
    val qy: Float = 0f,
    val qz: Float = 0f,
    val qw: Float = 1f,
  ) : XRSpatialPanelAnchor()

  /** Anchored to a named glTF scene node plus optional local offset. */
  data class Node(
    val name: String,
    val offsetX: Float = 0f,
    val offsetY: Float = 0f,
    val offsetZ: Float = 0f,
  ) : XRSpatialPanelAnchor()

  /** Anchored to a glTF node declaring `extras.xr.spatialSlot` / `ANDROID_xr_scenecore.spatialPanel.slot`. */
  data class Slot(
    val name: String,
    val offsetX: Float = 0f,
    val offsetY: Float = 0f,
    val offsetZ: Float = 0f,
  ) : XRSpatialPanelAnchor()
}

/** Facing behavior for a spatial panel (matches Web & iOS/visionOS). */
enum class XRSpatialPanelBillboard(val wireValue: String) {
  NONE("none"),
  Y("y"),
  FULL("full"),
  CAPSULE("capsule"),
}

/** Framework-agnostic descriptor for a 3D spatial UI panel. */
data class XRSpatialPanelSpec(
  val id: String,
  val anchor: XRSpatialPanelAnchor,
  val widthMeters: Float = DEFAULT_WIDTH_METERS,
  val maxHeightMeters: Float = DEFAULT_MAX_HEIGHT_METERS,
  val billboard: XRSpatialPanelBillboard = XRSpatialPanelBillboard.Y,
  val movable: Boolean = false,
  val dpi: Int = DEFAULT_DPI,
) {
  /** Returns a normalized copy with all dimensions and anchor values clamped to safe ranges. */
  fun clamped(): XRSpatialPanelSpec {
    val cleanId = id.trim().ifEmpty { "spatial-panel" }
    val w = clampFinite(widthMeters, DEFAULT_WIDTH_METERS, MIN_DIMENSION_METERS, MAX_DIMENSION_METERS)
    val h = clampFinite(maxHeightMeters, DEFAULT_MAX_HEIGHT_METERS, MIN_DIMENSION_METERS, MAX_DIMENSION_METERS)
    val safeDpi = dpi.coerceIn(100, 4096)
    val cleanAnchor =
      when (anchor) {
        is XRSpatialPanelAnchor.Head ->
          XRSpatialPanelAnchor.Head(
            distance = clampFinite(anchor.distance, 1.2f, 0.25f, 10f),
            offsetX = finiteOr(anchor.offsetX, 0f),
            offsetY = finiteOr(anchor.offsetY, 0f),
            offsetZ = finiteOr(anchor.offsetZ, 0f),
            lazy = anchor.lazy,
          )
        is XRSpatialPanelAnchor.World -> {
          val qLen =
            sqrt(
              anchor.qx * anchor.qx +
                anchor.qy * anchor.qy +
                anchor.qz * anchor.qz +
                anchor.qw * anchor.qw
            )
          val validQ =
            anchor.qx.isFinite() &&
              anchor.qy.isFinite() &&
              anchor.qz.isFinite() &&
              anchor.qw.isFinite() &&
              qLen.isFinite() &&
              qLen > 1e-4f
          XRSpatialPanelAnchor.World(
            x = finiteOr(anchor.x, 0f),
            y = finiteOr(anchor.y, 1.4f),
            z = finiteOr(anchor.z, -0.8f),
            qx = if (validQ) anchor.qx / qLen else 0f,
            qy = if (validQ) anchor.qy / qLen else 0f,
            qz = if (validQ) anchor.qz / qLen else 0f,
            qw = if (validQ) anchor.qw / qLen else 1f,
          )
        }
        is XRSpatialPanelAnchor.Node ->
          XRSpatialPanelAnchor.Node(
            name = anchor.name.trim(),
            offsetX = finiteOr(anchor.offsetX, 0f),
            offsetY = finiteOr(anchor.offsetY, 0f),
            offsetZ = finiteOr(anchor.offsetZ, 0f),
          )
        is XRSpatialPanelAnchor.Slot ->
          XRSpatialPanelAnchor.Slot(
            name = anchor.name.trim(),
            offsetX = finiteOr(anchor.offsetX, 0f),
            offsetY = finiteOr(anchor.offsetY, 0f),
            offsetZ = finiteOr(anchor.offsetZ, 0f),
          )
      }
    return copy(
      id = cleanId,
      anchor = cleanAnchor,
      widthMeters = w,
      maxHeightMeters = h,
      dpi = safeDpi,
    )
  }

  companion object {
    const val MIN_DIMENSION_METERS = 0.05f
    const val MAX_DIMENSION_METERS = 4.0f
    const val DEFAULT_WIDTH_METERS = 0.48f
    const val DEFAULT_MAX_HEIGHT_METERS = 0.60f
    const val DEFAULT_DPI = 1000

    private fun finiteOr(v: Float, fallback: Float): Float = if (v.isFinite()) v else fallback

    private fun clampFinite(v: Float, fallback: Float, min: Float, max: Float): Float =
      if (v.isFinite()) v.coerceIn(min, max) else fallback
  }
}

/** 2D viewport screen projection of a 3D point (top-left origin, pixels). */
data class XRProjectedScreenPoint(
  val x: Float,
  val y: Float,
  val z: Float,
  val visible: Boolean,
)

/** Computed local position + right-handed quaternion `(qx, qy, qz, qw)`. */
data class XRSpatialPanelPose(
  val x: Float,
  val y: Float,
  val z: Float,
  val qx: Float = 0f,
  val qy: Float = 0f,
  val qz: Float = 0f,
  val qw: Float = 1f,
)

/** Pure math helpers for spatial panel placement, billboarding, and 2D screen projection. */
object XRSpatialPanelMath {
  /**
   * Computes a panel's pose relative to its parent entity.
   *
   * When [parentedToTarget] is `true` for a [XRSpatialPanelAnchor.Node] or
   * [XRSpatialPanelAnchor.Slot] anchor, the returned translation is the local offset.
   *
   * When [headOrientation] (unit quaternion `[qx, qy, qz, qw]`) is provided for a
   * [XRSpatialPanelAnchor.Head] anchor, `(offsetX, offsetY, -distance + offsetZ)` is rotated into
   * the viewer's heading frame (matching Swift `XRSpatialPanelMath.computeLocalPose`). Pass
   * `defaultHeadY = 0f` in eye-level spaces such as Jetpack SceneCore `activitySpace`.
   */
  fun computeLocalPose(
    spec: XRSpatialPanelSpec,
    targetWorldMatrix: FloatArray? = null,
    headPosition: FloatArray? = null,
    parentedToTarget: Boolean = false,
    headOrientation: FloatArray? = null,
    defaultHeadY: Float = 1.5f,
  ): XRSpatialPanelPose {
    val c = spec.clamped()
    var px = 0f
    var py = 1.4f
    var pz = -0.8f
    var qx = 0f
    var qy = 0f
    var qz = 0f
    var qw = 1f

    when (val a = c.anchor) {
      is XRSpatialPanelAnchor.World -> {
        px = a.x
        py = a.y
        pz = a.z
        qx = a.qx
        qy = a.qy
        qz = a.qz
        qw = a.qw
      }
      is XRSpatialPanelAnchor.Head -> {
        val hx = if (headPosition != null && headPosition.size >= 3) headPosition[0] else 0f
        val hy = if (headPosition != null && headPosition.size >= 3) headPosition[1] else defaultHeadY
        val hz = if (headPosition != null && headPosition.size >= 3) headPosition[2] else 0f
        val relX = a.offsetX
        val relY = a.offsetY
        val relZ = -a.distance + a.offsetZ
        if (headOrientation != null && headOrientation.size >= 4) {
          val qLen =
            sqrt(
              headOrientation[0] * headOrientation[0] +
                headOrientation[1] * headOrientation[1] +
                headOrientation[2] * headOrientation[2] +
                headOrientation[3] * headOrientation[3]
            )
          if (qLen.isFinite() && qLen > 1e-4f) {
            val hqx = headOrientation[0] / qLen
            val hqy = headOrientation[1] / qLen
            val hqz = headOrientation[2] / qLen
            val hqw = headOrientation[3] / qLen
            val tx = 2f * (hqy * relZ - hqz * relY)
            val ty = 2f * (hqz * relX - hqx * relZ)
            val tz = 2f * (hqx * relY - hqy * relX)
            px = hx + relX + hqw * tx + (hqy * tz - hqz * ty)
            py = hy + relY + hqw * ty + (hqz * tx - hqx * tz)
            pz = hz + relZ + hqw * tz + (hqx * ty - hqy * tx)
          } else {
            px = hx + relX
            py = hy + relY
            pz = hz + relZ
          }
        } else {
          px = hx + relX
          py = hy + relY
          pz = hz + relZ
        }
      }
      is XRSpatialPanelAnchor.Node -> {
        if (parentedToTarget || targetWorldMatrix == null || targetWorldMatrix.size < 16) {
          px = a.offsetX
          py = a.offsetY
          pz = a.offsetZ
        } else {
          px = targetWorldMatrix[0] * a.offsetX + targetWorldMatrix[4] * a.offsetY + targetWorldMatrix[8] * a.offsetZ + targetWorldMatrix[12]
          py = targetWorldMatrix[1] * a.offsetX + targetWorldMatrix[5] * a.offsetY + targetWorldMatrix[9] * a.offsetZ + targetWorldMatrix[13]
          pz = targetWorldMatrix[2] * a.offsetX + targetWorldMatrix[6] * a.offsetY + targetWorldMatrix[10] * a.offsetZ + targetWorldMatrix[14]
          val rot = extractRotationQuaternion(targetWorldMatrix)
          qx = rot[0]; qy = rot[1]; qz = rot[2]; qw = rot[3]
        }
      }
      is XRSpatialPanelAnchor.Slot -> {
        if (parentedToTarget || targetWorldMatrix == null || targetWorldMatrix.size < 16) {
          px = a.offsetX
          py = a.offsetY
          pz = a.offsetZ
        } else {
          px = targetWorldMatrix[0] * a.offsetX + targetWorldMatrix[4] * a.offsetY + targetWorldMatrix[8] * a.offsetZ + targetWorldMatrix[12]
          py = targetWorldMatrix[1] * a.offsetX + targetWorldMatrix[5] * a.offsetY + targetWorldMatrix[9] * a.offsetZ + targetWorldMatrix[13]
          pz = targetWorldMatrix[2] * a.offsetX + targetWorldMatrix[6] * a.offsetY + targetWorldMatrix[10] * a.offsetZ + targetWorldMatrix[14]
          val rot = extractRotationQuaternion(targetWorldMatrix)
          qx = rot[0]; qy = rot[1]; qz = rot[2]; qw = rot[3]
        }
      }
    }

    if (c.billboard != XRSpatialPanelBillboard.NONE && headPosition != null && headPosition.size >= 3 && !parentedToTarget) {
      val q = computeBillboardQuaternion(px, py, pz, headPosition[0], headPosition[1], headPosition[2], c.billboard)
      qx = q[0]
      qy = q[1]
      qz = q[2]
      qw = q[3]
    }
    return XRSpatialPanelPose(px, py, pz, qx, qy, qz, qw)
  }

  /**
   * Extracts a normalized right-handed rotation quaternion `[qx, qy, qz, qw]` from the upper-left
   * 3x3 of a column-major 4x4 matrix, matching iOS `XRSpatialPanelMath.rotationQuaternion(from:)`.
   */
  private fun extractRotationQuaternion(m: FloatArray): FloatArray {
    var c0x = m[0]; var c0y = m[1]; var c0z = m[2]
    var c1x = m[4]; var c1y = m[5]; var c1z = m[6]
    val c2RawX = m[8]; val c2RawY = m[9]; val c2RawZ = m[10]
    val l0 = sqrt(c0x * c0x + c0y * c0y + c0z * c0z)
    val l1 = sqrt(c1x * c1x + c1y * c1y + c1z * c1z)
    val l2 = sqrt(c2RawX * c2RawX + c2RawY * c2RawY + c2RawZ * c2RawZ)
    if (!l0.isFinite() || !l1.isFinite() || !l2.isFinite() || l0 <= 1e-6f || l1 <= 1e-6f || l2 <= 1e-6f) {
      return floatArrayOf(0f, 0f, 0f, 1f)
    }
    c0x /= l0; c0y /= l0; c0z /= l0
    c1x /= l1; c1y /= l1; c1z /= l1
    val dot01 = c1x * c0x + c1y * c0y + c1z * c0z
    c1x -= dot01 * c0x; c1y -= dot01 * c0y; c1z -= dot01 * c0z
    val l1Ortho = sqrt(c1x * c1x + c1y * c1y + c1z * c1z)
    if (!l1Ortho.isFinite() || l1Ortho <= 1e-6f) {
      return floatArrayOf(0f, 0f, 0f, 1f)
    }
    c1x /= l1Ortho; c1y /= l1Ortho; c1z /= l1Ortho
    val c2x = c0y * c1z - c0z * c1y
    val c2y = c0z * c1x - c0x * c1z
    val c2z = c0x * c1y - c0y * c1x

    val m00 = c0x; val m10 = c0y; val m20 = c0z
    val m01 = c1x; val m11 = c1y; val m21 = c1z
    val m02 = c2x; val m12 = c2y; val m22 = c2z
    val trace = m00 + m11 + m22
    val qx: Float; val qy: Float; val qz: Float; val qw: Float
    if (trace > 0f) {
      val s = 2f * sqrt(trace + 1f)
      qw = 0.25f * s
      qx = (m21 - m12) / s
      qy = (m02 - m20) / s
      qz = (m10 - m01) / s
    } else if (m00 > m11 && m00 > m22) {
      val s = 2f * sqrt(1f + m00 - m11 - m22)
      qw = (m21 - m12) / s
      qx = 0.25f * s
      qy = (m01 + m10) / s
      qz = (m02 + m20) / s
    } else if (m11 > m22) {
      val s = 2f * sqrt(1f + m11 - m00 - m22)
      qw = (m02 - m20) / s
      qx = (m01 + m10) / s
      qy = 0.25f * s
      qz = (m12 + m21) / s
    } else {
      val s = 2f * sqrt(1f + m22 - m00 - m11)
      qw = (m10 - m01) / s
      qx = (m02 + m20) / s
      qy = (m12 + m21) / s
      qz = 0.25f * s
    }
    val qLen = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if (!qLen.isFinite() || qLen <= 1e-6f) return floatArrayOf(0f, 0f, 0f, 1f)
    return floatArrayOf(qx / qLen, qy / qLen, qz / qLen, qw / qLen)
  }

  /**
   * Computes a right-handed unit quaternion `[qx, qy, qz, qw]` orienting a +Z-facing panel
   * toward `(viewerX, viewerY, viewerZ)`.
   */
  fun computeBillboardQuaternion(
    panelX: Float,
    panelY: Float,
    panelZ: Float,
    viewerX: Float,
    viewerY: Float,
    viewerZ: Float,
    mode: XRSpatialPanelBillboard,
  ): FloatArray {
    if (mode == XRSpatialPanelBillboard.NONE) return floatArrayOf(0f, 0f, 0f, 1f)
    val dx = viewerX - panelX
    val dy = viewerY - panelY
    val dz = viewerZ - panelZ
    return when (mode) {
      XRSpatialPanelBillboard.NONE -> floatArrayOf(0f, 0f, 0f, 1f)
      XRSpatialPanelBillboard.Y -> {
        val h = hypot(dx.toDouble(), dz.toDouble()).toFloat()
        if (!h.isFinite() || !(h > 1e-5f)) return floatArrayOf(0f, 0f, 0f, 1f)
        val halfYaw = atan2(dx.toDouble(), dz.toDouble()) * 0.5
        floatArrayOf(0f, sin(halfYaw).toFloat(), 0f, cos(halfYaw).toFloat())
      }
      XRSpatialPanelBillboard.CAPSULE -> {
        val h = hypot(dx.toDouble(), dz.toDouble()).toFloat()
        val totalLen = sqrt(dx * dx + dy * dy + dz * dz)
        if (!h.isFinite() || !totalLen.isFinite() || !(totalLen > 1e-5f)) {
          return floatArrayOf(0f, 0f, 0f, 1f)
        }
        val halfYaw = atan2(dx.toDouble(), dz.toDouble()) * 0.5
        val maxPitch = Math.toRadians(30.0)
        val rawPitch = -atan2(dy.toDouble(), maxOf(h.toDouble(), 1e-5))
        val halfPitch = rawPitch.coerceIn(-maxPitch, maxPitch) * 0.5
        val sy = sin(halfYaw).toFloat()
        val cy = cos(halfYaw).toFloat()
        val sp = sin(halfPitch).toFloat()
        val cp = cos(halfPitch).toFloat()
        floatArrayOf(cy * sp, sy * cp, -sy * sp, cy * cp)
      }
      XRSpatialPanelBillboard.FULL -> {
        val len = sqrt(dx * dx + dy * dy + dz * dz)
        if (!len.isFinite() || !(len > 1e-5f)) return floatArrayOf(0f, 0f, 0f, 1f)
        val zx = dx / len
        val zy = dy / len
        val zz = dz / len
        val upX = 0f
        val upY = if (abs(zy) > 0.99f) 0f else 1f
        val upZ = if (abs(zy) > 0.99f) 1f else 0f
        // xAxis = normalize(cross(up, z))
        var xx = upY * zz - upZ * zy
        var xy = upZ * zx - upX * zz
        var xz = upX * zy - upY * zx
        val xLen = sqrt(xx * xx + xy * xy + xz * xz)
        if (xLen <= 1e-5f) return floatArrayOf(0f, 0f, 0f, 1f)
        xx /= xLen; xy /= xLen; xz /= xLen
        // yAxis = cross(z, x)
        val yx = zy * xz - zz * xy
        val yy = zz * xx - zx * xz
        val yz = zx * xy - zy * xx
        // Rotation matrix columns: (x, y, z) -> quaternion
        val trace = xx + yy + zz
        val qx: Float
        val qy: Float
        val qz: Float
        val qw: Float
        if (trace > 0f) {
          val s = sqrt(trace + 1f) * 2f
          qw = 0.25f * s
          qx = (yz - zy) / s
          qy = (zx - xz) / s
          qz = (xy - yx) / s
        } else if (xx > yy && xx > zz) {
          val s = sqrt(1f + xx - yy - zz) * 2f
          qw = (yz - zy) / s
          qx = 0.25f * s
          qy = (yx + xy) / s
          qz = (zx + xz) / s
        } else if (yy > zz) {
          val s = sqrt(1f + yy - xx - zz) * 2f
          qw = (zx - xz) / s
          qx = (yx + xy) / s
          qy = 0.25f * s
          qz = (zy + yz) / s
        } else {
          val s = sqrt(1f + zz - xx - yy) * 2f
          qw = (xy - yx) / s
          qx = (zx + xz) / s
          qy = (zy + yz) / s
          qz = 0.25f * s
        }
        val n = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
        if (n > 1e-6f) floatArrayOf(qx / n, qy / n, qz / n, qw / n) else floatArrayOf(0f, 0f, 0f, 1f)
      }
    }
  }

  /**
   * Projects a 3D world-space point into 2D viewport pixel coordinates (top-left origin)
   * given a column-major 4x4 `viewProjection` matrix (`proj * view`).
   */
  fun projectWorldPoint(
    worldX: Float,
    worldY: Float,
    worldZ: Float,
    viewProjection: FloatArray,
    viewportWidth: Float,
    viewportHeight: Float,
  ): XRProjectedScreenPoint {
    if (viewProjection.size < 16 || viewportWidth <= 0f || viewportHeight <= 0f) {
      return XRProjectedScreenPoint(0f, 0f, 1f, false)
    }
    val clipX = viewProjection[0] * worldX + viewProjection[4] * worldY + viewProjection[8] * worldZ + viewProjection[12]
    val clipY = viewProjection[1] * worldX + viewProjection[5] * worldY + viewProjection[9] * worldZ + viewProjection[13]
    val clipZ = viewProjection[2] * worldX + viewProjection[6] * worldY + viewProjection[10] * worldZ + viewProjection[14]
    val clipW = viewProjection[3] * worldX + viewProjection[7] * worldY + viewProjection[11] * worldZ + viewProjection[15]
    if (!clipW.isFinite() || clipW <= 1e-5f) {
      return XRProjectedScreenPoint(0f, 0f, 1f, false)
    }
    val ndcX = clipX / clipW
    val ndcY = clipY / clipW
    val ndcZ = clipZ / clipW
    if (!ndcX.isFinite() || !ndcY.isFinite() || !ndcZ.isFinite()) {
      return XRProjectedScreenPoint(0f, 0f, 1f, false)
    }
    val x = (ndcX * 0.5f + 0.5f) * viewportWidth
    val y = (-ndcY * 0.5f + 0.5f) * viewportHeight
    val visible =
      ndcZ in -1f..1f && ndcX in -1f..1f && ndcY in -1f..1f
    return XRProjectedScreenPoint(x, y, ndcZ, visible)
  }

  /**
   * Computes auto-fitted physical panel height in meters from content aspect ratio,
   * clamped to `[XRSpatialPanelSpec.MIN_DIMENSION_METERS, maxHeightMeters]`
   * (parity with Web `fitPanelHeightMeters` and iOS `XRSpatialPanelMath.fitPanelHeightMeters`).
   */
  fun fitPanelHeightMeters(
    widthMeters: Float,
    maxHeightMeters: Float,
    contentWidthPx: Float,
    contentHeightPx: Float,
  ): Float {
    val safeW =
      if (widthMeters.isFinite()) {
        widthMeters.coerceIn(
          XRSpatialPanelSpec.MIN_DIMENSION_METERS,
          XRSpatialPanelSpec.MAX_DIMENSION_METERS,
        )
      } else {
        XRSpatialPanelSpec.DEFAULT_WIDTH_METERS
      }
    val safeMaxH =
      if (maxHeightMeters.isFinite()) {
        maxHeightMeters.coerceIn(
          XRSpatialPanelSpec.MIN_DIMENSION_METERS,
          XRSpatialPanelSpec.MAX_DIMENSION_METERS,
        )
      } else {
        XRSpatialPanelSpec.DEFAULT_MAX_HEIGHT_METERS
      }
    if (
      !contentWidthPx.isFinite() ||
        !contentHeightPx.isFinite() ||
        contentWidthPx <= 0f ||
        contentHeightPx <= 0f
    ) {
      return safeMaxH
    }
    val aspect = contentHeightPx / contentWidthPx
    return (safeW * aspect).coerceIn(XRSpatialPanelSpec.MIN_DIMENSION_METERS, safeMaxH)
  }
}

/** Observer for panel lifecycle mutations on [XRSpatialPanelRegistry]. */
interface XRSpatialPanelListener {
  fun onPanelMounted(spec: XRSpatialPanelSpec) {}
  fun onPanelUpdated(spec: XRSpatialPanelSpec) {}
  fun onPanelUnmounted(id: String) {}
}

/**
 * Zero-dependency platform-neutral registry of mounted spatial panels for a `three-live` scene.
 *
 * Bridges framework-agnostic UI hosts (Compose, AetherUX, or custom Android Views) with either
 * a 2D overlay fallback or the optional `:android-scenecore` Jetpack XR adapter.
 */
class XRSpatialPanelRegistry {
  private val entries = LinkedHashMap<String, XRSpatialPanelSpec>()
  private val listeners = ArrayList<XRSpatialPanelListener>()

  fun addListener(listener: XRSpatialPanelListener) {
    if (listener !in listeners) listeners.add(listener)
  }

  fun removeListener(listener: XRSpatialPanelListener) {
    listeners.remove(listener)
  }

  fun mountPanel(spec: XRSpatialPanelSpec): XRSpatialPanelSpec {
    val clamped = spec.clamped()
    val existed = entries.containsKey(clamped.id)
    entries[clamped.id] = clamped
    for (l in listeners.toList()) {
      if (existed) l.onPanelUpdated(clamped) else l.onPanelMounted(clamped)
    }
    return clamped
  }

  fun updatePanel(spec: XRSpatialPanelSpec): Boolean {
    val clamped = spec.clamped()
    if (!entries.containsKey(clamped.id)) return false
    entries[clamped.id] = clamped
    for (l in listeners.toList()) l.onPanelUpdated(clamped)
    return true
  }

  fun unmountPanel(id: String): Boolean {
    val key = id.trim()
    if (entries.remove(key) == null) return false
    for (l in listeners.toList()) l.onPanelUnmounted(key)
    return true
  }

  fun getPanel(id: String): XRSpatialPanelSpec? = entries[id.trim()]

  fun panels(): List<XRSpatialPanelSpec> = entries.values.toList()

  fun clear() {
    val ids = entries.keys.toList()
    entries.clear()
    for (id in ids) {
      for (l in listeners.toList()) l.onPanelUnmounted(id)
    }
  }
}
