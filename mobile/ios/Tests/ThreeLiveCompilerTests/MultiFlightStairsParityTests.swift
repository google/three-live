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

/// Phase N1 cross-platform parity tests for multi-flight, 90°/180° winder, and
/// spiral-with-top-landing `THREE.Architecture.StaircaseGeometry` on iOS / visionOS.
final class MultiFlightStairsParityTests: XCTestCase {

  private static let stairsScript = """
    const mat = new THREE.MeshStandardMaterial({ color: 0xd0c8bc });

    const multi = new THREE.Architecture.StaircaseGeometry({
      mode: 'multi-flight',
      rise: 3.6,
      width: 1.0,
      topLanding: 1.2,
      railings: true,
      flights: [
        { steps: 6, turn: 'right', corner: 'landing', landingDepth: 1.1 },
        { steps: 5, turn: 'left', corner: 'winder', winderSteps: 3 },
        { steps: 6 },
      ],
    });
    if (!multi.userData.frames || !multi.userData.frames.bottom || !multi.userData.frames.landing_0 || !multi.userData.frames.landing_1 || !multi.userData.frames.top) {
      throw new Error('multi-flight missing author-time frames');
    }
    const multiMesh = new THREE.Mesh(multi, mat);
    multiMesh.name = 'MultiFlightStair';
    scene.add(multiMesh);

    const winderL = new THREE.Architecture.StaircaseGeometry({
      mode: 'winder-l',
      turn: 'right',
      rise: 2.8,
      width: 1.0,
      winderSteps: 3,
      railings: true,
    });
    const winderLMesh = new THREE.Mesh(winderL, mat);
    winderLMesh.name = 'WinderLStair';
    winderLMesh.position.set(5, 0, 0);
    scene.add(winderLMesh);

    const winderU = new THREE.Architecture.StaircaseGeometry({
      mode: 'winder-u',
      turn: 'left',
      rise: 3.0,
      width: 1.0,
      winderSteps: 6,
      topLanding: true,
    });
    const winderUMesh = new THREE.Mesh(winderU, mat);
    winderUMesh.name = 'WinderUStair';
    winderUMesh.position.set(-5, 0, 0);
    scene.add(winderUMesh);

    const spiral = new THREE.Architecture.StaircaseGeometry({
      mode: 'spiral',
      turn: 'right',
      rise: 3.0,
      width: 0.95,
      turns: 1.0,
      topLanding: true,
      railings: true,
    });
    if (!spiral.userData.frames || Math.abs(spiral.userData.frames.top.position[1] - 3.0) > 1e-2) {
      throw new Error('spiral topLanding frame elevation mismatch');
    }
    const spiralMesh = new THREE.Mesh(spiral, mat);
    spiralMesh.name = 'SpiralTopLandingStair';
    spiralMesh.position.set(0, 0, 6);
    scene.add(spiralMesh);
    """

  func testCompileMultiFlightWinderAndSpiralTopLandingStairs() async throws {
    let glb = try await ThreeCompiler.compile(Self.stairsScript)
    XCTAssertGreaterThan(glb.count, 2000, "Compiled N1 stairs GLB should be non-trivial")

    let session = try XCTUnwrap(
      XRLiveRuntimeSession(glbData: glb),
      "XRLiveRuntimeSession should load compiled N1 stairs GLB"
    )
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "MultiFlightStair"), "MultiFlightStair node missing")
    XCTAssertNotNil(session.nodeIndex(named: "WinderLStair"), "WinderLStair node missing")
    XCTAssertNotNil(session.nodeIndex(named: "WinderUStair"), "WinderUStair node missing")
    XCTAssertNotNil(session.nodeIndex(named: "SpiralTopLandingStair"), "SpiralTopLandingStair node missing")
  }

  func testWalkthroughClimbsMultiFlightAndWinderStairs() {
    let wt = WalkthroughController()
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "Floor",
        min: SIMD3<Double>(-20, -0.2, -20),
        max: SIMD3<Double>(20, 0, 20),
        walkable: true
      )
    )

    // Flight 1 along -Z (3 steps of 0.18m rise, 0.5m tread).
    for i in 0..<3 {
      let zMax = -Double(i) * 0.5
      let zMin = zMax - 0.5
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name: "F1_Step_\(i)",
          min: SIMD3<Double>(-0.8, 0, zMin),
          max: SIMD3<Double>(0.8, Double(i + 1) * 0.18, zMax),
          walkable: true
        )
      )
    }
    // Mid landing at y = 0.54m spanning z in [-2.7, -1.5].
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "MidLanding",
        min: SIMD3<Double>(-0.8, 0, -2.7),
        max: SIMD3<Double>(0.8, 0.54, -1.5),
        walkable: true
      )
    )
    // Flight 2 turning 90° along +X (3 winder/flight steps of 0.18m rise) + top landing at y = 1.08m.
    for i in 0..<3 {
      let xMin = 0.8 + Double(i) * 0.5
      let xMax = xMin + 0.5
      wt.addBoxCollider(
        WalkthroughBoxCollider(
          name: "F2_Step_\(i)",
          min: SIMD3<Double>(xMin, 0, -2.7),
          max: SIMD3<Double>(xMax, 0.54 + Double(i + 1) * 0.18, -1.5),
          walkable: true
        )
      )
    }
    wt.addBoxCollider(
      WalkthroughBoxCollider(
        name: "TopLanding",
        min: SIMD3<Double>(2.3, 0, -2.7),
        max: SIMD3<Double>(4.5, 1.08, -1.5),
        walkable: true
      )
    )

    // Walk up Flight 1 along -Z onto MidLanding.
    wt.teleportTo(x: 0, y: 0, z: 0.4, yawDeg: 0)
    wt.setKeyDown("w", true)
    for _ in 0..<45 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThanOrEqual(wt.pose.position.y, 0.50, "Walker should reach MidLanding")

    // Turn 90° right (-90° yaw -> +X) and climb Flight 2 onto TopLanding.
    wt.teleportTo(x: 0.2, y: 0.54, z: -2.1, yawDeg: -90)
    wt.setKeyDown("w", true)
    for _ in 0..<60 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertGreaterThanOrEqual(wt.pose.position.y, 1.02, "Walker should climb Flight 2 onto TopLanding")

    // Turn around (+90° yaw -> -X) and descend Flight 2 back to MidLanding.
    wt.applyLookDelta(dxDeg: 180, dyDeg: 0)
    wt.setKeyDown("w", true)
    for _ in 0..<55 { wt.step(dt: 0.05) }
    wt.setKeyDown("w", false)
    XCTAssertLessThanOrEqual(wt.pose.position.y, 0.60, "Walker should descend back to MidLanding")
  }
}
