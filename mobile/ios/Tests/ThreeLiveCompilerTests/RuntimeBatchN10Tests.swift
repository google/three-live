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
@testable import ThreeLiveRuntime

/// Phase N10 cross-platform runtime batch tests on iOS / visionOS:
/// orthographic camera projection, lifecycle auto-pause, animation timeline
/// (`currentTime`, `duration`, `timeScale`), and instance picking (`instanceId`/`instanceTag`).
final class RuntimeBatchN10Tests: XCTestCase {

  private func makeSession() -> XRLiveRuntimeSession {
    let gltfJson = """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [
          {
            "name": "BoltArray",
            "mesh": 0,
            "extras": {
              "part": "fastener",
              "instanceIds": ["M6_Bolt_A", "M6_Bolt_B"]
            }
          }
        ],
        "meshes": [{"name": "BoltMesh", "primitives": []}]
      }
      """
    return XRLiveRuntimeSession(gltfJSONData: Data(gltfJson.utf8))!
  }

  func testOrthographicProjectionAndHalfHeight() {
    let session = makeSession()
    XCTAssertEqual(session.cameraProjection, .perspective)
    session.setCameraProjection(.orthographic)
    XCTAssertEqual(session.cameraProjection, .orthographic)

    let halfH = XRLiveRuntimeSession.orthographicHalfHeight(distance: 4.0, fovDeg: 45.0)
    let expected = 4.0 * tan(45.0 * Double.pi / 360.0)
    XCTAssertEqual(halfH, expected, accuracy: 1e-6)
  }

  func testLifecyclePauseGatesStepAndAnimationTimeline() {
    let session = makeSession()
    session.setAnimationDuration(2.0)
    session.setAnimationTimeScale(2.0)
    session.setAnimationCurrentTime(0.5)
    XCTAssertEqual(session.animationCurrentTime, 0.5, accuracy: 1e-6)

    // Stepping advances timeline by dt * timeScale.
    session.step(dt: 0.25)
    XCTAssertEqual(session.animationCurrentTime, 1.0, accuracy: 1e-6)

    // Pausing lifecycle stops stepping completely.
    session.setLifecyclePaused(true)
    XCTAssertTrue(session.isLifecyclePaused)
    session.step(dt: 0.25)
    XCTAssertEqual(session.animationCurrentTime, 1.0, accuracy: 1e-6)

    // Resuming restores stepping; negative timeScale reverses and wraps cleanly.
    session.setLifecyclePaused(false)
    session.setAnimationTimeScale(-2.0)
    session.step(dt: 0.25)
    XCTAssertEqual(session.animationCurrentTime, 0.5, accuracy: 1e-6)

    // Out-of-bounds values clamp cleanly.
    session.setAnimationTimeScale(99.0)
    XCTAssertEqual(session.animationTimeScale, 10.0, accuracy: 1e-6)
    session.setAnimationCurrentTime(99.0)
    XCTAssertEqual(session.animationCurrentTime, 2.0, accuracy: 1e-6)
  }

  func testSelectionDetailIncludesInstanceIdAndInstanceTag() {
    let session = makeSession()
    let detail = session.selectionDetail(forNode: 0, instanceId: 1)
    XCTAssertNotNil(detail)
    XCTAssertEqual(detail?.nodeName, "BoltArray")
    XCTAssertEqual(detail?.instanceId, 1)
    XCTAssertEqual(detail?.instanceTag, "M6_Bolt_B")

    // Negative instanceId is ignored cleanly.
    let noInst = session.selectionDetail(forNode: 0, instanceId: -1)
    XCTAssertNil(noInst?.instanceId)
    XCTAssertNil(noInst?.instanceTag)
  }

  func testAnimationTransportControllerPlayPauseSeekSpeedLoopAndClipSwitch() {
    var ctrl = XRAnimationTransportController()
    XCTAssertEqual(ctrl.snapshot().activeIndex, -1)
    XCTAssertFalse(ctrl.step(dt: 0.5))

    ctrl.setClips(
      [
        XRAnimationClipDescriptor(name: "Standard Drive", duration: 4.0),
        XRAnimationClipDescriptor(name: "Slow Inspect", duration: 10.0),
      ],
      defaultIndex: 0,
      autoPlay: false
    )
    XCTAssertEqual(ctrl.snapshot().activeName, "Standard Drive")
    XCTAssertFalse(ctrl.snapshot().playing)
    XCTAssertFalse(ctrl.step(dt: 0.5))

    // Play + speed + wrap on loop.
    ctrl.setPlaying(true)
    ctrl.setSpeed(2.0)
    XCTAssertTrue(ctrl.step(dt: 1.5))
    XCTAssertEqual(ctrl.currentTimeSec, 3.0, accuracy: 1e-6)
    XCTAssertTrue(ctrl.step(dt: 1.0))
    XCTAssertEqual(ctrl.currentTimeSec, 1.0, accuracy: 1e-6)

    // Pause preserves timestamp; paused seek clamps cleanly; resume continues from seeked time.
    ctrl.setPlaying(false)
    XCTAssertFalse(ctrl.step(dt: 0.5))
    XCTAssertEqual(ctrl.currentTimeSec, 1.0, accuracy: 1e-6)
    ctrl.seek(to: 2.5)
    XCTAssertEqual(ctrl.currentTimeSec, 2.5, accuracy: 1e-6)
    ctrl.setPlaying(true)
    XCTAssertEqual(ctrl.currentTimeSec, 2.5, accuracy: 1e-6)

    // Non-looping clamps at duration and auto-pauses; re-playing from end restarts at 0.
    ctrl.setLoop(false)
    ctrl.setSpeed(1.0)
    XCTAssertTrue(ctrl.step(dt: 3.0))
    XCTAssertEqual(ctrl.currentTimeSec, 4.0, accuracy: 1e-6)
    XCTAssertFalse(ctrl.playing)
    ctrl.setPlaying(true)
    XCTAssertEqual(ctrl.currentTimeSec, 0.0, accuracy: 1e-6)
    XCTAssertTrue(ctrl.playing)

    // Clip switch resets time to 0 and preserves or overrides playing state.
    XCTAssertTrue(ctrl.selectClip(named: "Slow Inspect", autoPlay: false))
    XCTAssertEqual(ctrl.activeIndex, 1)
    XCTAssertEqual(ctrl.durationSec, 10.0, accuracy: 1e-6)
    XCTAssertEqual(ctrl.currentTimeSec, 0.0, accuracy: 1e-6)
    XCTAssertFalse(ctrl.playing)
    XCTAssertFalse(ctrl.selectClip(named: "Missing"))

    // Speed clamps to [0.1, 4.0] and handles non-finite inputs safely.
    ctrl.setSpeed(99.0)
    XCTAssertEqual(ctrl.speed, 4.0, accuracy: 1e-6)
    ctrl.setSpeed(0.01)
    XCTAssertEqual(ctrl.speed, 0.1, accuracy: 1e-6)
    ctrl.setSpeed(.nan)
    XCTAssertEqual(ctrl.speed, 1.0, accuracy: 1e-6)

    // Zero-duration & non-finite duration/overflow edge cases (m5).
    ctrl.setClips([XRAnimationClipDescriptor(name: "Zero", duration: .nan)], defaultIndex: 0, autoPlay: true)
    XCTAssertEqual(ctrl.durationSec, 0.0, accuracy: 1e-6)
    ctrl.seek(to: 5.0)
    XCTAssertEqual(ctrl.currentTimeSec, 0.0, accuracy: 1e-6)
    ctrl.setLoop(false)
    XCTAssertTrue(ctrl.step(dt: 0.5))
    XCTAssertEqual(ctrl.currentTimeSec, 0.0, accuracy: 1e-6)
    XCTAssertFalse(ctrl.playing)

    ctrl.setClips([XRAnimationClipDescriptor(name: "Safe", duration: 2.0)], defaultIndex: 0, autoPlay: true)
    ctrl.setSpeed(4.0)
    XCTAssertFalse(ctrl.step(dt: .greatestFiniteMagnitude))
    XCTAssertEqual(ctrl.currentTimeSec, 0.0, accuracy: 1e-6)

    // externalAnimationTransportControlled gates session.step animationCurrentTime advance (M1).
    let session = makeSession()
    session.setAnimationDuration(4.0)
    session.setAnimationCurrentTime(1.25)
    session.externalAnimationTransportControlled = true
    session.step(dt: 0.5)
    XCTAssertEqual(session.animationCurrentTime, 1.25, accuracy: 1e-6)
    session.evaluatePointerAnimation(clipIndex: 0, timeSec: 2.75)
    XCTAssertEqual(session.animationCurrentTime, 2.75, accuracy: 1e-6)
  }
}
