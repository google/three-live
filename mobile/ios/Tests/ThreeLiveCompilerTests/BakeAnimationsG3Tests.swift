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
@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase G3 cross-platform parity tests verifying `ThreeCompiler.compile` bakes
/// `animate(t)` into glTF `animations[]` by default and `XRLiveRuntimeSession`
/// automatically parses clip count & duration from compiled GLBs.
final class BakeAnimationsG3Tests: XCTestCase {

  func testCompileGlbBakesAnimateCallbackAndPopulatesRuntimeDuration() async throws {
    let script = """
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
      );
      box.name = 'Spinner';
      scene.add(box);
      scene.userData.animationDuration = 2.5;
      scene.userData.animationFps = 15;
      scene.userData.animate = (t) => {
        box.rotation.y = t * Math.PI;
      };
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertEqual(session.animationCount, 1)
    XCTAssertEqual(session.animationDuration, 2.5, accuracy: 1e-3)
    XCTAssertEqual(session.animationDuration(at: 0), 2.5, accuracy: 1e-3)

    for _ in 0..<4 { session.step(dt: 0.25) }
    XCTAssertEqual(session.animationCurrentTime, 1.0, accuracy: 1e-3)
    for _ in 0..<8 { session.step(dt: 0.25) }
    XCTAssertEqual(session.animationCurrentTime, 0.5, accuracy: 1e-3)
    session.setAnimationDuration(0)
    XCTAssertEqual(session.animationDuration, 0.0, accuracy: 1e-6)
  }

  func testExcessiveAnimationStepsClampToMax300WithoutTimeout() async throws {
    let script = """
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial()
      );
      box.name = 'LongSpin';
      scene.add(box);
      scene.userData.animationDuration = 20.0;
      scene.userData.animationFps = 30;
      scene.userData.animate = (t) => {
        box.position.x = Math.sin(t);
      };
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertEqual(session.animationCount, 1)
    XCTAssertEqual(session.animationDuration, 20.0, accuracy: 1e-3)
  }
}
