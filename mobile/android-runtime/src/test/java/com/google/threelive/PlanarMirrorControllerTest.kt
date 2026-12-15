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

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.tan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanarMirrorControllerTest {
  private fun mul4(a: DoubleArray, b: DoubleArray): DoubleArray {
    val out = DoubleArray(16)
    for (c in 0..3) {
      for (r in 0..3) {
        var s = 0.0
        for (k in 0..3) {
          s += a[k * 4 + r] * b[c * 4 + k]
        }
        out[c * 4 + r] = s
      }
    }
    return out
  }

  private fun transformPoint(m: DoubleArray, x: Double, y: Double, z: Double): DoubleArray =
    doubleArrayOf(
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14],
      m[3] * x + m[7] * y + m[11] * z + m[15],
    )

  @Test
  fun parsePlanarMirror_defaultsAndClamping() {
    assertNull(XRLiveSceneCoreHelper.parsePlanarMirror(false))
    assertNull(XRLiveSceneCoreHelper.parsePlanarMirror(mapOf("enabled" to false)))

    val def = XRLiveSceneCoreHelper.parsePlanarMirror(true)
    assertNotNull(def)
    assertEquals(512, def!!.resolution)
    assertEquals(0.04, def.roughness, 1e-6)
    assertEquals(8.0, def.maxDistance, 1e-6)
    assertEquals(listOf(0.0, 0.0, 1.0), def.normal)
    assertEquals("#ffffff", def.tint)
    assertEquals(4, def.samples)
    assertEquals(0.003, def.clipBias, 1e-6)

    val custom =
      XRLiveSceneCoreHelper.parsePlanarMirror(
        mapOf(
          "resolution" to 9999,
          "roughness" to -0.5,
          "maxDistance" to 500.0,
          "normal" to listOf(0.0, 3.0, 4.0),
          "tint" to "#E8F0FF",
          "samples" to 16,
          "clipBias" to 0.5,
        )
      )
    assertNotNull(custom)
    assertEquals(2048, custom!!.resolution)
    assertEquals(0.0, custom.roughness, 1e-6)
    assertEquals(100.0, custom.maxDistance, 1e-6)
    assertEquals(0.6, custom.normal[1], 1e-6)
    assertEquals(0.8, custom.normal[2], 1e-6)
    assertEquals("#e8f0ff", custom.tint)
    assertEquals(8, custom.samples)
    assertEquals(0.1, custom.clipBias, 1e-6)
  }

  @Test
  fun householderReflection_andObliqueClipPlane() {
    val pt = doubleArrayOf(1.5, 0.5, -2.0)
    val n = doubleArrayOf(0.6, 0.0, 0.8)
    val r = PlanarMirrorController.buildReflectionMatrix(pt, n)
    val rr = mul4(r, r)
    for (c in 0..3) {
      for (row in 0..3) {
        val expected = if (c == row) 1.0 else 0.0
        assertEquals(expected, rr[c * 4 + row], 1e-5)
      }
    }

    val mirrorPt = doubleArrayOf(0.0, 1.0, 0.0)
    val mirrorN = doubleArrayOf(0.0, 0.0, 1.0)
    val pose =
      PlanarMirrorController.computeReflectedCameraTransform(
        cameraPosition = doubleArrayOf(0.5, 1.5, 2.0),
        cameraForward = doubleArrayOf(0.0, 0.0, -1.0),
        cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
        planePoint = mirrorPt,
        planeNormal = mirrorN,
      )
    assertEquals(-2.0, pose.position[2], 1e-6)
    assertEquals(-1.0, pose.target[2], 1e-6)

    val view = PlanarMirrorController.makeLookAtViewMatrix(pose.position, pose.target, pose.up)
    val nNear = 0.1
    val nFar = 100.0
    val f = 1.0 / tan(PI / 6.0)
    // Filament / Vulkan [0, 1] perspective projection
    val proj01 =
      doubleArrayOf(
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        -nFar / (nFar - nNear),
        -1.0,
        0.0,
        0.0,
        (-nFar * nNear) / (nFar - nNear),
        0.0,
      )
    val ob01 =
      PlanarMirrorController.applyObliqueClipPlane(
        projection = proj01,
        view = view,
        planePoint = mirrorPt,
        planeNormal = mirrorN,
        clipBias = 0.0,
        depthZeroToOne = true,
      )
    val vp01 = mul4(ob01, view)
    val onPlane = transformPoint(vp01, 0.2, 1.2, 0.0)
    assertTrue(abs(onPlane[2] / onPlane[3]) < 1e-4)
    val behind = transformPoint(vp01, 0.2, 1.2, -0.5)
    assertTrue(behind[2] / behind[3] < 0.0)
    val inFront = transformPoint(vp01, 0.2, 1.2, 1.5)
    assertTrue(inFront[2] / inFront[3] > 0.0 && inFront[2] / inFront[3] < 1.0)
  }

  @Test
  fun controller_dormantAndPmremFallback() {
    val ctrl = PlanarMirrorController()
    assertTrue(ctrl.isDormant)
    val id =
      doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
    assertTrue(
      ctrl
        .evaluateFrame(
          doubleArrayOf(0.0, 1.0, 2.0),
          doubleArrayOf(0.0, 0.0, -1.0),
          doubleArrayOf(0.0, 1.0, 0.0),
          id,
        )
        .isEmpty()
    )

    val opts = XRPlanarMirrorTrait(resolution = 512, roughness = 0.04, maxDistance = 6.0)
    ctrl.register(
      listOf(
        PlanarMirrorSurface(
          id = "VanityMirror",
          options = opts,
          worldCenter = doubleArrayOf(0.0, 1.0, 0.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
        )
      )
    )
    assertFalse(ctrl.isDormant)

    val f = 1.0 / tan(PI / 6.0)
    val proj01 =
      doubleArrayOf(
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        -100.0 / 99.9,
        -1.0,
        0.0,
        0.0,
        -10.0 / 99.9,
        0.0,
      )

    val active =
      ctrl.evaluateFrame(
        doubleArrayOf(0.0, 1.0, 2.0),
        doubleArrayOf(0.0, 0.0, -1.0),
        doubleArrayOf(0.0, 1.0, 0.0),
        proj01,
      )
    assertEquals(1, active.size)
    assertTrue(active[0].gate.active)
    assertNotNull(active[0].obliqueProjection)

    val far =
      ctrl.evaluateFrame(
        doubleArrayOf(0.0, 1.0, 10.0),
        doubleArrayOf(0.0, 0.0, -1.0),
        doubleArrayOf(0.0, 1.0, 0.0),
        proj01,
      )
    assertFalse(far[0].gate.active)
    assertEquals(PlanarMirrorFallbackReason.OUT_OF_RANGE, far[0].gate.fallbackReason)

    val stereo =
      ctrl.evaluateFrame(
        doubleArrayOf(0.0, 1.0, 2.0),
        doubleArrayOf(0.0, 0.0, -1.0),
        doubleArrayOf(0.0, 1.0, 0.0),
        proj01,
        isStereoXR = true,
      )
    assertFalse(stereo[0].gate.active)
    assertEquals(PlanarMirrorFallbackReason.XR_STEREO, stereo[0].gate.fallbackReason)

    // Audit regressions: NaN gate -> DEGENERATE, negative dotCQ -> no inversion, 8-mirror cap,
    // value-equality on DoubleArray data classes, and glTF JSON / ANDROID_xr_scenecore parsing.
    val nanGate =
      PlanarMirrorController.evaluateGate(
        doubleArrayOf(Double.NaN, 1.0, 2.0),
        doubleArrayOf(0.0, 1.0, 0.0),
        doubleArrayOf(0.0, 0.0, 1.0),
        opts,
      )
    assertFalse(nanGate.active)
    assertEquals(PlanarMirrorFallbackReason.DEGENERATE, nanGate.fallbackReason)

    val awayView =
      PlanarMirrorController.makeLookAtViewMatrix(
        doubleArrayOf(0.0, 1.0, 2.0),
        doubleArrayOf(0.0, 1.0, 10.0),
        doubleArrayOf(0.0, 1.0, 0.0),
      )
    val obAway =
      PlanarMirrorController.applyObliqueClipPlane(
        projection = proj01,
        view = awayView,
        planePoint = doubleArrayOf(0.0, 1.0, 0.0),
        planeNormal = doubleArrayOf(0.0, 0.0, 1.0),
        clipBias = 0.003,
        depthZeroToOne = true,
      )
    assertTrue(obAway.contentEquals(proj01))

    val poseA =
      PlanarMirrorReflectedPose(
        doubleArrayOf(1.0, 2.0, 3.0),
        doubleArrayOf(0.0, 0.0, 0.0),
        doubleArrayOf(0.0, 1.0, 0.0),
      )
    val poseB =
      PlanarMirrorReflectedPose(
        doubleArrayOf(1.0, 2.0, 3.0),
        doubleArrayOf(0.0, 0.0, 0.0),
        doubleArrayOf(0.0, 1.0, 0.0),
      )
    assertEquals(poseA, poseB)
    assertEquals(poseA.hashCode(), poseB.hashCode())

    val gltfJson =
      """{"nodes":[{"name":"BathMirror","extensions":{"ANDROID_xr_scenecore":{"planarMirror":{"resolution":256,"maxDistance":7.0}}}}]}"""
    val traits = XRLiveSceneCoreHelper.parseNodeTraitsFromGltfJson(gltfJson)
    assertEquals(1, traits.size)
    assertEquals(256, traits[0].planarMirror?.resolution)
    assertEquals(7.0, traits[0].planarMirror?.maxDistance ?: 0.0, 1e-6)

    val many =
      (0 until 12).map { i ->
        PlanarMirrorSurface(
          id = "M$i",
          options = opts,
          worldCenter = doubleArrayOf(0.0, 1.0, 0.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
        )
      }
    ctrl.register(many)
    assertEquals(PlanarMirrorController.MAX_MIRRORS_PER_SCENE, ctrl.mirrorCount)
  }

  @Test
  fun kooimaProjection_dirtyCache_andMaxBounces() {
    val parsed =
      XRLiveSceneCoreHelper.parsePlanarMirror(
        mapOf(
          "resolution" to 256,
          "maxDistance" to 10.0,
          "maxBounces" to 2,
          "dirtyThreshold" to 0.01,
          "anisotropy" to 8,
        )
      )
    assertNotNull(parsed)
    assertEquals(2, parsed!!.maxBounces)
    assertEquals(0.01, parsed.dirtyThreshold, 1e-6)
    assertEquals(8, parsed.anisotropy)

    val pa = doubleArrayOf(-1.0, 0.0, 0.0)
    val pb = doubleArrayOf(1.0, 0.0, 0.0)
    val pc = doubleArrayOf(-1.0, 2.0, 0.0)
    val eye = doubleArrayOf(0.2, 1.0, 3.0)
    val kooima =
      PlanarMirrorController.computeKooimaMirrorCamera(
        eyePosition = eye,
        pa = pa,
        pb = pb,
        pc = pc,
        clipBias = 0.003,
        far = 100.0,
        depthZeroToOne = true,
      )
    assertNotNull(kooima)
    assertEquals(-3.0, kooima!!.eye[2], 1e-6)
    assertEquals(3.003, kooima.near, 1e-5)

    val uvA = transformPoint(kooima.textureMatrix, pa[0], pa[1], pa[2])
    assertEquals(1.0, uvA[0] / uvA[3], 1e-5)
    assertEquals(0.0, uvA[1] / uvA[3], 1e-5)
    val uvC = transformPoint(kooima.textureMatrix, pc[0], pc[1], pc[2])
    assertEquals(1.0, uvC[0] / uvC[3], 1e-5)
    assertEquals(1.0, uvC[1] / uvC[3], 1e-5)

    assertNull(
      PlanarMirrorController.computeKooimaMirrorCamera(
        eyePosition = doubleArrayOf(0.0, 1.0, -1.0),
        pa = pa,
        pb = pb,
        pc = pc,
      )
    )

    val opts =
      XRPlanarMirrorTrait(
        resolution = 256,
        roughness = 0.04,
        maxDistance = 10.0,
        maxBounces = 2,
        dirtyThreshold = 0.01,
        anisotropy = 4,
      )
    val ctrl = PlanarMirrorController()
    ctrl.register(
      listOf(
        PlanarMirrorSurface(
          id = "MirrorA",
          options = opts,
          worldCenter = doubleArrayOf(0.0, 1.0, -2.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          quad =
            PlanarMirrorQuad(
              pa = doubleArrayOf(-1.0, 0.0, -2.0),
              pb = doubleArrayOf(1.0, 0.0, -2.0),
              pc = doubleArrayOf(-1.0, 2.0, -2.0),
            ),
        ),
        PlanarMirrorSurface(
          id = "MirrorB",
          options = opts,
          worldCenter = doubleArrayOf(0.0, 1.0, 2.0),
          worldNormal = doubleArrayOf(0.0, 0.0, -1.0),
          quad =
            PlanarMirrorQuad(
              pa = doubleArrayOf(1.0, 0.0, 2.0),
              pb = doubleArrayOf(-1.0, 0.0, 2.0),
              pc = doubleArrayOf(1.0, 2.0, 2.0),
            ),
        ),
      )
    )

    val f = 1.0 / tan(PI / 6.0)
    val proj01 =
      doubleArrayOf(
        f, 0.0, 0.0, 0.0,
        0.0, f, 0.0, 0.0,
        0.0, 0.0, -100.0 / 99.9, -1.0,
        0.0, 0.0, -10.0 / 99.9, 0.0,
      )

    val frame1 =
      ctrl.evaluateFrame(
        cameraPosition = doubleArrayOf(0.0, 1.0, 0.0),
        cameraForward = doubleArrayOf(0.0, 0.0, -1.0),
        cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
        projection = proj01,
      )
    assertEquals(4, frame1.size)
    assertEquals(2, ctrl.lastActiveCount)
    assertEquals(4, ctrl.lastRenderedCount)
    assertEquals(1, frame1[0].passIndex)
    assertEquals(PlanarMirrorSiblingMode.PMREM_FALLBACK, frame1[0].siblingMode)
    assertTrue(frame1[0].shouldRedraw)
    assertEquals(2, frame1[2].passIndex)
    assertEquals(PlanarMirrorSiblingMode.PASS1_REFLECTION, frame1[2].siblingMode)
    assertTrue(frame1[2].shouldRedraw)

    // Rotation only -> dirty cache hit (0 redraws)
    val frame2 =
      ctrl.evaluateFrame(
        cameraPosition = doubleArrayOf(0.0, 1.0, 0.0),
        cameraForward = doubleArrayOf(0.3, 0.0, -0.95),
        cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
        projection = proj01,
      )
    assertEquals(2, ctrl.lastActiveCount)
    assertEquals(0, ctrl.lastRenderedCount)
    assertTrue(frame2.all { !it.shouldRedraw })

    // Explicit invalidate() forces redraw
    ctrl.invalidate()
    ctrl.evaluateFrame(
      cameraPosition = doubleArrayOf(0.0, 1.0, 0.0),
      cameraForward = doubleArrayOf(0.3, 0.0, -0.95),
      cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
      projection = proj01,
    )
    assertEquals(4, ctrl.lastRenderedCount)

    // Clamping of v2 fields + PlanarMirrorQuad value equality + dirtyThreshold = 0 always redraws
    val clamped =
      XRLiveSceneCoreHelper.parsePlanarMirror(
        mapOf("maxBounces" to 9, "dirtyThreshold" to 2.0, "anisotropy" to 64)
      )!!
    assertEquals(2, clamped.maxBounces)
    assertEquals(0.5, clamped.dirtyThreshold, 1e-6)
    assertEquals(16, clamped.anisotropy)

    val q1 = PlanarMirrorQuad(doubleArrayOf(-1.0, 0.0, 0.0), doubleArrayOf(1.0, 0.0, 0.0), doubleArrayOf(-1.0, 2.0, 0.0))
    val q2 = PlanarMirrorQuad(doubleArrayOf(-1.0, 0.0, 0.0), doubleArrayOf(1.0, 0.0, 0.0), doubleArrayOf(-1.0, 2.0, 0.0))
    assertEquals(q1, q2)
    assertEquals(q1.hashCode(), q2.hashCode())

    val ctrlZero = PlanarMirrorController()
    ctrlZero.register(
      listOf(
        PlanarMirrorSurface(
          id = "InactiveFirst",
          options = opts,
          worldCenter = doubleArrayOf(0.0, 1.0, -2.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          visible = false,
        ),
        PlanarMirrorSurface(
          id = "ActiveZero",
          options = XRPlanarMirrorTrait(dirtyThreshold = 0.0, maxDistance = 10.0),
          worldCenter = doubleArrayOf(0.0, 1.0, -2.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          quad = q1,
        ),
      )
    )
    ctrlZero.evaluateFrame(doubleArrayOf(0.0, 1.0, 0.0), doubleArrayOf(0.0, 0.0, -1.0), doubleArrayOf(0.0, 1.0, 0.0), proj01)
    assertEquals(1, ctrlZero.lastRenderedCount)
    ctrlZero.evaluateFrame(doubleArrayOf(0.0, 1.0, 0.0), doubleArrayOf(0.0, 0.0, -1.0), doubleArrayOf(0.0, 1.0, 0.0), proj01)
    assertEquals(1, ctrlZero.lastRenderedCount)
  }
}
