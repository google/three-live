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

/// Phase P1 cross-platform parity tests for compiled geometry and interactive rigs:
/// - `THREE.Architecture.WallNetworkGeometry` & mitered `THREE.SweepGeometry`
/// - `THREE.Interior` kit (`TubGeometry`, `SinkGeometry`, `createCabinetGroup`)
/// - Interactive `KHR_interactivity` door, window, cabinet, and elevator rigs
final class CompiledFeaturesParityTests: XCTestCase {

  private static let parityScript = """
    const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });

    const wn = new THREE.Architecture.WallNetworkGeometry({
      walls: [
        { id: 'w1', start: [0, 0], end: [4, 0], thickness: 0.2, height: 2.8 },
        { id: 'w2', start: [4, 0], end: [4, 3], thickness: 0.2, height: 2.8 },
      ],
    });
    const wnMesh = new THREE.Mesh(wn, mat);
    wnMesh.name = 'WallNet';
    scene.add(wnMesh);

    const sweep = new THREE.SweepGeometry(
      new THREE.Shape().moveTo(0, 0).lineTo(0.1, 0).lineTo(0.1, 0.1).lineTo(0, 0.1).closePath(),
      { path: [[0, 0, 0], [2, 0, 0], [2, 0, 2]], join: 'miter' }
    );
    const sweepMesh = new THREE.Mesh(sweep, mat);
    sweepMesh.name = 'MiterSweep';
    scene.add(sweepMesh);

    const tub = new THREE.Mesh(new THREE.Interior.TubGeometry({}), mat);
    tub.name = 'Tub';
    tub.position.set(1, 0, 1);
    scene.add(tub);

    const sink = new THREE.Mesh(new THREE.Interior.SinkGeometry({}), mat);
    sink.name = 'Sink';
    sink.position.set(2, 0.9, 1);
    scene.add(sink);

    const door = THREE.Architecture.createDoorGroup({ name: 'TestDoor', width: 0.9, height: 2.1 });
    scene.add(door);

    const win = THREE.Architecture.createWindowGroup({ name: 'TestWindow', width: 1.2, height: 1.4, style: 'double-hung' });
    win.position.set(2, 1, 0);
    scene.add(win);

    const cab = THREE.Interior.createCabinetGroup({ name: 'TestCabinet', drawers: 2, doors: 1 });
    cab.position.set(0, 0, 2);
    scene.add(cab);

    const elev = THREE.Architecture.createElevatorGroup({ name: 'TestElevator', floors: [0, 3.0] });
    elev.position.set(3, 0, 2);
    scene.add(elev);
    """

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    // XRLiveRuntimeSession clamps each VM tick to 0.25 s, so step in 0.1 s frames.
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  func testWallNetworkMiterSweepInteriorAndInteractiveRigs() async throws {
    let glb = try await ThreeCompiler.compile(Self.parityScript)
    XCTAssertGreaterThan(glb.count, 1000, "Compiled parity scene GLB should be non-trivial")

    let session = try XCTUnwrap(
      XRLiveRuntimeSession(glbData: glb),
      "XRLiveRuntimeSession should parse compiled GLB"
    )
    session.start()

    // 1. Verify WallNetworkGeometry, mitered SweepGeometry, and Interior kit nodes exist.
    XCTAssertNotNil(session.nodeIndex(named: "WallNet"), "WallNetworkGeometry node missing")
    XCTAssertNotNil(session.nodeIndex(named: "MiterSweep"), "Mitered SweepGeometry node missing")
    XCTAssertNotNil(session.nodeIndex(named: "Tub"), "THREE.Interior.TubGeometry node missing")
    XCTAssertNotNil(session.nodeIndex(named: "Sink"), "THREE.Interior.SinkGeometry node missing")

    // 2. Interactive door leaf rotates open when selected.
    let doorLeaf = try XCTUnwrap(session.nodeIndex(named: "TestDoor_leaf0"))
    let doorBefore = try XCTUnwrap(session.nodeTransform(at: doorLeaf)).rotation
    session.dispatchSelect(nodeIndex: doorLeaf)
    advance(session, seconds: 0.7)
    let doorAfter = try XCTUnwrap(session.nodeTransform(at: doorLeaf)).rotation
    XCTAssertGreaterThan(
      abs(doorAfter.imag.y - doorBefore.imag.y), 0.3,
      "Selecting TestDoor_leaf0 should rotate door leaf open"
    )

    // 3. Interactive double-hung window sash slides open when selected.
    let winSash = try XCTUnwrap(session.nodeIndex(named: "TestWindow_sash0"))
    let winBefore = try XCTUnwrap(session.nodeTransform(at: winSash)).translation
    session.dispatchSelect(nodeIndex: winSash)
    advance(session, seconds: 0.6)
    let winAfter = try XCTUnwrap(session.nodeTransform(at: winSash)).translation
    XCTAssertGreaterThan(
      abs(winAfter.y - winBefore.y), 0.3,
      "Selecting TestWindow_sash0 should slide window sash vertically"
    )

    // 4. Interactive cabinet drawer slides out and door swings open when selected.
    let drawer = try XCTUnwrap(session.nodeIndex(named: "TestCabinet_drawer0"))
    let drawerBefore = try XCTUnwrap(session.nodeTransform(at: drawer)).translation
    session.dispatchSelect(nodeIndex: drawer)
    advance(session, seconds: 0.5)
    let drawerAfter = try XCTUnwrap(session.nodeTransform(at: drawer)).translation
    XCTAssertGreaterThan(
      drawerAfter.z - drawerBefore.z, 0.2,
      "Selecting TestCabinet_drawer0 should slide drawer outward"
    )

    let cabDoor = try XCTUnwrap(session.nodeIndex(named: "TestCabinet_door0"))
    let cabDoorBefore = try XCTUnwrap(session.nodeTransform(at: cabDoor)).rotation
    session.dispatchSelect(nodeIndex: cabDoor)
    advance(session, seconds: 0.5)
    let cabDoorAfter = try XCTUnwrap(session.nodeTransform(at: cabDoor)).rotation
    XCTAssertGreaterThan(
      abs(cabDoorAfter.imag.y - cabDoorBefore.imag.y), 0.3,
      "Selecting TestCabinet_door0 should swing cabinet door open"
    )

    // 5. Interactive elevator button moves cab to floor 1 (y = 3.0).
    let elevBtn = try XCTUnwrap(session.nodeIndex(named: "TestElevator_btn_1"))
    let elevCab = try XCTUnwrap(session.nodeIndex(named: "TestElevator_cab"))
    let cabBefore = try XCTUnwrap(session.nodeTransform(at: elevCab)).translation
    session.dispatchSelect(nodeIndex: elevBtn)
    advance(session, seconds: 2.2)
    let cabAfter = try XCTUnwrap(session.nodeTransform(at: elevCab)).translation
    XCTAssertEqual(
      cabAfter.y, cabBefore.y + 3.0, accuracy: 0.05,
      "Selecting TestElevator_btn_1 should move elevator cab to floor 1"
    )
  }
}
