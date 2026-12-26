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

/// Phase P4 cross-platform parity tests for `scene.extras.bookmarks`,
/// `getBookmarks`, `setBookmarks`, and `goToBookmark` on iOS / visionOS.
final class CameraBookmarksTests: XCTestCase {

  func testCompiledSceneBookmarksAndWalkthroughNavigation() async throws {
    let script = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      scene.userData.bookmarks = [
        { name: 'Entry', position: [0, 0, 5], yawDeg: 0, pitchDeg: -5 },
        { name: 'Kitchen', position: [4, 0, -2], yaw: 90, pitch: 10 },
        { name: '', position: [1, 2, 3] },
        { name: 'BadPos', position: [1] }
      ];
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    // Malformed entries skipped; valid entries + shorthand yaw/pitch aliases parsed.
    XCTAssertEqual(session.cameraBookmarks.count, 2)
    XCTAssertEqual(session.cameraBookmarks[0].name, "Entry")
    XCTAssertEqual(session.cameraBookmarks[1].name, "Kitchen")
    XCTAssertEqual(session.cameraBookmarks[1].yawDeg, 90)
    XCTAssertEqual(session.cameraBookmarks[1].pitchDeg, 10)

    let wt = WalkthroughController(session: session)
    XCTAssertEqual(wt.getBookmarks().count, 2)

    // Instant jump by default by case-insensitive name.
    XCTAssertTrue(wt.goToBookmark(named: "entry"))
    XCTAssertEqual(wt.activeBookmarkIndex, 0)
    XCTAssertEqual(wt.pose.position.z, 5.0, accuracy: 1e-5)
    XCTAssertEqual(wt.pose.pitchDeg, -5.0, accuracy: 1e-5)

    // Smooth glide by index interpolates position, yaw, and pitch.
    XCTAssertTrue(wt.goToBookmark(at: 1, duration: 0.4))
    XCTAssertEqual(wt.activeBookmarkIndex, 1)
    for _ in 0..<6 { wt.step(dt: 0.1) }
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.position.z, -2.0, accuracy: 1e-3)
    XCTAssertEqual(wt.pose.yawDeg, 90.0, accuracy: 1e-2)
    XCTAssertEqual(wt.pose.pitchDeg, 10.0, accuracy: 1e-2)

    // Unknown name or out-of-range index returns false.
    XCTAssertFalse(wt.goToBookmark(named: "Missing"))
    XCTAssertFalse(wt.goToBookmark(at: 99))

    // Programmatic setBookmarks replaces list.
    wt.setBookmarks([CameraBookmark(name: "Roof", position: SIMD3<Double>(0, 6, 0), yawDeg: 180)])
    XCTAssertEqual(wt.getBookmarks().map(\.name), ["Roof"])
    XCTAssertTrue(wt.goToBookmark(named: "Roof"))
    XCTAssertEqual(wt.pose.position.y, 6.0, accuracy: 1e-5)
  }

  func testTargetFallbackEyePositionAssetAndNodeBookmarks() throws {
    let gltfJson = """
      {
        "asset": {
          "version": "2.0",
          "extras": {
            "bookmarks": [
              { "name": "AssetEye", "eyePosition": [1, 2.65, 4], "target": [1, 2.65, -1] }
            ]
          }
        },
        "scene": 0,
        "scenes": [
          {
            "name": "Scene",
            "nodes": [0, 1],
            "extras": {
              "bookmarks": [
                { "name": "LookPosX", "position": [0, 0, 0], "target": [5, 1.65, 0] },
                { "name": "LookNegXDown", "position": [0, 0, 0], "target": [-2, -0.35, 0] },
                { "name": "PartialYaw", "position": [0, 0, 0], "yawDeg": 33, "target": [0, 3.65, -2] },
                { "name": "Coincident", "position": [1, 0, 2], "target": [1, 1.65, 2] },
                { "name": "Overhead", "position": [0, 0, 0], "target": [0, 10, 0] }
              ]
            }
          }
        ],
        "nodes": [
          { "name": "Floor" },
          {
            "name": "HallMarker",
            "translation": [0, 0, 4],
            "extras": { "bookmark": { "name": "NodeTarget", "target": [-4, 1.65, 4] } }
          }
        ]
      }
      """
    let root = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(gltfJson.utf8)) as? [String: Any])
    let session = XRLiveRuntimeSession(gltf: root)
    let byName = Dictionary(uniqueKeysWithValues: session.cameraBookmarks.map { ($0.name, $0) })
    XCTAssertEqual(session.cameraBookmarks.count, 7)

    let posX = try XCTUnwrap(byName["LookPosX"])
    XCTAssertEqual(try XCTUnwrap(posX.yawDeg), -90.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(posX.pitchDeg), 0.0, accuracy: 1e-5)

    let negXDown = try XCTUnwrap(byName["LookNegXDown"])
    XCTAssertEqual(try XCTUnwrap(negXDown.yawDeg), 90.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(negXDown.pitchDeg), -45.0, accuracy: 1e-4)

    let partial = try XCTUnwrap(byName["PartialYaw"])
    XCTAssertEqual(try XCTUnwrap(partial.yawDeg), 33.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(partial.pitchDeg), 45.0, accuracy: 1e-4)

    let coin = try XCTUnwrap(byName["Coincident"])
    XCTAssertNil(coin.yawDeg)
    XCTAssertNil(coin.pitchDeg)

    let overhead = try XCTUnwrap(byName["Overhead"])
    XCTAssertNil(overhead.yawDeg)
    XCTAssertEqual(try XCTUnwrap(overhead.pitchDeg), 85.0, accuracy: 1e-5)

    let assetEye = try XCTUnwrap(byName["AssetEye"])
    XCTAssertEqual(assetEye.position.x, 1.0, accuracy: 1e-5)
    XCTAssertEqual(assetEye.position.y, 1.0, accuracy: 1e-5)
    XCTAssertEqual(assetEye.position.z, 4.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(assetEye.yawDeg), 0.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(assetEye.pitchDeg), 0.0, accuracy: 1e-5)

    let nodeBm = try XCTUnwrap(byName["NodeTarget"])
    XCTAssertEqual(nodeBm.position.z, 4.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(nodeBm.yawDeg), 90.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(nodeBm.pitchDeg), 0.0, accuracy: 1e-5)

    // Programmatic helper supports custom eyeHeight
    let customBm = try XCTUnwrap(
      CameraBookmark.fromTarget(
        name: "CustomEye",
        position: SIMD3<Double>(0, 3.8, 2),
        target: SIMD3<Double>(0, 3.8, -2),
        isEyePosition: true,
        eyeHeight: 1.8
      ))
    XCTAssertEqual(customBm.position.y, 2.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(customBm.yawDeg), 0.0, accuracy: 1e-5)
    XCTAssertEqual(try XCTUnwrap(customBm.pitchDeg), 0.0, accuracy: 1e-5)
  }

  func testOrbitToWalkAndFlyHandoffSeeding() {
    var orbit = XROrbitCameraState()
    var opts = XRCameraOptions()
    opts.cameraOrbit = "120deg 60deg 6m" // theta=120deg, polar=60deg => elevation phi=+30deg (looking down 30deg)
    opts.autoRotate = true
    opts.autoRotateDelay = 0
    opts.rotationPerSecond = "30deg"
    orbit.apply(opts)
    orbit.snap()
    // Advance 1.0 s => turntable advances +30deg, so model-space yaw = 120 - 30 = 90deg.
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

    // 2. Fresh controller (default .walkthrough, uninitialized pose) seeds cleanly once.
    let wtFresh = WalkthroughController()
    wtFresh.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtFresh.pose.yawDeg, 90.0, accuracy: 0.5)
    XCTAssertEqual(wtFresh.pose.pitchDeg, 0.0, accuracy: 1e-5)

    // 3. Walk -> Orbit -> Walk preserves walked/turned pose (never clobbered by a new orbit).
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

    // 4. applyCameraStart, teleportTo, and goToBookmark are never overwritten by Orbit seeding.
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

    let wtBookmark = WalkthroughController()
    wtBookmark.setBookmarks([
      CameraBookmark(name: "Spot", position: SIMD3<Double>(0, 0, 5), yawDeg: 135, pitchDeg: -8)
    ])
    XCTAssertTrue(wtBookmark.goToBookmark(named: "Spot"))
    wtBookmark.setNavigationMode(.orbit)
    wtBookmark.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtBookmark.pose.yawDeg, 135.0, accuracy: 1e-5)
    XCTAssertEqual(wtBookmark.pose.pitchDeg, -8.0, accuracy: 1e-5)

    // 5. Orbit -> Walk seeds directly at bookmarks[0] when present; goToBookmark from Orbit cuts immediately.
    let wtFirstBm = WalkthroughController()
    wtFirstBm.setNavigationMode(.orbit)
    wtFirstBm.setBookmarks([
      CameraBookmark(name: "First", position: SIMD3<Double>(2, 0, 4), yawDeg: 45, pitchDeg: -5),
      CameraBookmark(name: "Second", position: SIMD3<Double>(0, 0, 5), yawDeg: 90, pitchDeg: 0),
    ])
    wtFirstBm.setNavigationMode(.walkthrough, fromOrbit: orbit)
    XCTAssertEqual(wtFirstBm.activeBookmarkIndex, 0)
    XCTAssertEqual(wtFirstBm.pose.position.x, 2.0, accuracy: 1e-5)
    XCTAssertEqual(wtFirstBm.pose.position.z, 4.0, accuracy: 1e-5)
    XCTAssertEqual(wtFirstBm.pose.yawDeg, 45.0, accuracy: 1e-5)
    XCTAssertEqual(wtFirstBm.pose.pitchDeg, -5.0, accuracy: 1e-5)

    let wtCut = WalkthroughController()
    wtCut.setNavigationMode(.orbit)
    wtCut.setBookmarks([
      CameraBookmark(name: "First", position: SIMD3<Double>(2, 0, 4), yawDeg: 45, pitchDeg: -5),
      CameraBookmark(name: "Second", position: SIMD3<Double>(0, 0, 5), yawDeg: 90, pitchDeg: 0),
    ])
    XCTAssertTrue(wtCut.goToBookmark(named: "Second", duration: 0.4))
    XCTAssertEqual(wtCut.mode, .walkthrough)
    XCTAssertEqual(wtCut.pose.position.z, 5.0, accuracy: 1e-5)
    XCTAssertEqual(wtCut.pose.yawDeg, 90.0, accuracy: 1e-5)

    // 6. Calling seedFromOrbit after applyAttributes/setNavigationMode initialized bookmarks[0]
    // (as host wrappers like ThreeLiveView.applyWalkthrough do) must not overwrite bookmarks[0]
    // or trigger a glide on a subsequent goToBookmark("First").
    let wtHostBridge = WalkthroughController()
    wtHostBridge.setNavigationMode(.orbit)
    wtHostBridge.setBookmarks([
      CameraBookmark(name: "First", position: SIMD3<Double>(2, 0, 4), yawDeg: 45, pitchDeg: -5),
      CameraBookmark(name: "Second", position: SIMD3<Double>(0, 0, 5), yawDeg: 90, pitchDeg: 0),
    ])
    wtHostBridge.setNavigationMode(.walkthrough, fromOrbit: orbit)
    wtHostBridge.seedFromOrbit(orbit, includePitch: false)
    XCTAssertEqual(wtHostBridge.pose.yawDeg, 45.0, accuracy: 1e-5)
    XCTAssertEqual(wtHostBridge.pose.pitchDeg, -5.0, accuracy: 1e-5)
    XCTAssertTrue(wtHostBridge.goToBookmark(named: "First", duration: 0.4))
    wtHostBridge.step(dt: 0.1)
    XCTAssertEqual(wtHostBridge.pose.position.x, 2.0, accuracy: 1e-5)
    XCTAssertEqual(wtHostBridge.pose.position.z, 4.0, accuracy: 1e-5)
    XCTAssertEqual(wtHostBridge.pose.yawDeg, 45.0, accuracy: 1e-5)
    XCTAssertEqual(wtHostBridge.pose.pitchDeg, -5.0, accuracy: 1e-5)
  }

  func testNormalizedClampsOptionalFovDegAndLensShift() {
    let bm = CameraBookmark.normalized(
      name: "Hero",
      position: SIMD3<Double>(1, 0, 2),
      fovDeg: 180.0,
      lensShift: -0.9
    )
    XCTAssertEqual(bm?.fovDeg ?? 0, 110.0, accuracy: 1e-9)
    XCTAssertEqual(bm?.lensShift ?? 0, -0.35, accuracy: 1e-9)

    let wt = WalkthroughController()
    var shifts: [Double] = []
    var fovs: [Double?] = []
    wt.onLensShiftChanged = { shifts.append($0) }
    wt.onWalkFovChanged = { fovs.append($0) }
    let shifted = CameraBookmark.normalized(
      name: "Shifted",
      position: SIMD3<Double>(0, 0, 0),
      fovDeg: 27.0,
      lensShift: 0.18
    )!
    let neutral = CameraBookmark.normalized(
      name: "Neutral",
      position: SIMD3<Double>(2, 0, 0)
    )!
    wt.setBookmarks([shifted, neutral])
    XCTAssertTrue(wt.goToBookmark(named: "Shifted"))
    XCTAssertEqual(wt.walkFov, 27.0, accuracy: 1e-6)
    XCTAssertEqual(wt.lensShift, 0.18, accuracy: 1e-6)
    XCTAssertEqual(shifts.last ?? -1, 0.18, accuracy: 1e-6)
    XCTAssertEqual((fovs.last ?? nil) ?? -1, 27.0, accuracy: 1e-6)
    XCTAssertTrue(wt.goToBookmark(named: "Neutral"))
    XCTAssertEqual(wt.lensShift, 0.0, accuracy: 1e-6)
    XCTAssertEqual(shifts.last ?? -1, 0.0, accuracy: 1e-6)
  }

  func testBookmarkDurationDefaultsToInstantAndClampsPositiveValues() {
    let wt = WalkthroughController()
    wt.setBookmarks([
      CameraBookmark(name: "A", position: SIMD3<Double>(0, 0, 0), yawDeg: 0, pitchDeg: 0),
      CameraBookmark(name: "B", position: SIMD3<Double>(4, 0, 0), yawDeg: 0, pitchDeg: 0),
    ])
    XCTAssertTrue(wt.goToBookmark(named: "A"))
    // Already in walkthrough: omitted, <= 0, and non-finite durations cut immediately.
    XCTAssertTrue(wt.goToBookmark(named: "B"))
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-5)
    for dur in [0.0, -0.5, Double.nan, Double.infinity, -Double.infinity] {
      XCTAssertTrue(wt.goToBookmark(named: "A"))
      XCTAssertTrue(wt.goToBookmark(named: "B", duration: dur))
      XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-5, "duration=\(dur) should cut immediately")
    }
    // Positive values clamp to [0.05, 4.0].
    XCTAssertTrue(wt.goToBookmark(named: "A"))
    XCTAssertTrue(wt.goToBookmark(named: "B", duration: 0.01))
    wt.step(dt: 0.025)
    XCTAssertTrue(wt.pose.position.x > 0.0 && wt.pose.position.x < 4.0, "tiny duration 0.01 should clamp to 0.05 (x=\(wt.pose.position.x))")
    wt.step(dt: 0.03)
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-4)

    XCTAssertTrue(wt.goToBookmark(named: "A"))
    XCTAssertTrue(wt.goToBookmark(named: "B", duration: 10.0))
    for _ in 0..<40 { wt.step(dt: 0.05) }
    XCTAssertTrue(wt.pose.position.x >= 3.4 && wt.pose.position.x <= 3.6, "large duration 10 should clamp to 4.0 (2s ease-out x=\(wt.pose.position.x))")
    for _ in 0..<41 { wt.step(dt: 0.05) }
    XCTAssertEqual(wt.pose.position.x, 4.0, accuracy: 1e-4)
  }
}
