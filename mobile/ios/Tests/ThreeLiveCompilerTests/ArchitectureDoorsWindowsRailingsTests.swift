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

/// iOS parity for the `kit-architecture` additions: 3-panel `bypass` closet rig (per-panel
/// `KHR_interactivity` slides), trimless pocket door with return grille, clad two-finish casement
/// rig, `round` / `corner-90` windows, polyline `cable` railing, and recessed cove / linear channel
/// housings with their ceiling `cutout` rect.
final class ArchitectureDoorsWindowsRailingsTests: XCTestCase {

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  func testBypassClosetTrimlessCladWindowsCableRailAndCoves() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
      const metal = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });
      const closet = THREE.Architecture.createDoorGroup(
        { name: 'PR2_Closet', operation: 'bypass', leaves: 3, width: 2.4, trimless: true },
        [mat, mat, metal]
      );
      scene.add(closet);
      const pocket = new THREE.Mesh(
        new THREE.Architecture.DoorGeometry({ operation: 'pocket', trimless: true, returnGrille: true }),
        [mat, mat, metal]
      );
      pocket.name = 'PR2_TrimlessPocket';
      pocket.position.set(3, 0, 0);
      scene.add(pocket);
      const clad = THREE.Architecture.createWindowGroup(
        { name: 'PR2_CladCasement', style: 'casement' },
        { extFrame: metal, intFrame: mat }
      );
      clad.position.set(-3, 0.9, 0);
      scene.add(clad);
      const oculus = new THREE.Mesh(new THREE.Architecture.WindowGeometry({ style: 'round', width: 0.8 }), [mat, mat]);
      oculus.name = 'PR2_Oculus';
      oculus.position.set(-3, 2.6, 0);
      scene.add(oculus);
      const corner = new THREE.Mesh(
        new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0 }),
        [metal, mat]
      );
      corner.name = 'PR2_CornerWindow';
      corner.position.set(5, 0.9, 0);
      scene.add(corner);
      const rail = new THREE.Mesh(
        new THREE.Architecture.RailingGeometry({ style: 'cable', path: [[0, 0, 0], [2.6, 1.6, 0], [3.6, 1.6, 0]] }),
        metal
      );
      rail.name = 'PR2_CableRail';
      rail.position.set(0, 0, 2);
      scene.add(rail);
      const cove = THREE.Architecture.createRecessedCove({ profile: 'shelf', length: 2 });
      const coveMesh = new THREE.Mesh(cove, [mat, mat]);
      coveMesh.name = 'PR2_Cove';
      coveMesh.position.set(0, 2.7, -1.5);
      coveMesh.userData.cutout = cove.userData.cutout;
      scene.add(coveMesh);
      const chan = THREE.Architecture.createRecessedLinearChannel({ length: 1.2 });
      const chanMesh = new THREE.Mesh(chan, [metal, mat]);
      chanMesh.name = 'PR2_LinearChannel';
      chanMesh.position.set(2, 2.7, -1.5);
      chanMesh.userData.cutout = chan.userData.cutout;
      scene.add(chanMesh);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    for expected in [
      "PR2_Closet", "PR2_Closet_frame", "PR2_Closet_leaf0", "PR2_Closet_leaf1", "PR2_Closet_leaf2",
      "PR2_TrimlessPocket", "PR2_CladCasement_frame", "PR2_CladCasement_sash0", "PR2_Oculus",
      "PR2_CornerWindow", "PR2_CableRail", "PR2_Cove", "PR2_LinearChannel",
    ] {
      XCTAssertNotNil(session.nodeIndex(named: expected), "Missing expected node \(expected)")
    }

    // Every bypass panel slides on its own track when selected.
    for i in 0..<3 {
      let panel = try XCTUnwrap(session.nodeIndex(named: "PR2_Closet_leaf\(i)"))
      let before = try XCTUnwrap(session.nodeTransform(at: panel)).translation
      session.dispatchSelect(nodeIndex: panel)
      advance(session, seconds: 0.8)
      let after = try XCTUnwrap(session.nodeTransform(at: panel)).translation
      XCTAssertGreaterThan(abs(after.x - before.x), 0.5, "Selecting PR2_Closet_leaf\(i) should slide the bypass panel")
      XCTAssertLessThan(abs(after.z - before.z), 1e-4)
    }

    // Recessed housings carry their ceiling cutout rect.
    let coveIdx = try XCTUnwrap(session.nodeIndex(named: "PR2_Cove"))
    let cutout = try XCTUnwrap(session.nodeExtras(at: coveIdx)?["cutout"] as? [String: Any])
    XCTAssertEqual(cutout["shape"] as? String, "rect")
    XCTAssertEqual((cutout["width"] as? NSNumber)?.doubleValue ?? 0, 2.0, accuracy: 1e-6)
  }
}
