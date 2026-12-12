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

/// Phase G5 cross-platform verification of `THREE.Mechanical.motion` helpers and
/// `THREE.Electronics` breadboard / axial-resistor / wire-harness primitives on iOS.
final class MotionBreadboardG5Tests: XCTestCase {

  func testG5MotionHelpersAndBreadboardPrimitives() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.5 });
      const g1 = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({ teeth: 16, module: 0.008 }), mat);
      g1.name = 'G5_Gear1';
      const g2 = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({ teeth: 24, module: 0.008 }), mat);
      g2.name = 'G5_Gear2';
      const m12 = THREE.Mechanical.gearMeshDistance(g1.geometry, g2.geometry);
      g2.position.set(m12.centerDistance, 0, 0);
      scene.add(g1, g2);

      const crank = new THREE.Group();
      crank.name = 'G5_Crank';
      const rod = new THREE.Group();
      rod.name = 'G5_Rod';
      const slider = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.04), mat);
      slider.name = 'G5_Slider';
      scene.add(crank, rod, slider);

      const bbGeom = new THREE.Electronics.BreadboardGeometry({ columns: 30, rowsPerSide: 5, powerRails: true });
      const bb = new THREE.Mesh(bbGeom, mat);
      bb.name = 'G5_Breadboard';
      bb.position.set(0, 0, 0.25);
      scene.add(bb);

      const a = bbGeom.hole(14, -4);
      const b = bbGeom.hole(18, -4);
      const res = new THREE.Mesh(
        new THREE.Electronics.DiscreteComponentGeometry({ kind: 'axial-resistor', leadPitch: Math.hypot(b[0] - a[0], b[2] - a[2]), bands: 4 }),
        mat
      );
      res.name = 'G5_AxialResistor';
      res.position.set((a[0] + b[0]) * 0.5, bbGeom.userData.topY, (a[2] + b[2]) * 0.5 + 0.25);
      scene.add(res);

      const wire = new THREE.Mesh(
        new THREE.Electronics.WireHarnessGeometry({
          from: [a[0], a[1], a[2] + 0.25],
          to: [b[0], b[1], b[2] + 0.25],
          archHeight: 0.009,
        }),
        mat
      );
      wire.name = 'G5_JumperWire';
      scene.add(wire);

      scene.userData.animate = THREE.Mechanical.motion.compose(
        THREE.Mechanical.motion.gearTrain([{ node: g1 }, { node: g2, mesh: m12 }], { omega: Math.PI }),
        THREE.Mechanical.motion.crankSlider({ crank, rod, slider, crankRadius: 0.06, rodLength: 0.18, axisY: 0.12, omega: Math.PI })
      );
      scene.userData.animationDuration = 2.0;
      scene.userData.animationFps = 12;
    """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    for expected in [
      "G5_Gear1", "G5_Gear2", "G5_Crank", "G5_Rod", "G5_Slider",
      "G5_Breadboard", "G5_AxialResistor", "G5_JumperWire",
    ] {
      XCTAssertNotNil(session.nodeIndex(named: expected), "Missing expected G5 node \(expected)")
    }
    XCTAssertGreaterThan(session.animationCount, 0, "G5 composed motion should bake animation clip")
    XCTAssertEqual(session.animationDuration, 2.0, accuracy: 0.05)
  }
}
