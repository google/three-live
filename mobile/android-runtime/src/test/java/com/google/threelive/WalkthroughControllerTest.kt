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

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Phase P3 cross-platform parity tests for [WalkthroughController] on Android. */
class WalkthroughControllerTest {

  private fun addFloor(wt: WalkthroughController) {
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Floor",
        minX = -20.0, minY = -0.2, minZ = -20.0,
        maxX = 20.0, maxY = 0.0, maxZ = 20.0,
        walkable = true,
      )
    )
  }

  @Test
  fun cameraStartDragLookFovAndDampedWASD() {
    val wt = WalkthroughController()
    addFloor(wt)
    assertTrue(wt.applyCameraStart("1 0 2 90 10"))
    assertEquals(1.0, wt.pose.x, 1e-6)
    assertEquals(90.0, wt.pose.yawDeg, 1e-6)

    wt.applyLookDelta(-90.0, 120.0)
    assertEquals(0.0, wt.pose.yawDeg, 1e-6)
    assertEquals(85.0, wt.pose.pitchDeg, 1e-6)

    wt.walkFov = 80.0
    assertEquals(80.0, wt.walkFov, 1e-6)
    wt.walkFov = 200.0
    assertEquals(110.0, wt.walkFov, 1e-6)

    val startZ = wt.pose.z
    wt.setKeyDown("w", true)
    repeat(20) { wt.step(0.05) }
    assertTrue(wt.pose.z < startZ - 0.8)
    wt.setKeyDown("w", false)
    val afterRelease = wt.pose.z
    repeat(20) { wt.step(0.05) }
    assertTrue(wt.pose.z < afterRelease)
  }

  @Test
  fun wallCollisionStairClimbingJumpCrouchAndFlight() {
    val wt = WalkthroughController()
    addFloor(wt)
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Wall",
        minX = -5.0, minY = 0.0, minZ = -2.2,
        maxX = 5.0, maxY = 3.0, maxZ = -2.0,
        walkable = false,
      )
    )
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Overhang",
        minX = 4.0, minY = 1.4, minZ = -1.0,
        maxX = 6.0, maxY = 2.0, maxZ = 1.0,
        walkable = false,
      )
    )
    for (i in 0 until 3) {
      val x0 = -8.0 + i * 0.6
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name = "Step_$i",
          minX = x0, minY = 0.0, minZ = -1.0,
          maxX = x0 + 0.6, maxY = (i + 1) * 0.2, maxZ = 1.0,
          walkable = true,
        )
      )
    }
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "TopLanding",
        minX = -6.2, minY = 0.0, minZ = -1.0,
        maxX = -3.5, maxY = 0.6, maxZ = 1.0,
        walkable = true,
      )
    )

    wt.teleportTo(0.0, 0.0, -1.0, yawDeg = 0.0)
    wt.setKeyDown("w", true)
    repeat(40) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue(wt.pose.z > -2.0 + wt.config.capsuleRadius - 0.05)

    // Climb 3x0.2m stairs along +X — must stay standing (no false auto-crouch on risers).
    wt.teleportTo(-8.3, 0.0, 0.0, yawDeg = -90.0)
    wt.setKeyDown("w", true)
    repeat(40) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should climb 3x0.2m stairs", wt.pose.y >= 0.55)
    assertFalse("Climbing unobstructed stairs must not trigger auto-crouch", wt.pose.crouching)
    assertTrue("Eye height should stay at standing height on stairs", wt.pose.eyeHeight > 1.55)

    // Jump & land.
    wt.teleportTo(0.0, 0.0, 0.0)
    wt.step(0.05)
    assertTrue(wt.jump())
    wt.step(0.1)
    assertTrue(wt.pose.y > 0.1)
    repeat(30) { wt.step(0.05) }
    assertTrue(wt.pose.grounded)
    assertEquals(0.0, wt.pose.y, 0.03)

    // Crouch under overhang stays crouched.
    wt.teleportTo(5.0, 0.0, 0.0)
    wt.setCrouching(true)
    repeat(15) { wt.step(0.05) }
    assertTrue(wt.pose.eyeHeight < 1.2)
    wt.setCrouching(false)
    wt.step(0.05)
    assertTrue("Ceiling overhang must prevent uncrouching", wt.pose.crouching)

    // Free flight.
    wt.setFlightMode(true)
    wt.setKeyDown("space", true)
    repeat(10) { wt.step(0.05) }
    wt.setKeyDown("space", false)
    assertTrue(wt.pose.y > 0.5)
    assertTrue(wt.pose.flying)
  }

  @Test
  fun tapToGlideFloorRingInteractMovingPlatformAndXRHandoff() {
    val gltf =
      """
      {
        "nodes": [
          {"name": "ElevatorCab", "translation": [0.0, 0.0, 0.0]},
          {"name": "DoorLeaf", "translation": [0.0, 0.0, -1.5]}
        ]
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession(gltf)
    val wt = WalkthroughController(session)
    wt.config.autoOpenDoors = true
    addFloor(wt)

    wt.glideTo(3.0, 0.0, -2.0, duration = 0.4)
    assertTrue(wt.floorRing.active)
    wt.step(0.1)
    wt.step(0.1)
    assertTrue(wt.floorRing.progress > 0.4)
    repeat(5) { wt.step(0.1) }
    assertFalse(wt.floorRing.active)
    assertEquals(3.0, wt.pose.x, 1e-3)
    assertEquals(-2.0, wt.pose.z, 1e-3)

    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "DoorLeaf",
        nodeIndex = 1,
        minX = -0.5, minY = 0.0, minZ = -0.1,
        maxX = 0.5, maxY = 2.1, maxZ = 0.1,
        walkable = false,
        interactive = true,
        isDoor = true,
      )
    )
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    assertEquals(1, wt.interact())

    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "ElevatorCab",
        nodeIndex = 0,
        minX = -1.0, minY = 0.0, minZ = -1.0,
        maxX = 1.0, maxY = 0.1, maxZ = 1.0,
        walkable = true,
      )
    )
    wt.teleportTo(0.0, 0.1, 0.0)
    wt.step(0.05)
    session.setNodeTransform(0, floatArrayOf(0.0f, 3.0f, 0.0f), null, null)
    wt.step(0.05)
    assertEquals("Walker should ride moving elevator cab", 3.1, wt.pose.y, 0.05)

    // XR handoff yields cleanly.
    val beforeZ = wt.pose.z
    wt.xrActive = true
    wt.setKeyDown("w", true)
    wt.step(0.1)
    assertEquals(beforeZ, wt.pose.z, 1e-6)
  }

  @Test
  fun autoCrouchUnderLowCeilingTrapPreventionManualToggleAndSofaBlocking() {
    val wt = WalkthroughController()
    addFloor(wt)
    // 1.50 m ceiling slab over z in [-4, -2], x in [-1, 1]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "AlcoveCeiling",
        minX = -1.0, minY = 1.50, minZ = -4.0,
        maxX = 1.0, maxY = 1.70, maxZ = -2.0,
        walkable = false,
      )
    )
    // Extra-low 0.95 m eave over x in [2, 4], z in [-4, -2]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "LowEave",
        minX = 2.0, minY = 0.95, minZ = -4.0,
        maxX = 4.0, maxY = 1.15, maxZ = -2.0,
        walkable = false,
      )
    )
    // 0.40 m under-sofa gap over x in [-4, -2], z in [-4, -2]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "LowSofa",
        minX = -4.0, minY = 0.40, minZ = -4.0,
        maxX = -2.0, maxY = 0.90, maxZ = -2.0,
        walkable = false,
      )
    )

    assertEquals(Double.POSITIVE_INFINITY, wt.measureHeadroom(0.0, 0.0, 0.0), 0.0)
    assertEquals(1.50, wt.measureHeadroom(0.0, 0.0, -3.0), 1e-6)
    assertEquals(0.40, wt.measureHeadroom(-3.0, 0.0, -3.0), 1e-6)

    // 1. Walk forward from outside (z=-1.4, yaw=0 -> -Z) into 1.50m alcove -> auto-crouches & enters
    wt.teleportTo(0.0, 0.0, -1.4, yawDeg = 0.0)
    wt.setKeyDown("w", true)
    repeat(22) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Walker should duck into 1.50m alcove (z=${wt.pose.z})", wt.pose.z < -2.4 && wt.pose.z > -3.8)
    assertTrue(wt.pose.crouching)
    assertTrue(wt.pose.eyeHeight <= 1.12)

    // 2a. Immediate walk-out from full standing eyeHeight right inside alcove (zero prior easing)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0)
    repeat(30) { wt.step(0.05) }
    assertFalse(wt.pose.crouching)
    wt.teleportTo(0.0, 0.0, -3.0, yawDeg = 180.0)
    wt.setKeyDown("w", true)
    repeat(35) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue("Immediate walk-out from standing eyeHeight must not trap walker (z=${wt.pose.z})", wt.pose.z > -1.0)

    // 2b. Glide directly inside alcove from open floor, then walk back out -> never trapped, stands up
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0)
    repeat(30) { wt.step(0.05) }
    assertFalse(wt.pose.crouching)
    wt.glideTo(0.0, 0.0, -3.0, duration = 0.35)
    repeat(12) { wt.step(0.05) }
    assertEquals(-3.0, wt.pose.z, 0.05)
    assertTrue(wt.pose.crouching)
    wt.teleportTo(0.0, 0.0, -3.0, yawDeg = 180.0)
    wt.setKeyDown("w", true)
    repeat(40) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    repeat(25) { wt.step(0.05) }
    assertTrue("Walker should walk out of alcove unobstructed (z=${wt.pose.z})", wt.pose.z > -1.0)
    assertFalse(wt.pose.crouching)
    assertEquals(wt.config.eyeHeight, wt.pose.eyeHeight, 0.03)

    // 3. Manual setCrouching(true) stays crouched after exiting alcove
    wt.teleportTo(0.0, 0.0, -3.0, yawDeg = 180.0)
    wt.setCrouching(true)
    wt.setKeyDown("w", true)
    repeat(40) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    repeat(25) { wt.step(0.05) }
    assertTrue(wt.pose.z > -1.0)
    assertTrue(wt.pose.crouching)
    assertEquals(wt.config.crouchHeight, wt.pose.eyeHeight, 0.03)
    wt.setCrouching(false)
    repeat(25) { wt.step(0.05) }

    // 4. 0.40m gap under sofa stays blocked & glide rejected
    wt.teleportTo(-3.0, 0.0, -1.4, yawDeg = 0.0)
    wt.glideTo(-3.0, 0.0, -3.0, duration = 0.3)
    assertFalse("Glide under 0.40m sofa should be rejected", wt.floorRing.active)
    wt.setKeyDown("w", true)
    repeat(30) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue(wt.pose.z > -2.0 + wt.config.capsuleRadius - 0.05)
    assertFalse(wt.pose.crouching)

    // 5. Extra-low 0.95m eave clamps eyeHeight <= 0.85m
    wt.teleportTo(3.0, 0.0, -3.0, yawDeg = 0.0)
    repeat(30) { wt.step(0.05) }
    assertTrue(wt.pose.crouching)
    assertTrue(wt.pose.eyeHeight <= 0.85)

    // 6. autoCrouch = false blocks standing entry into 1.50m alcove
    wt.teleportTo(0.0, 0.0, -1.4, yawDeg = 0.0)
    repeat(30) { wt.step(0.05) }
    wt.config.autoCrouch = false
    wt.setKeyDown("w", true)
    repeat(25) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertTrue(wt.pose.z > -2.0 + wt.config.capsuleRadius - 0.05)
    assertFalse(wt.pose.crouching)
  }

  @Test
  fun partialAttributeUpdatesAndLiveWalkFovPreserveModeAndPose() {
    val wt = WalkthroughController()
    val fovEvents = ArrayList<Double?>()
    wt.onWalkFovChanged = { fovEvents.add(it) }

    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH)
    wt.teleportTo(5.0, 0.2, 8.0, yawDeg = 135.0, pitchDeg = -10.0)

    // Updating non-mode attributes must NOT drop Walk -> Orbit or reset pose.
    wt.applyAttributes(
      mapOf(
        "walk-fov" to "62deg",
        "walk-speed" to "2.4m/s",
        "eye-height" to "1.75m",
      )
    )
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wt.mode)
    assertEquals(5.0, wt.pose.x, 1e-6)
    assertEquals(0.2, wt.pose.y, 1e-6)
    assertEquals(8.0, wt.pose.z, 1e-6)
    assertEquals(135.0, wt.pose.yawDeg, 1e-6)
    assertEquals(-10.0, wt.pose.pitchDeg, 1e-6)
    assertEquals(1.75, wt.pose.eyeHeight, 1e-6)
    assertEquals(62.0, wt.walkFov, 1e-6)
    assertEquals(2.4, wt.config.walkSpeed, 1e-6)
    assertFalse(wt.inheritsOrbitFov)
    assertEquals(62.0, fovEvents.last()!!, 1e-6)

    // Fly mode + live applyWalkFov + inherit + removal (null) preserve mode and pose.
    wt.setNavigationMode(WalkthroughNavigationMode.FLY)
    wt.applyWalkFov(58.0)
    assertEquals(WalkthroughNavigationMode.FLY, wt.mode)
    assertEquals(58.0, wt.walkFov, 1e-6)
    wt.applyAttributes(mapOf("walk-fov" to "inherit"))
    assertEquals(WalkthroughNavigationMode.FLY, wt.mode)
    assertTrue(wt.inheritsOrbitFov)
    assertEquals(3, fovEvents.size)
    assertEquals(null, fovEvents[2])
    wt.applyAttributes(mapOf("walk-fov" to null))
    assertFalse(wt.inheritsOrbitFov)
    assertEquals(75.0, wt.walkFov, 1e-6)
    assertEquals(5.0, wt.pose.x, 1e-6)
    assertEquals(8.0, wt.pose.z, 1e-6)

    // Explicit camera-start updates pose; explicit navigation switches mode.
    wt.applyAttributes(mapOf("camera-start" to "1m 0m 2m 45deg -5deg"))
    assertEquals(WalkthroughNavigationMode.FLY, wt.mode)
    assertEquals(1.0, wt.pose.x, 1e-6)
    assertEquals(2.0, wt.pose.z, 1e-6)
    assertEquals(45.0, wt.pose.yawDeg, 1e-6)
    assertEquals(-5.0, wt.pose.pitchDeg, 1e-6)

    // Exiting to orbit with a new walk-fov stores it without emitting a spurious walk FOV event.
    fovEvents.clear()
    wt.applyAttributes(mapOf("walk-fov" to "52", "navigation" to "orbit"))
    assertEquals(WalkthroughNavigationMode.ORBIT, wt.mode)
    assertEquals(52.0, wt.walkFov, 1e-6)
    assertEquals(1, fovEvents.size)
    assertEquals(null, fovEvents[0])

    // Updating walkFov in orbit does not emit a live callback; non-positive falls back to 75.
    wt.applyWalkFov(0.0)
    assertEquals(75.0, wt.walkFov, 1e-6)
    wt.applyWalkFov(66.0)
    assertEquals(WalkthroughNavigationMode.ORBIT, wt.mode)
    assertEquals(66.0, wt.walkFov, 1e-6)
    assertEquals(1, fovEvents.size)

    // Entering walkthrough from orbit with walk-fov in the same batch emits 60 once.
    fovEvents.clear()
    wt.applyAttributes(mapOf("walk-fov" to "60", "navigation" to "walkthrough"))
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wt.mode)
    assertEquals(60.0, wt.walkFov, 1e-6)
    assertEquals(1, fovEvents.size)
    assertEquals(60.0, fovEvents[0]!!, 1e-6)
  }

  @Test
  fun quantizedAccessorBoundsAndWalkthroughColliders() {
    // 1. glTF 2.0 §3.7.2.1 de-normalization parity (5120/5121/5122/5123/5125 + signed clamp).
    assertEquals(1.0, GltfSceneIndex.denormalizeAccessorValue(127.0, 5120, true), 1e-6)
    assertEquals(-1.0, GltfSceneIndex.denormalizeAccessorValue(-128.0, 5120, true), 1e-6)
    assertEquals(1.0, GltfSceneIndex.denormalizeAccessorValue(255.0, 5121, true), 1e-6)
    assertEquals(1.0, GltfSceneIndex.denormalizeAccessorValue(32767.0, 5122, true), 1e-6)
    assertEquals(-1.0, GltfSceneIndex.denormalizeAccessorValue(-32767.0, 5122, true), 1e-6)
    assertEquals(-1.0, GltfSceneIndex.denormalizeAccessorValue(-32768.0, 5122, true), 1e-6)
    assertEquals(1.0, GltfSceneIndex.denormalizeAccessorValue(65535.0, 5123, true), 1e-6)
    assertEquals(1.0, GltfSceneIndex.denormalizeAccessorValue(4_294_967_295.0, 5125, true), 1e-6)
    assertEquals(32767.0, GltfSceneIndex.denormalizeAccessorValue(32767.0, 5122, false), 1e-6)

    // 2. KHR_mesh_quantization room: normalized INT16 unit cube with raw integer min/max ±32767
    //    scaled into meters by node TRS (floor top y=0, ceiling bottom y=2.6, 1.4m doorway at z=-2).
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_mesh_quantization"],
        "accessors": [{
          "componentType": 5122,
          "normalized": true,
          "type": "VEC3",
          "count": 8,
          "min": [-32767, -32767, -32767],
          "max": [32767, 32767, 32767]
        }],
        "meshes": [{"name": "QUnitCube", "primitives": [{"attributes": {"POSITION": 0}}]}],
        "nodes": [
          {"name": "QFloor", "mesh": 0, "translation": [0.0, -0.1, 0.0], "scale": [8.0, 0.1, 8.0]},
          {"name": "QCeiling", "mesh": 0, "translation": [0.0, 2.7, 0.0], "scale": [8.0, 0.1, 8.0]},
          {"name": "QWallL", "mesh": 0, "translation": [-2.2, 1.3, -2.0], "scale": [1.5, 1.3, 0.1]},
          {"name": "QWallR", "mesh": 0, "translation": [2.2, 1.3, -2.0], "scale": [1.5, 1.3, 0.1]},
          {"name": "QDecorNoCollide", "mesh": 0, "translation": [0.0, 1.0, -2.0], "scale": [0.5, 1.0, 0.1], "extras": {"xr": {"collider": "none"}}},
          {"name": "__internal_helper", "mesh": 0, "translation": [0.0, 1.0, -2.0], "scale": [0.5, 1.0, 0.1]}
        ],
        "scenes": [{"nodes": [0, 1, 2, 3, 4, 5]}],
        "scene": 0
      }
      """.trimIndent()
    val index = GltfSceneIndex(gltfJson)
    val mb = index.meshBounds[0]!!
    assertEquals(-1.0, mb[0], 1e-4)
    assertEquals(1.0, mb[4], 1e-4)
    val sceneBounds = index.computeSceneBounds()!!
    assertTrue("sceneBounds must not be inflated 32767x (${sceneBounds.second})", sceneBounds.second < 20.0)

    val session = XRLiveRuntimeSession(gltfJson)
    val wt = WalkthroughController(session = session)
    val added = wt.addCollidersFromSceneIndex(index)
    assertEquals(4, added)
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0)
    wt.setKeyDown("w", true)
    repeat(45) { wt.step(0.05) }
    wt.setKeyDown("w", false)
    assertEquals(0.0, wt.pose.y, 0.02)
    assertFalse(wt.pose.crouching)
    assertEquals(wt.config.eyeHeight, wt.pose.eyeHeight, 0.05)
    assertTrue("Walker should pass cleanly through 1.4m quantized doorway (z=${wt.pose.z})", wt.pose.z < -2.4)
  }

  @Test
  fun arrowKeysTurnLookStrafeTurnSpeedAndKeyBindings() {
    val wt = WalkthroughController()
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name = "Floor",
        minX = -20.0,
        minY = -0.2,
        minZ = -20.0,
        maxX = 20.0,
        maxY = 0.0,
        maxZ = 20.0,
        walkable = true,
      )
    )
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)

    // 1. Default arrow-keys = TURN, turnSpeedDegPerSec = 85
    assertEquals(WalkthroughArrowKeysMode.TURN, wt.getArrowKeys())
    assertEquals(85.0, wt.getTurnSpeed(), 1e-6)

    wt.setKeyDown("ArrowLeft", true)
    wt.step(0.1)
    wt.step(0.1)
    wt.setKeyDown("ArrowLeft", false)
    assertEquals(17.0, wt.pose.yawDeg, 0.05)
    assertEquals(0.0, wt.pose.x, 1e-4)

    wt.setKeyDown("ArrowRight", true)
    wt.step(0.1)
    wt.step(0.1)
    wt.setKeyDown("ArrowRight", false)
    assertEquals(0.0, wt.pose.yawDeg, 0.05)

    // Alt + ArrowLeft strafes; releasing Alt before ArrowLeft smoothly switches to turning!
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowLeft", true)
    repeat(10) { wt.step(0.05) }
    assertTrue("Alt+ArrowLeft strafes left (x=${wt.pose.x})", wt.pose.x < -0.2)
    assertEquals(0.0, wt.pose.yawDeg, 0.05)
    wt.setKeyDown("AltLeft", false)
    wt.step(0.1)
    wt.step(0.1)
    wt.setKeyDown("ArrowLeft", false)
    assertEquals(17.0, wt.pose.yawDeg, 0.05)

    // Alt + ArrowUp & PageUp/PageDown pitch clamped [-85, +85]; Home levels pitch to 0
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowUp", true)
    wt.step(0.1)
    wt.step(0.1)
    wt.setKeyDown("ArrowUp", false)
    wt.setKeyDown("AltLeft", false)
    assertEquals(85.0 * 0.75 * 0.2, wt.pose.pitchDeg, 0.1)
    assertEquals(0.0, wt.pose.z, 1e-4)

    wt.setKeyDown("PageUp", true)
    repeat(30) { wt.step(0.1) }
    wt.setKeyDown("PageUp", false)
    assertEquals(85.0, wt.pose.pitchDeg, 1e-6)

    wt.setKeyDown("PageDown", true)
    repeat(60) { wt.step(0.1) }
    wt.setKeyDown("PageDown", false)
    assertEquals(-85.0, wt.pose.pitchDeg, 1e-6)

    wt.setKeyDown("Home", true)
    wt.setKeyDown("Home", false)
    assertEquals(0.0, wt.pose.pitchDeg, 1e-6)

    // 2. LOOK mode (twin-stick) and STRAFE mode (legacy)
    wt.setArrowKeys(WalkthroughArrowKeysMode.LOOK)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.setKeyDown("ArrowLeft", true)
    wt.setKeyDown("ArrowUp", true)
    wt.step(0.1)
    wt.setKeyDown("ArrowLeft", false)
    wt.setKeyDown("ArrowUp", false)
    assertEquals(8.5, wt.pose.yawDeg, 0.05)
    assertEquals(85.0 * 0.75 * 0.1, wt.pose.pitchDeg, 0.05)
    assertEquals(0.0, wt.pose.z, 1e-4)

    wt.setArrowKeys(WalkthroughArrowKeysMode.STRAFE)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.setKeyDown("ArrowLeft", true)
    repeat(10) { wt.step(0.05) }
    wt.setKeyDown("ArrowLeft", false)
    assertTrue("STRAFE ArrowLeft strafes left (x=${wt.pose.x})", wt.pose.x < -0.2)
    assertEquals(0.0, wt.pose.yawDeg, 0.05)

    // 3. turnSpeed clamping [15, 360] & continuous yawInput/pitchInput
    wt.setArrowKeys(WalkthroughArrowKeysMode.TURN)
    wt.setTurnSpeed(5.0)
    assertEquals(15.0, wt.getTurnSpeed(), 1e-6)
    wt.setTurnSpeed(999.0)
    assertEquals(360.0, wt.getTurnSpeed(), 1e-6)
    wt.setTurnSpeed(180.0)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.step(0.1, yawInput = 1.0, pitchInput = 0.5)
    assertEquals(18.0, wt.pose.yawDeg, 0.05)
    assertEquals(180.0 * 0.75 * 0.5 * 0.1, wt.pose.pitchDeg, 0.05)
    wt.setTurnSpeed(85.0)

    // 4. Turning cancels bookmark transition while preserving tap-to-glide
    wt.setBookmarks(
      listOf(
        XRLiveRuntimeSession.CameraBookmark(
          name = "Far",
          x = 6.0,
          y = 0.0,
          z = 0.0,
          yawDeg = 90.0,
          pitchDeg = 10.0,
        )
      )
    )
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    assertTrue(wt.goToBookmark("Far", instant = false, duration = 1.0))
    wt.step(0.1)
    val xMidBookmark = wt.pose.x
    wt.setKeyDown("ArrowLeft", true)
    wt.step(0.1)
    wt.setKeyDown("ArrowLeft", false)
    assertEquals(xMidBookmark, wt.pose.x, 1e-4)

    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.glideTo(0.0, 0.0, -4.0, duration = 0.4)
    wt.setKeyDown("ArrowLeft", true)
    wt.step(0.1)
    wt.step(0.1)
    wt.setKeyDown("ArrowLeft", false)
    assertTrue("Tap-to-glide continues while turning mid-glide (z=${wt.pose.z})", wt.pose.z < -1.5)
    assertEquals(17.0, wt.pose.yawDeg, 0.1)

    // 5. setKeyBindings partial override, [] disable, preset switch preservation, null reset
    wt.setKeyBindings(
      mapOf(
        WalkthroughAction.TURN_LEFT to listOf("KeyQ"),
        WalkthroughAction.JUMP to emptyList(),
      )
    )
    val kb1 = wt.getKeyBindings()
    assertEquals(listOf("KeyQ"), kb1[WalkthroughAction.TURN_LEFT])
    assertEquals(emptyList<String>(), kb1[WalkthroughAction.JUMP])
    assertEquals(listOf("KeyW", "ArrowUp"), kb1[WalkthroughAction.FORWARD])

    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.step(0.05)
    wt.setKeyDown("Space", true)
    wt.setKeyDown("Space", false)
    assertTrue("Disabled jump ([]) ignores Space", wt.pose.grounded)

    wt.setArrowKeys(WalkthroughArrowKeysMode.LOOK)
    val kb2 = wt.getKeyBindings()
    assertEquals(listOf("KeyW"), kb2[WalkthroughAction.FORWARD])
    assertEquals(listOf("KeyQ"), kb2[WalkthroughAction.TURN_LEFT])
    assertEquals(emptyList<String>(), kb2[WalkthroughAction.JUMP])

    wt.setKeyBindings(null)
    wt.setArrowKeys(WalkthroughArrowKeysMode.TURN)
    assertEquals(listOf("ArrowLeft"), wt.getKeyBindings()[WalkthroughAction.TURN_LEFT])
    assertEquals(listOf("Space"), wt.getKeyBindings()[WalkthroughAction.JUMP])

    // 6. Per-attribute applyAttributes preserves mode & pose and ignores malformed JSON
    wt.teleportTo(3.0, 0.0, -4.0, yawDeg = 25.0, pitchDeg = 0.0)
    wt.applyAttributes(
      mapOf(
        "arrow-keys" to "look",
        "turn-speed" to "120deg/s",
        "key-bindings" to """{"jump":[],"turnLeft":["KeyJ"]}""",
      )
    )
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wt.mode)
    assertEquals(3.0, wt.pose.x, 1e-6)
    assertEquals(-4.0, wt.pose.z, 1e-6)
    assertEquals(WalkthroughArrowKeysMode.LOOK, wt.getArrowKeys())
    assertEquals(120.0, wt.getTurnSpeed(), 1e-6)
    assertEquals(listOf("KeyJ"), wt.getKeyBindings()[WalkthroughAction.TURN_LEFT])
    assertEquals(emptyList<String>(), wt.getKeyBindings()[WalkthroughAction.JUMP])

    wt.applyAttributes(mapOf("key-bindings" to "{malformed json"))
    assertEquals(listOf("KeyJ"), wt.getKeyBindings()[WalkthroughAction.TURN_LEFT])

    // Empty string resets custom bindings back to active preset defaults
    wt.applyAttributes(mapOf("key-bindings" to ""))
    assertEquals(listOf("ArrowLeft"), wt.getKeyBindings()[WalkthroughAction.TURN_LEFT])
    assertEquals(listOf("Space"), wt.getKeyBindings()[WalkthroughAction.JUMP])

    // Explicitly emptied strafeLeft: [] blocks Alt+ArrowLeft strafe remap
    wt.setArrowKeys(WalkthroughArrowKeysMode.TURN)
    wt.setKeyBindings(mapOf(WalkthroughAction.STRAFE_LEFT to emptyList()))
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowLeft", true)
    repeat(8) { wt.step(0.05) }
    wt.setKeyDown("ArrowLeft", false)
    wt.setKeyDown("AltLeft", false)
    assertEquals(0.0, wt.pose.x, 1e-4)
    wt.setKeyBindings(null)

    // Keyboard move & joystick move cancelling glide clear floorRing.active
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.glideTo(0.0, 0.0, -4.0, duration = 0.5)
    assertTrue(wt.floorRing.active)
    wt.setKeyDown("KeyW", true)
    assertFalse(wt.floorRing.active)
    wt.setKeyDown("KeyW", false)

    wt.glideTo(0.0, 0.0, -4.0, duration = 0.5)
    assertTrue(wt.floorRing.active)
    wt.setMoveInput(1.0, 0.0)
    assertFalse(wt.floorRing.active)
    wt.setMoveInput(0.0, 0.0)

    // setKeyDown(..., true) is guarded in ORBIT and xrActive, and entering ORBIT clears held keys
    wt.setKeyDown("ArrowLeft", true)
    wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    wt.setKeyDown("KeyF", true)
    assertEquals(WalkthroughNavigationMode.ORBIT, wt.mode)
    wt.setKeyDown("ArrowRight", true)
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    wt.step(0.1)
    assertEquals(0.0, wt.pose.yawDeg, 1e-4)

    wt.xrActive = true
    wt.setKeyDown("KeyF", true)
    assertEquals(WalkthroughNavigationMode.WALKTHROUGH, wt.mode)
    wt.xrActive = false
  }

  @Test
  fun needsContinuousFrameIdleSleepAndWake() {
    val wt = WalkthroughController()
    addFloor(wt)
    wt.teleportTo(0.0, 0.0, 0.0, yawDeg = 0.0, pitchDeg = 0.0)
    assertTrue("teleportTo schedules a settle tick", wt.needsContinuousFrame())
    wt.step(0.0)
    assertTrue("dt == 0 tick preserves pending settle step", wt.needsContinuousFrame())
    wt.step(0.016)
    assertFalse("Settled idle walkthrough returns false", wt.needsContinuousFrame())

    // Bare Alt modifier stays idle; remapped continuous Alt wakes loop.
    wt.setKeyDown("AltLeft", true)
    assertFalse("Bare AltLeft stays idle", wt.needsContinuousFrame())
    wt.setKeyBindings(mapOf(WalkthroughAction.FORWARD to listOf("AltLeft")))
    assertTrue("AltLeft bound to continuous action wakes loop", wt.needsContinuousFrame())
    wt.setKeyBindings(null)
    wt.setKeyDown("AltLeft", false)
    wt.step(0.016)
    assertFalse(wt.needsContinuousFrame())

    // Hold-crouch release keeps loop active via settle step until eye height recovers.
    wt.setKeyDown("ControlLeft", true)
    repeat(120) { wt.step(0.05) }
    wt.setKeyDown("ControlLeft", false)
    assertTrue("Releasing hold-crouch queues settle step", wt.needsContinuousFrame())
    wt.step(0.016)
    assertTrue("Eye height recovery keeps loop active", wt.needsContinuousFrame())
    repeat(120) { wt.step(0.05) }
    assertFalse("Sleeps once hold-crouch recovery completes", wt.needsContinuousFrame())

    wt.setKeyDown("KeyW", true)
    assertTrue(wt.needsContinuousFrame())
    wt.step(0.1)
    wt.setKeyDown("KeyW", false)
    assertTrue("Residual damping velocity keeps loop active", wt.needsContinuousFrame())
    repeat(120) { wt.step(0.05) }
    assertFalse("Sleeps once velocity damps to zero", wt.needsContinuousFrame())

    wt.setCrouching(true)
    assertTrue(wt.needsContinuousFrame())
    repeat(120) { wt.step(0.05) }
    assertFalse("Sleeps once crouch eye-height finishes", wt.needsContinuousFrame())

    wt.setCrouching(false)
    repeat(120) { wt.step(0.05) }
    assertTrue(wt.jump())
    assertTrue(wt.needsContinuousFrame())
    repeat(120) { wt.step(0.05) }
    assertFalse("Sleeps after landing", wt.needsContinuousFrame())

    wt.setMoveInput(1.0, 0.0)
    assertTrue(wt.needsContinuousFrame())
    wt.xrActive = true
    assertFalse(wt.needsContinuousFrame())
    wt.xrActive = false
    wt.setNavigationMode(WalkthroughNavigationMode.ORBIT)
    assertFalse(wt.needsContinuousFrame())
  }

  @Test
  fun sahBvhMeshColliderRaycastAndHollowBatchedRoom() {
    val verts = ArrayList<Float>(2000 * 9)
    fun pushQuad(
      ax: Float, ay: Float, az: Float,
      bx: Float, by: Float, bz: Float,
      cx: Float, cy: Float, cz: Float,
      dx: Float, dy: Float, dz: Float,
    ) {
      verts.add(ax); verts.add(ay); verts.add(az)
      verts.add(bx); verts.add(by); verts.add(bz)
      verts.add(cx); verts.add(cy); verts.add(cz)
      verts.add(ax); verts.add(ay); verts.add(az)
      verts.add(cx); verts.add(cy); verts.add(cz)
      verts.add(dx); verts.add(dy); verts.add(dz)
    }
    for (iy in 0 until 10) {
      for (ix in 0 until 10) {
        val x0 = (-5 + ix).toFloat(); val y0 = iy * 0.3f
        pushQuad(x0, y0, -2f, x0 + 1f, y0, -2f, x0 + 1f, y0 + 0.3f, -2f, x0, y0 + 0.3f, -2f)
      }
    }
    for (iz in 0 until 20) {
      for (ix in 0 until 20) {
        val x0 = (-10 + ix).toFloat(); val z0 = (-10 + iz).toFloat()
        pushQuad(x0, 0f, z0 + 1f, x0 + 1f, 0f, z0 + 1f, x0 + 1f, 0f, z0, x0, 0f, z0)
      }
    }
    for (k in 0 until 500) {
      val x = 20f + k * 0.08f
      pushQuad(x, 0f, -5f, x, 0f, -4.5f, x, 2f, -4.5f, x, 2f, -5f)
    }
    val bvh = PlanarMirrorOcclusionBvh(verts.toFloatArray())
    assertEquals(2000, bvh.triCount)
    assertTrue(bvh.nodeCount > 1)

    val invS2 = 1.0 / kotlin.math.sqrt(2.0)
    val tests = IntArray(1)
    val direct = bvh.raycastClosest(0.25, 3.0, 0.0, 0.0, -invS2, -invS2, 1e-5, 20.0, triTestsOut = tests)!!
    assertEquals(2.0 * kotlin.math.sqrt(2.0), direct.distance, 1e-3)
    assertTrue("Expected SAH pruning, got ${tests[0]}", tests[0] < 150)

    val wt = WalkthroughController()
    wt.addMeshCollider(WalkthroughMeshCollider(name = "Batch_Room_mat0_0", bvh = bvh))
    val wallHit = wt.raycast(0.25, 3.0, 0.0, 0.0, -invS2, -invS2, 20.0, WalkthroughRayFilter.ALL)!!
    assertEquals(2.0 * kotlin.math.sqrt(2.0), wallHit.distance, 1e-3)
    val floorHit = wt.raycast(0.25, 3.0, 0.0, 0.0, -invS2, -invS2, 20.0, WalkthroughRayFilter.WALKABLE)!!
    assertEquals(3.0 * kotlin.math.sqrt(2.0), floorHit.distance, 1e-3)
    assertTrue(floorHit.walkable)

    // Hollow >10k-tri Batch_* mesh keeps exact doorway instead of collapsing to OBB.
    val hall = ArrayList<Float>(12800 * 9)
    fun pushHall(
      ax: Float, ay: Float, az: Float, bx: Float, by: Float, bz: Float,
      cx: Float, cy: Float, cz: Float, dx: Float, dy: Float, dz: Float,
    ) {
      hall.add(ax); hall.add(ay); hall.add(az); hall.add(bx); hall.add(by); hall.add(bz); hall.add(cx); hall.add(cy); hall.add(cz)
      hall.add(ax); hall.add(ay); hall.add(az); hall.add(cx); hall.add(cy); hall.add(cz); hall.add(dx); hall.add(dy); hall.add(dz)
    }
    for (iy in 0 until 40) {
      val y0 = iy * 0.075f; val y1 = (iy + 1) * 0.075f
      for (ix in 0 until 40) {
        val s0 = -10f + ix * 0.5f; val s1 = -10f + (ix + 1) * 0.5f
        if (s1 <= -1f || s0 >= 1f) pushHall(s0, y0, -10f, s1, y0, -10f, s1, y1, -10f, s0, y1, -10f)
        pushHall(s1, y0, 10f, s0, y0, 10f, s0, y1, 10f, s1, y1, 10f)
        pushHall(10f, y0, s0, 10f, y0, s1, 10f, y1, s1, 10f, y1, s0)
        pushHall(-10f, y0, s1, -10f, y0, s0, -10f, y1, s0, -10f, y1, s1)
      }
    }
    val hallBvh = PlanarMirrorOcclusionBvh(hall.toFloatArray())
    assertTrue(hallBvh.triCount > 10_000)
    wt.clearColliders()
    wt.addMeshCollider(WalkthroughMeshCollider(name = "Batch_Walls_mat0_0", bvh = hallBvh))
    val doorHit = wt.raycast(0.0, 1.5, -15.0, 0.0, 0.0, 1.0, 40.0, WalkthroughRayFilter.WALL)!!
    assertEquals(25.0, doorHit.distance, 1e-3)

    // Walking inside the hollow room works freely (not trapped by OBB) and stops at interior wall.
    wt.setNavigationMode(WalkthroughNavigationMode.WALKTHROUGH)
    wt.pose.x = 0.0; wt.pose.y = 0.0; wt.pose.z = 0.0; wt.pose.grounded = true
    wt.addBoxCollider(WalkthroughBoxCollider("Floor", minX = -12.0, minY = -0.5, minZ = -12.0, maxX = 12.0, maxY = 0.0, maxZ = 12.0, walkable = true))
    wt.setMoveInput(1.0, 0.0)
    repeat(10) { wt.step(0.05) }
    assertTrue("Walker moves freely inside hollow Batch_* room (z=${wt.pose.z})", wt.pose.z < -0.5)

    // Explicit box override hits outer OBB at dist=5, and inside-box ray hits exit face at dist=10.
    wt.clearColliders()
    wt.addMeshCollider(WalkthroughMeshCollider(name = "Batch_Walls_mat0_0", bvh = hallBvh, colliderMode = "box"))
    val boxHit = wt.raycast(0.0, 1.5, -15.0, 0.0, 0.0, 1.0, 40.0, WalkthroughRayFilter.WALL)!!
    assertEquals(5.0, boxHit.distance, 1e-3)
    val insideHit = wt.raycast(0.0, 1.5, 0.0, 0.0, 0.0, 1.0, 40.0, WalkthroughRayFilter.WALL)!!
    assertEquals(10.0, insideHit.distance, 1e-3)

    // Audit regressions: tMax = POSITIVE_INFINITY prunes, NaN ray returns null, and low stair tread
    // (y = 0.25 <= stepHeight) does not collapse measureHeadroom.
    val infTests = IntArray(1)
    assertTrue(
      bvh.raycastClosest(0.0, 2.5, 5.0, 0.0, 0.0, 1.0, 1e-5, Double.POSITIVE_INFINITY, triTestsOut = infTests) == null,
    )
    assertTrue("Expected INFINITY miss pruning, got ${infTests[0]}", infTests[0] < 50)
    assertTrue(wt.raycast(Double.NaN, 0.0, 0.0, 0.0, 0.0, -1.0, 10.0) == null)
    wt.clearColliders()
    val stairTris = floatArrayOf(
      -1f, 0.25f, -1f, 1f, 0.25f, -1f, 1f, 0.25f, 1f,
      -1f, 0.25f, -1f, 1f, 0.25f, 1f, -1f, 0.25f, 1f,
    )
    wt.addMeshCollider(WalkthroughMeshCollider(name = "Batch_Stair", positions = stairTris))
    assertEquals(Double.POSITIVE_INFINITY, wt.measureHeadroom(0.0, 0.0, 0.0), 0.0)
  }
}
