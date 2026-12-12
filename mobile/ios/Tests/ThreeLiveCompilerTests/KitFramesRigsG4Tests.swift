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

/// Phase G4 cross-platform verification of `createValveGroup`, `flowArrowsAlongRun`,
/// `CabinetRunGroup` corner/filler/scribe options, `ClosetSystemGeometry` interior/exterior slots,
/// and completed `userData.frames` across Industrial, Interior, and Mechanical kits on iOS.
final class KitFramesRigsG4Tests: XCTestCase {

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  func testG4ValveRigFlowArrowsCornerRunAndFrames() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.5 });
      const pipe = new THREE.Mesh(
        new THREE.Industrial.PipeRunGeometry({ size: 'DN50', waypoints: [[0, 0.8, 0], [1.2, 0.8, 0]] }),
        mat
      );
      pipe.name = 'G4_PipeRun';
      scene.add(pipe);

      const valve = THREE.Industrial.createValveGroup(
        { name: 'G4_Valve', kind: 'butterfly', size: 'DN50', layer: 'valves', tag: 'XV-401' },
        mat
      );
      scene.add(valve);
      THREE.Frames.attach(valve, 'inlet', pipe, 'outlet');

      const gateValve = THREE.Industrial.createValveGroup(
        { name: 'G4_GateValve', kind: 'gate-handwheel', size: 'DN50', layer: 'valves' },
        mat
      );
      gateValve.position.set(0, 0.8, 0.6);
      scene.add(gateValve);

      scene.add(
        THREE.Industrial.flowArrowsAlongRun(
          pipe,
          { count: 2, namePrefix: 'G4_FlowArrow', layer: 'annotations' },
          mat
        )
      );

      const run = THREE.Interior.createCabinetRunGroup({
        name: 'G4_CornerRun',
        fillerWidth: 0.08,
        scribeLeft: 0.05,
        scribeRight: 0.05,
        modules: [
          { kind: 'corner-l', armWidthX: 0.90 },
          { kind: 'filler' },
          { width: 0.60, fronts: [{ type: 'drawer', height: 0.18 }, { type: 'doors', count: 2 }] },
        ],
      });
      run.position.set(0, 0, -1.5);
      scene.add(run);

      const closetGeom = new THREE.Interior.ClosetSystemGeometry({
        carcassExterior: 'cabinet_box',
        carcassInterior: 'cabinet_interior',
      });
      const closet = new THREE.Mesh(closetGeom, THREE.Interior.materials(closetGeom, { cabinet_box: 'white-oak', cabinet_interior: 'maple-interior' }));
      closet.name = 'G4_Closet';
      closet.position.set(2.8, 0, -1.5);
      scene.add(closet);

      const pb = new THREE.Mesh(new THREE.Mechanical.PillowBlockGeometry({ bore: 0.025 }), mat);
      pb.name = 'G4_PillowBlock';
      pb.position.set(-1.5, 0, 0);
      scene.add(pb);
      const bolt = new THREE.Mesh(new THREE.Mechanical.BoltGeometry({ preset: 'M8', length: 0.03 }), mat);
      bolt.name = 'G4_MountBolt';
      THREE.Frames.attach(bolt, 'seat', pb, 'bolt0');
    """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    for expected in [
      "G4_PipeRun", "G4_Valve", "G4_Valve_Lever", "G4_GateValve", "G4_GateValve_Handwheel",
      "G4_FlowArrow_0", "G4_FlowArrow_1", "G4_CornerRun", "G4_Closet", "G4_PillowBlock",
      "G4_MountBolt",
    ] {
      XCTAssertNotNil(session.nodeIndex(named: expected), "Missing expected G4 node \(expected)")
    }

    // Selecting butterfly valve rotates lever 90 deg
    let valveIdx = try XCTUnwrap(session.nodeIndex(named: "G4_Valve"))
    let leverIdx = try XCTUnwrap(session.nodeIndex(named: "G4_Valve_Lever"))
    XCTAssertEqual(session.nodeExtras(at: valveIdx)?["tag"] as? String, "XV-401")
    let before = try XCTUnwrap(session.nodeTransform(at: leverIdx)).rotation
    session.dispatchSelect(nodeIndex: valveIdx)
    advance(session, seconds: 0.6)
    let after = try XCTUnwrap(session.nodeTransform(at: leverIdx)).rotation
    let delta = abs(after.vector.x - before.vector.x) + abs(after.vector.y - before.vector.y)
      + abs(after.vector.z - before.vector.z)
    XCTAssertGreaterThan(delta, 0.3, "Selecting G4_Valve should rotate G4_Valve_Lever")

    // Selecting gate valve rotates handwheel
    let gateIdx = try XCTUnwrap(session.nodeIndex(named: "G4_GateValve"))
    let wheelIdx = try XCTUnwrap(session.nodeIndex(named: "G4_GateValve_Handwheel"))
    let wheelBefore = try XCTUnwrap(session.nodeTransform(at: wheelIdx)).rotation
    session.dispatchSelect(nodeIndex: gateIdx)
    advance(session, seconds: 0.6)
    let wheelAfter = try XCTUnwrap(session.nodeTransform(at: wheelIdx)).rotation
    let wheelDelta = abs(wheelAfter.vector.y - wheelBefore.vector.y) + abs(wheelAfter.vector.w - wheelBefore.vector.w)
    XCTAssertGreaterThan(wheelDelta, 0.5, "Selecting G4_GateValve should rotate G4_GateValve_Handwheel")

    // Flow arrow extras present
    let arrow0 = try XCTUnwrap(session.nodeIndex(named: "G4_FlowArrow_0"))
    XCTAssertNotNil(session.nodeExtras(at: arrow0)?["flowDirection"] as? [Any])
  }
}
