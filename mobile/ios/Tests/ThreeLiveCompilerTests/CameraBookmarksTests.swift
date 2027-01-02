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

import Foundation
import XCTest
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Cross-platform parity tests for `scenes[activeScene].extras.threeLive.bookmarks`,
/// `BookmarkController`, and `WalkthroughController.goToPose` on iOS / visionOS.
final class CameraBookmarksTests: XCTestCase {

  func testCompiledSceneBookmarksAndNavigation() async throws {
    let script = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      scene.userData.threeLive = {
        bookmarks: [
          { name: 'Entry', mode: 'walk', eye: [0, 1.68, 5], yawDeg: 0, pitchDeg: -5 },
          { name: 'Kitchen', mode: 'walk', eye: [4, 1.68, -2], yawDeg: 90, pitchDeg: 10 },
          { name: '', eye: [1, 2, 3] },
          { name: 'BadEye', eye: [1] }
        ]
      };
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    // Malformed entries skipped; valid entries parsed strictly from `threeLive.bookmarks`.
    XCTAssertEqual(session.cameraBookmarks.count, 2)
    XCTAssertEqual(session.cameraBookmarks[0].name, "Entry")
    XCTAssertEqual(session.cameraBookmarks[0].mode, .walk)
    XCTAssertEqual(session.cameraBookmarks[0].eye.y, 1.68, accuracy: 1e-6)
    XCTAssertEqual(session.cameraBookmarks[1].name, "Kitchen")
    XCTAssertEqual(session.cameraBookmarks[1].yawDeg, 90)
    XCTAssertEqual(session.cameraBookmarks[1].pitchDeg, 10)

    let wt = WalkthroughController(session: session)
    let bc = BookmarkController(session: session, walkthroughController: wt)
    XCTAssertEqual(bc.getBookmarks().count, 2)
    XCTAssertNil(bc.activeBookmarkIndex)
    XCTAssertNil(bc.activeBookmark)

    // Instant jump by default by case-insensitive name.
    XCTAssertTrue(bc.goToBookmark(named: "entry"))
    XCTAssertEqual(bc.activeBookmarkIndex, 0)
    XCTAssertEqual(bc.activeBookmark?.name, "Entry")
    XCTAssertEqual(wt.pose.position.y, 0.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.position.z, 5.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.pitchDeg, -5.0, accuracy: 1e-5)

    // Smooth glide by index interpolates position, yaw, and pitch.
    XCTAssertTrue(bc.goToBookmark(at: 1, duration: 0.4))
    XCTAssertEqual(bc.activeBookmarkIndex, 1)
    for _ in 0..<6 { wt.step(dt: 0.1) }
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.position.z, -2.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.yawDeg, 90.0, accuracy: 1e-2)
    XCTAssertEqual(wt.pose.pitchDeg, 10.0, accuracy: 1e-2)

    // nextBookmark / prevBookmark wrap cleanly.
    XCTAssertTrue(bc.nextBookmark())
    XCTAssertEqual(bc.activeBookmarkIndex, 0)
    XCTAssertTrue(bc.prevBookmark())
    XCTAssertEqual(bc.activeBookmarkIndex, 1)

    // Unknown name or out-of-range index returns false without mutating active index.
    XCTAssertFalse(bc.goToBookmark(named: "Missing"))
    XCTAssertFalse(bc.goToBookmark(at: 99))
    XCTAssertEqual(bc.activeBookmarkIndex, 1)

    // Programmatic setBookmarks replaces list (and deduplicates case-insensitively).
    bc.setBookmarks([
      CameraBookmark(name: "Roof", mode: .walk, eye: SIMD3<Double>(0, 7.68, 0), yawDeg: 180),
      CameraBookmark(name: "roof", mode: .walk, eye: SIMD3<Double>(9, 9, 9)),
    ])
    XCTAssertEqual(bc.getBookmarks().map(\.name), ["Roof"])
    XCTAssertNil(bc.activeBookmarkIndex)
    XCTAssertTrue(bc.goToBookmark(named: "Roof"))
    XCTAssertEqual(wt.pose.position.y, 6.0, accuracy: 1e-5)

    bc.clear()
    XCTAssertTrue(bc.getBookmarks().isEmpty)
    XCTAssertNil(bc.activeBookmarkIndex)
    XCTAssertFalse(bc.nextBookmark())
    XCTAssertFalse(bc.prevBookmark())

    bc.setBookmarks([CameraBookmark(name: "Temp", eye: SIMD3<Double>(0, 1, 2))])
    XCTAssertEqual(bc.getBookmarks().count, 1)
    bc.syncFromSession(nil)
    XCTAssertTrue(bc.getBookmarks().isEmpty)
    XCTAssertNil(bc.activeBookmarkIndex)
  }

  func testStrictSchemaValidationAndLegacyFallbacksIgnored() throws {
    let longName = String(repeating: "A", count: 150)
    let gltfJson = """
      {
        "asset": {
          "version": "2.0",
          "extras": {
            "bookmarks": [
              { "name": "AssetLegacy", "eye": [1, 2, 3] }
            ],
            "xr": {
              "bookmarks": [
                { "name": "AssetXrLegacy", "eye": [1, 2, 3] }
              ]
            }
          }
        },
        "scene": 1,
        "scenes": [
          {
            "name": "Inactive",
            "extras": {
              "threeLive": {
                "bookmarks": [
                  { "name": "WrongScene", "eye": [0, 1, 2] }
                ]
              }
            }
          },
          {
            "name": "Active",
            "nodes": [0],
            "extras": {
              "bookmarks": [
                { "name": "SceneLegacy", "eye": [0, 1, 2] }
              ],
              "xr": {
                "bookmarks": [
                  { "name": "SceneXrLegacy", "eye": [0, 1, 2] }
                ]
              },
              "threeLive": {
                "bookmarks": [
                  { "name": "  Hero  ", "eye": [1, 2.5, 4], "target": [0, 1, 0], "yaw": 45, "pitch": 12 },
                  { "name": "hero", "eye": [9, 9, 9] },
                  { "name": "WalkCase", "mode": "WALK", "eye": [0, 1.65, 3], "eyeHeight": 0.05, "pitchDeg": -120 },
                  { "name": "FlyCase", "mode": "Fly", "eye": [0, 8, 10], "eyeHeight": 9.0, "fovDeg": 5, "lensShift": 0.9 },
                  { "name": "BadMode", "mode": "teleport", "eye": [0, 1, 0] },
                  { "name": "NullMode", "mode": null, "eye": [0, 1, 0] },
                  { "name": "NullTarget", "eye": [0, 1, 0], "target": null },
                  { "name": "BadTarget", "eye": [0, 1, 0], "target": [1, 2] },
                  { "name": "ZeroOpt", "eye": [0, 1, 0], "eyeHeight": 0, "fovDeg": -10 },
                  { "name": "LegacyPosOnly", "position": [0, 0, 0] },
                  { "name": "LegacyEyePosOnly", "eyePosition": [0, 1.65, 0] },
                  { "name": "FourVec", "eye": [0, 1, 2, 3] },
                  { "name": "\(longName)", "eye": [0, 2, 2] }
                ]
              }
            }
          }
        ],
        "nodes": [
          {
            "name": "NodeMarker",
            "translation": [0, 0, 4],
            "extras": { "bookmark": { "name": "NodeLegacy", "eye": [0, 1.65, 4] } }
          }
        ]
      }
      """
    let root = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(gltfJson.utf8)) as? [String: Any])
    let session = XRLiveRuntimeSession(gltf: root)
    XCTAssertEqual(session.cameraBookmarks.count, 5)

    let hero = session.cameraBookmarks[0]
    XCTAssertEqual(hero.name, "Hero")
    XCTAssertEqual(hero.mode, .orbit)
    XCTAssertEqual(hero.eye, SIMD3<Double>(1, 2.5, 4))
    XCTAssertEqual(hero.target, SIMD3<Double>(0, 1, 0))
    // Shorthand yaw/pitch aliases are ignored and yawDeg/pitchDeg are not auto-derived during parsing.
    XCTAssertNil(hero.yawDeg)
    XCTAssertNil(hero.pitchDeg)

    let walk = session.cameraBookmarks[1]
    XCTAssertEqual(walk.mode, .walk)
    // eye is NOT offset by 1.65 during parsing.
    XCTAssertEqual(walk.eye.y, 1.65, accuracy: 1e-9)
    XCTAssertEqual(walk.eyeHeight ?? 0, 0.2, accuracy: 1e-9)
    XCTAssertEqual(walk.pitchDeg ?? 0, -85.0, accuracy: 1e-9)

    let fly = session.cameraBookmarks[2]
    XCTAssertEqual(fly.mode, .fly)
    XCTAssertEqual(fly.eyeHeight ?? 0, 4.0, accuracy: 1e-9)
    XCTAssertEqual(fly.fovDeg ?? 0, 12.0, accuracy: 1e-9)
    XCTAssertEqual(fly.lensShift ?? 0, 0.35, accuracy: 1e-9)

    let zeroOpt = session.cameraBookmarks[3]
    XCTAssertEqual(zeroOpt.name, "ZeroOpt")
    XCTAssertNil(zeroOpt.eyeHeight)
    XCTAssertNil(zeroOpt.fovDeg)

    XCTAssertEqual(session.cameraBookmarks[4].name.count, 120)

    // Cap at 64 bookmarks.
    var many: [CameraBookmark] = []
    for i in 0..<80 {
      many.append(CameraBookmark(name: "View \(i)", eye: SIMD3<Double>(Double(i), 1, 2)))
    }
    let bc = BookmarkController()
    bc.setBookmarks(many)
    XCTAssertEqual(bc.getBookmarks().count, 64)
  }

  func testToOrbitPose() {
    // 1. Explicit target.
    let explicit = CameraBookmark(
      name: "Explicit",
      eye: SIMD3<Double>(0, 1, 5),
      target: SIMD3<Double>(0, 1, 1)
    )
    let p1 = explicit.toOrbitPose()
    XCTAssertEqual(p1.target, SIMD3<Double>(0, 1, 1))
    XCTAssertEqual(p1.distance, 4.0, accuracy: 1e-9)
    XCTAssertEqual(p1.thetaDeg, 0.0, accuracy: 1e-9)
    XCTAssertEqual(p1.thetaDeg.sign, .plus)
    XCTAssertEqual(p1.phiDeg, 90.0, accuracy: 1e-9)

    // 2. Derived from yawDeg/pitchDeg at distance 1.0 when target is nil.
    let fromAngles = CameraBookmark(
      name: "Angles",
      eye: SIMD3<Double>(2, 3, 4),
      yawDeg: -90,
      pitchDeg: 0
    )
    let p2 = fromAngles.toOrbitPose()
    XCTAssertEqual(p2.target.x, 3.0, accuracy: 1e-9)
    XCTAssertEqual(p2.target.y, 3.0, accuracy: 1e-9)
    XCTAssertEqual(p2.target.z, 4.0, accuracy: 1e-9)
    XCTAssertEqual(p2.distance, 1.0, accuracy: 1e-9)
    XCTAssertEqual(p2.thetaDeg, -90.0, accuracy: 1e-9)
    XCTAssertEqual(p2.phiDeg, 90.0, accuracy: 1e-9)

    // 3. Fallback to origin (0, 0, 0) when neither target nor yawDeg/pitchDeg is present.
    let fallback = CameraBookmark(name: "Origin", eye: SIMD3<Double>(0, 0, 3))
    let p3 = fallback.toOrbitPose()
    XCTAssertEqual(p3.target, SIMD3<Double>(0, 0, 0))
    XCTAssertEqual(p3.distance, 3.0, accuracy: 1e-9)

    // 4. Coincident eye and target (rawDist <= 1e-6) clamps distance to 0.05 with theta=0, phi=90.
    let coincident = CameraBookmark(
      name: "Same",
      eye: SIMD3<Double>(1, 2, 3),
      target: SIMD3<Double>(1, 2, 3)
    )
    let p4 = coincident.toOrbitPose()
    XCTAssertEqual(p4.distance, 0.05, accuracy: 1e-9)
    XCTAssertEqual(p4.thetaDeg, 0.0, accuracy: 1e-9)
    XCTAssertEqual(p4.phiDeg, 90.0, accuracy: 1e-9)

    // 4b. Sub-minimum rawDist (1e-6 < rawDist < 0.05) divides oy by rawDist, not clamped distance.
    let close = CameraBookmark(
      name: "CloseAbove",
      eye: SIMD3<Double>(0, 0.02, 0),
      target: SIMD3<Double>(0, 0, 0)
    )
    let pClose = close.toOrbitPose()
    XCTAssertEqual(pClose.distance, 0.05, accuracy: 1e-9)
    XCTAssertEqual(pClose.phiDeg, 0.0, accuracy: 1e-9)
    XCTAssertEqual(pClose.phiDeg.sign, .plus)

    // 4c. Out-of-range pitchDeg is clamped to [-85, 85] when deriving target.
    let steep = CameraBookmark(
      name: "Steep",
      eye: SIMD3<Double>(0, 0, 0),
      yawDeg: 0,
      pitchDeg: 120
    )
    XCTAssertEqual(steep.toOrbitPose().phiDeg, 175.0, accuracy: 1e-6)

    // 5. Normalizes -0.0 thetaDeg to +0.0.
    let negZero = CameraBookmark(
      name: "NegZero",
      eye: SIMD3<Double>(-0.0, 0.0, 1.0),
      target: SIMD3<Double>(0.0, 0.0, 0.0)
    )
    XCTAssertEqual(negZero.toOrbitPose().thetaDeg.sign, .plus)
  }

  func testBookmarkControllerModeCrossingAndGoToPose() {
    let wt = WalkthroughController()
    let bc = BookmarkController(walkthroughController: wt)
    bc.setBookmarks([
      CameraBookmark(
        name: "OrbitA",
        mode: .orbit,
        eye: SIMD3<Double>(0, 2, 6),
        target: SIMD3<Double>(0, 1, 0),
        fovDeg: 40,
        lensShift: 0.1
      ),
      CameraBookmark(
        name: "OrbitB",
        mode: .orbit,
        eye: SIMD3<Double>(6, 2, 0),
        target: SIMD3<Double>(0, 1, 0)
      ),
      CameraBookmark(
        name: "WalkSpot",
        mode: .walk,
        eye: SIMD3<Double>(0, 2.5, 0),
        target: SIMD3<Double>(5, 2.5, 0),
        eyeHeight: 1.5
      ),
      CameraBookmark(
        name: "FlySpot",
        mode: .fly,
        eye: SIMD3<Double>(0, 5, 4),
        target: SIMD3<Double>(0, 7, 2),
        yawDeg: 33
      ),
    ])

    var orbitEvents: [(modeAtCall: WalkthroughNavigationMode, fov: Double?, shift: Double, dur: Double)] = []
    bc.onApplyOrbitPose = { _, fov, shift, dur in
      orbitEvents.append((wt.mode, fov, shift, dur))
    }
    var changed: [(Int, String)] = []
    bc.onBookmarkChanged = { idx, bm in
      changed.append((idx, bm.name))
    }

    // Crossing .walkthrough -> .orbit switches wt.mode to .orbit FIRST and forces duration = 0.0.
    XCTAssertEqual(wt.mode, .walkthrough)
    XCTAssertTrue(bc.goToBookmark(named: "OrbitA", duration: 1.2))
    XCTAssertEqual(orbitEvents.count, 1)
    XCTAssertEqual(orbitEvents[0].modeAtCall, .orbit)
    XCTAssertEqual(orbitEvents[0].fov, 40)
    XCTAssertEqual(orbitEvents[0].shift, 0.1, accuracy: 1e-9)
    XCTAssertEqual(orbitEvents[0].dur, 0.0, accuracy: 1e-9)
    XCTAssertEqual(changed.last?.1, "OrbitA")

    // .orbit -> .orbit preserves clamped duration and resets omitted lensShift to 0.0.
    XCTAssertTrue(bc.goToBookmark(named: "OrbitB", duration: 0.75))
    XCTAssertEqual(orbitEvents.count, 2)
    XCTAssertEqual(orbitEvents[1].shift, 0.0, accuracy: 1e-9)
    XCTAssertEqual(orbitEvents[1].dur, 0.75, accuracy: 1e-9)

    // .orbit -> .walk cuts immediately, updates config.eyeHeight (persisting across step), and derives yaw/pitch.
    XCTAssertTrue(bc.goToBookmark(named: "WalkSpot", duration: 0.8))
    XCTAssertEqual(wt.mode, .walkthrough)
    XCTAssertEqual(wt.config.eyeHeight, 1.5, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.position.y, 1.0, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.eyePosition.y, 2.5, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.yawDeg, -90.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.pitchDeg, 0.0, accuracy: 1e-5)
    wt.step(dt: 0.1)
    XCTAssertEqual(wt.pose.eyeHeight, 1.5, accuracy: 1e-6)

    // Non-positive eyeHeight / fovDeg are ignored and do not overwrite existing config.
    let prevFov = wt.walkFov
    XCTAssertTrue(wt.goToPose(eye: SIMD3<Double>(0, 2.5, 0), eyeHeight: -2.0, fovDeg: 0.0))
    XCTAssertEqual(wt.config.eyeHeight, 1.5, accuracy: 1e-6)
    XCTAssertEqual(wt.walkFov, prevFov, accuracy: 1e-6)

    // Crouching uses crouchHeight in .walkthrough, but config.eyeHeight when transitioning to .fly.
    wt.setCrouching(true)
    XCTAssertTrue(wt.goToPose(eye: SIMD3<Double>(0, 2.0, 0), mode: .walkthrough))
    XCTAssertEqual(wt.pose.position.y, 2.0 - wt.config.crouchHeight, accuracy: 1e-6)

    // .walk -> .fly cuts immediately and fills only missing pitchDeg from target.
    XCTAssertTrue(bc.goToBookmark(named: "FlySpot", duration: 0.8))
    XCTAssertEqual(wt.mode, .fly)
    XCTAssertFalse(wt.pose.grounded)
    XCTAssertEqual(wt.pose.position.y, 5.0 - wt.config.eyeHeight, accuracy: 1e-6)
    XCTAssertEqual(wt.pose.yawDeg, 33.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.pitchDeg, 45.0, accuracy: 1e-4)

    // .fly -> .walk sets grounded = true.
    XCTAssertTrue(bc.goToBookmark(named: "WalkSpot"))
    XCTAssertTrue(wt.pose.grounded)

    // Small eyeHeight clamps crouchHeight <= eyeHeight - 0.1 (floor 0.2).
    XCTAssertTrue(wt.goToPose(eye: SIMD3<Double>(0, 0.5, 0), eyeHeight: 0.5))
    XCTAssertEqual(wt.config.eyeHeight, 0.5, accuracy: 1e-6)
    XCTAssertEqual(wt.config.crouchHeight, 0.4, accuracy: 1e-6)

    // goToPose rejects .orbit mode.
    XCTAssertFalse(wt.goToPose(eye: SIMD3<Double>(0, 1, 0), mode: .orbit))
  }

  func testDetachedBookmarkControllerRejectsWalkAndFlyWithoutMutatingActive() {
    let detached = BookmarkController()
    detached.setBookmarks([
      CameraBookmark(name: "O", mode: .orbit, eye: SIMD3<Double>(0, 1, 3)),
      CameraBookmark(name: "W", mode: .walk, eye: SIMD3<Double>(0, 1.68, 3)),
      CameraBookmark(name: "F", mode: .fly, eye: SIMD3<Double>(0, 5, 3)),
    ])
    var changedCount = 0
    detached.onBookmarkChanged = { _, _ in changedCount += 1 }
    XCTAssertFalse(detached.prevBookmark())
    XCTAssertNil(detached.activeBookmarkIndex)
    XCTAssertEqual(changedCount, 0)

    XCTAssertTrue(detached.nextBookmark())
    XCTAssertEqual(detached.activeBookmarkIndex, 0)
    XCTAssertEqual(changedCount, 1)

    XCTAssertFalse(detached.goToBookmark(named: "W"))
    XCTAssertFalse(detached.goToBookmark(named: "F"))
    XCTAssertEqual(detached.activeBookmarkIndex, 0)
    XCTAssertEqual(changedCount, 1)
  }

  func testOrbitToWalkAndFlyHandoffSeeding() {
    var orbit = XROrbitCameraState()
    var opts = XRCameraOptions()
    opts.cameraOrbit = "120deg 60deg 6m"
    opts.autoRotate = true
    opts.autoRotateDelay = 0
    opts.rotationPerSecond = "30deg"
    orbit.apply(opts)
    orbit.snap()
    _ = orbit.step(dt: 0.25, now: 1.0)
    _ = orbit.step(dt: 0.25, now: 1.25)
    _ = orbit.step(dt: 0.25, now: 1.5)
    _ = orbit.step(dt: 0.25, now: 1.75)

    // 1. Explicit .orbit -> .walkthrough and .orbit -> .fly seeding.
    let wtOrbitToWalk = WalkthroughController()
    wtOrbitToWalk.setNavigationMode(.orbit)
    wtOrbitToWalk.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtOrbitToWalk.pose.yawDeg, 90.0, accuracy: 0.5)
    XCTAssertEqual(wtOrbitToWalk.pose.pitchDeg, 0.0, accuracy: 1e-5)

    let wtOrbitToFly = WalkthroughController()
    wtOrbitToFly.setNavigationMode(.orbit)
    wtOrbitToFly.setNavigationMode(.fly, fromOrbit: orbit)
    XCTAssertEqual(wtOrbitToFly.pose.yawDeg, 90.0, accuracy: 0.5)
    XCTAssertEqual(wtOrbitToFly.pose.pitchDeg, -30.0, accuracy: 1e-3)

    // 2. Fresh controller seeds cleanly once.
    let wtFresh = WalkthroughController()
    wtFresh.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtFresh.pose.yawDeg, 90.0, accuracy: 0.5)
    XCTAssertEqual(wtFresh.pose.pitchDeg, 0.0, accuracy: 1e-5)

    // 3. Walk -> Orbit -> Walk preserves walked/turned pose.
    wtFresh.applyLookDelta(dxDeg: 25.0, dyDeg: 5.0)
    let savedYaw = wtFresh.pose.yawDeg
    let savedPitch = wtFresh.pose.pitchDeg
    wtFresh.setNavigationMode(.orbit)
    var otherOrbit = XROrbitCameraState()
    var otherOpts = XRCameraOptions()
    otherOpts.cameraOrbit = "210deg 75deg 5m"
    otherOrbit.apply(otherOpts)
    otherOrbit.snap()
    wtFresh.setNavigationMode(.walkthrough, fromOrbit: otherOrbit)
    XCTAssertEqual(wtFresh.pose.yawDeg, savedYaw, accuracy: 1e-5)
    XCTAssertEqual(wtFresh.pose.pitchDeg, savedPitch, accuracy: 1e-5)

    // 4. applyCameraStart, teleportTo, and goToPose are never overwritten by Orbit seeding.
    let wtStart = WalkthroughController()
    XCTAssertTrue(wtStart.applyCameraStart("1 0 2 180 -10"))
    wtStart.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtStart.pose.yawDeg, 180.0, accuracy: 1e-5)
    XCTAssertEqual(wtStart.pose.pitchDeg, -10.0, accuracy: 1e-5)

    let wtTeleport = WalkthroughController()
    wtTeleport.teleportTo(x: 2, y: 0, z: 3, yawDeg: -45, pitchDeg: 12)
    wtTeleport.setNavigationMode(.orbit)
    wtTeleport.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtTeleport.pose.yawDeg, -45.0, accuracy: 1e-5)
    XCTAssertEqual(wtTeleport.pose.pitchDeg, 12.0, accuracy: 1e-5)

    let wtPose = WalkthroughController()
    let bcPose = BookmarkController(walkthroughController: wtPose)
    bcPose.setBookmarks([
      CameraBookmark(name: "Spot", mode: .walk, eye: SIMD3<Double>(0, 1.68, 5), yawDeg: 135, pitchDeg: -8)
    ])
    XCTAssertTrue(bcPose.goToBookmark(named: "Spot"))
    wtPose.setNavigationMode(.orbit)
    wtPose.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtPose.pose.yawDeg, 135.0, accuracy: 1e-5)
    XCTAssertEqual(wtPose.pose.pitchDeg, -8.0, accuracy: 1e-5)

    // 5. Orbit -> Walk no longer auto-seeds from bookmarks; it seeds from orbit instead.
    let wtNoAutoBm = WalkthroughController()
    wtNoAutoBm.setNavigationMode(.orbit)
    let bcNoAutoBm = BookmarkController(walkthroughController: wtNoAutoBm)
    bcNoAutoBm.setBookmarks([
      CameraBookmark(name: "First", mode: .walk, eye: SIMD3<Double>(2, 1.68, 4), yawDeg: 45, pitchDeg: -5),
    ])
    wtNoAutoBm.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertNil(bcNoAutoBm.activeBookmarkIndex)
    XCTAssertEqual(wtNoAutoBm.pose.yawDeg, 90.0, accuracy: 0.5)
  }

  func testNormalizedClampsOptionalFieldsAndLensShift() {
    let bm = CameraBookmark.normalized(
      name: "Hero",
      eye: SIMD3<Double>(1, 2, 2),
      eyeHeight: 10.0,
      fovDeg: 180.0,
      lensShift: -0.9
    )
    XCTAssertEqual(bm?.eyeHeight ?? 0, 4.0, accuracy: 1e-9)
    XCTAssertEqual(bm?.fovDeg ?? 0, 110.0, accuracy: 1e-9)
    XCTAssertEqual(bm?.lensShift ?? 0, -0.35, accuracy: 1e-9)

    // Non-positive eyeHeight / fovDeg are dropped; non-finite target rejects bookmark; -0.0 normalized.
    let dropped = CameraBookmark.normalized(
      name: "Dropped",
      eye: SIMD3<Double>(0, 1, 0),
      yawDeg: -0.0,
      pitchDeg: -0.0,
      eyeHeight: 0.0,
      fovDeg: -5.0,
      lensShift: -0.0
    )
    XCTAssertNil(dropped?.eyeHeight)
    XCTAssertNil(dropped?.fovDeg)
    XCTAssertEqual(dropped?.yawDeg?.sign, .plus)
    XCTAssertEqual(dropped?.pitchDeg?.sign, .plus)
    XCTAssertEqual(dropped?.lensShift?.sign, .plus)
    XCTAssertNil(
      CameraBookmark.normalized(
        name: "BadTarget",
        eye: SIMD3<Double>(0, 1, 0),
        target: SIMD3<Double>(.nan, 0, 0)
      ))

    let wt = WalkthroughController()
    let bc = BookmarkController(walkthroughController: wt)
    var shifts: [Double] = []
    var fovs: [Double?] = []
    wt.onLensShiftChanged = { shifts.append($0) }
    wt.onWalkFovChanged = { fovs.append($0) }
    let shifted = CameraBookmark.normalized(
      name: "Shifted",
      mode: .walk,
      eye: SIMD3<Double>(0, 1.68, 0),
      fovDeg: 27.0,
      lensShift: 0.18
    )!
    let neutral = CameraBookmark.normalized(
      name: "Neutral",
      mode: .walk,
      eye: SIMD3<Double>(2, 1.68, 0)
    )!
    bc.setBookmarks([shifted, neutral])
    XCTAssertTrue(bc.goToBookmark(named: "Shifted"))
    XCTAssertEqual(wt.walkFov, 27.0, accuracy: 1e-6)
    XCTAssertEqual(wt.lensShift, 0.18, accuracy: 1e-6)
    XCTAssertEqual(shifts.last ?? -1, 0.18, accuracy: 1e-6)
    XCTAssertEqual((fovs.last ?? nil) ?? -1, 27.0, accuracy: 1e-6)
    XCTAssertTrue(bc.goToBookmark(named: "Neutral"))
    XCTAssertEqual(wt.lensShift, 0.0, accuracy: 1e-6)
    XCTAssertEqual(shifts.last ?? -1, 0.0, accuracy: 1e-6)
  }

  func testBookmarkDurationDefaultsToInstantAndClampsPositiveValues() {
    let wt = WalkthroughController()
    let bc = BookmarkController(walkthroughController: wt)
    bc.setBookmarks([
      CameraBookmark(name: "A", mode: .walk, eye: SIMD3<Double>(0, 1.68, 0), yawDeg: 0, pitchDeg: 0),
      CameraBookmark(name: "B", mode: .walk, eye: SIMD3<Double>(4, 1.68, 0), yawDeg: 0, pitchDeg: 0),
    ])
    XCTAssertTrue(bc.goToBookmark(named: "A"))
    // Already in walkthrough: omitted, <= 0, and non-finite durations cut immediately.
    XCTAssertTrue(bc.goToBookmark(named: "B"))
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-5)
    for dur in [0.0, -0.5, Double.nan, Double.infinity, -Double.infinity] {
      XCTAssertTrue(bc.goToBookmark(named: "A"))
      XCTAssertTrue(bc.goToBookmark(named: "B", duration: dur))
      XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-5, "duration=\(dur) should cut immediately")
    }
    // Positive values clamp to [0.05, 4.0].
    XCTAssertTrue(bc.goToBookmark(named: "A"))
    XCTAssertTrue(bc.goToBookmark(named: "B", duration: 0.01))
    wt.step(dt: 0.025)
    XCTAssertTrue(
      wt.pose.position.x > 0.0 && wt.pose.position.x < 4.0,
      "tiny duration 0.01 should clamp to 0.05 (x=\(wt.pose.position.x))")
    wt.step(dt: 0.03)
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-4)

    XCTAssertTrue(bc.goToBookmark(named: "A"))
    XCTAssertTrue(bc.goToBookmark(named: "B", duration: 10.0))
    for _ in 0..<40 { wt.step(dt: 0.05) }
    XCTAssertTrue(
      wt.pose.position.x >= 3.4 && wt.pose.position.x <= 3.6,
      "large duration 10 should clamp to 4.0 (2s ease-out x=\(wt.pose.position.x))")
    for _ in 0..<41 { wt.step(dt: 0.05) }
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-4)
  }
}
