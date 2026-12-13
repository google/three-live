// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import XCTest
@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Parity with `three-live/tests/xr_interact_trait_test.ts`: `userData.xr.interact` is a
/// canonical trait that kit door/window/drawer/elevator rigs export and walkthrough hosts read.
final class XRInteractTraitTests: XCTestCase {
  func testParseInteractMatchesWebClassifier() {
    XCTAssertEqual(XRLiveTraitParser.interactKinds, ["door", "window", "drawer", "elevator"])
    // An interact-only bag with a canonical kind is a recognized (non-empty) trait.
    for kind in XRLiveTraitParser.interactKinds {
      XCTAssertEqual(XRLiveTraitParser.normalize(["interact": kind])?.interact, kind)
      XCTAssertEqual(XRLiveTraitParser.normalize(["interact": kind.uppercased()])?.interact, kind)
    }
    XCTAssertEqual(XRLiveTraitParser.parseInteract(" Window "), "window")
    XCTAssertNil(XRLiveTraitParser.parseInteract("gate"))
    XCTAssertNil(XRLiveTraitParser.parseInteract(true))
    // A non-canonical interact value alone normalizes to nil.
    XCTAssertNil(XRLiveTraitParser.normalize(["interact": "gate"]))
    XCTAssertEqual(XRLiveTraitParser.normalize(usdCustomData: ["interact": "drawer"])?.interact, "drawer")
  }

  func testCompiledKitRigsCarryInteractTrait() async throws {
    let script = """
      scene.add(THREE.Architecture.createDoorGroup({ name: 'TestDoor', width: 0.9, height: 2.1 }));
      const win = THREE.Architecture.createWindowGroup({ name: 'TestWindow', style: 'double-hung' });
      win.position.set(2, 1, 0);
      scene.add(win);
      const cab = THREE.Interior.createCabinetGroup({ name: 'TestCabinet', drawers: 2, doors: 1 });
      cab.position.set(0, 0, 2);
      scene.add(cab);
      const elev = THREE.Architecture.createElevatorGroup({ name: 'TestElevator', floors: [0, 3.0] });
      elev.position.set(3, 0, 2);
      scene.add(elev);
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let expected: [(String, String)] = [
      ("TestDoor_leaf0", "door"),
      ("TestWindow_sash0", "window"),
      ("TestCabinet_drawer0", "drawer"),
      ("TestElevator_call_0", "elevator"),
    ]
    for (name, kind) in expected {
      let idx = try XCTUnwrap(session.nodeIndex(named: name), "missing node \(name)")
      let extras = try XCTUnwrap(session.nodeExtras(at: idx), "missing extras on \(name)")
      XCTAssertEqual(XRLiveTraitParser.normalize(extras["xr"])?.interact, kind, name)
    }
  }
}
