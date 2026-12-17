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

import java.nio.ByteBuffer
import java.nio.ByteOrder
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
    assertEquals(2, frame1.size)
    assertEquals(2, ctrl.lastActiveCount)
    assertEquals(4, ctrl.lastRenderedCount)
    assertEquals(2, frame1[0].passIndex)
    assertEquals(PlanarMirrorSiblingMode.DEPTH2_REFLECTED, frame1[0].siblingMode)
    assertTrue(frame1[0].shouldRedraw)
    assertEquals(1, frame1[0].depth2SiblingPasses.size)
    assertEquals("MirrorB", frame1[0].depth2SiblingPasses[0].siblingId)
    assertEquals(8.0, frame1[0].depth2SiblingPasses[0].kooimaCamera!!.eye[2], 1e-5)
    assertEquals(2, frame1[1].passIndex)
    assertEquals(PlanarMirrorSiblingMode.DEPTH2_REFLECTED, frame1[1].siblingMode)
    assertEquals(-8.0, frame1[1].depth2SiblingPasses[0].kooimaCamera!!.eye[2], 1e-5)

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

  @Test
  fun testAspectSizingLruEvictionPerpendicularDepth2AndFallbackColor() {
    // Aspect-matched sizing (~45% VRAM savings on 0.6x1.1 medicine cabinet)
    val vanitySz = PlanarMirrorController.computeRenderTargetSize(512, 1.8, 0.9)
    assertEquals(512, vanitySz[0])
    assertEquals(256, vanitySz[1])
    val cabSz = PlanarMirrorController.computeRenderTargetSize(512, 0.6, 1.1)
    assertEquals(280, cabSz[0])
    assertEquals(512, cabSz[1])
    val stripSz = PlanarMirrorController.computeRenderTargetSize(512, 4.0, 0.1)
    assertEquals(64, stripSz[1])
    val halfCab = PlanarMirrorController.halveRenderTargetSize(280, 512)
    assertEquals(140, halfCab[0])
    assertEquals(256, halfCab[1])
    val sqBytes = PlanarMirrorController.estimateRenderTargetBytes(512, 512, 4)
    val cabBytes = PlanarMirrorController.estimateRenderTargetBytes(280, 512, 4)
    assertTrue(cabBytes < sqBytes * 0.56)

    // 4-bathroom multi-room LRU tour under 64 MiB -> ADU Bath never starves or degrades
    val f = 1.0 / tan(PI / 6.0)
    val proj01 =
      doubleArrayOf(
        f, 0.0, 0.0, 0.0,
        0.0, f, 0.0, 0.0,
        0.0, 0.0, -100.0 / 99.9, -1.0,
        0.0, 0.0, -10.0 / 99.9, 0.0,
      )
    val roomOpts =
      XRPlanarMirrorTrait(resolution = 512, roughness = 0.03, maxDistance = 5.0, samples = 4, maxBounces = 2)
    val houseSurfaces = ArrayList<PlanarMirrorSurface>()
    for (r in 0 until 4) {
      val rx = (r * 20).toDouble()
      houseSurfaces.add(
        PlanarMirrorSurface(
          id = "Bath${r}_A",
          options = roomOpts,
          worldCenter = doubleArrayOf(rx, 1.2, -1.5),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          quad =
            PlanarMirrorQuad(
              pa = doubleArrayOf(rx - 0.5, 0.7, -1.5),
              pb = doubleArrayOf(rx + 0.5, 0.7, -1.5),
              pc = doubleArrayOf(rx - 0.5, 1.7, -1.5),
            ),
        )
      )
      houseSurfaces.add(
        PlanarMirrorSurface(
          id = "Bath${r}_B",
          options = roomOpts,
          worldCenter = doubleArrayOf(rx, 1.2, 1.5),
          worldNormal = doubleArrayOf(0.0, 0.0, -1.0),
          quad =
            PlanarMirrorQuad(
              pa = doubleArrayOf(rx + 0.5, 0.7, 1.5),
              pb = doubleArrayOf(rx - 0.5, 0.7, 1.5),
              pc = doubleArrayOf(rx + 0.5, 1.7, 1.5),
            ),
        )
      )
    }
    val tourCtrl = PlanarMirrorController()
    tourCtrl.register(houseSurfaces)
    for (r in listOf(0, 1, 2, 3, 0)) {
      val rx = (r * 20).toDouble()
      val states =
        tourCtrl.evaluateFrame(
          cameraPosition = doubleArrayOf(rx, 1.2, 0.0),
          cameraForward = doubleArrayOf(0.0, 0.0, -1.0),
          cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
          projection = proj01,
        )
      assertEquals(2, tourCtrl.lastActiveCount)
      assertEquals(4, tourCtrl.lastRenderedCount)
      assertTrue(tourCtrl.vramUsageBytes <= tourCtrl.maxVramBytes)
      val active = states.filter { it.gate.active }
      assertEquals(2, active.size)
      for (st in active) {
        assertEquals(512, st.targetSize?.width)
        assertEquals(512, st.targetSize?.height)
        assertEquals(4, st.targetSize?.samples)
        assertEquals(false, st.targetSize?.degraded)
      }
    }
    assertTrue(tourCtrl.evictionCount >= 6)
    tourCtrl.evaluateFrame(
      cameraPosition = doubleArrayOf(0.0, 1.2, 100.0),
      cameraForward = doubleArrayOf(0.0, 0.0, -1.0),
      cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
      projection = proj01,
    )
    // 4 RTs fit in 64 MiB (3 primaries + 1 shared scratch), so 3 primary mirror IDs are released.
    assertEquals(3, tourCtrl.releaseInactiveTargets().size)
    assertEquals(0, tourCtrl.vramUsageBytes)

    // 90-degree perpendicular vanity + medicine cabinet + coplanar culling + fallbackColor
    val qVanity =
      PlanarMirrorQuad(doubleArrayOf(0.0, 0.8, 0.0), doubleArrayOf(1.8, 0.8, 0.0), doubleArrayOf(0.0, 1.7, 0.0))
    val qCabinet =
      PlanarMirrorQuad(doubleArrayOf(0.0, 0.7, 0.7), doubleArrayOf(0.0, 0.7, 0.1), doubleArrayOf(0.0, 1.8, 0.7))
    val qCoplanar =
      PlanarMirrorQuad(doubleArrayOf(2.5, 0.8, 0.0), doubleArrayOf(3.5, 0.8, 0.0), doubleArrayOf(2.5, 1.7, 0.0))
    val perpCtrl = PlanarMirrorController()
    perpCtrl.register(
      listOf(
        PlanarMirrorSurface(
          id = "Vanity",
          options = XRPlanarMirrorTrait(resolution = 512, maxDistance = 10.0, maxBounces = 2, fallbackColor = "#d8d3ca"),
          worldCenter = doubleArrayOf(0.9, 1.25, 0.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          quad = qVanity,
        ),
        PlanarMirrorSurface(
          id = "Cabinet",
          options = XRPlanarMirrorTrait(resolution = 512, maxDistance = 10.0, maxBounces = 2),
          worldCenter = doubleArrayOf(0.0, 1.25, 0.4),
          worldNormal = doubleArrayOf(1.0, 0.0, 0.0),
          quad = qCabinet,
        ),
        PlanarMirrorSurface(
          id = "Coplanar",
          options = XRPlanarMirrorTrait(resolution = 256, maxDistance = 10.0, maxBounces = 2),
          worldCenter = doubleArrayOf(3.0, 1.25, 0.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          quad = qCoplanar,
        ),
      )
    )
    val pStates =
      perpCtrl.evaluateFrame(
        cameraPosition = doubleArrayOf(1.0, 1.25, 1.2),
        cameraForward = doubleArrayOf(-0.5, 0.0, -0.86),
        cameraUp = doubleArrayOf(0.0, 1.0, 0.0),
        projection = proj01,
      )
    assertEquals(512, pStates[0].targetSize?.width)
    assertEquals(256, pStates[0].targetSize?.height)
    assertEquals(280, pStates[1].targetSize?.width)
    assertEquals(512, pStates[1].targetSize?.height)
    assertEquals(1, pStates[0].depth2SiblingPasses.size)
    val d2 = pStates[0].depth2SiblingPasses[0]
    assertEquals("Cabinet", d2.siblingId)
    assertEquals(PlanarMirrorSiblingMode.NEUTRAL_COLOR, d2.fallbackMode)
    assertEquals("#d8d3ca", d2.fallbackColor)
    assertEquals(-1.0, d2.kooimaCamera!!.eye[0], 1e-6)
    assertEquals(1.25, d2.kooimaCamera!!.eye[1], 1e-6)
    assertEquals(-1.2, d2.kooimaCamera!!.eye[2], 1e-6)

    // fallbackColor parsing
    val parsedFb = XRLiveSceneCoreHelper.parsePlanarMirror(mapOf("fallbackColor" to "#D8D3CA"))
    assertEquals("#d8d3ca", parsedFb?.fallbackColor)
    val parsedBad = XRLiveSceneCoreHelper.parsePlanarMirror(mapOf("fallbackColor" to "not-hex"))
    assertNull(parsedBad?.fallbackColor)
  }

  @Test
  fun acceleratedOcclusion_bvhDirtyCacheLastBlockerAndFallback() {
    val parsedOcc = XRLiveSceneCoreHelper.parsePlanarMirror(mapOf("occlusionCheck" to true))
    assertEquals(true, parsedOcc?.occlusionCheck)
    val parsedDef = XRLiveSceneCoreHelper.parsePlanarMirror(mapOf("resolution" to 256))
    assertEquals(false, parsedDef?.occlusionCheck)

    fun makeTrans(x: Double, y: Double, z: Double) = doubleArrayOf(
      1.0, 0.0, 0.0, 0.0,
      0.0, 1.0, 0.0, 0.0,
      0.0, 0.0, 1.0, 0.0,
      x, y, z, 1.0,
    )
    fun makeQuad(w: Float, h: Float, slots: IntArray? = null): PlanarMirrorOcclusionBvh {
      val hw = 0.5f * w; val hh = 0.5f * h
      return PlanarMirrorOcclusionBvh(
        floatArrayOf(-hw, -hh, 0f, hw, -hh, 0f, hw, hh, 0f, -hw, hh, 0f),
        intArrayOf(0, 1, 2, 0, 2, 3),
        slots,
      )
    }
    fun makeGrid(nx: Int, ny: Int, w: Float, h: Float): PlanarMirrorOcclusionBvh {
      val pos = FloatArray((nx + 1) * (ny + 1) * 3)
      var pi = 0
      for (j in 0..ny) {
        val y = (j.toFloat() / ny - 0.5f) * h
        for (i in 0..nx) {
          pos[pi++] = (i.toFloat() / nx - 0.5f) * w
          pos[pi++] = y
          pos[pi++] = 0f
        }
      }
      val idx = IntArray(nx * ny * 6)
      var ii = 0
      for (j in 0 until ny) {
        for (i in 0 until nx) {
          val a = j * (nx + 1) + i
          val b = a + 1; val c = a + nx + 1; val d = c + 1
          idx[ii++] = a; idx[ii++] = b; idx[ii++] = d
          idx[ii++] = a; idx[ii++] = d; idx[ii++] = c
        }
      }
      return PlanarMirrorOcclusionBvh(pos, idx)
    }

    val meshes = ArrayList<PlanarMirrorOccluderMesh>(202)
    val small = makeQuad(0.5f, 0.5f)
    for (i in 0 until 200) {
      meshes.add(PlanarMirrorOccluderMesh("prop_$i", small, makeTrans(20.0 + (i % 20) * 2.0, 1.5, -10.0 + (i / 20) * 2.0)))
    }
    meshes.add(PlanarMirrorOccluderMesh("bath", makeQuad(2f, 2f), makeTrans(0.0, 1.5, 0.0)))
    val denseWall = makeGrid(50, 50, 20f, 8f)
    assertEquals(5000, denseWall.triCount)
    assertTrue(denseWall.nodeCount > 100)
    meshes.add(PlanarMirrorOccluderMesh("Batch_Wall", denseWall, makeTrans(0.0, 1.5, 2.0)))

    val occ = PlanarMirrorOcclusionIndex()
    occ.setOccluders(meshes)
    val quad = PlanarMirrorQuad(
      doubleArrayOf(-1.0, 0.5, 0.0),
      doubleArrayOf(1.0, 0.5, 0.0),
      doubleArrayOf(-1.0, 2.5, 0.0),
    )
    val ctrl = PlanarMirrorController()
    ctrl.register(
      listOf(
        PlanarMirrorSurface(
          id = "bath",
          options = XRPlanarMirrorTrait(resolution = 256, maxDistance = 12.0, dirtyThreshold = 0.005, occlusionCheck = true),
          worldCenter = doubleArrayOf(0.0, 1.5, 0.0),
          worldNormal = doubleArrayOf(0.0, 0.0, 1.0),
          visible = true,
          quad = quad,
        ),
      ),
    )
    val proj = makeTrans(0.0, 0.0, 0.0)
    val fwd = doubleArrayOf(0.0, 0.0, -1.0)
    val up = doubleArrayOf(0.0, 1.0, 0.0)

    // Cold frame: occluded with SAH BLAS + TLAS.
    val p1 = ctrl.evaluateFrame(doubleArrayOf(0.0, 1.5, 4.0), fwd, up, proj, occlusionIndex = occ)
    assertFalse(p1[0].gate.active)
    assertEquals(PlanarMirrorFallbackReason.OCCLUDED, p1[0].gate.fallbackReason)
    val s1 = occ.stats
    assertEquals(1, s1.tlasBuilds)
    assertEquals(5, s1.raysCast)
    assertTrue(s1.blockerHits >= 4)
    assertTrue(s1.triTests < 250)

    // Sub-threshold move -> dirty cache hit, 0 rays cast.
    ctrl.evaluateFrame(doubleArrayOf(0.002, 1.5, 4.0), fwd, up, proj, occlusionIndex = occ)
    val s2 = occ.stats
    assertEquals(1, s2.cacheHits)
    assertEquals(s1.raysCast, s2.raysCast)

    // Drag past threshold -> all 5 rays hit cached per-ray blocker in 1 mesh test each.
    val p3 = ctrl.evaluateFrame(doubleArrayOf(0.3, 1.5, 4.0), fwd, up, proj, occlusionIndex = occ)
    assertEquals(PlanarMirrorFallbackReason.OCCLUDED, p3[0].gate.fallbackReason)
    val s3 = occ.stats
    assertEquals(5, s3.blockerHits - s2.blockerHits)
    assertEquals(5, s3.meshTests - s2.meshTests)

    // Hiding wall restores live mirror at identical eye position.
    occ.setOccluderVisible("Batch_Wall", false)
    val p4 = ctrl.evaluateFrame(doubleArrayOf(0.3, 1.5, 4.0), fwd, up, proj, occlusionIndex = occ)
    assertTrue(p4[0].gate.active)
    assertNull(p4[0].gate.fallbackReason)

    // Multi-material slot flip + last-open-ray early exit + cull modes.
    val win = PlanarMirrorOccluderMesh(
      id = "win",
      bvh = makeQuad(6f, 4f, intArrayOf(0, 1)),
      worldMatrix = makeTrans(0.0, 1.5, 2.0),
      materialSlots = listOf(
        PlanarMirrorOccluderSlot(opaque = false, cullMode = PlanarMirrorOccluderCullMode.FRONT),
        PlanarMirrorOccluderSlot(opaque = true, cullMode = PlanarMirrorOccluderCullMode.FRONT),
      ),
    )
    occ.setOccluders(listOf(win))
    val center = doubleArrayOf(0.0, 1.5, 0.0)
    assertFalse(occ.isMirrorOccluded("bath", doubleArrayOf(0.0, 1.5, 4.0), center, quad))
    val rBefore = occ.stats.raysCast
    assertFalse(occ.isMirrorOccluded("bath", doubleArrayOf(0.05, 1.5, 4.0), center, quad))
    assertEquals(1, occ.stats.raysCast - rBefore)
    occ.setOccluderMaterialSlot("win", 0, PlanarMirrorOccluderSlot(opaque = true, cullMode = PlanarMirrorOccluderCullMode.BACK))
    assertFalse(occ.isMirrorOccluded("bath", doubleArrayOf(0.05, 1.5, 4.0), center, quad))
    occ.setOccluderMaterialSlot("win", 0, PlanarMirrorOccluderSlot(opaque = true, cullMode = PlanarMirrorOccluderCullMode.DOUBLE))
    assertTrue(occ.isMirrorOccluded("bath", doubleArrayOf(0.05, 1.5, 4.0), center, quad))
  }

  @Test
  fun ancestorNoOcclusionAndInstancedFoliageGuard() {
    val floats =
      floatArrayOf(
        -3f, -2f, 0f,
        3f, -2f, 0f,
        3f, 2f, 0f,
        -3f, -2f, 0f,
        3f, 2f, 0f,
        -3f, 2f, 0f,
      )
    val bb = ByteBuffer.allocate(floats.size * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (f in floats) bb.putFloat(f)
    val bin = bb.array()
    val byteLen = bin.size
    val gltfJson =
      """{
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 4, 5, 6] }],
        "buffers": [{ "byteLength": $byteLen }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": $byteLen }],
        "accessors": [
          { "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3", "min": [-3, -2, 0], "max": [3, 2, 0] },
          { "componentType": 5126, "count": 4, "type": "VEC3" },
          { "componentType": 5126, "count": 120, "type": "VEC3" }
        ],
        "materials": [
          { "name": "OpaqueWall", "alphaMode": "OPAQUE" },
          { "name": "LeafMask", "alphaMode": "MASK", "alphaCutoff": 0.5 },
          { "name": "LeafBlend", "alphaMode": "BLEND" }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] },
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 1 }] },
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 2 }] }
        ],
        "nodes": [
          { "name": "TreeGroup", "extras": { "xr": { "noOcclusion": true } }, "children": [1, 3] },
          { "name": "SubGroup", "children": [2] },
          { "name": "InheritedCanopy", "mesh": 0, "translation": [0, 1.5, 2] },
          { "name": "SolidOverrideWall", "mesh": 0, "translation": [0, 1.5, 2], "extras": { "noOcclusion": false } },
          { "name": "InstancedMaskLeaves", "mesh": 1, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } } },
          { "name": "InstancedBlendLeaves", "mesh": 2, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } } },
          { "name": "DenseInstancedSprigs", "mesh": 0, "translation": [0, 1.5, 2], "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 2 } } } }
        ]
      }"""

    val index = GltfSceneIndex(gltfJson, bin)
    val session = XRLiveRuntimeSession(gltfJson)

    // Ancestor noOcclusion inheritance & child explicit false override on both GltfSceneIndex & Session.
    assertTrue(index.isNodeNoOcclusion(0))
    assertTrue(index.isNodeNoOcclusion(2))
    assertFalse(index.isNodeNoOcclusion(3))
    assertTrue(session.isNodeNoOcclusion(0))
    assertTrue(session.isNodeNoOcclusion(2))
    assertFalse(session.isNodeNoOcclusion(3))

    // Instanced foliage guards (MASK, BLEND, and dense > 64).
    assertFalse(index.isNodeInstancedFoliage(2))
    assertTrue(index.isNodeInstancedFoliage(4))
    assertTrue(index.isNodeInstancedFoliage(5))
    assertTrue(index.isNodeInstancedFoliage(6))
    assertFalse(session.isNodeInstancedFoliage(2))
    assertTrue(session.isNodeInstancedFoliage(4))
    assertTrue(session.isNodeInstancedFoliage(5))
    assertTrue(session.isNodeInstancedFoliage(6))

    val quad =
      PlanarMirrorQuad(
        pa = doubleArrayOf(-1.0, 0.5, 0.0),
        pb = doubleArrayOf(1.0, 0.5, 0.0),
        pc = doubleArrayOf(-1.0, 2.5, 0.0),
      )
    val eye = doubleArrayOf(0.0, 1.5, 4.0)
    val center = doubleArrayOf(0.0, 1.5, 0.0)

    val occ = PlanarMirrorOcclusionIndex()
    val loadedCount = occ.loadOccludersFromSceneIndex(index)
    assertEquals(2, loadedCount)
    // SolidOverrideWall overrides ancestor noOcclusion=true -> mirror IS occluded.
    assertTrue(occ.isMirrorOccluded("bath", eye, center, quad))
    // Hide SolidOverrideWall -> InheritedCanopy has noOcclusion=true, so mirror is NOT occluded.
    assertTrue(occ.setOccluderVisible("SolidOverrideWall", false))
    assertFalse(occ.isMirrorOccluded("bath", eye, center, quad))
  }

  @Test
  fun opaqueGpuInstancedOccluderTransformsAndNoOriginPhantom() {
    // Minimal 6x4 +Z quad at local origin (0,0,0) + 2-instance TRANSLATION = [[0,0,2], [5,0,2]].
    val posFloats =
      floatArrayOf(
        -3f, -2f, 0f,
        3f, -2f, 0f,
        3f, 2f, 0f,
        -3f, -2f, 0f,
        3f, 2f, 0f,
        -3f, 2f, 0f,
      )
    val instTransFloats =
      floatArrayOf(
        0f, 0f, 2f,
        5f, 0f, 2f,
      )
    val posBytes = posFloats.size * 4
    val transBytes = instTransFloats.size * 4
    val totalBytes = posBytes + transBytes
    val bb = ByteBuffer.allocate(totalBytes).order(ByteOrder.LITTLE_ENDIAN)
    for (f in posFloats) bb.putFloat(f)
    for (f in instTransFloats) bb.putFloat(f)
    val bin = bb.array()

    val gltfJson =
      """{
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "buffers": [{ "byteLength": $totalBytes }],
        "bufferViews": [
          { "buffer": 0, "byteOffset": 0, "byteLength": $posBytes },
          { "buffer": 0, "byteOffset": $posBytes, "byteLength": $transBytes }
        ],
        "accessors": [
          { "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3", "min": [-3, -2, 0], "max": [3, 2, 0] },
          { "bufferView": 1, "componentType": 5126, "count": 2, "type": "VEC3" }
        ],
        "materials": [
          {
            "name": "OpaqueWithLowAlphaFactor",
            "alphaMode": "OPAQUE",
            "pbrMetallicRoughness": { "baseColorFactor": [0.5, 0.5, 0.5, 0.4] }
          }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] }
        ],
        "nodes": [
          {
            "name": "InstancedWall",
            "mesh": 0,
            "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } }
          }
        ]
      }"""

    val index = GltfSceneIndex(gltfJson, bin)
    val session = XRLiveRuntimeSession(gltfJson)
    // OPAQUE ignores baseColorFactor[3] per glTF 2.0 -> not flagged as foliage.
    assertFalse(index.isNodeInstancedFoliage(0))
    assertFalse(session.isNodeInstancedFoliage(0))
    assertEquals(2, index.gpuInstanceMatricesForNode(0)?.size)

    val occ = PlanarMirrorOcclusionIndex()
    assertEquals(2, occ.loadOccludersFromSceneIndex(index))

    // Mirror at z=0 viewed from z=4 is occluded by instance 0 at (0, 0, 2).
    val qOrigin =
      PlanarMirrorQuad(
        pa = doubleArrayOf(-1.0, -1.0, 0.0),
        pb = doubleArrayOf(1.0, -1.0, 0.0),
        pc = doubleArrayOf(-1.0, 1.0, 0.0),
      )
    assertTrue(
      occ.isMirrorOccluded("m_z0", doubleArrayOf(0.0, 0.0, 4.0), doubleArrayOf(0.0, 0.0, 0.0), qOrigin)
    )

    // Mirror at z=-2 viewed from z=1 (ray crosses z=0) must NOT be occluded — no phantom at origin!
    val qBack =
      PlanarMirrorQuad(
        pa = doubleArrayOf(-1.0, -1.0, -2.0),
        pb = doubleArrayOf(1.0, -1.0, -2.0),
        pc = doubleArrayOf(-1.0, 1.0, -2.0),
      )
    assertFalse(
      occ.isMirrorOccluded("m_back", doubleArrayOf(0.0, 0.0, 1.0), doubleArrayOf(0.0, 0.0, -2.0), qBack)
    )

    // Mirror at x=5, z=0 viewed from (5, 0, 4) is occluded by instance 1 at (5, 0, 2).
    val qRight =
      PlanarMirrorQuad(
        pa = doubleArrayOf(4.0, -1.0, 0.0),
        pb = doubleArrayOf(6.0, -1.0, 0.0),
        pc = doubleArrayOf(4.0, 1.0, 0.0),
      )
    assertTrue(
      occ.isMirrorOccluded("m_right", doubleArrayOf(5.0, 0.0, 4.0), doubleArrayOf(5.0, 0.0, 0.0), qRight)
    )
  }
}
