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

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase N3 cross-platform parity tests for author-time `THREE.Frames.attach`
/// and `materializeSnapSocket` compiled on iOS / visionOS.
final class FramesAttachParityTests: XCTestCase {

  private static let framesScript = """
    const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
    const pipe = new THREE.Mesh(
      new THREE.Industrial.PipeRunGeometry({ waypoints: [[0, 0, 0], [1.2, 0, 0]] }),
      mat
    );
    pipe.name = 'N3_Pipe';
    const valve = new THREE.Mesh(new THREE.Industrial.ValveGeometry({}), mat);
    valve.name = 'N3_Valve';
    scene.add(pipe);
    THREE.Frames.attach(valve, 'inlet', pipe, 'outlet');

    const pcb = new THREE.Mesh(new THREE.Electronics.PcbBoardGeometry({}), mat);
    pcb.name = 'N3_Pcb';
    const hdr = new THREE.Mesh(new THREE.Electronics.PinHeaderGeometry({ cols: 4 }), mat);
    hdr.name = 'N3_Header';
    scene.add(pcb);
    THREE.Frames.attach(hdr, 'mount', pcb, 'top', { rollDeg: 90 });
    THREE.Frames.materializeSnapSocket(pcb, 'bottom', { name: 'N3_PcbSocket' });
    """

  func testFramesAttachAndSnapSocketCompile() async throws {
    let glb = try await ThreeCompiler.compile(Self.framesScript)
    XCTAssertGreaterThan(glb.count, 2000)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "N3_Pipe"))
    XCTAssertNotNil(session.nodeIndex(named: "N3_Valve"))
    XCTAssertNotNil(session.nodeIndex(named: "N3_Pcb"))
    XCTAssertNotNil(session.nodeIndex(named: "N3_Header"))
    XCTAssertNotNil(session.nodeIndex(named: "N3_PcbSocket"))
  }
}
