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

import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class XRSpatialPanelTest {
  @Test
  fun specClampsDimensionsDpiAndAnchorValues() {
    val raw =
      XRSpatialPanelSpec(
        id = "  ",
        anchor = XRSpatialPanelAnchor.Head(distance = 50f, offsetX = Float.NaN, offsetY = 0.25f),
        widthMeters = 99f,
        maxHeightMeters = -1f,
        billboard = XRSpatialPanelBillboard.FULL,
        movable = true,
        dpi = 99999,
      )
    val c = raw.clamped()
    assertEquals("spatial-panel", c.id)
    assertEquals(XRSpatialPanelSpec.MAX_DIMENSION_METERS, c.widthMeters, 1e-6f)
    assertEquals(XRSpatialPanelSpec.MIN_DIMENSION_METERS, c.maxHeightMeters, 1e-6f)
    assertEquals(4096, c.dpi)
    val head = c.anchor as XRSpatialPanelAnchor.Head
    assertEquals(10f, head.distance, 1e-6f)
    assertEquals(0f, head.offsetX, 1e-6f)
    assertEquals(0.25f, head.offsetY, 1e-6f)
  }

  @Test
  fun billboardQuaternionOrientsForwardTowardViewer() {
    // Panel at origin, viewer at (+2, 0.5, 0): Y-billboard rotates +Z -> +X (+90 deg yaw).
    val qY =
      XRSpatialPanelMath.computeBillboardQuaternion(
        0f, 0f, 0f, 2f, 0.5f, 0f, XRSpatialPanelBillboard.Y,
      )
    val fwdY = rotateZByQuat(qY)
    assertEquals(1f, fwdY[0], 1e-4f)
    assertEquals(0f, fwdY[1], 1e-4f)
    assertEquals(0f, fwdY[2], 1e-4f)

    // Full billboard tilts upward toward (0, 1, 1).
    val qFull =
      XRSpatialPanelMath.computeBillboardQuaternion(
        0f, 0f, 0f, 0f, 1f, 1f, XRSpatialPanelBillboard.FULL,
      )
    val fwdFull = rotateZByQuat(qFull)
    val invSqrt2 = 1f / sqrt(2f)
    assertEquals(0f, fwdFull[0], 1e-4f)
    assertEquals(invSqrt2, fwdFull[1], 1e-4f)
    assertEquals(invSqrt2, fwdFull[2], 1e-4f)

    // Capsule billboard clamps pitch to +-30 deg (sin(30 deg) == 0.5) for steep viewers.
    val qCapsule =
      XRSpatialPanelMath.computeBillboardQuaternion(
        0f, 0f, 0f, 0f, 10f, 1f, XRSpatialPanelBillboard.CAPSULE,
      )
    val fwdCapsule = rotateZByQuat(qCapsule)
    assertEquals(0f, fwdCapsule[0], 1e-4f)
    assertEquals(0.5f, fwdCapsule[1], 1e-3f)
    assertEquals(sqrt(3f) / 2f, fwdCapsule[2], 1e-3f)

    // NaN / overflow inputs never produce NaN quaternions.
    val qNan =
      XRSpatialPanelMath.computeBillboardQuaternion(
        0f, 0f, 0f, Float.NaN, 0f, 1f, XRSpatialPanelBillboard.Y,
      )
    assertTrue(qNan.all { it.isFinite() })
    assertEquals(1f, qNan[3], 1e-6f)

    val overflowWorld =
      XRSpatialPanelSpec(
        id = "overflow",
        anchor = XRSpatialPanelAnchor.World(qx = 1e20f, qy = 1e20f, qz = 1e20f, qw = 1e20f),
      ).clamped().anchor as XRSpatialPanelAnchor.World
    assertEquals(1f, overflowWorld.qw, 1e-6f)
  }

  @Test
  fun computeLocalPoseRotatesHeadOffsetByHeadOrientation() {
    val spec =
      XRSpatialPanelSpec(
        id = "head-hud",
        anchor = XRSpatialPanelAnchor.Head(distance = 2f),
        billboard = XRSpatialPanelBillboard.NONE,
      )
    // +90 deg CCW around Y turns -Z forward into -X.
    val s = sqrt(0.5f)
    val pose =
      XRSpatialPanelMath.computeLocalPose(
        spec = spec,
        headPosition = floatArrayOf(1f, 1.6f, 0f),
        headOrientation = floatArrayOf(0f, s, 0f, s),
      )
    assertEquals(-1f, pose.x, 1e-4f)
    assertEquals(1.6f, pose.y, 1e-4f)
    assertEquals(0f, pose.z, 1e-4f)
  }

  @Test
  fun computeLocalPoseTransformsNodeOffsetWhenUnparented() {
    val mat =
      floatArrayOf(
        1f, 0f, 0f, 0f,
        0f, 1f, 0f, 0f,
        0f, 0f, 1f, 0f,
        2f, 1f, -3f, 1f,
      )
    val spec =
      XRSpatialPanelSpec(
        id = "node-card",
        anchor = XRSpatialPanelAnchor.Node("Lamp", offsetY = 0.4f),
        billboard = XRSpatialPanelBillboard.NONE,
      )

    val unparented =
      XRSpatialPanelMath.computeLocalPose(spec, targetWorldMatrix = mat, parentedToTarget = false)
    assertEquals(2f, unparented.x, 1e-5f)
    assertEquals(1.4f, unparented.y, 1e-5f)
    assertEquals(-3f, unparented.z, 1e-5f)

    val parented =
      XRSpatialPanelMath.computeLocalPose(spec, targetWorldMatrix = mat, parentedToTarget = true)
    assertEquals(0f, parented.x, 1e-5f)
    assertEquals(0.4f, parented.y, 1e-5f)
    assertEquals(0f, parented.z, 1e-5f)

    // Unparented node rotated +90 deg around Y with non-uniform scale preserves rotation when billboard == NONE.
    val rotScaled =
      floatArrayOf(
        0f, 0f, -2f, 0f,
        0f, 3f, 0f, 0f,
        2f, 0f, 0f, 0f,
        1f, 0f, -2f, 1f,
      )
    val rotatedPose =
      XRSpatialPanelMath.computeLocalPose(spec, targetWorldMatrix = rotScaled, parentedToTarget = false)
    val fwd = rotateZByQuat(floatArrayOf(rotatedPose.qx, rotatedPose.qy, rotatedPose.qz, rotatedPose.qw))
    assertEquals(1f, fwd[0], 1e-4f)
    assertEquals(0f, fwd[1], 1e-4f)
    assertEquals(0f, fwd[2], 1e-4f)
  }

  @Test
  fun projectWorldPointHandlesVisibleAndBehindCamera() {
    val identity =
      floatArrayOf(
        1f, 0f, 0f, 0f,
        0f, 1f, 0f, 0f,
        0f, 0f, 1f, 0f,
        0f, 0f, 0f, 1f,
      )
    val center = XRSpatialPanelMath.projectWorldPoint(0f, 0f, 0f, identity, 800f, 600f)
    assertTrue(center.visible)
    assertEquals(400f, center.x, 1e-4f)
    assertEquals(300f, center.y, 1e-4f)

    val topRight = XRSpatialPanelMath.projectWorldPoint(1f, 1f, 0f, identity, 800f, 600f)
    assertTrue(topRight.visible)
    assertEquals(800f, topRight.x, 1e-4f)
    assertEquals(0f, topRight.y, 1e-4f)

    val behindVp =
      floatArrayOf(
        1f, 0f, 0f, 0f,
        0f, 1f, 0f, 0f,
        0f, 0f, 1f, -1f,
        0f, 0f, 0f, 0f,
      )
    val behind = XRSpatialPanelMath.projectWorldPoint(0f, 0f, 2f, behindVp, 800f, 600f)
    assertFalse(behind.visible)
  }

  @Test
  fun registryLifecycleNotifiesListenersInOrder() {
    val registry = XRSpatialPanelRegistry()
    val events = ArrayList<String>()
    registry.addListener(
      object : XRSpatialPanelListener {
        override fun onPanelMounted(spec: XRSpatialPanelSpec) {
          events.add("mount:${spec.id}:${spec.widthMeters}")
        }

        override fun onPanelUpdated(spec: XRSpatialPanelSpec) {
          events.add("update:${spec.id}:${spec.widthMeters}")
        }

        override fun onPanelUnmounted(id: String) {
          events.add("unmount:$id")
        }
      }
    )

    registry.mountPanel(
      XRSpatialPanelSpec("hud", XRSpatialPanelAnchor.Head(), widthMeters = 0.45f)
    )
    assertEquals(1, registry.panels().size)
    assertTrue(
      registry.updatePanel(
        XRSpatialPanelSpec("hud", XRSpatialPanelAnchor.Head(), widthMeters = 0.6f)
      )
    )
    assertFalse(
      registry.updatePanel(XRSpatialPanelSpec("missing", XRSpatialPanelAnchor.Head()))
    )
    assertEquals(0.6f, registry.getPanel(" hud ")!!.widthMeters, 1e-6f)
    assertTrue(registry.unmountPanel(" hud "))
    assertFalse(registry.unmountPanel("hud"))
    assertNull(registry.getPanel("hud"))
    assertEquals(listOf("mount:hud:0.45", "update:hud:0.6", "unmount:hud"), events)
  }

  @Test
  fun fitPanelHeightMetersMatchesAspectAndClamps() {
    assertEquals(
      0.24f,
      XRSpatialPanelMath.fitPanelHeightMeters(0.48f, 0.60f, 480f, 240f),
      1e-5f,
    )
    assertEquals(
      0.60f,
      XRSpatialPanelMath.fitPanelHeightMeters(0.48f, 0.60f, 400f, 1200f),
      1e-5f,
    )
    assertEquals(
      XRSpatialPanelSpec.MIN_DIMENSION_METERS,
      XRSpatialPanelMath.fitPanelHeightMeters(0.48f, 0.60f, 480f, 10f),
      1e-5f,
    )
    assertEquals(
      0.60f,
      XRSpatialPanelMath.fitPanelHeightMeters(0.48f, 0.60f, 0f, 200f),
      1e-5f,
    )
  }

  private fun rotateZByQuat(q: FloatArray): FloatArray {
    val x = q[0]; val y = q[1]; val z = q[2]; val w = q[3]
    // Rotate (0, 0, 1) by unit quaternion (x, y, z, w).
    val rx = 2f * (x * z + w * y)
    val ry = 2f * (y * z - w * x)
    val rz = 1f - 2f * (x * x + y * y)
    return floatArrayOf(rx, ry, rz)
  }
}
