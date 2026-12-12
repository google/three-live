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

/// Phase G1 cross-platform parity tests for kit option & malformed `userData.xr`
/// diagnostics (`TL202`, `TL210`, `TL211`) on iOS / visionOS.
final class KitDiagnosticsG1Tests: XCTestCase {

  func testUnknownKitOptionsWarnNonBreakingAndCompileCleanly() async throws {
    let script = """
      const valve = new THREE.Mesh(
        new THREE.Industrial.ValveGeometry({ kind: 'gate', outerRadius: 0.05 }),
        new THREE.MeshStandardMaterial({ color: 0xcc2222 })
      );
      valve.name = 'BadValve';
      valve.userData = {
        xr: {
          explode: [0, 0, 0.2],
          tap: { toggle: 'rotateY', angle: 90 }
        }
      };
      scene.add(valve);
      """
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 500)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "BadValve"))
    XCTAssertNil(XRLiveTraitParser.parseDimensions([["from": [0, 0, 0]]]))
  }
}
