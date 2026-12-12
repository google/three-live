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

/// Phase G2 cross-platform parity tests for unconditional `KHR_lights_punctual`
/// export and studio-light coordination on iOS / visionOS.
final class PunctualLightsG2Tests: XCTestCase {

  func testUnshadowedPunctualLightsExportAndDisableDefaultStudioLights() async throws {
    let script = """
      scene.add(new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0xd0d0d0 })
      ));
      const pt = new THREE.PointLight(0xffd8a8, 2.5, 6);
      pt.name = 'PlainPoint';
      pt.position.set(1, 2, 1);
      scene.add(pt);

      const spot = new THREE.SpotLight(0x88ccff, 3.0, 10, Math.PI / 5, 0.25);
      spot.name = 'PlainSpot';
      spot.position.set(-2, 4, 2);
      scene.add(spot);

      const dir = new THREE.DirectionalLight(0xffffff, 1.8);
      dir.name = 'PlainDir';
      dir.position.set(3, 5, 4);
      scene.add(dir);
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertEqual(session.punctualLights.count, 3)
    XCTAssertFalse(session.usesDefaultStudioLights)
    let types = Set(session.punctualLights.map { $0.type })
    XCTAssertEqual(types, Set(["point", "spot", "directional"]))
    for light in session.punctualLights {
      XCTAssertNil(light.shadow, "unshadowed punctual light must not carry a shadow spec")
    }
  }

  func testAmbientOnlySceneRetainsDefaultStudioLights() async throws {
    let script = """
      scene.add(new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0xd0d0d0 })
      ));
      scene.add(new THREE.AmbientLight(0xffffff, 0.5));
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertTrue(session.punctualLights.isEmpty)
    XCTAssertTrue(session.usesDefaultStudioLights)
  }

  func testZeroIntensityLightKeepsStudioLightsAndParentedLightUsesWorldPosition() async throws {
    let zeroScript = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      const pt = new THREE.PointLight(0xffffff, 0, 5);
      pt.name = 'OffLamp';
      scene.add(pt);
      """
    let zeroGlb = try await ThreeCompiler.compile(zeroScript)
    let zeroSession = try XCTUnwrap(XRLiveRuntimeSession(glbData: zeroGlb))
    zeroSession.start()
    XCTAssertEqual(zeroSession.punctualLights.count, 1)
    XCTAssertTrue(
      zeroSession.usesDefaultStudioLights,
      "zero-intensity punctual light must not suppress default studio lights"
    )

    let parentedScript = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      const rig = new THREE.Group();
      rig.name = 'FixtureRig';
      rig.position.set(2, 1, -1);
      const pt = new THREE.PointLight(0xffeedd, 2.0, 5);
      pt.name = 'NestedLamp';
      pt.position.set(0, 1.5, 0);
      rig.add(pt);
      scene.add(rig);
      """
    let parentedGlb = try await ThreeCompiler.compile(parentedScript)
    let parentedSession = try XCTUnwrap(XRLiveRuntimeSession(glbData: parentedGlb))
    parentedSession.start()
    let nested = try XCTUnwrap(parentedSession.punctualLights.first { $0.name == "NestedLamp" })
    XCTAssertEqual(nested.position.x, 2.0, accuracy: 1e-3)
    XCTAssertEqual(nested.position.y, 2.5, accuracy: 1e-3)
    XCTAssertEqual(nested.position.z, -1.0, accuracy: 1e-3)
  }
}
