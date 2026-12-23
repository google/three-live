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

import XCTest
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase P3 cross-platform parity tests for `WalkthroughController` on iOS / visionOS.
final class WalkthroughControllerTests: XCTestCase {

  private func addFloor(_ wt: WalkthroughController) {
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "Floor",
        min: SIMD3<Double>(-20, -0.2, -20),
        max: SIMD3<Double>(20, 0, 20),
        walkable: true
      )
    )
  }

  func testCameraStartDragLookFovAndDampedWASD() {
    let wt = WalkthroughController()
    addFloor(wt)
    XCTAssertTrue(wt.applyCameraStart("1 0 2 90 10"))
    XCTAssertEqual(wt.pose.position.x, 1.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.yawDeg, 90.0, accuracy: 1e-6)

    // Drag look clamps pitch to [-85, +85].
    wt.applyLookDelta(dxDeg: -90, dyDeg: 120)
    XCTAssertEqual(wt.pose.yawDeg, 0.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.pitchDeg, 85.0, accuracy: 1e-6)

    // walkFov clamps to [12, 110].
    wt.walkFov = 80
    XCTAssertEqual(wt.walkFov, 80, accuracy: 1e-6)
    wt.walkFov = 27
    XCTAssertEqual(wt.walkFov, 27, accuracy: 1e-6)
    wt.walkFov = 4
    XCTAssertEqual(wt.walkFov, 12, accuracy: 1e-6)
    wt.walkFov = 200
    XCTAssertEqual(wt.walkFov, 110, accuracy: 1e-6)

    // Attached-keyboard WASD damped movement along -Z.
    let startZ = wt.pose.position.z
    wt.setKeyDown("w", true)
    for _ in 0..<20 { wt.step(dt: 0.05) }
    XCTAssertLessThan(wt.pose.position.z, startZ - 0.8)
    wt.setKeyDown("w", false)
    let afterRelease = wt.pose.position.z
    for _ in 0..<20 { wt.step(dt: 0.05) }
    // Smoothly decelerates to rest.
    XCTAssertLessThan(wt.pose.position.z, afterRelease)
  }

  func testWallCollisionStairClimbingJumpCrouchAndFlight() {
    let wt = WalkthroughController()
    addFloor(wt)
    // Wall at z = -2.0
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "Wall",
        min: SIMD3<Double>(-5, 0, -2.2),
        max: SIMD3<Double>(5, 3, -2.0),
        walkable: false
      )
    )
    // Low overhang at x in [4, 6], y in [1.4, 2.0] for crouch headroom check.
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "Overhang",
        min: SIMD3<Double>(4, 1.4, -1),
        max: SIMD3<Double>(6, 2.0, 1),
        walkable: false
      )
    )
    // 3-step staircase along +X from x = -8..-6.2 (each riser 0.2m) + top landing (-6.2..-3.5).
    for i in 0..<3 {
      let x0 = -8.0 + Double(i) * 0.6
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name: "Step_\(i)",
          min: SIMD3<Double>(x0, 0, -1),
          max: SIMD3<Double>(x0 + 0.6, Double(i + 1) * 0.2, 1),
          walkable: true
        )
      )
    }
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "TopLanding",
        min: SIMD3<Double>(-6.2, 0, -1),
        max: SIMD3<Double>(-3.5, 0.6, 1),
        walkable: true
      )
    )

    // Wall blocks forward movement at z = -2.0.
    wt.teleportTo(x: 0, y: 0, z: -1.0, yawDeg: 0)
    wt.setKeyDown("w", true)
    for _ in 0..<40 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, -2.0 + wt.config.capsuleRadius - 0.05)

    // Climb stairs along +X (yaw = -90 faces +X) — must stay standing (no false crouch on risers).
    wt.teleportTo(x: -8.3, y: 0, z: 0, yawDeg: -90)
    wt.setKeyDown("w", true)
    for _ in 0..<40 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThanOrEqual(wt.pose.position.y, 0.55, "Walker should climb 3x0.2m stairs")
    XCTAssertFalse(wt.pose.crouching, "Climbing unobstructed stairs must not trigger auto-crouch")
    XCTAssertGreaterThan(wt.pose.eyeHeight, 1.55, "Eye height should stay at standing height on stairs")

    // Jump & gravity land back on floor.
    wt.teleportTo(x: 0, y: 0, z: 0)
    wt.step(dt: 0.05)
    XCTAssertTrue(wt.jump())
    wt.step(dt: 0.1)
    XCTAssertGreaterThan(wt.pose.position.y, 0.1)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.pose.grounded)
    XCTAssertEqual(wt.pose.position.y, 0.0, accuracy: 0.03)

    // Crouch under overhang stays crouched when standing is requested.
    wt.teleportTo(x: 5, y: 0, z: 0)
    wt.setCrouching(true)
    for _ in 0..<15 { wt.step(dt: 0.05) }
    XCTAssertLessThan(wt.pose.eyeHeight, 1.2)
    wt.setCrouching(false)
    wt.step(dt: 0.05)
    XCTAssertTrue(wt.pose.crouching, "Ceiling overhang must prevent uncrouching")

    // Free-flight climbs vertically via Space/E.
    wt.setFlightMode(true)
    wt.setKeyDown("space", true)
    for _ in 0..<10 { wt.step(dt: 0.05) }
    wt.setKeyDown("space", false)
    XCTAssertGreaterThan(wt.pose.position.y, 0.5)
    XCTAssertTrue(wt.pose.flying)
  }

  func testTapToGlideFloorRingInteractAutoOpenDoorsMovingPlatformAndXRHandoff() {
    let gltf: [String: Any] = [
      "nodes": [
        ["name": "ElevatorCab", "translation": [0.0, 0.0, 0.0]],
        ["name": "DoorLeaf", "translation": [0.0, 0.0, -1.5]],
      ]
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    let wt = WalkthroughController(session: session)
    wt.config.autoOpenDoors = true
    addFloor(wt)

    // Tap-to-glide animates floorRing and arrives at target.
    wt.glideTo(x: 3.0, y: 0.0, z: -2.0, duration: 0.4)
    XCTAssertTrue(wt.floorRing.active)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    XCTAssertGreaterThan(wt.floorRing.progress, 0.4)
    for _ in 0..<5 { wt.step(dt: 0.1) }
    XCTAssertFalse(wt.floorRing.active)
    XCTAssertEqual(wt.pose.position.x, 3.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.position.z, -2.0, accuracy: 1e-3)

    // Interactive door raycast + auto-open proximity.
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "DoorLeaf",
        nodeIndex: 1,
        min: SIMD3<Double>(-0.5, 0, -0.1),
        max: SIMD3<Double>(0.5, 2.1, 0.1),
        walkable: false,
        interactive: true,
        isDoor: true
      )
    )
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    XCTAssertEqual(wt.interact(), 1)

    // Moving platform riding (elevator cab rises by +3.0m).
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "ElevatorCab",
        nodeIndex: 0,
        min: SIMD3<Double>(-1, 0, -1),
        max: SIMD3<Double>(1, 0.1, 1),
        walkable: true
      )
    )
    wt.teleportTo(x: 0, y: 0.1, z: 0)
    wt.step(dt: 0.05)
    _ = session.setNodeTransform(0, XRNodeTransform(translation: SIMD3<Float>(0, 3.0, 0)))
    wt.step(dt: 0.05)
    XCTAssertEqual(wt.pose.position.y, 3.1, accuracy: 0.05, "Walker should ride moving elevator cab")

    // XR handoff yields cleanly.
    let beforeXR = wt.pose.position
    wt.xrActive = true
    wt.setKeyDown("w", true)
    wt.step(dt: 0.1)
    XCTAssertEqual(wt.pose.position, beforeXR)
  }

  func testAutoCrouchUnderLowCeilingTrapPreventionManualToggleAndSofaBlocking() {
    let wt = WalkthroughController()
    addFloor(wt)
    // 1.50 m ceiling slab over z in [-4, -2], x in [-1, 1]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "AlcoveCeiling",
        min: SIMD3<Double>(-1, 1.50, -4),
        max: SIMD3<Double>(1, 1.70, -2),
        walkable: false
      )
    )
    // Extra-low 0.95 m eave over x in [2, 4], z in [-4, -2]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "LowEave",
        min: SIMD3<Double>(2, 0.95, -4),
        max: SIMD3<Double>(4, 1.15, -2),
        walkable: false
      )
    )
    // 0.40 m under-sofa gap over x in [-4, -2], z in [-4, -2]
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "LowSofa",
        min: SIMD3<Double>(-4, 0.40, -4),
        max: SIMD3<Double>(-2, 0.90, -2),
        walkable: false
      )
    )

    XCTAssertEqual(wt.measureHeadroom(x: 0, y: 0, z: 0), .infinity)
    XCTAssertEqual(wt.measureHeadroom(x: 0, y: 0, z: -3), 1.50, accuracy: 1e-6)
    XCTAssertEqual(wt.measureHeadroom(x: -3, y: 0, z: -3), 0.40, accuracy: 1e-6)

    // 1. Walk forward from outside (z=-1.4, yaw=0 -> -Z) into 1.50m alcove -> auto-crouches & enters
    wt.teleportTo(x: 0, y: 0, z: -1.4, yawDeg: 0)
    wt.setKeyDown("w", true)
    for _ in 0..<22 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertLessThan(wt.pose.position.z, -2.4)
    XCTAssertGreaterThan(wt.pose.position.z, -3.8)
    XCTAssertTrue(wt.pose.crouching)
    XCTAssertLessThanOrEqual(wt.pose.eyeHeight, 1.12)

    // 2a. Immediate walk-out from full standing eyeHeight right inside alcove (zero prior easing)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.pose.crouching)
    wt.teleportTo(x: 0, y: 0, z: -3, yawDeg: 180)
    wt.setKeyDown("w", true)
    for _ in 0..<35 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, -1.0)

    // 2b. Glide directly inside alcove from open floor, then walk back out -> never trapped, stands up
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.pose.crouching)
    wt.glideTo(x: 0, y: 0, z: -3, duration: 0.35)
    for _ in 0..<12 { wt.step(dt: 0.05) }
    XCTAssertEqual(wt.pose.position.z, -3.0, accuracy: 0.05)
    XCTAssertTrue(wt.pose.crouching)
    // Walk back out toward +Z (yaw = 180)
    wt.teleportTo(x: 0, y: 0, z: -3, yawDeg: 180)
    wt.setKeyDown("w", true)
    for _ in 0..<40 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    for _ in 0..<25 { wt.step(dt: 0.05) }
    XCTAssertGreaterThan(wt.pose.position.z, -1.0)
    XCTAssertFalse(wt.pose.crouching)
    XCTAssertEqual(wt.pose.eyeHeight, wt.config.eyeHeight, accuracy: 0.03)

    // 3. Manual setCrouching(true) stays crouched after exiting alcove
    wt.teleportTo(x: 0, y: 0, z: -3, yawDeg: 180)
    wt.setCrouching(true)
    wt.setKeyDown("w", true)
    for _ in 0..<40 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    for _ in 0..<25 { wt.step(dt: 0.05) }
    XCTAssertGreaterThan(wt.pose.position.z, -1.0)
    XCTAssertTrue(wt.pose.crouching)
    XCTAssertEqual(wt.pose.eyeHeight, wt.config.crouchHeight, accuracy: 0.03)
    wt.setCrouching(false)
    for _ in 0..<25 { wt.step(dt: 0.05) }

    // 4. 0.40m gap under sofa stays blocked & glide rejected
    wt.teleportTo(x: -3, y: 0, z: -1.4, yawDeg: 0)
    wt.glideTo(x: -3, y: 0, z: -3, duration: 0.3)
    XCTAssertFalse(wt.floorRing.active, "Glide under 0.40m sofa should be rejected")
    wt.setKeyDown("w", true)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, -2.0 + wt.config.capsuleRadius - 0.05)
    XCTAssertFalse(wt.pose.crouching)

    // 5. Extra-low 0.95m eave clamps eyeHeight <= 0.85m
    wt.teleportTo(x: 3, y: 0, z: -3, yawDeg: 0)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.pose.crouching)
    XCTAssertLessThanOrEqual(wt.pose.eyeHeight, 0.85)

    // 6. autoCrouch = false blocks standing entry into 1.50m alcove
    wt.teleportTo(x: 0, y: 0, z: -1.4, yawDeg: 0)
    for _ in 0..<30 { wt.step(dt: 0.05) }
    wt.config.autoCrouch = false
    wt.setKeyDown("w", true)
    for _ in 0..<25 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, -2.0 + wt.config.capsuleRadius - 0.05)
    XCTAssertFalse(wt.pose.crouching)
  }

  func testPartialAttributeUpdatesAndLiveWalkFovPreserveModeAndPose() {
    let wt = WalkthroughController()
    var fovEvents: [Double?] = []
    wt.onWalkFovChanged = { fovEvents.append($0) }

    // Enter walk mode and move away from initial camera-start.
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: 5.0, y: 0.2, z: 8.0, yawDeg: 135.0, pitchDeg: -10.0)

    // Updating non-mode attributes (including spaced units) must NOT drop mode or pose.
    wt.applyAttributes(["walk-fov": "62 deg", "walk-speed": "2.4m/s", "eye-height": "1.75 m"])
    XCTAssertEqual(wt.mode, .walkthrough)
    XCTAssertEqual(wt.pose.position.x, 5.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.y, 0.2, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.z, 8.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.yawDeg, 135.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.pitchDeg, -10.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.eyeHeight, 1.75, accuracy: 1e-6)
    XCTAssertEqual(wt.walkFov, 62.0, accuracy: 1e-6)
    XCTAssertEqual(wt.config.walkSpeed, 2.4, accuracy: 1e-6)
    XCTAssertFalse(wt.inheritsOrbitFov)
    XCTAssertEqual(fovEvents.last ?? nil, 62.0)

    // Fly mode + live setWalkFov + inherit + removal (nil) preserve mode and pose.
    wt.setNavigationMode(.fly)
    wt.setWalkFov(58.0)
    XCTAssertEqual(wt.mode, .fly)
    XCTAssertEqual(wt.walkFov, 58.0, accuracy: 1e-6)
    wt.applyAttributes(["walk-fov": "inherit"])
    XCTAssertEqual(wt.mode, .fly)
    XCTAssertTrue(wt.inheritsOrbitFov)
    XCTAssertEqual(fovEvents.count, 3)
    XCTAssertNil(fovEvents[2])
    wt.applyAttributes(["walk-fov": nil])
    XCTAssertFalse(wt.inheritsOrbitFov)
    XCTAssertEqual(wt.walkFov, 75.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.x, 5.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.z, 8.0, accuracy: 1e-6)

    // Explicit camera-start updates pose; explicit navigation switches mode.
    wt.applyAttributes(["camera-start": "1m 0m 2m 45deg -5deg"])
    XCTAssertEqual(wt.mode, .fly)
    XCTAssertEqual(wt.pose.position.x, 1.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.z, 2.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.yawDeg, 45.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.pitchDeg, -5.0, accuracy: 1e-6)

    // Exiting to orbit with a new walk-fov stores it without emitting a spurious walk FOV event.
    fovEvents.removeAll()
    wt.applyAttributes(["walk-fov": "52", "navigation": "orbit"])
    XCTAssertEqual(wt.mode, .orbit)
    XCTAssertEqual(wt.walkFov, 52.0, accuracy: 1e-6)
    XCTAssertEqual(fovEvents.count, 1)
    XCTAssertNil(fovEvents[0])

    // Updating walkFov in orbit does not emit a live callback; non-positive falls back to 75.
    wt.setWalkFov(0.0)
    XCTAssertEqual(wt.walkFov, 75.0, accuracy: 1e-6)
    wt.setWalkFov(66.0)
    XCTAssertEqual(wt.mode, .orbit)
    XCTAssertEqual(wt.walkFov, 66.0, accuracy: 1e-6)
    XCTAssertEqual(fovEvents.count, 1)

    // Entering walkthrough from orbit with walk-fov in the same batch emits 60 once.
    fovEvents.removeAll()
    wt.applyAttributes(["walk-fov": "60", "navigation": "walkthrough"])
    XCTAssertEqual(wt.mode, .walkthrough)
    XCTAssertEqual(wt.walkFov, 60.0, accuracy: 1e-6)
    XCTAssertEqual(fovEvents.count, 1)
    XCTAssertEqual(fovEvents[0], 60.0)
  }

  func testQuantizedAccessorBoundsAndWalkthroughColliders() {
    // 1. glTF 2.0 §3.7.2.1 de-normalization parity (5120/5121/5122/5123/5125 + signed clamp).
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(127, componentType: 5120, normalized: true), 1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(-128, componentType: 5120, normalized: true), -1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(255, componentType: 5121, normalized: true), 1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(32767, componentType: 5122, normalized: true), 1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(-32767, componentType: 5122, normalized: true), -1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(-32768, componentType: 5122, normalized: true), -1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(65535, componentType: 5123, normalized: true), 1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(4_294_967_295, componentType: 5125, normalized: true), 1.0, accuracy: 1e-6)
    XCTAssertEqual(XRLiveRuntimeSession.denormalizeAccessorValue(32767, componentType: 5122, normalized: false), 32767.0, accuracy: 1e-6)

    // 2. KHR_mesh_quantization room: normalized INT16 unit cube with raw integer min/max ±32767
    //    scaled into meters by node TRS (floor top y=0, ceiling bottom y=2.6, 1.4m doorway at z=-2).
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "extensionsUsed": ["KHR_mesh_quantization"],
      "accessors": [
        [
          "componentType": 5122,
          "normalized": true,
          "type": "VEC3",
          "count": 8,
          "min": [-32767, -32767, -32767],
          "max": [32767, 32767, 32767],
        ]
      ],
      "meshes": [
        ["name": "QUnitCube", "primitives": [["attributes": ["POSITION": 0]]]]
      ],
      "nodes": [
        ["name": "QFloor", "mesh": 0, "translation": [0.0, -0.1, 0.0], "scale": [8.0, 0.1, 8.0]],
        ["name": "QCeiling", "mesh": 0, "translation": [0.0, 2.7, 0.0], "scale": [8.0, 0.1, 8.0]],
        ["name": "QWallL", "mesh": 0, "translation": [-2.2, 1.3, -2.0], "scale": [1.5, 1.3, 0.1]],
        ["name": "QWallR", "mesh": 0, "translation": [2.2, 1.3, -2.0], "scale": [1.5, 1.3, 0.1]],
        [
          "name": "QDecorNoCollide",
          "mesh": 0,
          "translation": [0.0, 1.0, -2.0],
          "scale": [0.5, 1.0, 0.1],
          "extras": ["xr": ["collider": false]],
        ],
      ],
      "scenes": [["nodes": [0, 1, 2, 3, 4]]],
      "scene": 0,
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    guard let local = session.localBounds(forNode: 0) else {
      return XCTFail("Expected de-normalized localBounds for quantized node")
    }
    XCTAssertEqual(Double(local.min.x), -1.0, accuracy: 1e-4)
    XCTAssertEqual(Double(local.max.y), 1.0, accuracy: 1e-4)
    XCTAssertLessThan(session.sceneBounds.radius, 20.0, "sceneBounds must not be inflated 32767x")

    let wt = WalkthroughController(session: session)
    let added = wt.addColliders(from: session)
    XCTAssertEqual(added, 4, "Should skip xr.collider == false node")
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0)
    wt.setKeyDown("w", true)
    for _ in 0..<45 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertEqual(wt.pose.position.y, 0.0, accuracy: 0.02)
    XCTAssertFalse(wt.pose.crouching)
    XCTAssertEqual(wt.pose.eyeHeight, wt.config.eyeHeight, accuracy: 0.05)
    XCTAssertLessThan(wt.pose.position.z, -2.4)
  }

  func testArrowKeysTurnLookStrafeTurnSpeedAndKeyBindings() {
    let wt = WalkthroughController()
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "Floor",
        min: SIMD3<Double>(-20, -0.2, -20),
        max: SIMD3<Double>(20, 0, 20),
        walkable: true
      )
    )
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)

    // 1. Default arrow-keys = .turn, turnSpeedDegPerSec = 85
    XCTAssertEqual(wt.getArrowKeys(), .turn)
    XCTAssertEqual(wt.getTurnSpeed(), 85.0, accuracy: 1e-6)

    wt.setKeyDown("ArrowLeft", true)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowLeft", false)
    XCTAssertEqual(wt.pose.yawDeg, 17.0, accuracy: 0.05)
    XCTAssertEqual(wt.pose.position.x, 0.0, accuracy: 1e-4)

    wt.setKeyDown("ArrowRight", true)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowRight", false)
    XCTAssertEqual(wt.pose.yawDeg, 0.0, accuracy: 0.05)

    // Alt + ArrowLeft strafes; releasing Alt before ArrowLeft smoothly switches to turning!
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowLeft", true)
    for _ in 0..<10 { wt.step(dt: 0.05) }
    XCTAssertLessThan(wt.pose.position.x, -0.2)
    XCTAssertEqual(wt.pose.yawDeg, 0.0, accuracy: 0.05)
    wt.setKeyDown("AltLeft", false)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowLeft", false)
    XCTAssertEqual(wt.pose.yawDeg, 17.0, accuracy: 0.05)

    // Alt + ArrowUp & PageUp/PageDown pitch clamped [-85, +85]; Home levels pitch to 0
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowUp", true)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowUp", false)
    wt.setKeyDown("AltLeft", false)
    XCTAssertEqual(wt.pose.pitchDeg, 85.0 * 0.75 * 0.2, accuracy: 0.1)
    XCTAssertEqual(wt.pose.position.z, 0.0, accuracy: 1e-4)

    wt.setKeyDown("PageUp", true)
    for _ in 0..<30 { wt.step(dt: 0.1) }
    wt.setKeyDown("PageUp", false)
    XCTAssertEqual(wt.pose.pitchDeg, 85.0, accuracy: 1e-6)

    wt.setKeyDown("PageDown", true)
    for _ in 0..<60 { wt.step(dt: 0.1) }
    wt.setKeyDown("PageDown", false)
    XCTAssertEqual(wt.pose.pitchDeg, -85.0, accuracy: 1e-6)

    wt.setKeyDown("Home", true)
    wt.setKeyDown("Home", false)
    XCTAssertEqual(wt.pose.pitchDeg, 0.0, accuracy: 1e-6)

    // 2. .look mode (twin-stick) and .strafe mode (legacy)
    wt.setArrowKeys(.look)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.setKeyDown("ArrowLeft", true)
    wt.setKeyDown("ArrowUp", true)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowLeft", false)
    wt.setKeyDown("ArrowUp", false)
    XCTAssertEqual(wt.pose.yawDeg, 8.5, accuracy: 0.05)
    XCTAssertEqual(wt.pose.pitchDeg, 85.0 * 0.75 * 0.1, accuracy: 0.05)
    XCTAssertEqual(wt.pose.position.z, 0.0, accuracy: 1e-4)

    wt.setArrowKeys(.strafe)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.setKeyDown("ArrowLeft", true)
    for _ in 0..<10 { wt.step(dt: 0.05) }
    wt.setKeyDown("ArrowLeft", false)
    XCTAssertLessThan(wt.pose.position.x, -0.2)
    XCTAssertEqual(wt.pose.yawDeg, 0.0, accuracy: 0.05)

    // 3. turnSpeed clamping [15, 360] & continuous yawInput/pitchInput
    wt.setArrowKeys(.turn)
    wt.setTurnSpeed(5.0)
    XCTAssertEqual(wt.getTurnSpeed(), 15.0, accuracy: 1e-6)
    wt.setTurnSpeed(999.0)
    XCTAssertEqual(wt.getTurnSpeed(), 360.0, accuracy: 1e-6)
    wt.setTurnSpeed(180.0)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.step(dt: 0.1, yawInput: 1.0, pitchInput: 0.5)
    XCTAssertEqual(wt.pose.yawDeg, 18.0, accuracy: 0.05)
    XCTAssertEqual(wt.pose.pitchDeg, 180.0 * 0.75 * 0.5 * 0.1, accuracy: 0.05)
    wt.setTurnSpeed(85.0)

    // 4. Turning cancels bookmark transition while preserving tap-to-glide
    wt.setBookmarks([CameraBookmark(name: "Far", position: SIMD3<Double>(6, 0, 0), yawDeg: 90, pitchDeg: 10)])
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    XCTAssertTrue(wt.goToBookmark(named: "Far", instant: false, duration: 1.0))
    wt.step(dt: 0.1)
    let xMidBookmark = wt.pose.position.x
    wt.setKeyDown("ArrowLeft", true)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowLeft", false)
    XCTAssertEqual(wt.pose.position.x, xMidBookmark, accuracy: 1e-4, "Keyboard turn cancels bookmark transition")

    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.glideTo(x: 0, y: 0, z: -4, duration: 0.4)
    wt.setKeyDown("ArrowLeft", true)
    wt.step(dt: 0.1)
    wt.step(dt: 0.1)
    wt.setKeyDown("ArrowLeft", false)
    XCTAssertLessThan(wt.pose.position.z, -1.5, "Tap-to-glide continues while turning mid-glide")
    XCTAssertEqual(wt.pose.yawDeg, 17.0, accuracy: 0.1)

    // 5. setKeyBindings partial override, [] disable, preset switch preservation, nil reset
    wt.setKeyBindings([.turnLeft: ["KeyQ"], .jump: []])
    let kb1 = wt.getKeyBindings()
    XCTAssertEqual(kb1[.turnLeft], ["KeyQ"])
    XCTAssertEqual(kb1[.jump], [])
    XCTAssertEqual(kb1[.forward], ["KeyW", "ArrowUp"])

    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.step(dt: 0.05)
    wt.setKeyDown("Space", true)
    wt.setKeyDown("Space", false)
    XCTAssertTrue(wt.pose.grounded, "Disabled jump ([]) ignores Space")

    wt.setArrowKeys(.look)
    let kb2 = wt.getKeyBindings()
    XCTAssertEqual(kb2[.forward], ["KeyW"])
    XCTAssertEqual(kb2[.turnLeft], ["KeyQ"])
    XCTAssertEqual(kb2[.jump], [])

    wt.setKeyBindings(nil)
    wt.setArrowKeys(.turn)
    XCTAssertEqual(wt.getKeyBindings()[.turnLeft], ["ArrowLeft"])
    XCTAssertEqual(wt.getKeyBindings()[.jump], ["Space"])

    // 6. Per-attribute applyAttributes preserves mode & pose and ignores malformed JSON
    wt.teleportTo(x: 3, y: 0, z: -4, yawDeg: 25, pitchDeg: 0)
    wt.applyAttributes([
      "arrow-keys": "look",
      "turn-speed": "120deg/s",
      "key-bindings": "{\"jump\":[],\"turnLeft\":[\"KeyJ\"]}",
    ])
    XCTAssertEqual(wt.mode, .walkthrough)
    XCTAssertEqual(wt.pose.position.x, 3.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.z, -4.0, accuracy: 1e-6)
    XCTAssertEqual(wt.getArrowKeys(), .look)
    XCTAssertEqual(wt.getTurnSpeed(), 120.0, accuracy: 1e-6)
    XCTAssertEqual(wt.getKeyBindings()[.turnLeft], ["KeyJ"])
    XCTAssertEqual(wt.getKeyBindings()[.jump], [])

    wt.applyAttributes(["key-bindings": "{malformed json"])
    XCTAssertEqual(wt.getKeyBindings()[.turnLeft], ["KeyJ"])

    // Empty string resets custom bindings back to active preset defaults
    wt.applyAttributes(["key-bindings": ""])
    XCTAssertEqual(wt.getKeyBindings()[.turnLeft], ["ArrowLeft"])
    XCTAssertEqual(wt.getKeyBindings()[.jump], ["Space"])

    // Explicitly emptied strafeLeft: [] blocks Alt+ArrowLeft strafe remap
    wt.setArrowKeys(.turn)
    wt.setKeyBindings([.strafeLeft: []])
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.setKeyDown("AltLeft", true)
    wt.setKeyDown("ArrowLeft", true)
    for _ in 0..<8 { wt.step(dt: 0.05) }
    wt.setKeyDown("ArrowLeft", false)
    wt.setKeyDown("AltLeft", false)
    XCTAssertEqual(wt.pose.position.x, 0.0, accuracy: 1e-4)
    wt.setKeyBindings(nil)

    // Keyboard move & joystick move cancelling glide clear floorRing.active
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.glideTo(x: 0, y: 0, z: -4, duration: 0.5)
    XCTAssertTrue(wt.floorRing.active)
    wt.setKeyDown("KeyW", true)
    XCTAssertFalse(wt.floorRing.active)
    wt.setKeyDown("KeyW", false)

    wt.glideTo(x: 0, y: 0, z: -4, duration: 0.5)
    XCTAssertTrue(wt.floorRing.active)
    wt.setMoveInput(forward: 1.0, right: 0.0)
    XCTAssertFalse(wt.floorRing.active)
    wt.setMoveInput(forward: 0.0, right: 0.0)

    // setKeyDown(..., true) is guarded in .orbit and xrActive, and entering .orbit clears held keys
    wt.setKeyDown("ArrowLeft", true)
    wt.setNavigationMode(.orbit)
    wt.setKeyDown("KeyF", true)
    XCTAssertEqual(wt.mode, .orbit, "KeyF in .orbit must not switch to .fly")
    wt.setKeyDown("ArrowRight", true)
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    wt.step(dt: 0.1)
    XCTAssertEqual(wt.pose.yawDeg, 0.0, accuracy: 1e-4, "Keys pressed or held before/in .orbit do not leak")

    wt.xrActive = true
    wt.setKeyDown("KeyF", true)
    XCTAssertEqual(wt.mode, .walkthrough, "KeyF while xrActive must not switch to .fly")
    wt.xrActive = false
  }

  func testNeedsContinuousFrameIdleSleepAndWake() {
    let wt = WalkthroughController()
    addFloor(wt)
    wt.teleportTo(x: 0, y: 0, z: 0, yawDeg: 0, pitchDeg: 0)
    XCTAssertTrue(wt.needsContinuousFrame, "teleportTo schedules a settle tick")
    wt.step(dt: 0)
    XCTAssertTrue(wt.needsContinuousFrame, "dt == 0 tick preserves pending settle step")
    wt.step(dt: 0.016)
    XCTAssertFalse(wt.needsContinuousFrame, "Settled idle walkthrough returns false")

    // Bare Alt modifier does not wake continuous loop, while remapped Alt does.
    wt.setKeyDown("AltLeft", true)
    XCTAssertFalse(wt.needsContinuousFrame, "Bare AltLeft stays idle")
    wt.setKeyBindings([.forward: ["AltLeft"]])
    XCTAssertTrue(wt.needsContinuousFrame, "AltLeft bound to continuous action wakes loop")
    wt.setKeyBindings(nil)
    wt.setKeyDown("AltLeft", false)
    wt.step(dt: 0.016)
    XCTAssertFalse(wt.needsContinuousFrame)

    // Hold-crouch release keeps loop active via settle step until eye height recovers.
    wt.setKeyDown("ControlLeft", true)
    for _ in 0..<120 { wt.step(dt: 0.05) }
    wt.setKeyDown("ControlLeft", false)
    XCTAssertTrue(wt.needsContinuousFrame, "Releasing hold-crouch queues settle step")
    wt.step(dt: 0.016)
    XCTAssertTrue(wt.needsContinuousFrame, "Eye height recovery keeps loop active")
    for _ in 0..<120 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.needsContinuousFrame, "Sleeps once hold-crouch recovery completes")

    // Held movement key wakes loop; releasing keeps loop active until velocity damps out.
    wt.setKeyDown("KeyW", true)
    XCTAssertTrue(wt.needsContinuousFrame)
    wt.step(dt: 0.1)
    wt.setKeyDown("KeyW", false)
    XCTAssertTrue(wt.needsContinuousFrame, "Damping residual velocity keeps loop active")
    for _ in 0..<120 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.needsContinuousFrame, "Sleeps once velocity damps to zero")

    // Crouch eye-height transition stays active until snapped.
    wt.setCrouching(true)
    XCTAssertTrue(wt.needsContinuousFrame)
    for _ in 0..<120 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.needsContinuousFrame, "Sleeps once crouch eye-height finishes")

    // Airborne jump keeps loop active until grounded.
    wt.setCrouching(false)
    for _ in 0..<120 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.jump())
    XCTAssertTrue(wt.needsContinuousFrame)
    for _ in 0..<120 { wt.step(dt: 0.05) }
    XCTAssertFalse(wt.needsContinuousFrame, "Sleeps after landing")

    // Orbit mode & XR active always return false.
    wt.setMoveInput(forward: 1.0, right: 0.0)
    XCTAssertTrue(wt.needsContinuousFrame)
    wt.xrActive = true
    XCTAssertFalse(wt.needsContinuousFrame)
    wt.xrActive = false
    wt.setNavigationMode(.orbit)
    XCTAssertFalse(wt.needsContinuousFrame)
  }

  func testSahBvhMeshColliderRaycastAndHollowBatchedRoom() throws {
    // Build a hollow room Batch_* mesh (>10k tris? use 2,000-tri wall+floor for filtered pruning
    // and a 12,000-tri hollow Batch_Walls mesh with an open north doorway).
    var verts: [Float] = []
    func pushQuad(_ a: (Float, Float, Float), _ b: (Float, Float, Float), _ c: (Float, Float, Float), _ d: (Float, Float, Float)) {
      verts.append(contentsOf: [a.0, a.1, a.2, b.0, b.1, b.2, c.0, c.1, c.2])
      verts.append(contentsOf: [a.0, a.1, a.2, c.0, c.1, c.2, d.0, d.1, d.2])
    }
    // Vertical wall at z = -2 (200 tris) + floor at y = 0 (800 tris) + distant panels (1,000 tris)
    for iy in 0..<10 {
      for ix in 0..<10 {
        let x0 = Float(-5 + ix), y0 = Float(iy) * 0.3
        pushQuad((x0, y0, -2), (x0 + 1, y0, -2), (x0 + 1, y0 + 0.3, -2), (x0, y0 + 0.3, -2))
      }
    }
    for iz in 0..<20 {
      for ix in 0..<20 {
        let x0 = Float(-10 + ix), z0 = Float(-10 + iz)
        pushQuad((x0, 0, z0 + 1), (x0 + 1, 0, z0 + 1), (x0 + 1, 0, z0), (x0, 0, z0))
      }
    }
    for k in 0..<500 {
      let x = 20.0 + Float(k) * 0.08
      pushQuad((x, 0, -5), (x, 0, -4.5), (x, 2, -4.5), (x, 2, -5))
    }
    let bvh = PlanarMirrorOcclusionBvh(positions: verts)
    XCTAssertEqual(bvh.triCount, 2000)
    XCTAssertGreaterThan(bvh.nodeCount, 1)

    let invS2 = 1.0 / 2.0.squareRoot()
    var triTests = 0
    let directHit = try XCTUnwrap(
      bvh.raycastClosestCounting(
        origin: SIMD3<Double>(0.25, 3.0, 0.0),
        direction: SIMD3<Double>(0.0, -invS2, -invS2),
        tMax: 20.0,
        triTests: &triTests
      )
    )
    XCTAssertEqual(directHit.distance, 2.0 * 2.0.squareRoot(), accuracy: 1e-3)
    XCTAssertLessThan(triTests, 150)

    let wt = WalkthroughController()
    wt.addMeshCollider(WalkthroughMeshCollider(name: "Batch_Room_mat0_0", bvh: bvh))
    let wallHit = try XCTUnwrap(
      wt.raycast(
        origin: SIMD3<Double>(0.25, 3.0, 0.0),
        direction: SIMD3<Double>(0.0, -invS2, -invS2),
        maxDistance: 20.0,
        filter: .all
      )
    )
    XCTAssertEqual(wallHit.distance, 2.0 * 2.0.squareRoot(), accuracy: 1e-3)
    // Walkable filter must reject closer vertical wall and hit floor behind it.
    let floorHit = try XCTUnwrap(
      wt.raycast(
        origin: SIMD3<Double>(0.25, 3.0, 0.0),
        direction: SIMD3<Double>(0.0, -invS2, -invS2),
        maxDistance: 20.0,
        filter: .walkable
      )
    )
    XCTAssertEqual(floorHit.distance, 3.0 * 2.0.squareRoot(), accuracy: 1e-3)
    XCTAssertTrue(floorHit.walkable)

    // Hollow >10k-tri Batch_* mesh keeps exact doorway instead of degrading to OBB.
    var hall: [Float] = []
    hall.reserveCapacity(12_800 * 9)
    for iy in 0..<40 {
      let y0 = Float(iy) * 0.075, y1 = Float(iy + 1) * 0.075
      for ix in 0..<40 {
        let s0 = -10.0 + Float(ix) * 0.5, s1 = -10.0 + Float(ix + 1) * 0.5
        if s1 <= -1 || s0 >= 1 {
          hall.append(contentsOf: [s0, y0, -10, s1, y0, -10, s1, y1, -10, s0, y0, -10, s1, y1, -10, s0, y1, -10])
        }
        hall.append(contentsOf: [s1, y0, 10, s0, y0, 10, s0, y1, 10, s1, y0, 10, s0, y1, 10, s1, y1, 10])
        hall.append(contentsOf: [10, y0, s0, 10, y0, s1, 10, y1, s1, 10, y0, s0, 10, y1, s1, 10, y1, s0])
        hall.append(contentsOf: [-10, y0, s1, -10, y0, s0, -10, y1, s0, -10, y0, s1, -10, y1, s0, -10, y1, s1])
      }
    }
    let hallBvh = PlanarMirrorOcclusionBvh(positions: hall)
    XCTAssertGreaterThan(hallBvh.triCount, 10_000)
    wt.clearColliders()
    wt.addMeshCollider(WalkthroughMeshCollider(name: "Batch_Walls_mat0_0", bvh: hallBvh))
    let doorHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 1.5, -15), direction: SIMD3<Double>(0, 0, 1), maxDistance: 40, filter: .wall)
    )
    XCTAssertEqual(doorHit.distance, 25.0, accuracy: 1e-3)
    // Explicit box override hits outer OBB at dist=5, and inside-box ray hits exit face.
    wt.clearColliders()
    wt.addMeshCollider(WalkthroughMeshCollider(name: "Batch_Walls_mat0_0", bvh: hallBvh, colliderMode: "box"))
    let boxHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 1.5, -15), direction: SIMD3<Double>(0, 0, 1), maxDistance: 40, filter: .wall)
    )
    XCTAssertEqual(boxHit.distance, 5.0, accuracy: 1e-3)
    let insideHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 1.5, 0), direction: SIMD3<Double>(0, 0, 1), maxDistance: 40, filter: .wall)
    )
    XCTAssertEqual(insideHit.distance, 10.0, accuracy: 1e-3)

    // Audit regressions: maxDistance = .infinity prunes, NaN ray returns nil, and low stair tread
    // (y = 0.25 <= stepHeight) does not collapse measureHeadroom.
    var infTests = 0
    XCTAssertNil(
      bvh.raycastClosestCounting(
        origin: SIMD3<Double>(0, 2.5, 5), direction: SIMD3<Double>(0, 0, 1),
        tMax: .infinity, triTests: &infTests
      )
    )
    XCTAssertLessThan(infTests, 50)
    XCTAssertNil(
      wt.raycast(origin: SIMD3<Double>(.nan, 0, 0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10)
    )
    wt.clearColliders()
    let stairTris: [Float] = [
      -1, 0.25, -1, 1, 0.25, -1, 1, 0.25, 1,
      -1, 0.25, -1, 1, 0.25, 1, -1, 0.25, 1,
    ]
    wt.addMeshCollider(WalkthroughMeshCollider(name: "Batch_Stair", positions: stairTris))
    XCTAssertEqual(wt.measureHeadroom(x: 0, y: 0, z: 0), .infinity)
  }

  private func buildGlbWithMeshes(
    meshPositions: [[Float]],
    nodes: [[String: Any]]
  ) throws -> Data {
    var bin = Data()
    var bufferViews: [[String: Any]] = []
    var accessors: [[String: Any]] = []
    var meshes: [[String: Any]] = []

    func appendU32(_ d: inout Data, _ v: UInt32) {
      d.append(UInt8(truncatingIfNeeded: v))
      d.append(UInt8(truncatingIfNeeded: v >> 8))
      d.append(UInt8(truncatingIfNeeded: v >> 16))
      d.append(UInt8(truncatingIfNeeded: v >> 24))
    }

    for positions in meshPositions {
      while bin.count % 4 != 0 { bin.append(0) }
      let byteOff = bin.count
      var mn = [Float.infinity, Float.infinity, Float.infinity]
      var mx = [-Float.infinity, -Float.infinity, -Float.infinity]
      let vCount = positions.count / 3
      for i in 0..<vCount {
        for a in 0..<3 {
          let f = positions[i * 3 + a]
          if f < mn[a] { mn[a] = f }
          if f > mx[a] { mx[a] = f }
          appendU32(&bin, f.bitPattern)
        }
      }
      let bvIdx = bufferViews.count
      bufferViews.append([
        "buffer": 0,
        "byteOffset": byteOff,
        "byteLength": vCount * 12,
        "target": 34962,
      ])
      let accIdx = accessors.count
      accessors.append([
        "bufferView": bvIdx,
        "componentType": 5126,
        "count": vCount,
        "type": "VEC3",
        "min": mn.map { Double($0) },
        "max": mx.map { Double($0) },
      ])
      meshes.append([
        "primitives": [["attributes": ["POSITION": accIdx]]]
      ])
    }
    while bin.count % 4 != 0 { bin.append(0) }

    let rootIndices = Array(0..<nodes.count)
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [["nodes": rootIndices]],
      "nodes": nodes,
      "meshes": meshes,
      "accessors": accessors,
      "bufferViews": bufferViews,
      "buffers": [["byteLength": bin.count]],
    ]
    var jsonBytes = try JSONSerialization.data(withJSONObject: gltf, options: [])
    while jsonBytes.count % 4 != 0 { jsonBytes.append(0x20) }

    let totalLen = UInt32(12 + 8 + jsonBytes.count + 8 + bin.count)
    var glb = Data()
    glb.reserveCapacity(Int(totalLen))
    appendU32(&glb, 0x4654_6C67) // glTF
    appendU32(&glb, 2)
    appendU32(&glb, totalLen)
    appendU32(&glb, UInt32(jsonBytes.count))
    appendU32(&glb, 0x4E4F_534A) // JSON
    glb.append(jsonBytes)
    appendU32(&glb, UInt32(bin.count))
    appendU32(&glb, 0x004E_4942) // BIN\0
    glb.append(bin)
    return glb
  }

  func testLoadFromSessionWiresSahBvhForBatchedIslandsAndCollisionMaxMeshTris() throws {
    // 1. Floor slab at y = 0 covering [-10, 10] x [-10, 10] (2 tris).
    let floorVerts: [Float] = [
      -10, 0, 10, 10, 0, 10, 10, 0, -10,
      -10, 0, 10, 10, 0, -10, -10, 0, -10,
    ]

    // 2. Merged Batch_Furnishings_mat0_0 (>10k tris: 11,200 tris total) consisting of two
    // dense islands at x = -4 and x = +4 (each 0.8m wide x 2.2m tall x 0.8m deep), leaving
    // a wide open hallway through x = 0!
    var batchVerts: [Float] = []
    batchVerts.reserveCapacity(11_200 * 9)
    func appendSubdividedBox(cx: Float, y0: Float, y1: Float, halfW: Float, halfD: Float, segsY: Int, segsX: Int) {
      let x0 = cx - halfW
      let x1 = cx + halfW
      let z0 = -halfD
      let z1 = halfD
      func pushQuad(_ a: (Float, Float, Float), _ b: (Float, Float, Float), _ c: (Float, Float, Float), _ d: (Float, Float, Float)) {
        batchVerts.append(contentsOf: [a.0, a.1, a.2, b.0, b.1, b.2, c.0, c.1, c.2])
        batchVerts.append(contentsOf: [a.0, a.1, a.2, c.0, c.1, c.2, d.0, d.1, d.2])
      }
      for iy in 0..<segsY {
        let fy0 = y0 + (y1 - y0) * Float(iy) / Float(segsY)
        let fy1 = y0 + (y1 - y0) * Float(iy + 1) / Float(segsY)
        for ix in 0..<segsX {
          let fx0 = x0 + (x1 - x0) * Float(ix) / Float(segsX)
          let fx1 = x0 + (x1 - x0) * Float(ix + 1) / Float(segsX)
          let fz0 = z0 + (z1 - z0) * Float(ix) / Float(segsX)
          let fz1 = z0 + (z1 - z0) * Float(ix + 1) / Float(segsX)
          pushQuad((fx0, fy0, z1), (fx1, fy0, z1), (fx1, fy1, z1), (fx0, fy1, z1))
          pushQuad((fx1, fy0, z0), (fx0, fy0, z0), (fx0, fy1, z0), (fx1, fy1, z0))
          pushQuad((x1, fy0, fz1), (x1, fy0, fz0), (x1, fy1, fz0), (x1, fy1, fz1))
          pushQuad((x0, fy0, fz0), (x0, fy0, fz1), (x0, fy1, fz1), (x0, fy1, fz0))
        }
      }
    }
    // 2 islands * 4 faces * 28 * 25 * 2 = 11,200 tris!
    appendSubdividedBox(cx: -4.0, y0: 0.0, y1: 2.2, halfW: 0.4, halfD: 0.4, segsY: 28, segsX: 25)
    appendSubdividedBox(cx: 4.0, y0: 0.0, y1: 2.2, halfW: 0.4, halfD: 0.4, segsY: 28, segsX: 25)
    XCTAssertEqual(batchVerts.count / 9, 11_200)

    // 3. Explicit box-mode collider at x = 8, z = 8 (must route to addBoxCollider).
    let boxVerts: [Float] = [
      7.5, 0, 7.5, 8.5, 0, 7.5, 8.5, 1, 8.5,
    ]

    let nodes: [[String: Any]] = [
      ["name": "Floor", "mesh": 0, "extras": ["xr": ["navigable": "walkable"]]],
      ["name": "Batch_Furnishings_mat0_0", "mesh": 1],
      ["name": "BoxProp", "mesh": 2, "extras": ["xr": ["collider": "box"]]],
    ]
    let glb = try buildGlbWithMeshes(meshPositions: [floorVerts, batchVerts, boxVerts], nodes: nodes)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let wt = WalkthroughController(session: session)
    let added = wt.addColliders(from: session)
    XCTAssertEqual(added, 3)
    XCTAssertEqual(wt.meshColliderCount, 2, "Floor and Batch_Furnishings_mat0_0 use SAH BVH mesh colliders")
    XCTAssertEqual(wt.boxColliderCount, 1, "Explicit collider:'box' routes to box collider")

    // Walk cleanly down the empty center hallway at x = 0 (z = +2 -> z < -1.5) with full headroom.
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: 0.0, y: 0.0, z: 2.0, yawDeg: 0.0)
    wt.setKeyDown("w", true)
    for _ in 0..<60 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertLessThan(wt.pose.position.z, -1.5, "Walker passes freely through empty hallway between Batch_* islands")
    XCTAssertFalse(wt.pose.crouching, "Open hallway between distant islands must not trigger auto-crouch")
    XCTAssertEqual(wt.measureHeadroom(x: 0.0, y: 0.0, z: 0.0), .infinity)

    // Walking directly into the actual island at x = -4 (from z = +1.5 toward -Z) MUST collide at z ~ +0.4 + radius.
    wt.teleportTo(x: -4.0, y: 0.0, z: 1.5, yawDeg: 0.0)
    wt.setKeyDown("w", true)
    for _ in 0..<50 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, 0.4 + wt.config.capsuleRadius - 0.08, "Actual island at x=-4 blocks walker")

    // Walking directly into the actual island at x = +4 also collides cleanly.
    wt.teleportTo(x: 4.0, y: 0.0, z: 1.5, yawDeg: 0.0)
    wt.setKeyDown("w", true)
    for _ in 0..<50 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThan(wt.pose.position.z, 0.4 + wt.config.capsuleRadius - 0.08, "Actual island at x=+4 blocks walker")

    // collision-max-mesh-tris attribute parity: lowering cap to 1000 or fractional 0.5 forces OBB
    // on Batch_* (never truncating 0.5 to 0/unlimited); clearing or invalid strings reset to default!
    XCTAssertNil(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )
    wt.applyAttributes(["collision-max-mesh-tris": "1000"])
    let obbHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )
    XCTAssertEqual(obbHit.distance, 2.6, accuracy: 1e-2, "Explicit collision-max-mesh-tris=1000 falls back to OBB at z=0.4")

    // Fractional positive cap "0.5" must force OBB (clamped to 1), NOT truncate to 0 (unlimited).
    wt.applyAttributes(["collision-max-mesh-tris": "0.5"])
    XCTAssertEqual(wt.config.collisionMaxMeshTris, 1)
    let fracHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )
    XCTAssertEqual(fracHit.distance, 2.6, accuracy: 1e-2)

    // Invalid strings ("abc", "NaN") must reset prior explicit cap back to default (nil -> exact BVH).
    wt.applyAttributes(["collision-max-mesh-tris": "1000"])
    wt.applyAttributes(["collision-max-mesh-tris": "abc"])
    XCTAssertNil(wt.config.collisionMaxMeshTris)
    XCTAssertNil(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )
    wt.applyAttributes(["collision-max-mesh-tris": "1000"])
    wt.applyAttributes(["collision-max-mesh-tris": "NaN"])
    XCTAssertNil(wt.config.collisionMaxMeshTris)
    XCTAssertNil(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )

    wt.applyAttributes(["collision-max-mesh-tris": ""])
    XCTAssertNil(
      wt.raycast(origin: SIMD3<Double>(0, 1.0, 3.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0, filter: .wall)
    )
  }

  func testMeshDecoderDeduplicatesSharedPositionsAndRejectsPartialMeshes() throws {
    func appendU16(_ d: inout Data, _ v: UInt16) {
      d.append(UInt8(truncatingIfNeeded: v))
      d.append(UInt8(truncatingIfNeeded: v >> 8))
    }
    func appendU32(_ d: inout Data, _ v: UInt32) {
      d.append(UInt8(truncatingIfNeeded: v))
      d.append(UInt8(truncatingIfNeeded: v >> 8))
      d.append(UInt8(truncatingIfNeeded: v >> 16))
      d.append(UInt8(truncatingIfNeeded: v >> 24))
    }
    func packGlb(_ gltf: [String: Any], bin: Data) throws -> Data {
      var jsonBytes = try JSONSerialization.data(withJSONObject: gltf, options: [])
      while jsonBytes.count % 4 != 0 { jsonBytes.append(0x20) }
      var paddedBin = bin
      while paddedBin.count % 4 != 0 { paddedBin.append(0) }
      let totalLen = UInt32(12 + 8 + jsonBytes.count + 8 + paddedBin.count)
      var glb = Data()
      glb.reserveCapacity(Int(totalLen))
      appendU32(&glb, 0x4654_6C67)
      appendU32(&glb, 2)
      appendU32(&glb, totalLen)
      appendU32(&glb, UInt32(jsonBytes.count))
      appendU32(&glb, 0x4E4F_534A)
      glb.append(jsonBytes)
      appendU32(&glb, UInt32(paddedBin.count))
      appendU32(&glb, 0x004E_4942)
      glb.append(paddedBin)
      return glb
    }

    // 6 shared vertices forming two separated triangles at x in [-2.5,-1.5] and x in [1.5,2.5].
    let verts: [Float] = [
      -2.5, 0.0, 0.0, -1.5, 0.0, 0.0, -1.5, 2.0, 0.0,
       1.5, 0.0, 0.0,  2.5, 0.0, 0.0,  2.5, 2.0, 0.0,
    ]
    var bin = Data()
    for f in verts { appendU32(&bin, f.bitPattern) }
    let idx1Off = bin.count // 72
    for idx: UInt16 in [0, 1, 2] { appendU16(&bin, idx) }
    while bin.count % 4 != 0 { bin.append(0) }
    let idx2Off = bin.count // 80
    for idx: UInt16 in [3, 4, 5] { appendU16(&bin, idx) }
    while bin.count % 4 != 0 { bin.append(0) }

    let bufferViews: [[String: Any]] = [
      ["buffer": 0, "byteOffset": 0, "byteLength": 72],
      ["buffer": 0, "byteOffset": idx1Off, "byteLength": 6],
      ["buffer": 0, "byteOffset": idx2Off, "byteLength": 6],
    ]
    let accessors: [[String: Any]] = [
      [
        "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3",
        "min": [-2.5, 0.0, 0.0], "max": [2.5, 2.0, 0.0],
      ],
      ["bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"],
      ["bufferView": 2, "componentType": 5123, "count": 3, "type": "SCALAR"],
    ]
    let meshes: [[String: Any]] = [
      // Mesh 0 (P0-1): 3 primitives sharing POSITION accessor 0 -> must deduplicate to 6 verts (18 floats).
      [
        "primitives": [
          ["attributes": ["POSITION": 0], "indices": 1],
          ["attributes": ["POSITION": 0], "indices": 2],
          ["attributes": ["POSITION": 0], "indices": 2],
        ]
      ],
      // Mesh 1 (P1-1): 1 valid TRIANGLES + 1 unsupported TRIANGLE_STRIP (mode=5) -> box fallback, no partial BVH.
      [
        "primitives": [
          ["attributes": ["POSITION": 0], "indices": 1],
          ["attributes": ["POSITION": 0], "indices": 2, "mode": 5],
        ]
      ],
      // Mesh 2 (P1-1): 1 valid TRIANGLES + 1 non-surface LINES (mode=1) -> still builds exact BVH.
      [
        "primitives": [
          ["attributes": ["POSITION": 0], "indices": 1],
          ["attributes": ["POSITION": 0], "indices": 2, "mode": 1],
        ]
      ],
      // Mesh 3 (P1-5): malformed non-null indices="bad" -> rejects primitive, box fallback.
      [
        "primitives": [
          ["attributes": ["POSITION": 0], "indices": "bad"],
        ]
      ],
    ]
    let gltfAll: [String: Any] = [
      "asset": ["version": "2.0"],
      "scene": 0,
      "scenes": [["nodes": [0, 1, 2, 3]]],
      "nodes": [
        ["name": "SharedVboMesh", "mesh": 0],
        ["name": "PartialStripMesh", "mesh": 1],
        ["name": "SolidPlusLinesMesh", "mesh": 2],
        ["name": "MalformedIndicesMesh", "mesh": 3],
      ],
      "meshes": meshes,
      "accessors": accessors,
      "bufferViews": bufferViews,
      "buffers": [["byteLength": bin.count]],
    ]
    let glbAll = try packGlb(gltfAll, bin: bin)
    let sessionAll = try XCTUnwrap(XRLiveRuntimeSession(glbData: glbAll))
    let sharedTris = try XCTUnwrap(sessionAll.meshTriangles(forNode: 0))
    XCTAssertEqual(sharedTris.positions.count, 18, "Shared POSITION accessor must be deduplicated across primitives")
    XCTAssertEqual(sharedTris.indices?.count, 9)
    XCTAssertNil(sessionAll.meshTriangles(forNode: 1), "Unsupported TRIANGLE_STRIP sub-primitive must prevent partial BVH")
    XCTAssertNotNil(sessionAll.meshTriangles(forNode: 2), "LINES sub-primitive must be skipped without blocking BVH")
    XCTAssertNil(sessionAll.meshTriangles(forNode: 3), "Malformed non-null indices must fail instead of non-indexed fallback")

    let wtAll = WalkthroughController(session: sessionAll)
    XCTAssertEqual(wtAll.addColliders(from: sessionAll), 4)
    XCTAssertEqual(wtAll.meshColliderCount, 2)
    XCTAssertEqual(wtAll.boxColliderCount, 2)

    // Verify SharedVboMesh raycasts hit both deduplicated primitives and miss the center gap.
    var gltfShared = gltfAll
    gltfShared["scenes"] = [["nodes": [0]]]
    gltfShared["nodes"] = [["name": "SharedVboMesh", "mesh": 0]]
    let glbShared = try packGlb(gltfShared, bin: bin)
    let sessionShared = try XCTUnwrap(XRLiveRuntimeSession(glbData: glbShared))
    let wtShared = WalkthroughController(session: sessionShared)
    XCTAssertEqual(wtShared.addColliders(from: sessionShared), 1)
    XCTAssertEqual(wtShared.meshColliderCount, 1)
    let hitL = try XCTUnwrap(
      wtShared.raycast(origin: SIMD3<Double>(-2.0, 0.5, 2.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0)
    )
    XCTAssertEqual(hitL.distance, 2.0, accuracy: 1e-3)
    let hitR = try XCTUnwrap(
      wtShared.raycast(origin: SIMD3<Double>(2.0, 0.5, 2.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0)
    )
    XCTAssertEqual(hitR.distance, 2.0, accuracy: 1e-3)
    XCTAssertNil(
      wtShared.raycast(origin: SIMD3<Double>(0.0, 0.5, 2.0), direction: SIMD3<Double>(0, 0, -1), maxDistance: 10.0)
    )
  }

  func testExplicitWalkableOptInAndUntaggedFallback() throws {
    let unitBoxAccessor: [String: Any] = [
      "componentType": 5126,
      "type": "VEC3",
      "count": 8,
      "min": [-1.0, -1.0, -1.0],
      "max": [1.0, 1.0, 1.0],
    ]
    let unitMesh: [String: Any] = [
      "name": "UnitCube",
      "primitives": [["attributes": ["POSITION": 0]]],
    ]

    // (a) Explicit-walkable scene: tagged floors & inherited group children qualify for glide,
    // untagged Desk & blocked surface rejected for glide, while physics grounding stays solid
    // on untagged floors next to an explicit walkable rug/floor (P0-1 + P0-2)!
    let explicitGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "accessors": [unitBoxAccessor],
      "meshes": [unitMesh],
      "nodes": [
        [
          "name": "Floor",
          "mesh": 0,
          "translation": [0.0, -0.1, 0.0],
          "scale": [6.0, 0.1, 6.0],
          "extras": ["walkable": true],
        ],
        [
          "name": "RampFloor",
          "mesh": 0,
          "translation": [8.0, -0.1, 0.0],
          "scale": [2.0, 0.1, 2.0],
          "extras": ["xr": ["navigable": "walkable"]],
        ],
        [
          "name": "SceneCoreFloor",
          "mesh": 0,
          "translation": [14.0, -0.1, 0.0],
          "scale": [2.0, 0.1, 2.0],
          "extensions": ["ANDROID_xr_scenecore": ["navigable": ["mode": "walkable"]]],
        ],
        [
          "name": "Desk",
          "mesh": 0,
          "translation": [0.0, 0.4, 0.0],
          "scale": [1.0, 0.4, 1.0],
        ],
        [
          "name": "BlockedMat",
          "mesh": 0,
          "translation": [-4.0, 0.05, 0.0],
          "scale": [1.0, 0.05, 1.0],
          "extras": ["xr": ["navigable": "blocked"]],
        ],
        [
          "name": "UntaggedHallFloor",
          "mesh": 0,
          "translation": [-14.0, -0.1, 0.0],
          "scale": [4.0, 0.1, 4.0],
        ],
        [
          "name": "WalkableGroup",
          "extras": ["xr": ["walkable": true]],
          "children": [7, 8],
        ],
        [
          "name": "InheritedChildFloor",
          "mesh": 0,
          "translation": [20.0, -0.1, 0.0],
          "scale": [2.0, 0.1, 2.0],
        ],
        [
          "name": "BlockedChildOverride",
          "mesh": 0,
          "translation": [20.0, 0.05, 0.0],
          "scale": [1.0, 0.05, 1.0],
          "extras": ["xr": ["navigable": "blocked"]],
        ],
      ],
      "scenes": [["nodes": [0, 1, 2, 3, 4, 5, 6]]],
      "scene": 0,
    ]
    let explicitSession = XRLiveRuntimeSession(gltf: explicitGltf)
    XCTAssertEqual(explicitSession.traits(at: 0)?.navigable, "walkable")
    XCTAssertEqual(explicitSession.traits(at: 1)?.navigable, "walkable")
    XCTAssertEqual(explicitSession.traits(at: 2)?.navigable, "walkable")
    XCTAssertNil(explicitSession.traits(at: 3)?.navigable)
    XCTAssertEqual(explicitSession.traits(at: 4)?.navigable, "blocked")
    // P0-2: child inherits parent group's walkable:true; blocked child overrides parent.
    XCTAssertEqual(explicitSession.effectiveNavigable(at: 7), "walkable")
    XCTAssertEqual(explicitSession.effectiveNavigable(at: 8), "blocked")

    let wt = WalkthroughController(session: explicitSession)
    XCTAssertEqual(wt.addColliders(from: explicitSession), 8)
    XCTAssertTrue(wt.hasExplicitWalkable)
    XCTAssertTrue(wt.isNodeGlideWalkable(0, in: explicitSession))
    XCTAssertTrue(wt.isNodeGlideWalkable(7, in: explicitSession))
    XCTAssertFalse(wt.isNodeGlideWalkable(8, in: explicitSession))
    XCTAssertFalse(wt.isNodeGlideWalkable(3, in: explicitSession))
    XCTAssertFalse(wt.isNodeGlideWalkable(4, in: explicitSession))

    // Strict glide raycast rejects untagged Desk and hits tagged Floor underneath.
    let deskStrictHit = try XCTUnwrap(
      wt.raycast(
        origin: SIMD3<Double>(0, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10,
        filter: .all,
        strictWalkable: true
      )
    )
    XCTAssertEqual(deskStrictHit.meshName, "Desk")
    XCTAssertFalse(deskStrictHit.walkable)

    let floorUnderDesk = try XCTUnwrap(
      wt.raycastGlideWalkable(
        origin: SIMD3<Double>(0, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(floorUnderDesk.meshName, "Floor")
    XCTAssertTrue(floorUnderDesk.walkable)

    let rampHit = try XCTUnwrap(
      wt.raycastGlideWalkable(
        origin: SIMD3<Double>(8, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(rampHit.meshName, "RampFloor")
    XCTAssertTrue(rampHit.walkable)

    let scHit = try XCTUnwrap(
      wt.raycastGlideWalkable(
        origin: SIMD3<Double>(14, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(scHit.meshName, "SceneCoreFloor")
    XCTAssertTrue(scHit.walkable)

    // P0-2: InheritedChildFloor accepted for glide, BlockedChildOverride rejected.
    let inheritedHit = try XCTUnwrap(
      wt.raycastGlideWalkable(
        origin: SIMD3<Double>(20, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(inheritedHit.meshName, "InheritedChildFloor")
    XCTAssertTrue(inheritedHit.walkable)

    // P0-1: Physics walking/grounding on untagged floor next to walkable:true rug must NOT fall through!
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: -14, y: 0.05, z: 0, yawDeg: 0)
    for _ in 0..<20 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.pose.grounded, "Walker must stay grounded on untagged floor even when another surface sets walkable:true")
    XCTAssertEqual(wt.pose.position.y, 0.0, accuracy: 0.02)
    // Meanwhile strict glide picking rejects UntaggedHallFloor.
    XCTAssertNil(
      wt.raycastGlideWalkable(
        origin: SIMD3<Double>(-14, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )

    // MeshCollider opt-in parity + P2-2 (__-prefixed helper ignored):
    wt.clearColliders()
    let floorTris: [Float] = [
      -2, 0, -2, 2, 0, -2, 2, 0, 2,
      -2, 0, -2, 2, 0, 2, -2, 0, 2,
    ]
    let deskTris: [Float] = [
      -1, 0.8, -1, 1, 0.8, -1, 1, 0.8, 1,
      -1, 0.8, -1, 1, 0.8, 1, -1, 0.8, 1,
    ]
    wt.addMeshCollider(WalkthroughMeshCollider(name: "__internal_nav", positions: floorTris, navigable: true))
    wt.addMeshCollider(WalkthroughMeshCollider(name: "UntaggedDeskMesh", positions: deskTris))
    XCTAssertFalse(wt.hasExplicitWalkable, "__-prefixed collider must not trigger hasExplicitWalkable")

    wt.addMeshCollider(WalkthroughMeshCollider(name: "WalkableFloorMesh", positions: floorTris, navigable: true))
    XCTAssertTrue(wt.hasExplicitWalkable)
    // Physics raycast (strictWalkable: false) still supports untagged mesh floor/desk
    let physMeshHit = try XCTUnwrap(
      wt.raycast(origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10, filter: .walkable)
    )
    XCTAssertEqual(physMeshHit.meshName, "UntaggedDeskMesh")
    // Strict glide raycast rejects untagged desk mesh and hits WalkableFloorMesh underneath
    let meshDeskHit = try XCTUnwrap(
      wt.raycast(
        origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10, filter: .all, strictWalkable: true
      )
    )
    XCTAssertEqual(meshDeskHit.meshName, "UntaggedDeskMesh")
    XCTAssertFalse(meshDeskHit.walkable)
    let meshFloorHit = try XCTUnwrap(
      wt.raycastGlideWalkable(origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10)
    )
    XCTAssertEqual(meshFloorHit.meshName, "WalkableFloorMesh")
    XCTAssertTrue(meshFloorHit.walkable)

    // (b) Untagged scene: untagged floor stays walkable=true for both physics and glide,
    // and navigable="blocked" stays walkable=false.
    let untaggedGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "accessors": [unitBoxAccessor],
      "meshes": [unitMesh],
      "nodes": [
        [
          "name": "PlainFloor",
          "mesh": 0,
          "translation": [0.0, -0.1, 0.0],
          "scale": [6.0, 0.1, 6.0],
        ],
        [
          "name": "BlockedPad",
          "mesh": 0,
          "translation": [2.0, 0.05, 0.0],
          "scale": [1.0, 0.05, 1.0],
          "extras": ["xr": ["navigable": "blocked"]],
        ],
      ],
      "scenes": [["nodes": [0, 1]]],
      "scene": 0,
    ]
    let untaggedSession = XRLiveRuntimeSession(gltf: untaggedGltf)
    let untaggedWt = WalkthroughController(session: untaggedSession)
    XCTAssertEqual(untaggedWt.addColliders(from: untaggedSession), 2)
    XCTAssertFalse(untaggedWt.hasExplicitWalkable)
    XCTAssertTrue(untaggedWt.isNodeGlideWalkable(0, in: untaggedSession))
    XCTAssertFalse(untaggedWt.isNodeGlideWalkable(1, in: untaggedSession))

    let plainHit = try XCTUnwrap(
      untaggedWt.raycastGlideWalkable(
        origin: SIMD3<Double>(-2, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(plainHit.meshName, "PlainFloor")
    XCTAssertTrue(plainHit.walkable)

    let blockedPadHit = try XCTUnwrap(
      untaggedWt.raycast(
        origin: SIMD3<Double>(2, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10,
        filter: .all,
        strictWalkable: true
      )
    )
    XCTAssertEqual(blockedPadHit.meshName, "BlockedPad")
    XCTAssertFalse(blockedPadHit.walkable)

    let floorUnderBlocked = try XCTUnwrap(
      untaggedWt.raycastGlideWalkable(
        origin: SIMD3<Double>(2, 3, 0),
        direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10
      )
    )
    XCTAssertEqual(floorUnderBlocked.meshName, "PlainFloor")
    XCTAssertTrue(floorUnderBlocked.walkable)
  }

  func testSahBvhMeshCollidersExplicitWalkableStrictGlideAndPhysicsGrounding() throws {
    let explicitFloorVerts: [Float] = [
      -4, 0, 4, 4, 0, 4, 4, 0, -4,
      -4, 0, 4, 4, 0, -4, -4, 0, -4,
    ]
    let deskVerts: [Float] = [
      -1, 0.8, 1, 1, 0.8, 1, 1, 0.8, -1,
      -1, 0.8, 1, 1, 0.8, -1, -1, 0.8, -1,
    ]
    let untaggedHallVerts: [Float] = [
      -14, 0, 4, -6, 0, 4, -6, 0, -4,
      -14, 0, 4, -6, 0, -4, -14, 0, -4,
    ]
    let inheritedChildVerts: [Float] = [
      6, 0, 4, 14, 0, 4, 14, 0, -4,
      6, 0, 4, 14, 0, -4, 6, 0, -4,
    ]
    let nodes: [[String: Any]] = [
      ["name": "ExplicitFloor", "mesh": 0, "extras": ["walkable": true]],
      ["name": "Desk", "mesh": 1],
      ["name": "UntaggedHallFloor", "mesh": 2],
      ["name": "WalkableGroup", "extras": ["xr": ["walkable": true]], "children": [4]],
      ["name": "InheritedChildFloor", "mesh": 3],
    ]
    let glb = try buildGlbWithMeshes(
      meshPositions: [explicitFloorVerts, deskVerts, untaggedHallVerts, inheritedChildVerts],
      nodes: nodes
    )
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let wt = WalkthroughController(session: session)
    XCTAssertEqual(wt.addColliders(from: session), 4)
    XCTAssertEqual(wt.meshColliderCount, 4, "All 4 GLB meshes must wire through SAH BVH WalkthroughMeshCollider")
    XCTAssertEqual(wt.boxColliderCount, 0)
    XCTAssertTrue(wt.hasExplicitWalkable)

    let deskStrict = try XCTUnwrap(
      wt.raycast(
        origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0),
        maxDistance: 10, filter: .all, strictWalkable: true
      )
    )
    XCTAssertEqual(deskStrict.meshName, "Desk")
    XCTAssertFalse(deskStrict.walkable)

    let floorUnderDesk = try XCTUnwrap(
      wt.raycastGlideWalkable(origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10)
    )
    XCTAssertEqual(floorUnderDesk.meshName, "ExplicitFloor")
    XCTAssertTrue(floorUnderDesk.walkable)

    let inheritedHit = try XCTUnwrap(
      wt.raycastGlideWalkable(origin: SIMD3<Double>(10, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10)
    )
    XCTAssertEqual(inheritedHit.meshName, "InheritedChildFloor")
    XCTAssertTrue(inheritedHit.walkable)

    XCTAssertNil(
      wt.raycastGlideWalkable(origin: SIMD3<Double>(-10, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10)
    )

    // Physics grounding on UntaggedHallFloor (SAH BVH mesh collider) must NOT fall through!
    wt.setNavigationMode(.walkthrough)
    wt.teleportTo(x: -10, y: 0.05, z: 0, yawDeg: 0)
    for _ in 0..<20 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.pose.grounded, "Physics grounding must stay solid on untagged SAH BVH mesh floor")
    XCTAssertEqual(wt.pose.position.y, 0.0, accuracy: 0.02)

    // Explicit addMeshCollider(_:explicitWalkable:) overload updates hasExplicitWalkable cleanly.
    wt.clearColliders()
    XCTAssertFalse(wt.hasExplicitWalkable)
    wt.addMeshCollider(WalkthroughMeshCollider(name: "ManualFloor", positions: explicitFloorVerts), explicitWalkable: true)
    wt.addMeshCollider(WalkthroughMeshCollider(name: "ManualDesk", positions: deskVerts))
    XCTAssertTrue(wt.hasExplicitWalkable)
    let manualGlideHit = try XCTUnwrap(
      wt.raycastGlideWalkable(origin: SIMD3<Double>(0, 3, 0), direction: SIMD3<Double>(0, -1, 0), maxDistance: 10)
    )
    XCTAssertEqual(manualGlideHit.meshName, "ManualFloor")
    XCTAssertTrue(manualGlideHit.walkable)
  }
}
