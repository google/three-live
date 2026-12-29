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
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM tests for the renderer-agnostic pieces: [OrbitCameraState] (web `ThreeView` camera parity),
 * [GltfSceneIndex] (hierarchy / entity matching) and [ThreeLiveRuntimeBinding] with a fake
 * renderer.
 */
class ThreeLiveRendererTest {

  // ---- OrbitCameraState -------------------------------------------------------------------------

  @Test
  fun orbitStringsParseLikeTheWebElement() {
    assertEquals(30.0, OrbitCameraState.parseAngleDeg("30deg")!!, 1e-9)
    assertEquals(30.0, OrbitCameraState.parseAngleDeg("30")!!, 1e-9)
    assertEquals(180.0, OrbitCameraState.parseAngleDeg("${Math.PI}rad")!!, 1e-9)
    assertNull(OrbitCameraState.parseAngleDeg("auto"))
    assertNull(OrbitCameraState.parseAngleDeg("abc"))
    assertEquals(2.5, OrbitCameraState.parseMeters("2.5m")!!, 1e-9)
    assertEquals(1.5, OrbitCameraState.parseMeters("150cm")!!, 1e-12)
    assertEquals(1.5, OrbitCameraState.parseMeters("1500mm")!!, 1e-12)
    assertEquals(1.5, OrbitCameraState.parseMeters("150CM")!!, 1e-12)
    assertEquals(90.0, OrbitCameraState.parseAngleDeg("90DEG")!!, 1e-12)
    assertEquals(Math.PI / 2, OrbitCameraState.parseOrientation("0 0 90DEG")[2], 1e-12)
    assertArrayEquals(
      doubleArrayOf(1.0, 2.0, 3.0),
      OrbitCameraState.parseCameraTarget("1m 2m 3")!!,
      1e-9,
    )
    assertNull(OrbitCameraState.parseCameraTarget("1 2"))
    val lim = OrbitCameraState.parseOrbitLimit("auto 10deg 2m")
    assertNull(lim[0])
    assertEquals(10.0, lim[1]!!, 1e-9)
    assertEquals(2.0, lim[2]!!, 1e-9)
    // `auto` / unset = <model-viewer>'s DEFAULT_ROTATION_SPEED (π/32 rad/s).
    assertEquals(Math.PI / 32, OrbitCameraState.parseRotationPerSecond(null), 1e-12)
    assertEquals(Math.PI / 32, OrbitCameraState.parseRotationPerSecond("auto"), 1e-12)
    assertEquals(Math.toRadians(30.0), OrbitCameraState.parseRotationPerSecond("30deg"), 1e-12)
    assertEquals(0.5, OrbitCameraState.parseRotationPerSecond("0.5rad"), 1e-12)
    assertEquals(Math.PI / 5, OrbitCameraState.parseRotationPerSecond("10%"), 1e-12)
  }

  @Test
  fun cameraOrbitUsesPolarPhiLikeModelViewer() {
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "90deg 90deg 4m"))
    cam.setBounds(doubleArrayOf(0.0, 1.0, 0.0), 1.0)
    val eye = cam.eye()
    // θ = 90°, φ = 90° (polar, level) puts the eye on +X, 4 m from the bounds center.
    assertEquals(4.0, eye[0], 1e-9)
    assertEquals(1.0, eye[1], 1e-9)
    assertEquals(0.0, eye[2], 1e-9)
    val change = cam.pollChange()!!
    assertEquals(90, change.theta)
    assertEquals(90, change.phi)
    assertEquals(4.0, change.distance, 1e-9)
    // zoom = idealDistance / distance = (1 / sin(15°)) / 4 at the default 30° FOV.
    assertEquals(0.97, change.zoom, 1e-9)
    assertEquals("90deg 90deg 4.0m", change.orbit)

    // φ = 0 (polar) looks straight down: clamped to the 0.48π elevation cap.
    val top = OrbitCameraState()
    top.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 0deg 4m"))
    top.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(Math.PI * 0.48, top.phi, 1e-6)
    assertEquals(4, top.pollChange()!!.phi) // 90° − 86.4°
  }

  @Test
  fun defaultsMatchModelViewer() {
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 1.0, 0.0), 1.0)
    // camera-orbit "0deg 75deg 105%", field-of-view 30deg.
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-12)
    assertEquals(0.0, cam.theta, 1e-12)
    assertEquals(Math.toRadians(15.0), cam.phi, 1e-12)
    val ideal = 1.0 / Math.sin(Math.toRadians(15.0))
    assertEquals(ideal, cam.idealDistance, 1e-12)
    assertEquals(1.05 * ideal, cam.distance, 1e-9)
    val change = cam.pollChange()!!
    assertEquals(0, change.theta)
    assertEquals(75, change.phi)
    assertEquals(0.95, change.zoom, 1e-9) // 1 / 1.05

    // A `%` radius is relative to the ideal distance; an `auto` radius is the default (105%).
    val pct = OrbitCameraState()
    pct.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 75deg 200%"))
    pct.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(2.0 * ideal, pct.distance, 1e-9)
    val auto = OrbitCameraState()
    auto.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "auto auto auto"))
    auto.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(1.05 * ideal, auto.distance, 1e-9)

    // A wider FOV frames closer (ideal = r / sin(fov / 2)).
    val wide = OrbitCameraState()
    wide.applyOptions(ThreeLiveCameraOptions(fieldOfView = "60deg", maxFieldOfView = "60deg"))
    wide.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(1.05 * 2.0, wide.distance, 1e-9)
  }

  @Test
  fun framingAboutCameraTargetAutoRadiusAndDefaultMaxDistance() {
    val ideal = 1.0 / Math.sin(Math.toRadians(15.0))
    // An off-center camera-target frames a sphere of `r + |target − center|` about it.
    val tgt = OrbitCameraState()
    tgt.applyOptions(ThreeLiveCameraOptions(cameraTarget = "3m 1m 4m"))
    tgt.setBounds(doubleArrayOf(0.0, 1.0, 0.0), 1.0)
    assertEquals(6.0, tgt.framingRadius, 1e-12)
    assertEquals(6.0 * ideal, tgt.idealDistance, 1e-9)
    assertEquals(1.05 * 6.0 * ideal, tgt.distance, 1e-9)

    // `auto` radius = the default distance: 3m (not 105% of 3m) in absolute mode.
    val fixed = OrbitCameraState()
    fixed.applyOptions(
      ThreeLiveCameraOptions(cameraOrbit = "30deg auto auto", distanceMode = "absolute")
    )
    fixed.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(3.0, fixed.distance, 1e-9)
    assertEquals(Math.toRadians(15.0), fixed.phi, 1e-12) // `auto` polar = 75°
    assertEquals(Math.toRadians(30.0), fixed.theta, 1e-12)

    // Default max distance leaves room to zoom out past the default framing at narrow FOVs.
    val narrow = OrbitCameraState()
    narrow.applyOptions(ThreeLiveCameraOptions(fieldOfView = "12deg")) // model-viewer min FOV
    narrow.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    val narrowDefault = 1.05 / Math.sin(Math.toRadians(6.0)) // ≈ 10.05r, past the old 8r cap
    assertEquals(narrowDefault, narrow.distance, 1e-9)
    narrow.pinch(1e-6, 0)
    repeat(600) { narrow.step(1.0 / 60, 0) }
    assertEquals(2.0 * narrowDefault, narrow.distance, 1e-6)
  }

  @Test
  fun defaultDistanceIs105PercentOfIdealAndLimitsClamp() {
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 2.0)
    assertEquals(1.05 * 2.0 / Math.sin(Math.toRadians(15.0)), cam.distance, 1e-9)
    // Elevation is capped at ±0.48π, distance at 0.5r..8r by default.
    cam.drag(0.0, 1e6, 0)
    cam.pinch(1e6, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(Math.PI * 0.48, cam.phi, 1e-6)
    assertEquals(1.0, cam.distance, 1e-6)

    cam.applyOptions(
      ThreeLiveCameraOptions(minCameraOrbit = "-10deg 85deg 3m", maxCameraOrbit = "10deg 95deg 4m")
    )
    cam.drag(-1e6, -1e6, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(Math.toRadians(10.0), cam.theta, 1e-6)
    assertEquals(Math.toRadians(-5.0), cam.phi, 1e-6)
    assertEquals(3.0, cam.distance, 1e-6)
  }

  @Test
  fun dragUsesWebSensitivityAndEasesFrameRateIndependently() {
    val a = OrbitCameraState()
    val b = OrbitCameraState()
    for (c in listOf(a, b)) {
      c.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
      c.drag(-100.0, 0.0, 0)
    }
    val start = 0.0 // <model-viewer> default theta
    // 60 Hz vs 120 Hz for 0.5 s converge to the same value.
    repeat(30) { a.step(1.0 / 60, 0) }
    repeat(60) { b.step(1.0 / 120, 0) }
    assertEquals(a.theta, b.theta, 1e-9)
    repeat(600) { a.step(1.0 / 60, 0) }
    assertEquals(start + 0.8, a.theta, 1e-6)
  }

  @Test
  fun cameraChangeReportsOnlyWholeDegreeMoves() {
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertNotNull(cam.pollChange())
    assertNull(cam.step(1.0 / 60, 0))
    cam.drag(-0.1, 0.0, 0) // 0.0008 rad: 0° -> 0.05°, still 0°
    repeat(120) { assertNull(cam.step(1.0 / 60, 0)) }
    cam.drag(-10.0, 0.0, 0) // 0.08 rad ≈ 4.6°
    var reported = 0
    repeat(120) { if (cam.step(1.0 / 60, 0) != null) reported++ }
    assertTrue(reported in 1..5)
  }

  @Test
  fun autoRotateSpinsTurntableAfterDelayAndInteractionPausesIt() {
    val cam = OrbitCameraState()
    cam.applyOptions(
      ThreeLiveCameraOptions(
        autoRotate = true,
        autoRotateDelayMs = 1000,
        rotationPerSecond = "90deg",
      )
    )
    cam.setBounds(doubleArrayOf(1.0, 0.0, 0.0), 1.0)
    cam.touch(0)
    cam.step(0.25, 500)
    assertEquals(0.0, cam.turntableRad, 1e-12)
    cam.step(0.25, 1000)
    assertEquals(Math.PI / 8, cam.turntableRad, 1e-9)
    cam.step(0.25, 1100, pointerDown = true)
    assertEquals(Math.PI / 8, cam.turntableRad, 1e-9)
    // Without camera-target the turntable pivots around the bounds center, which stays fixed.
    val m = cam.turntableMatrix()
    val x = m[0] * 1f + m[12]
    val z = m[2] * 1f + m[14]
    assertEquals(1f, x, 1e-6f)
    assertEquals(0f, z, 1e-6f)
  }

  @Test
  fun autoRotatePivotsAboutTheCameraTargetLikeModelViewer() {
    val cam = OrbitCameraState()
    cam.applyOptions(
      ThreeLiveCameraOptions(cameraTarget = "2m 0m 1m", autoRotate = true, autoRotateDelayMs = 0)
    )
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertArrayEquals(doubleArrayOf(2.0, 0.0, 1.0), cam.turntablePivot, 0.0)
    // Default speed: π/32 rad/s (steps are capped at 0.25 s).
    repeat(4) { cam.step(0.25, 10_000) }
    assertEquals(Math.PI / 32, cam.turntableRad, 1e-9)
    // The camera target stays fixed under the spin; the bounds center moves.
    val m = cam.turntableMatrix()
    assertEquals(2f, m[0] * 2f + m[8] * 1f + m[12], 1e-5f)
    assertEquals(1f, m[2] * 2f + m[10] * 1f + m[14], 1e-5f)
    assertTrue(Math.abs(m[12]) + Math.abs(m[14]) > 1e-3f)
  }

  @Test
  fun controlsDisabledIgnoresInputAndBadValuesAreIgnored() {
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(cameraControls = false, fieldOfView = "200deg"))
    // Without an explicit maxFieldOfView, explicit FOV clamps only to the physical 179° ceiling.
    assertEquals(179.0, cam.fieldOfViewDeg, 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(cameraControls = false, fieldOfView = "38deg"))
    assertEquals(38.0, cam.fieldOfViewDeg, 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(cameraControls = false, maxFieldOfView = "30deg"))
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-9)
    cam.setBounds(doubleArrayOf(Double.NaN, 0.0, 0.0), Double.NaN)
    val before = cam.theta
    cam.drag(500.0, 0.0, 0)
    cam.interactive = true
    cam.drag(Double.NaN, 0.0, 0)
    cam.pinch(-1.0, 0)
    repeat(10) { cam.step(Double.POSITIVE_INFINITY, 0) }
    assertEquals(before, cam.theta, 1e-12)
    assertEquals(1.0, cam.boundsRadius, 1e-12)
    assertTrue(cam.eye().all { it.isFinite() })
  }

  @Test
  fun fieldOfViewLimitsClampLikeModelViewer() {
    val cam = OrbitCameraState()
    // Unset limits are `<model-viewer>`'s 12° / framed 30°.
    assertEquals(12.0, cam.minimumFieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.maximumFieldOfViewDeg, 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(minFieldOfView = "90deg", maxFieldOfView = "100deg"))
    assertEquals(90.0, cam.fieldOfViewDeg, 1e-9)
    assertEquals(90.0, cam.minimumFieldOfViewDeg, 1e-9)
    assertEquals(100.0, cam.maximumFieldOfViewDeg, 1e-9)
    // A partial update keeps the limits set earlier.
    cam.applyOptions(ThreeLiveCameraOptions(fieldOfView = "60deg"))
    assertEquals(90.0, cam.fieldOfViewDeg, 1e-9)
    cam.applyOptions(
      ThreeLiveCameraOptions(fieldOfView = "60deg", minFieldOfView = "10deg", maxFieldOfView = "30deg")
    )
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-9)
    assertEquals(60.0, cam.framedFieldOfViewDeg, 1e-9)
    // Raising maxFieldOfView without fieldOfView preserves current clamped FOV (matches <model-viewer>).
    cam.applyOptions(ThreeLiveCameraOptions(maxFieldOfView = "60deg"))
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(fieldOfView = "45deg"))
    assertEquals(45.0, cam.fieldOfViewDeg, 1e-9)
    // "auto" restores `<model-viewer>` default FOV (30deg) and limits (12deg..30deg).
    cam.applyOptions(
      ThreeLiveCameraOptions(
        fieldOfView = "auto",
        minFieldOfView = "auto",
        maxFieldOfView = "auto",
      )
    )
    assertEquals(12.0, cam.minimumFieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.maximumFieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.framedFieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-9)
  }

  @Test
  fun clearingCameraOrbitAndResettingStateRestoresDefaultFraming() {
    val cam = OrbitCameraState()
    // Scene 1: pinned orbit, target, limits, and custom FOV.
    cam.applyOptions(
      ThreeLiveCameraOptions(
        cameraOrbit = "45deg 60deg 5m",
        cameraTarget = "1m 2m 0m",
        minCameraOrbit = "-90deg 20deg 2m",
        maxCameraOrbit = "90deg 120deg 8m",
        fieldOfView = "55deg",
        minFieldOfView = "20deg",
        maxFieldOfView = "70deg",
        autoRotate = true,
      )
    )
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(Math.toRadians(45.0), cam.theta, 1e-9)
    assertEquals(Math.toRadians(30.0), cam.phi, 1e-9)
    assertEquals(5.0, cam.distance, 1e-9)
    assertEquals(55.0, cam.fieldOfViewDeg, 1e-9)
    assertTrue(cam.hasCustomTarget)

    // Clearing cameraOrbit (null or blank) clears pinned initial* and restores default framing.
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = null))
    cam.snap()
    val ideal55 = 1.0 / Math.sin(Math.toRadians(55.0) / 2.0)
    assertEquals(0.0, cam.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), cam.phi, 1e-9)
    assertEquals(1.05 * ideal55, cam.distance, 1e-9)

    // Re-pin then clear with empty string + verify manual drag survives when cameraOrbit was never pinned.
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "120deg 80deg 200%"))
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(Math.toRadians(120.0), cam.theta, 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = ""))
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    assertEquals(0.0, cam.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), cam.phi, 1e-9)
    assertEquals(1.05 * ideal55, cam.distance, 1e-9)

    // Partial option update (e.g. toggling autoRotate) without prior cameraOrbit keeps user orbit.
    cam.drag(-50.0, 0.0, 100L)
    cam.snap()
    val draggedTheta = cam.theta
    assertTrue(draggedTheta > 0.1)
    cam.applyOptions(ThreeLiveCameraOptions(autoRotate = true))
    assertEquals(draggedTheta, cam.theta, 1e-9)

    // resetCamera() restores authored/default framing and authored target after drag/pan.
    cam.pan(40.0, 20.0, 400.0, 200L)
    assertTrue(cam.hasCustomTarget)
    cam.resetCamera()
    assertFalse(cam.hasCustomTarget)
    assertEquals(0.0, cam.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), cam.phi, 1e-9)
    assertEquals(1.05 * ideal55, cam.distance, 1e-9)

    // reset() clears everything (simulating scene switch from pinned scene to default demo/local).
    cam.reset()
    cam.setBounds(doubleArrayOf(0.0, 1.0, 0.0), 1.0)
    val ideal30 = 1.0 / Math.sin(Math.toRadians(15.0))
    assertEquals(30.0, cam.fieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.framedFieldOfViewDeg, 1e-9)
    assertEquals(12.0, cam.minimumFieldOfViewDeg, 1e-9)
    assertEquals(30.0, cam.maximumFieldOfViewDeg, 1e-9)
    assertEquals(0.0, cam.theta, 1e-9)
    assertEquals(Math.toRadians(15.0), cam.phi, 1e-9)
    assertEquals(1.05 * ideal30, cam.distance, 1e-9)
    assertFalse(cam.hasCustomTarget)
  }

  @Test
  fun idealAspectWidensVerticalFovOnNarrowViewports() {
    val halfRad = Math.toRadians(15.0)
    // Wide horizontal bar: 10 x 1 x 1 (half-extent 5, 0.5, 0.5).
    val wideR = Math.sqrt(25.0 + 0.25 + 0.25)
    val corners = DoubleArray(8 * 3)
    var idx = 0
    for (sx in doubleArrayOf(-5.0, 5.0)) {
      for (sy in doubleArrayOf(-0.5, 0.5)) {
        for (sz in doubleArrayOf(-0.5, 0.5)) {
          corners[idx++] = sx
          corners[idx++] = sy
          corners[idx++] = sz
        }
      }
    }
    val expectedWide =
      (Math.hypot(5.0, 0.5) / (wideR / Math.sin(halfRad) - 0.5)) / Math.tan(halfRad)
    val fromPoints =
      OrbitCameraState.computeIdealAspect(corners, doubleArrayOf(0.0, 0.0, 0.0), wideR)
    val fromBox = OrbitCameraState.computeIdealAspectFromBox(5.0, 0.5, 0.5, wideR)
    assertEquals(expectedWide, fromPoints, 1e-9)
    assertEquals(expectedWide, fromBox, 1e-9)

    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), wideR, fromPoints)
    assertEquals(expectedWide, cam.idealAspect, 1e-9)
    // Portrait viewport (aspect 0.5 < idealAspect) widens vertical FOV per adjustedFoV.
    val expectedPortrait =
      2.0 * Math.toDegrees(Math.atan(Math.tan(halfRad) * (expectedWide / 0.5)))
    assertEquals(expectedPortrait, cam.effectiveFieldOfViewDeg(0.5), 1e-9)
    assertEquals(expectedPortrait, cam.effectiveMaximumFieldOfViewDeg(0.5), 1e-9)
    assertTrue(cam.effectiveFieldOfViewDeg(0.5) > 50.0)
    // Landscape viewport (aspect 1.6 >= idealAspect) leaves vertical FOV unchanged.
    assertEquals(30.0, cam.effectiveFieldOfViewDeg(1.6), 1e-9)
    // Extreme narrow viewport widens past 120 deg like <model-viewer> adjustedFoV (capped only at 179 deg).
    val expectedExtreme =
      2.0 * Math.toDegrees(Math.atan(Math.tan(halfRad) * (expectedWide / 0.05)))
    assertTrue(expectedExtreme > 120.0)
    assertEquals(expectedExtreme, cam.effectiveFieldOfViewDeg(0.05), 1e-9)
    // viewportRay uses the widened vertical FOV in portrait.
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 5m"))
    cam.snap()
    val o = DoubleArray(3)
    val d = DoubleArray(3)
    cam.viewportRay(0.0, 1.0, 0.5, o, d)
    val expectedTanHalf = Math.tan(Math.toRadians(expectedPortrait) / 2.0)
    val expectedDirY = expectedTanHalf / Math.sqrt(1.0 + expectedTanHalf * expectedTanHalf)
    assertEquals(expectedDirY, d[1], 1e-9)

    // Tall thin tower (1 x 10 x 1): small idealAspect (~0.18), so portrait 0.5 does NOT widen.
    val tallAspect = OrbitCameraState.computeIdealAspectFromBox(0.5, 5.0, 0.5, wideR)
    assertTrue(tallAspect < 0.5)
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), wideR, tallAspect)
    assertEquals(30.0, cam.effectiveFieldOfViewDeg(0.5), 1e-9)

    // End-to-end glTF scene: computeIdealAspect matches the formula and ignores boundsIgnore.
    val wideJson =
      """
      {
        "asset": { "version": "2.0" },
        "nodes": [
          { "name": "WideBar", "mesh": 0 },
          { "name": "IgnoredFloor", "mesh": 1, "extras": { "boundsIgnore": true } }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 } }] },
          { "primitives": [{ "attributes": { "POSITION": 1 } }] }
        ],
        "accessors": [
          { "componentType": 5126, "count": 8, "type": "VEC3", "min": [-5.0, -0.5, -0.5], "max": [5.0, 0.5, 0.5] },
          { "componentType": 5126, "count": 8, "type": "VEC3", "min": [-50.0, -0.1, -50.0], "max": [50.0, 0.1, 50.0] }
        ]
      }
      """.trimIndent()
    val sceneIdx = GltfSceneIndex(wideJson)
    assertEquals(expectedWide, sceneIdx.computeIdealAspect()!!, 1e-6)
  }

  @Test
  fun zoomStepsMoveTenPercentPerPress() {
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 4m"))
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 2.0)
    cam.zoom(2.0, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(4.0 * 0.81, cam.distance, 1e-6)
    cam.zoom(-1.0, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(4.0 * 0.81 * 1.1, cam.distance, 1e-6)
    // `zoom-sensitivity` scales zoom steps and pinch.
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 4m", zoomSensitivity = 2.0))
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 2.0)
    cam.zoom(1.0, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(4.0 * 0.81, cam.distance, 1e-6)
    cam.pinch(1.25, 0)
    repeat(600) { cam.step(1.0 / 60, 0) }
    assertEquals(4.0 * 0.81 / (1.25 * 1.25), cam.distance, 1e-6)
  }

  @Test
  fun modelOrientationAndScaleTransformRootAndBounds() {
    assertEquals(Math.PI / 2, OrbitCameraState.parseOrientation("0 0 90deg")[2], 1e-12)
    assertEquals(0.5, OrbitCameraState.parseOrientation("0.5 bogus")[0], 1e-12)
    assertArrayEquals(doubleArrayOf(1.0, 2.0, 1.0), OrbitCameraState.parseScale("1 2"), 1e-12)
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 4m"))
    cam.setBounds(doubleArrayOf(1.0, 0.0, 0.0), 1.0)
    cam.applyOptions(
      ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 4m", orientation = "0deg 0deg 90deg", scale = "1 2 1")
    )
    val m = cam.modelTransformMatrix()
    assertEquals(-1f, m[2], 1e-6f)
    assertEquals(2f, m[5], 1e-6f)
    assertEquals(1f, m[8], 1e-6f)
    assertEquals(2.0, cam.boundsRadius, 1e-6)
    assertEquals(-1.0, cam.boundsCenter[2], 1e-6)
    assertEquals(0.0, cam.boundsCenter[0], 1e-6)
    assertEquals(4.0, cam.distance, 1e-9)
    // No turntable: the root matrix is the model transform.
    assertEquals(2f, cam.modelRootMatrix()[5], 1e-6f)
    // Auto-rotate composes turntable about `turntablePivot` (transformed `boundsCenter` = (0,0,-1))
    // after `orientation` / `scale`, so the model's raw center (1,0,0) stays at (0,0,-1) under spin.
    cam.applyOptions(
      ThreeLiveCameraOptions(
        cameraOrbit = "0deg 90deg 4m",
        orientation = "0deg 0deg 90deg",
        scale = "1 2 1",
        autoRotate = true,
        autoRotateDelayMs = 0,
        rotationPerSecond = "90deg",
      )
    )
    repeat(4) { cam.step(0.25, 10_000) }
    val root = cam.modelRootMatrix()
    assertEquals(0f, root[0] * 1f + root[12], 1e-5f)
    assertEquals(-1f, root[2] * 1f + root[14], 1e-5f)
  }

  @Test
  fun panMovesTargetLikeModelViewer() {
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 6m"))
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 10.0)
    cam.pan(10.0, 0.0, 100.0, 0)
    assertEquals(-6 * OrbitCameraState.DEFAULT_FOV_DEG * 0.018 / 100 * 10, cam.target()[0], 1e-9)
    cam.pan(0.0, 10.0, 100.0, 0)
    assertEquals(6 * OrbitCameraState.DEFAULT_FOV_DEG * 0.018 / 100 * 10, cam.target()[1], 1e-9)
    assertEquals(0.0, cam.target()[2], 1e-9)
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 6m", panSensitivity = 1000.0))
    cam.pan(100.0, 0.0, 100.0, 0)
    val t = cam.target()
    assertEquals(10.0, Math.sqrt(t[0] * t[0] + t[1] * t[1] + t[2] * t[2]), 1e-6)
    cam.applyOptions(ThreeLiveCameraOptions(cameraOrbit = "0deg 90deg 6m", disablePan = true))
    cam.pan(100.0, 0.0, 100.0, 0)
    assertArrayEquals(doubleArrayOf(0.0, 0.0, 0.0), cam.target(), 1e-9)
  }

  @Test
  fun groundedSkyboxGeometry() {
    assertNull(GroundedSkybox.make(0.0, 10.0))
    val cam = OrbitCameraState()
    cam.applyOptions(ThreeLiveCameraOptions(skyboxHeight = "1.5m"))
    assertEquals(1.5, cam.skyboxHeight, 1e-12)
    val g = GroundedSkybox.make(1.0, 10.0, 4)!!
    assertEquals(9 * 5 * 3, g.positions.size)
    assertEquals(9 * 5 * 2, g.uvs.size)
    assertEquals(8 * 4 * 6 - 2 * 8 * 3, g.indices.size)
    val ys = (1 until g.positions.size step 3).map { g.positions[it] }
    assertEquals(-1f, ys.minOrNull()!!, 1e-5f)
    assertEquals(10f, ys.maxOrNull()!!, 1e-5f)
  }

  @Test
  fun animationCrossfadeDurationAndWeight() {
    assertEquals(300L, AnimationCrossfade.parseMillis(null))
    assertEquals(1000L, AnimationCrossfade.parseMillis("1000"))
    assertEquals(300L, AnimationCrossfade.parseMillis("bogus"))
    assertEquals(0.5, AnimationCrossfade.weight(150.0, 300L), 1e-12)
    assertEquals(1.0, AnimationCrossfade.weight(900.0, 300L), 1e-12)
    assertEquals(1.0, AnimationCrossfade.weight(0.0, 0L), 1e-12)
  }

  @Test
  fun viewportRayCenterHitsTargetAndCornersSpreadByFov() {
    val cam = OrbitCameraState()
    cam.applyOptions(
      ThreeLiveCameraOptions(
        cameraOrbit = "0deg 90deg 5m",
        fieldOfView = "90deg",
        maxFieldOfView = "90deg",
      )
    )
    cam.setBounds(doubleArrayOf(0.0, 0.0, 0.0), 1.0)
    val o = DoubleArray(3)
    val d = DoubleArray(3)
    cam.viewportRay(0.0, 0.0, 2.0, o, d)
    assertArrayEquals(doubleArrayOf(0.0, 0.0, 5.0), o, 1e-9)
    assertArrayEquals(doubleArrayOf(0.0, 0.0, -1.0), d, 1e-9)
    // Top edge of a 90° vertical FOV is 45° up; right edge at aspect 2 is atan(2) to the right.
    cam.viewportRay(0.0, 1.0, 2.0, o, d)
    assertEquals(Math.sqrt(0.5), d[1], 1e-9)
    cam.viewportRay(1.0, 0.0, 2.0, o, d)
    assertEquals(2.0 / Math.sqrt(5.0), d[0], 1e-9)
  }

  // ---- GltfSceneIndex ---------------------------------------------------------------------------

  @Test
  fun sceneIndexReadsHierarchyMeshesAndMaterials() {
    val idx = GltfSceneIndex(HIERARCHY)
    assertEquals(4, idx.nodeCount)
    assertArrayEquals(intArrayOf(0, 3), idx.sceneRoots)
    assertArrayEquals(intArrayOf(1, 2), idx.children[0])
    assertEquals(0, idx.parents[2])
    assertEquals("BoxMesh", idx.meshNameOfNode(1))
    assertNull(idx.meshNameOfNode(0))
    assertArrayEquals(intArrayOf(1, -1), idx.materialsOfNode(2))
    assertArrayEquals(intArrayOf(0, 1, 2), idx.subtree(0))
    assertEquals(listOf("Spin"), idx.animationNames)
  }

  @Test
  fun sceneIndexDropsCyclesDuplicateParentsAndBadIndices() {
    val idx =
      GltfSceneIndex(
        """{"nodes":[{"children":[1,1,0,9,-1,1.5]},{"children":[0,2]},{"children":[1]},{"mesh":7}]}"""
      )
    assertArrayEquals(intArrayOf(1), idx.children[0])
    assertArrayEquals(intArrayOf(2), idx.children[1])
    assertArrayEquals(intArrayOf(), idx.children[2])
    assertEquals(-1, idx.nodeMesh[3])
    assertArrayEquals(intArrayOf(0, 3), idx.sceneRoots)
    assertEquals(0, GltfSceneIndex("not json").nodeCount)
  }

  @Test
  fun matchEntitiesPairsByPositionOrFallsBackToNames() {
    val idx = GltfSceneIndex(HIERARCHY)
    // Entities: 100 (Group) -> [101 (Box), 102 (Ball)], 103 (Light).
    val kids =
      mapOf(
        100 to intArrayOf(101, 102),
        101 to intArrayOf(),
        102 to intArrayOf(),
        103 to intArrayOf(),
      )
    val names = mapOf(100 to "Group", 101 to "Box", 102 to "Ball", 103 to "Light")
    val direct = idx.matchEntities(intArrayOf(100, 103), { kids.getValue(it) }, { names[it] })
    assertArrayEquals(intArrayOf(100, 101, 102, 103), direct)

    // A renderer that reorders siblings and drops the light still maps by name.
    val reordered = mapOf(100 to intArrayOf(102, 101), 101 to intArrayOf(), 102 to intArrayOf())
    val byName =
      idx.matchEntities(intArrayOf(100), { reordered[it] ?: intArrayOf() }, { names[it] })
    assertArrayEquals(intArrayOf(100, 101, 102, 0), byName)
  }

  @Test
  fun sceneIndexParsesPunctualLightsAndShadowFlags() {
    val explicitJson =
      """{
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [
              {
                "type": "directional",
                "color": [1, 0.9, 0.8],
                "intensity": 2.4,
                "extras": {"shadow": {"cast": true, "mapSize": 2048, "bias": -0.0008, "normalBias": 0.02, "radius": 2.5}}
              },
              {
                "type": "spot",
                "color": [0.5, 0.8, 1],
                "intensity": 1.6,
                "range": 12,
                "spot": {"innerConeAngle": 0.2, "outerConeAngle": 0.785398},
                "extras": {"shadow": {"cast": true, "mapSize": 1024}}
              },
              {
                "type": "point",
                "intensity": 0.8
              }
            ]
          }
        },
        "nodes": [
          {"name": "KeyLight", "extensions": {"KHR_lights_punctual": {"light": 0}}},
          {"name": "RimSpot", "translation": [-2, 4, 3], "extensions": {"KHR_lights_punctual": {"light": 1}}},
          {"name": "FillPt", "extensions": {"KHR_lights_punctual": {"light": 2}}},
          {"name": "Tower", "mesh": 0, "extras": {"shadow": {"cast": true, "receive": true}}},
          {"name": "Floor", "mesh": 0, "extras": {"shadow": {"receive": true}}},
          {"name": "Gizmo", "mesh": 0, "extras": {"shadow": {"cast": false}}},
          {"name": "Unflagged", "mesh": 0}
        ],
        "meshes": [{"name": "M", "primitives": [{}]}]
      }"""
    val idx = GltfSceneIndex(explicitJson)
    assertEquals(3, idx.punctualLights.size)
    val dir = idx.punctualLights[0]
    assertEquals("directional", dir.type)
    assertEquals(0, dir.nodeIndex)
    assertNotNull(dir.shadow)
    assertTrue(dir.shadow!!.cast)
    assertEquals(2048, dir.shadow!!.mapSize)
    assertEquals(-0.0008f, dir.shadow!!.bias, 1e-6f)
    assertEquals(0.02f, dir.shadow!!.normalBias, 1e-6f)
    assertEquals(2.5f, dir.shadow!!.radius, 1e-6f)

    val spot = idx.punctualLights[1]
    assertEquals("spot", spot.type)
    assertEquals(1, spot.nodeIndex)
    assertTrue(spot.shadow!!.cast)
    assertEquals(1024, spot.shadow!!.mapSize)

    assertNull(idx.punctualLights[2].shadow)

    // Explicit per-node shadow flags disable auto-caster promotion on unflagged nodes.
    assertTrue(idx.nodeHasExplicitShadow[3])
    assertTrue(idx.nodeCastShadow[3] && idx.nodeReceiveShadow[3])
    assertFalse(idx.nodeCastShadow[4])
    assertTrue(idx.nodeReceiveShadow[4])
    assertFalse(idx.nodeCastShadow[5])
    assertFalse(idx.nodeHasExplicitShadow[6])
    assertFalse(idx.nodeCastShadow[6])
    assertTrue(idx.nodeReceiveShadow[6])

    // Auto-caster promotion when a light casts shadows and no mesh node has explicit shadow flags.
    val autoJson =
      """{
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [{"type": "directional", "intensity": 2.0, "extras": {"shadow": {"cast": true}}}]
          }
        },
        "nodes": [
          {"name": "KeyLight", "extensions": {"KHR_lights_punctual": {"light": 0}}},
          {"name": "AutoBox", "mesh": 0}
        ],
        "meshes": [{"name": "M", "primitives": [{}]}]
      }"""
    val autoIdx = GltfSceneIndex(autoJson)
    assertFalse(autoIdx.nodeHasExplicitShadow[1])
    assertTrue(autoIdx.nodeCastShadow[1])
    assertTrue(autoIdx.nodeReceiveShadow[1])
  }

  // ---- ThreeLiveRuntimeBinding ------------------------------------------------------------------

  @Test
  fun tapTogglesGroupVisibilityAndPropagatesToDescendants() {
    val r = FakeRenderer()
    val clicks = ArrayList<String>()
    val b = ThreeLiveRuntimeBinding(r, glbOf(HIERARCHY))
    b.callbacks =
      object : ThreeLiveRuntimeBinding.Callbacks {
        override fun onMeshClick(
          nodeIndex: Int,
          nodeName: String?,
          meshName: String?,
          point: FloatArray?,
        ) {
          clicks.add("$nodeIndex:$nodeName:$meshName")
        }
      }
    assertSame(r.listener, r.listener) // binding installed itself
    r.listener!!.onPick(ThreeLivePick(1, floatArrayOf(0f, 1f, 0f)))
    assertEquals(listOf("1:Box:BoxMesh"), clicks)
    // Selecting the Box (a child of Group) fires Group's onSelect toggle.
    assertEquals(false, r.visible[0])
    assertEquals(false, r.visible[1])
    assertEquals(false, r.visible[2])
    assertNull(r.visible[3])
    r.listener!!.onPick(ThreeLivePick(0, null))
    assertEquals(true, r.visible[2])
    // Out-of-range picks are ignored.
    r.listener!!.onPick(ThreeLivePick(42, null))
    assertEquals(2, clicks.size)
  }

  @Test
  fun framesStepTweensAndAnimationsReachRenderer() {
    val r = FakeRenderer()
    val events = ArrayList<String>()
    val b = ThreeLiveRuntimeBinding(r, glbOf(HIERARCHY))
    b.callbacks =
      object : ThreeLiveRuntimeBinding.Callbacks {
        override fun onInteractivityEvent(eventId: String, payloadJson: String) {
          events.add(eventId)
        }
      }
    // event/onStart started animation 0.
    assertEquals(listOf(0), r.animations)
    b.sendEvent("raise")
    val cam =
      FloatArray(16).also {
        it[0] = 1f
        it[5] = 1f
        it[10] = 1f
        it[15] = 1f
      }
    repeat(4) { r.listener!!.onFrame(0.25, cam) }
    assertArrayEquals(floatArrayOf(0f, 2f, 0f), r.transforms[3]!!, 1e-5f)
    assertEquals(listOf("raised"), events)
    var frames = 0
    b.frameHandler = { _, _ -> frames++ }
    r.listener!!.onFrame(0.016, cam)
    assertEquals(1, frames)
    b.dispose()
    assertNull(r.listener)
    r.visible.clear()
    b.sendEvent("raise")
    assertTrue(r.visible.isEmpty())
  }

  @Test
  fun initialAuthoredVisibilityIsApplied() {
    val r = FakeRenderer()
    val binding =
      ThreeLiveRuntimeBinding(
        r,
        glbOf(
          """{"nodes":[{"name":"P","children":[1],"extensions":{"KHR_node_visibility":{"visible":false}}},{"name":"C"}],
            "scenes":[{"nodes":[0]}]}"""
        ),
      )
    assertEquals(false, r.visible[0])
    assertEquals(false, r.visible[1])
    binding.dispose()
  }

  @Test
  fun pointerCaptureIsDelegated() {
    val r = FakeRenderer()
    val b = ThreeLiveRuntimeBinding(r, glbOf(HIERARCHY))
    val p = ThreeLivePointer(doubleArrayOf(0.0, 0.0, 5.0), doubleArrayOf(0.0, 0.0, -1.0), null)
    assertFalse(r.listener!!.onPointerDown(p))
    var moved = 0
    b.pointerHandler =
      object : ThreeLiveRendererListener {
        override fun onPointerDown(pointer: ThreeLivePointer): Boolean = true

        override fun onPointerMove(pointer: ThreeLivePointer) {
          moved++
        }
      }
    assertTrue(r.listener!!.onPointerDown(p))
    r.listener!!.onPointerMove(p)
    assertEquals(1, moved)
  }

  @Test
  fun detectUnprojectsAgainstRendererCamera() {
    val r = FakeRenderer()
    val b = ThreeLiveRuntimeBinding(r, glbOf(HIERARCHY))
    val boxes = ThreeLiveDetections.parse("""[{"label":"cup","box":[400,400,600,600]}]""")
    assertTrue(b.detect(boxes).isEmpty())
    r.hasCamera = true
    val out = b.detect(boxes)
    assertEquals(1, out.size)
    assertEquals("cup", out[0].label)
    // Camera at (0, 0, 5) looking down -Z: the center box lands at fallback depth in front of it.
    assertEquals(0.0, out[0].x, 1e-6)
    assertEquals(5.0 - WorldUnderstanding.FALLBACK_DEPTH_METERS, out[0].z, 1e-6)
  }

  @Test
  fun objectDetectionLoopCapturesDetectsAndUnprojectsWithFrameCamera() {
    val r = FakeRenderer()
    r.hasCamera = true
    val results = ArrayList<List<WorldUnderstanding.Detection3D>>()
    val detector = ThreeLiveObjectDetector { _, cb ->
      cb(listOf(ThreeLiveDetections.Box(doubleArrayOf(0.4, 0.4, 0.6, 0.6), "plant")))
    }
    ThreeLiveObjectDetectors.register(detector)
    assertEquals(detector, ThreeLiveObjectDetectors.current())
    ThreeLiveObjectDetectors.register(null)
    assertEquals(null, ThreeLiveObjectDetectors.current())

    val loop = ObjectDetectionLoop(r, detector, intervalMs = 500) { results.add(it) }
    loop.capabilities = ThreeLiveCapabilities(camera = true)
    assertTrue(loop.tick())
    assertEquals(1, results.size)
    assertEquals("plant", results[0][0].label)
    assertEquals(5.0 - WorldUnderstanding.FALLBACK_DEPTH_METERS, results[0][0].z, 1e-6)

    loop.paused = true
    assertFalse(loop.tick())
    assertEquals(1, results.size)
    loop.paused = false
    loop.stop()
  }

  @Test
  fun bindingPollsHandSourceWhenHandsEnabledAndReportsGestures() {
    val r = FakeRenderer()
    val b = ThreeLiveRuntimeBinding(r, glbOf(HIERARCHY))
    b.capabilities = ThreeLiveCapabilities(sensors = true)
    val gestures = ArrayList<String>()
    b.callbacks =
      object : ThreeLiveRuntimeBinding.Callbacks {
        override fun onGesture(event: XRHandGestureEvent) {
          gestures.add("${event.hand}:${event.gesture.wireName}")
        }
      }
    val fist =
      mapOf(
        "wrist" to doubleArrayOf(0.0, 0.0, 0.0),
        "thumb-metacarpal" to doubleArrayOf(0.02, 0.03, 0.0),
        "thumb-tip" to doubleArrayOf(0.01, 0.01, 0.0),
        "index-finger-metacarpal" to doubleArrayOf(0.0, 0.06, 0.0),
        "index-finger-tip" to doubleArrayOf(0.0, 0.02, 0.0),
        "middle-finger-metacarpal" to doubleArrayOf(0.0, 0.06, 0.0),
        "middle-finger-tip" to doubleArrayOf(0.0, 0.02, 0.0),
        "ring-finger-metacarpal" to doubleArrayOf(0.0, 0.06, 0.0),
        "ring-finger-tip" to doubleArrayOf(0.0, 0.02, 0.0),
        "pinky-finger-metacarpal" to doubleArrayOf(0.0, 0.06, 0.0),
        "pinky-finger-tip" to doubleArrayOf(0.0, 0.02, 0.0),
      )
    var rightJoints: Map<String, DoubleArray>? = fist
    HandJointSources.register(
      HandJointSource { side -> if (side == "right") rightJoints else null }
    )
    val cam =
      FloatArray(16).also {
        it[0] = 1f
        it[5] = 1f
        it[10] = 1f
        it[15] = 1f
      }
    // Disabled by default (`xrHands == "none"`).
    r.listener!!.onFrame(0.016, cam)
    assertTrue(gestures.isEmpty())
    // Enabled (`xrHands != "none"`): reports once on change, then re-arms when tracking drops.
    b.handsEnabled = true
    r.listener!!.onFrame(0.016, cam)
    r.listener!!.onFrame(0.016, cam)
    assertEquals(listOf("right:fist"), gestures)
    rightJoints = null
    r.listener!!.onFrame(0.016, cam)
    rightJoints = fist
    r.listener!!.onFrame(0.016, cam)
    assertEquals(listOf("right:fist", "right:fist"), gestures)
    HandJointSources.register(null)
    b.dispose()
  }

  // ---- PR 3: Annotations, surface pinning, material picking & animation blending ----------------

  @Test
  fun animationBlendAppendsDetachesFadesAndClearsOnModelChange() {
    val blend = AnimationBlendController()
    blend.setAvailableClips(
      listOf(
        AnimationClipDescriptor("Idle", 2.0),
        AnimationClipDescriptor("Punch", 1.0),
        AnimationClipDescriptor("Wave", 1.5),
      )
    )
    blend.setPrimaryAnimation("Idle")
    assertTrue(blend.isPaused)
    assertTrue(blend.appendedAnimations.isEmpty())

    // Unknown or primary clip rejected.
    assertFalse(blend.appendAnimation("Missing"))
    assertFalse(blend.appendAnimation("Idle"))

    // Appending unpauses and tracks unique names.
    assertTrue(
      blend.appendAnimation(
        "Punch",
        AppendAnimationOptions(repetitions = 1, weight = 0.75, fadeDurationSec = 0.5),
      )
    )
    assertFalse(blend.isPaused)
    assertEquals(listOf("Punch"), blend.appendedAnimations)
    assertTrue(blend.appendAnimation("Wave", AppendAnimationOptions(pingpong = true)))
    assertEquals(listOf("Punch", "Wave"), blend.appendedAnimations)

    // Fade-in progresses smoothly.
    blend.step(0.25)
    val punch = blend.layers.first { it.name == "Punch" }
    assertEquals(0.375, punch.effectiveWeight, 1e-6)

    // Finite repetitions complete, drop from appendedAnimations, and stay clamped at final frame.
    val finished = blend.step(0.8)
    assertEquals(listOf("Punch"), finished)
    assertEquals(listOf("Wave"), blend.appendedAnimations)
    val clampedPunch = blend.layers.first { it.name == "Punch" }
    assertTrue(clampedPunch.clamped)
    assertEquals(1.0, AnimationBlendController.sampleTimeSec(clampedPunch), 1e-6)
    assertTrue(blend.detachAnimation("Punch", DetachAnimationOptions(fadeDurationSec = 0.0)))

    // Unclamped finite repetition drops from layers on finish.
    assertTrue(
      blend.appendAnimation(
        "Punch",
        AppendAnimationOptions(repetitions = 1, clampWhenFinished = false),
      )
    )
    assertEquals(listOf("Punch"), blend.step(1.1))
    assertTrue(blend.layers.none { it.name == "Punch" })

    // Re-appending a running layer with finite repetitions and warp interpolates timeScale.
    assertTrue(
      blend.appendAnimation(
        "Wave",
        AppendAnimationOptions(
          repetitions = 1,
          pingpong = true,
          timeScale = 2.0,
          warpDurationSec = 0.5,
          relativeWarp = true,
        ),
      )
    )
    blend.step(0.25)
    val waveWarping = blend.layers.first { it.name == "Wave" }
    assertEquals(1.5, waveWarping.timeScale, 1e-6)
    assertEquals(listOf("Wave"), blend.appendedAnimations)

    // Detach with fade drops from appendedAnimations immediately and fades out.
    assertTrue(blend.detachAnimation("Wave", DetachAnimationOptions(fadeDurationSec = 0.4)))
    assertTrue(blend.appendedAnimations.isEmpty())
    assertEquals(1, blend.layers.size)
    blend.step(0.5)
    assertTrue(blend.layers.isEmpty())

    // Model change clears appendedAnimations.
    assertTrue(blend.appendAnimation("Punch"))
    blend.setAvailableClips(emptyList())
    assertTrue(blend.appendedAnimations.isEmpty())
  }

  @Test
  fun hotspotSurfaceQueryAndMaterialPicker() {
    val s8 = HotspotSurface.parse("0 0 1 2 3 0.25 0.5 0.25")
    assertNotNull(s8)
    assertEquals(0, s8!!.modelIndex)
    assertEquals("0 0 1 2 3 0.250 0.500 0.250", s8.serialize())
    val s9 = HotspotSurface.parse("1 2 0 4 5 6 0.1 0.2 0.7")
    assertNotNull(s9)
    assertEquals(1, s9!!.modelIndex)
    assertEquals(2, s9.meshIndex)
    assertNull(HotspotSurface.parse("0 0 1"))
    assertNull(HotspotSurface.parse("-1 0 1 2 3 0.3 0.3 0.4"))

    val p0 = doubleArrayOf(0.0, 0.0, 0.0)
    val p1 = doubleArrayOf(2.0, 0.0, 0.0)
    val p2 = doubleArrayOf(0.0, 2.0, 0.0)
    val hitSurf =
      HotspotSurface.fromHit(0, 0, 0, 1, 2, p0, p1, p2, doubleArrayOf(0.5, 0.5, 0.0))!!
    val (restPos, restNorm) = hitSurf.evaluate(p0, p1, p2)
    assertArrayEquals(doubleArrayOf(0.5, 0.5, 0.0), restPos, 1e-6)
    assertArrayEquals(doubleArrayOf(0.0, 0.0, 1.0), restNorm, 1e-6)
    val (animPos, _) =
      hitSurf.evaluate(
        doubleArrayOf(0.0, 0.0, 1.0),
        doubleArrayOf(2.0, 0.0, 1.0),
        doubleArrayOf(0.0, 2.0, 1.0),
      )
    assertEquals(1.0, animPos[2], 1e-6)

    val reg = HotspotRegistry()
    assertNull(reg.queryHotspot("missing", doubleArrayOf(0.0, 0.0, 3.0), { null }))
    reg.register(HotspotRecord("hotspot-1", doubleArrayOf(0.0, 0.0, 0.5), doubleArrayOf(0.0, 0.0, 1.0)))
    val front =
      reg.queryHotspot(
        "hotspot-1",
        doubleArrayOf(0.0, 0.0, 3.0),
        { doubleArrayOf(150.0, 75.0, 0.5) },
      )!!
    assertTrue(front.facingCamera)
    assertEquals("0.0m 0.0m 0.5m", front.positionString)
    reg.updateHotspot("hotspot-1", surface = hitSurf)
    val pinned =
      reg.queryHotspot(
        "hotspot-1",
        doubleArrayOf(0.0, 0.0, -3.0),
        { doubleArrayOf(150.0, 75.0, 0.5) },
        { it.evaluate(p0, p1, p2) },
      )!!
    assertFalse(pinned.facingCamera)

    val idx = GltfSceneIndex(HIERARCHY)
    val matPick = MaterialPicker.materialFromHit(nodeIndex = 2, primitiveIndex = 0, sceneIndex = idx)
    assertNotNull(matPick)
    assertEquals(1, matPick!!.materialIndex)
    assertNull(MaterialPicker.materialFromHit(nodeIndex = 99, sceneIndex = idx))
  }

  @Test
  fun sceneGraphSamplersTexturesAndVariantAuthoring() {
    var sampler = SamplerState()
    assertEquals(9987, sampler.minFilter)
    assertEquals(9729, sampler.magFilter)
    assertEquals(10497, sampler.wrapS)
    assertEquals(10497, sampler.wrapT)
    assertFalse(sampler.hasTextureTransform)

    sampler = sampler.withMinFilter(9728).withMinFilter(12345)
    assertEquals(9728, sampler.minFilter)
    sampler = sampler.withMagFilter(9728).withMagFilter(9987)
    assertEquals(9728, sampler.magFilter)
    sampler = sampler.withWrapS(33071).withWrapT(33648).withWrapS(999)
    assertEquals(33071, sampler.wrapS)
    assertEquals(33648, sampler.wrapT)
    sampler = sampler.withRotation(0.25).withScale(2.0, 3.0).withOffset(0.1, 0.2)
    assertTrue(sampler.hasTextureTransform)
    sampler = sampler.withRotation(null).withScale(null, null).withOffset(null, null)
    assertFalse(sampler.hasTextureTransform)

    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "extensions": {
          "KHR_materials_variants": {
            "variants": [{"name": "Purple"}, {"name": "Gold"}]
          }
        },
        "images": [
          {"name": "albedo", "uri": "albedo.png", "mimeType": "image/png"},
          {"name": "embedded", "bufferView": 0, "mimeType": "image/png"}
        ],
        "samplers": [
          {"name": "s0", "minFilter": 9729, "magFilter": 9728, "wrapS": 33071, "wrapT": 33648}
        ],
        "textures": [
          {"name": "tex0", "source": 0, "sampler": 0},
          {"name": "tex1", "source": 1}
        ],
        "materials": [
          {
            "name": "MatA",
            "pbrMetallicRoughness": {
              "baseColorFactor": [1.0, 0.0, 0.0, 1.0],
              "baseColorTexture": {
                "index": 0,
                "extensions": {
                  "KHR_texture_transform": {
                    "rotation": 0.1,
                    "offset": [0.2, 0.3],
                    "scale": [0.4, 0.5]
                  }
                }
              }
            },
            "normalTexture": {"index": 1}
          },
          {
            "name": "MatB",
            "pbrMetallicRoughness": {"baseColorFactor": [0.0, 0.0, 1.0, 1.0]}
          }
        ],
        "meshes": [
          {
            "primitives": [
              {
                "material": 0,
                "extensions": {
                  "KHR_materials_variants": {
                    "mappings": [
                      {"material": 0, "variants": [0]},
                      {"material": 1, "variants": [1]}
                    ]
                  }
                }
              }
            ]
          }
        ],
        "nodes": [{"name": "Box", "mesh": 0}]
      }"""

    val session = XRLiveRuntimeSession.fromGlb(glbOf(gltfJson))
    val baseTex = session.materialTextureSlots(0)?.texture(TextureSlot.BASE_COLOR)
    assertNotNull(baseTex)
    assertEquals("external", baseTex!!.source.type)
    assertEquals("albedo.png", baseTex.source.uri)
    assertEquals(9729, baseTex.sampler.minFilter)
    assertEquals(9728, baseTex.sampler.magFilter)
    assertEquals(33071, baseTex.sampler.wrapS)
    assertEquals(33648, baseTex.sampler.wrapT)
    assertEquals(0.1, baseTex.sampler.rotation, 1e-6)
    assertEquals(0.2, baseTex.sampler.offsetU, 1e-6)
    assertEquals(0.5, baseTex.sampler.scaleV, 1e-6)
    val normTex = session.materialTextureSlots(0)?.texture(TextureSlot.NORMAL)
    assertNotNull(normTex)
    assertEquals("embedded", normTex!!.source.type)
    assertEquals(0, normTex.source.bufferView)

    session.updateMaterialSampler(0, TextureSlot.BASE_COLOR) { it.withRotation(0.5) }
    assertEquals(
      0.5,
      session.materialTextureSlots(0)!!.texture(TextureSlot.BASE_COLOR)!!.sampler.rotation,
      1e-6,
    )
    session.setMaterialTexture(0, TextureSlot.NORMAL, null)
    assertNull(session.materialTextureSlots(0)!!.texture(TextureSlot.NORMAL))

    // Variant authoring lifecycle.
    assertEquals(listOf("Purple", "Gold"), session.availableVariants)
    assertTrue(session.hasVariant("Purple"))
    assertTrue(session.materialHasVariant(0, "Purple"))
    assertTrue(session.materialIsActive(0))
    assertFalse(session.materialIsActive(1))

    // Collision returns null.
    assertNull(session.createMaterialInstanceForVariant(0, "Dup", "Purple"))

    // Create variant + clone material + activate.
    val clonedIdx = session.createMaterialInstanceForVariant(0, "Emerald", "Green", true)
    assertEquals(2, clonedIdx)
    assertEquals("Emerald", session.materialName(2))
    assertEquals("Green", session.activeVariantName)
    assertTrue(session.materialIsActive(2))
    assertFalse(session.materialIsActive(0))
    assertTrue(session.materialHasVariant(2, "Green"))

    // Cloned variant material exposes PBR getters.
    val clonedColor = session.materialColor(2)!!
    assertEquals(1.0f, clonedColor[0], 1e-5f)
    assertEquals(0.0f, clonedColor[1], 1e-5f)
    assertEquals(1.0f, session.materialMetallic(2), 1e-5f)
    assertEquals(1.0f, session.materialRoughness(2), 1e-5f)
    assertFalse(session.materialAlphaBlend(2))
    assertEquals(0.5f, session.materialAlphaCutoff(2), 1e-5f)
    assertEquals(3, session.materialEmissive(2)!!.size)

    val variantEvents = ArrayList<String?>()
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onVariantChanged(variantName: String?) {
          variantEvents.add(variantName)
        }
      }

    // createVariant + duplicate no-op + setMaterialToVariant.
    session.createVariant("Custom")
    session.createVariant("Custom")
    assertEquals(listOf("Purple", "Gold", "Green", "Custom"), session.availableVariants)
    session.setMaterialToVariant(1, "Custom")
    assertTrue(session.materialHasVariant(1, "Custom"))

    // Rename active variant & delete variant.
    session.updateVariantName("Green", "EmeraldVar")
    assertEquals("EmeraldVar", session.activeVariantName)
    assertTrue(session.hasVariant("EmeraldVar"))
    assertFalse(session.hasVariant("Green"))
    assertEquals("EmeraldVar", variantEvents.last())

    session.deleteVariant("Gold")
    assertFalse(session.hasVariant("Gold"))
    assertFalse(session.materialHasVariant(1, "Gold"))
    assertEquals(listOf("Purple", "EmeraldVar", "Custom"), session.availableVariants)

    // Deleting the active variant notifies listener with null.
    session.deleteVariant("EmeraldVar")
    assertNull(session.activeVariantName)
    assertNull(variantEvents.last())

    assertTrue(session.selectVariant("Custom"))
    assertEquals(1, session.meshPrimitiveMaterial(0, 0))
  }

  @Test
  fun sceneGraphMaterialExtensionsParsingAndMutation() {
    val texturesJson = (0 until 12).joinToString(",") { """{"name":"extTex$it","source":0}""" }
    val json =
      """{
      "asset":{"version":"2.0"},
      "images":[{"name":"img0","uri":"ext.png"}],
      "textures":[$texturesJson],
      "materials":[{
        "name":"PBRNext",
        "emissiveFactor":[0.2,0.4,0.6],
        "extensions":{
          "KHR_materials_emissive_strength":{"emissiveStrength":3.5},
          "KHR_materials_clearcoat":{
            "clearcoatFactor":0.8,
            "clearcoatRoughnessFactor":0.15,
            "clearcoatTexture":{"index":0},
            "clearcoatRoughnessTexture":{"index":1},
            "clearcoatNormalTexture":{"index":2,"scale":0.6}
          },
          "KHR_materials_ior":{"ior":1.7},
          "KHR_materials_sheen":{
            "sheenColorFactor":[0.9,0.3,0.2],
            "sheenRoughnessFactor":0.45,
            "sheenColorTexture":{"index":3},
            "sheenRoughnessTexture":{"index":4}
          },
          "KHR_materials_transmission":{
            "transmissionFactor":0.85,
            "transmissionTexture":{"index":5}
          },
          "KHR_materials_volume":{
            "thicknessFactor":1.2,
            "attenuationDistance":4.5,
            "attenuationColor":[0.1,0.8,0.4],
            "thicknessTexture":{"index":6}
          },
          "KHR_materials_specular":{
            "specularFactor":0.75,
            "specularColorFactor":[0.6,0.7,0.8],
            "specularTexture":{"index":7},
            "specularColorTexture":{"index":8}
          },
          "KHR_materials_iridescence":{
            "iridescenceFactor":0.9,
            "iridescenceIor":1.4,
            "iridescenceThicknessMinimum":120.0,
            "iridescenceThicknessMaximum":520.0,
            "iridescenceTexture":{"index":9},
            "iridescenceThicknessTexture":{"index":10}
          },
          "KHR_materials_anisotropy":{
            "anisotropyStrength":0.65,
            "anisotropyRotation":0.785,
            "anisotropyTexture":{"index":11}
          }
        }
      }],
      "meshes":[{"primitives":[{"material":0}]}],
      "nodes":[{"name":"Sphere","mesh":0}]
    }"""

    val session = XRLiveRuntimeSession.fromGlb(glbOf(json))
    val em = session.materialEmissive(0)
    assertNotNull(em)
    // Effective emission: emissiveFactor x KHR_materials_emissive_strength (3.5).
    assertEquals(0.7f, em!![0], 1e-5f)
    assertEquals(1.4f, em[1], 1e-5f)
    assertEquals(2.1f, em[2], 1e-5f)

    val ext = session.materialExtensions(0)!!
    assertEquals(3.5f, ext.emissiveStrength, 1e-5f)
    assertEquals(0.8f, ext.clearcoatFactor, 1e-5f)
    assertEquals(0.15f, ext.clearcoatRoughnessFactor, 1e-5f)
    assertEquals(0.6f, ext.clearcoatNormalScale, 1e-5f)
    assertEquals(1.7f, ext.ior, 1e-5f)
    assertEquals(0.9f, ext.sheenColorFactor.r, 1e-5f)
    assertEquals(0.45f, ext.sheenRoughnessFactor, 1e-5f)
    assertEquals(0.85f, ext.transmissionFactor, 1e-5f)
    assertEquals(1.2f, ext.thicknessFactor, 1e-5f)
    assertEquals(4.5f, ext.attenuationDistance, 1e-5f)
    assertEquals(0.8f, ext.attenuationColor.g, 1e-5f)
    assertEquals(0.75f, ext.specularFactor, 1e-5f)
    assertEquals(0.8f, ext.specularColorFactor.b, 1e-5f)
    assertEquals(0.9f, ext.iridescenceFactor, 1e-5f)
    assertEquals(1.4f, ext.iridescenceIor, 1e-5f)
    assertEquals(120f, ext.iridescenceThicknessMinimum, 1e-5f)
    assertEquals(520f, ext.iridescenceThicknessMaximum, 1e-5f)
    assertEquals(0.65f, ext.anisotropyStrength, 1e-5f)
    assertEquals(0.785f, ext.anisotropyRotation, 1e-5f)

    val slots = session.materialTextureSlots(0)!!
    val expectedSlots =
      listOf(
        TextureSlot.CLEARCOAT,
        TextureSlot.CLEARCOAT_ROUGHNESS,
        TextureSlot.CLEARCOAT_NORMAL,
        TextureSlot.SHEEN_COLOR,
        TextureSlot.SHEEN_ROUGHNESS,
        TextureSlot.TRANSMISSION,
        TextureSlot.THICKNESS,
        TextureSlot.SPECULAR,
        TextureSlot.SPECULAR_COLOR,
        TextureSlot.IRIDESCENCE,
        TextureSlot.IRIDESCENCE_THICKNESS,
        TextureSlot.ANISOTROPY,
      )
    expectedSlots.forEachIndexed { idx, slot ->
      assertEquals("extTex$idx", slots.texture(slot)?.name)
    }

    var lastEmissive: FloatArray? = null
    var lastNotifiedIdx = -1
    var notifyCount = 0
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onMaterialChanged(
          materialIndex: Int,
          baseColorFactor: FloatArray,
          emissiveFactor: FloatArray,
          metallicFactor: Float,
          roughnessFactor: Float,
        ) {
          lastEmissive = emissiveFactor.copyOf()
          lastNotifiedIdx = materialIndex
          notifyCount++
        }
      }

    session.setMaterialEmissiveFactor(0, 1f, 0.5f, 0f)
    session.setMaterialEmissiveStrength(0, 5f)
    session.setMaterialClearcoatFactor(0, 0.4f)
    session.setMaterialClearcoatRoughnessFactor(0, 0.25f)
    session.setMaterialClearcoatNormalScale(0, 1.5f)
    session.setMaterialIor(0, 2.1f)
    session.setMaterialSheenColorFactor(0, 0.2f, 0.8f, 0.9f)
    session.setMaterialSheenRoughnessFactor(0, 0.3f)
    session.setMaterialTransmissionFactor(0, 0.5f)
    session.setMaterialThicknessFactor(0, 2f)
    session.setMaterialAttenuationDistance(0, Float.POSITIVE_INFINITY)
    session.setMaterialAttenuationColor(0, 0.5f, 0.6f, 0.7f)
    session.setMaterialSpecularFactor(0, 0.9f)
    session.setMaterialSpecularColorFactor(0, 0.3f, 0.4f, 0.5f)
    session.setMaterialIridescenceFactor(0, 0.7f)
    session.setMaterialIridescenceIor(0, 1.6f)
    session.setMaterialIridescenceThicknessMinimum(0, 200f)
    session.setMaterialIridescenceThicknessMaximum(0, 600f)
    session.setMaterialAnisotropyStrength(0, 0.8f)
    session.setMaterialAnisotropyRotation(0, -0.5f)

    // Invalid NaN / negative inputs ignored without firing listener.
    val countBeforeInvalid = notifyCount
    session.setMaterialEmissiveStrength(0, Float.NaN)
    session.setMaterialIor(0, -1f)
    session.setMaterialAttenuationDistance(0, -2f)
    assertEquals(countBeforeInvalid, notifyCount)

    // Raw factor 1.0 x host-set strength 5.0.
    assertEquals(5f, lastEmissive!![0], 1e-5f)
    assertEquals(2.5f, lastEmissive!![1], 1e-5f)
    assertEquals(0.4f, session.materialClearcoat(0), 1e-5f)
    val updated = session.materialExtensions(0)!!
    assertEquals(5f, updated.emissiveStrength, 1e-5f)
    assertEquals(1.5f, updated.clearcoatNormalScale, 1e-5f)
    assertEquals(2.1f, updated.ior, 1e-5f)
    assertTrue(updated.attenuationDistance.isInfinite())
    assertEquals(600f, updated.iridescenceThicknessMaximum, 1e-5f)
    assertEquals(-0.5f, updated.anisotropyRotation, 1e-5f)

    // Cloned variant inherits extensions and notifies listener on mutation.
    val clonedIdx = session.createMaterialInstanceForVariant(0, "PBRNextClone", "Alt")
    assertNotNull(clonedIdx)
    assertEquals(updated, session.materialExtensions(clonedIdx!!))
    val countBeforeCloneEdit = notifyCount
    session.setMaterialIor(clonedIdx, 1.9f)
    assertEquals(countBeforeCloneEdit + 1, notifyCount)
    assertEquals(clonedIdx, lastNotifiedIdx)
    session.setMaterialEmissiveFactor(clonedIdx, 0.2f, 0.3f, 0.4f)
    assertEquals(countBeforeCloneEdit + 2, notifyCount)
    // Raw factor 0.2 x the clone's inherited strength 5.0.
    assertEquals(1f, lastEmissive!![0], 1e-5f)
  }

  @Test
  fun extraModelsARExtrasAndHotspotModelIndex() {
    val glb = glbOf("""{"asset":{"version":"2.0"},"nodes":[{"name":"Root"}]}""")
    val session = XRLiveRuntimeSession.fromGlb(glb)!!

    val changedIndices = ArrayList<Int>()
    session.onExtraModelChanged = { idx, _ -> changedIndices.add(idx) }

    val idx1 =
      session.addExtraModel(
        ExtraModelSpec(
          id = "horse",
          src = "Horse.glb",
          offset = doubleArrayOf(5.0, 0.0, 0.0),
          orientation = doubleArrayOf(0.0, 0.0, Math.PI / 2.0),
          scale = doubleArrayOf(1.0, 1.0, 1.0),
          animationName = "horse_A_",
          animationDuration = 1.2,
        )
      )
    assertEquals(1, idx1)
    assertEquals(1, session.extraModels.size)
    assertTrue(session.boundsAndShadowDirty)
    assertEquals(1.2, session.combinedAnimationDuration, 1e-6)

    // Background extra model is excluded from combined bounds.
    val idx2 =
      session.addExtraModel(
        ExtraModelSpec(
          id = "bg",
          src = "Backdrop.glb",
          offset = doubleArrayOf(100.0, 0.0, 0.0),
          background = true,
        )
      )
    assertEquals(2, idx2)
    val (_, max1) =
      session.combinedBounds(
        doubleArrayOf(-0.5, -0.5, -0.5),
        doubleArrayOf(0.5, 0.5, 0.5),
      )
    assertFalse(session.boundsAndShadowDirty)
    assertEquals(5.5, max1[0], 1e-5)

    // Dynamic transform update marks bounds dirty until flushed.
    assertTrue(session.updateExtraModel("horse", offset = doubleArrayOf(10.0, 0.0, 0.0)))
    assertTrue(session.boundsAndShadowDirty)
    val (_, max2) =
      session.combinedBounds(
        doubleArrayOf(-0.5, -0.5, -0.5),
        doubleArrayOf(0.5, 0.5, 0.5),
      )
    assertFalse(session.boundsAndShadowDirty)
    assertEquals(10.5, max2[0], 1e-5)

    // data-model-index overrides legacy 8-number data-surface modelIndex 0 and transforms static hotspots.
    val legacySurface = HotspotSurface.parse("0 0 0 1 2 0.3 0.3 0.4")!!
    assertEquals(0, legacySurface.modelIndex)
    session.hotspots.register(
      HotspotRecord(name = "hotspot-extra", surface = legacySurface, modelIndex = 1)
    )
    assertEquals(1, session.hotspots.resolvedModelIndex("hotspot-extra"))
    var evaluatedModelIndex = -1
    session.hotspots.queryHotspot(
      name = "hotspot-extra",
      cameraPosition = doubleArrayOf(10.0, 0.0, 5.0),
      project = { doubleArrayOf(100.0, 100.0, 0.5) },
      evaluateSurface = { surf ->
        evaluatedModelIndex = surf.modelIndex
        doubleArrayOf(10.0, 0.0, 0.0) to doubleArrayOf(0.0, 0.0, 1.0)
      },
    )
    assertEquals(1, evaluatedModelIndex)

    session.hotspots.register(
      HotspotRecord(
        name = "hotspot-static",
        position = doubleArrayOf(0.0, 0.0, 1.0),
        normal = doubleArrayOf(0.0, 0.0, 1.0),
        modelIndex = 1,
      )
    )
    val staticData =
      session.hotspots.queryHotspot(
        name = "hotspot-static",
        cameraPosition = doubleArrayOf(15.0, 0.0, 0.0),
        project = { doubleArrayOf(200.0, 100.0, 0.5) },
        transformForModel = { mi, p, n -> session.transformHotspot(p, n, mi) },
      )!!
    // 90 deg yaw rotates (0,0,1) -> (1,0,0), plus offset (10,0,0) => (11,0,0)
    assertEquals(11.0, staticData.position[0], 1e-5)
    assertTrue(staticData.facingCamera)

    // Remove extra model.
    assertTrue(session.removeExtraModel("horse"))
    assertEquals(1, session.extraModels.size)
    assertTrue(changedIndices.isNotEmpty())

    // AR extras: arUsdzMaxTextureSize, xrEnvironment, arTrackingStatus transitions.
    session.setARUsdzMaxTextureSize(1024)
    assertEquals(1024, session.arUsdzMaxTextureSize)
    assertEquals("1024", session.arUsdzMaxTextureSizeString)
    session.setARUsdzMaxTextureSize(4)
    assertEquals(16, session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize(0)
    assertEquals(16, session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize(-10)
    assertEquals(16, session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize("512.9")
    assertEquals(512, session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize("1024px")
    assertNull(session.arUsdzMaxTextureSize)
    assertEquals("auto", session.arUsdzMaxTextureSizeString)
    session.setARUsdzMaxTextureSize("auto")
    assertNull(session.arUsdzMaxTextureSize)
    session.setARUsdzMaxTextureSize(null)
    assertNull(session.arUsdzMaxTextureSize)

    session.setStudioEnvironmentMode(" LEGACY ")
    assertEquals("legacy", session.studioEnvironmentMode)
    session.setStudioEnvironmentMode("neutral")
    assertEquals("neutral", session.studioEnvironmentMode)

    val uhdr = DaylightController.parseUltraHDRGainMapXmp(
      """<rdf:Description hdrgm:Version="1.0" hdrgm:GainMapMax="2.0" hdrgm:Gamma="1" hdrgm:OffsetSDR="0" hdrgm:OffsetHDR="0" hdrgm:BaseRenditionIsHDR="False">true</rdf:Description>"""
    )!!
    assertEquals(listOf(2.0, 2.0, 2.0), uhdr.gainMapMax)
    assertFalse(uhdr.baseRenditionIsHDR)
    val uhdrRgb = DaylightController.parseUltraHDRGainMapXmp(
      """<rdf:Description><hdrgm:GainMapMax><rdf:Seq><rdf:li>1</rdf:li><rdf:li>2</rdf:li><rdf:li>3</rdf:li></rdf:Seq></hdrgm:GainMapMax></rdf:Description>"""
    )!!
    assertEquals(listOf(1.0, 2.0, 3.0), uhdrRgb.gainMapMax)
    assertEquals(
      4.0,
      DaylightController.reconstructUltraHDRChannel(
        sdrSrgb = 1.0, gainSample = 1.0, gainMapMin = 0.0, gainMapMax = 2.0, gamma = 1.0,
        offsetSDR = 0.0, offsetHDR = 0.0,
      ),
      1e-5,
    )

    session.xrEnvironment = true
    assertTrue(session.xrEnvironment)

    val trackingEvents = ArrayList<ARTrackingStatus>()
    session.onARTrackingChanged = { trackingEvents.add(it) }
    session.setARTrackingStatus(ARTrackingStatus.NOT_TRACKING)
    session.setARTrackingStatus(ARTrackingStatus.NOT_TRACKING) // duplicate ignored
    session.setARTrackingStatus(ARTrackingStatus.TRACKING)
    assertEquals(listOf(ARTrackingStatus.NOT_TRACKING, ARTrackingStatus.TRACKING), trackingEvents)
  }

  private class FakeRenderer : ThreeLiveSceneRenderer {
    override var listener: ThreeLiveRendererListener? = null
    val visible = HashMap<Int, Boolean>()
    val transforms = HashMap<Int, FloatArray>()
    val animations = ArrayList<Int>()
    var hasCamera = false

    override fun cameraMatrices(world: FloatArray, projection: FloatArray): Boolean {
      if (!hasCamera) return false
      world.fill(0f)
      world[0] = 1f
      world[5] = 1f
      world[10] = 1f
      world[14] = 5f
      world[15] = 1f
      projection.fill(0f)
      projection[0] = 1f
      projection[5] = 1f
      projection[10] = -1f
      projection[11] = -1f
      projection[14] = -0.2f
      return true
    }

    override fun captureFrame(maxEdge: Int, callback: (CapturedFrame?) -> Unit) {
      val world = FloatArray(16)
      val proj = FloatArray(16)
      if (!cameraMatrices(world, proj)) {
        callback(null)
      } else {
        callback(CapturedFrame(byteArrayOf(1), 64, 64, world, proj, 1L))
      }
    }

    override fun load(glb: ByteBuffer) {}

    override fun setCameraOptions(options: ThreeLiveCameraOptions) {}

    override fun setNodeTransform(
      nodeIndex: Int,
      translation: FloatArray,
      rotation: FloatArray,
      scale: FloatArray,
    ) {
      transforms[nodeIndex] = translation.copyOf()
    }

    override fun setNodeVisible(nodeIndex: Int, visible: Boolean) {
      this.visible[nodeIndex] = visible
    }

    override fun setMaterialFactors(
      materialIndex: Int,
      baseColorFactor: FloatArray,
      emissiveFactor: FloatArray,
      metallicFactor: Float,
      roughnessFactor: Float,
    ) {}

    var lastSelectedNodes: IntArray = IntArray(0)
    var outlineSpec: String = ""
    var outlineSelected: Boolean = false
    var outlineColor: String = ""

    override fun setSelectedNodes(nodeIndices: IntArray) {
      lastSelectedNodes = nodeIndices.copyOf()
    }

    override fun setOutlineOptions(
      outlineSpec: String,
      outlineSelected: Boolean,
      outlineColor: String,
    ) {
      this.outlineSpec = outlineSpec
      this.outlineSelected = outlineSelected
      this.outlineColor = outlineColor
    }

    override fun playAnimation(animationIndex: Int) {
      animations.add(animationIndex)
    }

    override fun dispose() {}
  }

  @Test
  fun resetCameraRestoresUnpinnedOrbitAndZoomWhilePreservingBounds() {
    val cam = OrbitCameraState()
    cam.setBounds(doubleArrayOf(2.0, 1.0, -3.0), 4.0)
    val defaultTheta = cam.theta
    val defaultPhi = cam.phi
    val defaultDistance = cam.distance
    val defaultFov = cam.fieldOfViewDeg

    // Simulate user orbiting, zooming, and panning on a scene with NO authored camera-orbit.
    cam.drag(120.0, 45.0, 1000L)
    cam.zoom(2.0, 1000L)
    cam.snap()
    assertTrue(Math.abs(cam.theta - defaultTheta) > 0.1)
    assertTrue(Math.abs(cam.distance - defaultDistance) > 0.1)

    // Calling applyOptions("") without authored orbit intentionally preserves user orbit;
    // explicit resetCamera() must restore default orbit, zoom, target, and FOV while keeping bounds.
    cam.applyOptions(ThreeLiveCameraOptions())
    assertTrue(Math.abs(cam.distance - defaultDistance) > 0.1)

    cam.resetCamera()
    assertEquals(defaultTheta, cam.theta, 1e-6)
    assertEquals(defaultPhi, cam.phi, 1e-6)
    assertEquals(defaultDistance, cam.distance, 1e-6)
    assertEquals(defaultFov, cam.fieldOfViewDeg, 1e-6)
    assertArrayEquals(doubleArrayOf(2.0, 1.0, -3.0), cam.target(), 1e-6)
  }

  @Test
  fun selectionOutlineResolverAndBindingForwardParity() {
    // 1. outline="none" suppresses everything including per-node traits.
    assertNull(
      XRLiveOutlineResolver.resolveNodeOutline(
        nodeName = "Box",
        traitOutline = XROutlineTrait(enabled = true, color = "#ff0000"),
        isSelected = true,
        anySelected = true,
        outlineSpec = "none",
        outlineSelected = true,
        outlineColor = "#38bdf8",
      )
    )
    // 2. selected-meshes + outline-selected + outline-color outlines only selected nodes.
    val selOut =
      XRLiveOutlineResolver.resolveNodeOutline(
        nodeName = "Box",
        traitOutline = null,
        isSelected = true,
        anySelected = true,
        outlineSpec = "",
        outlineSelected = true,
        outlineColor = "#ff8800",
      )
    assertNotNull(selOut)
    assertEquals("#ff8800", selOut!!.color)
    assertNull(
      XRLiveOutlineResolver.resolveNodeOutline(
        nodeName = "Ball",
        traitOutline = null,
        isSelected = false,
        anySelected = true,
        outlineSpec = "",
        outlineSelected = true,
        outlineColor = "#ff8800",
      )
    )
    // 3. Host outline="#00ff88 4.5 pulse" skips staging meshes like ground_plane.
    val hostOut =
      XRLiveOutlineResolver.resolveNodeOutline(
        nodeName = "Chair",
        traitOutline = null,
        isSelected = false,
        anySelected = false,
        outlineSpec = "#00ff88 4.5 pulse",
      )
    assertNotNull(hostOut)
    assertEquals("#00ff88", hostOut!!.color)
    assertEquals(4.5, hostOut.thickness, 1e-6)
    assertTrue(hostOut.pulse)
    assertNull(
      XRLiveOutlineResolver.resolveNodeOutline(
        nodeName = "ground_plane",
        traitOutline = null,
        isSelected = false,
        anySelected = false,
        outlineSpec = "#00ff88 4.5 pulse",
      )
    )
    // 4. Bounding-box wireframe bar geometry produces 12 edges (96 verts, 432 indices).
    val identity =
      doubleArrayOf(
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
      )
    val geom =
      XRLiveOutlineResolver.buildSelectionOutlineBoxGeometry(
        doubleArrayOf(-1.0, 0.0, -1.0, 1.0, 2.0, 1.0),
        identity,
        3.0,
      )
    assertNotNull(geom)
    assertEquals(12 * 8 * 3, geom!!.first.size)
    assertEquals(12 * 36, geom.second.size)
    assertTrue(geom.first.all { it.isFinite() })

    // 5. ThreeLiveRuntimeBinding forwards setSelectedMeshes + setOutlineOptions to renderer.
    val fake = FakeRenderer()
    val binding = ThreeLiveRuntimeBinding(fake, glbOf(HIERARCHY))
    val selected = binding.setSelectedMeshes("""["Box","Ball"]""")
    assertEquals(setOf(1, 2), selected)
    assertArrayEquals(intArrayOf(1, 2), fake.lastSelectedNodes)
    binding.setOutlineOptions(outlineSpec = "", outlineSelected = true, outlineColor = "#38bdf8")
    assertEquals(true, fake.outlineSelected)
    assertEquals("#38bdf8", fake.outlineColor)
    binding.dispose()
  }

  private fun glbOf(json: String): ByteBuffer {
    val jsonBytes = json.toByteArray(Charsets.UTF_8)
    val paddedLen = (jsonBytes.size + 3) and -4
    val totalLen = 12 + 8 + paddedLen
    val glb = ByteBuffer.allocateDirect(totalLen).order(ByteOrder.LITTLE_ENDIAN)
    glb.putInt(0x46546C67)
    glb.putInt(2)
    glb.putInt(totalLen)
    glb.putInt(paddedLen)
    glb.putInt(0x4E4F534A)
    glb.put(jsonBytes)
    while (glb.position() < totalLen) glb.put(0x20.toByte())
    glb.rewind()
    return glb
  }

  private companion object {
    /**
     * Group (0) -> Box (1, mesh 0) + Ball (2, mesh 1), Light (3). Selecting the group (or a child)
     * toggles the group's visibility; `event/onStart` starts animation 0; event "raise" moves the
     * light up over 1 s and sends "raised".
     */
    const val HIERARCHY =
      """{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0,3]}],
      "nodes":[{"name":"Group","children":[1,2]},{"name":"Box","mesh":0},{"name":"Ball","mesh":1},{"name":"Light"}],
      "meshes":[{"name":"BoxMesh","primitives":[{"material":0}]},{"name":"BallMesh","primitives":[{"material":1},{}]}],
      "materials":[{},{}],"animations":[{"name":"Spin"}],
      "extensionsUsed":["KHR_interactivity"],
      "extensions":{"KHR_interactivity":{"graphs":[{
        "variables":[{"id":"vis","type":"bool","value":true}],
        "events":[{"id":"raise"},{"id":"raised"}],
        "nodes":[
          {"op":"pointer/onSelect","configuration":{"nodeIndex":0},"flows":{"out":{"node":3}}},
          {"op":"variable/get","configuration":{"variable":0}},
          {"op":"math/not","values":{"a":{"node":1,"socket":"value"}}},
          {"op":"variable/set","configuration":{"variable":0},"values":{"value":{"node":2,"socket":"value"}},"flows":{"out":{"node":4}}},
          {"op":"pointer/set","configuration":{"pointer":"/nodes/0/extensions/KHR_node_visibility/visible"},"values":{"value":{"node":1,"socket":"value"}}},
          {"op":"event/onStart","flows":{"out":{"node":6}}},
          {"op":"animation/start","configuration":{"animation":0}},
          {"op":"event/receive","configuration":{"event":0},"flows":{"out":{"node":8}}},
          {"op":"pointer/interpolate","configuration":{"pointer":"/nodes/3/translation"},"values":{"value":{"value":[0,2,0]},"duration":{"value":1}},"flows":{"out":{"node":9}}},
          {"op":"event/send","configuration":{"event":1}}
        ]}]}}}"""
  }
}
