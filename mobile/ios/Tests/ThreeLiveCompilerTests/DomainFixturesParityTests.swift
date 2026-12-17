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
import Foundation
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase N2 cross-platform domain fixture tests (M1 gearbox, N1 kitchen, A1 house)
/// compiled live through `ThreeCompiler` and exercised in `XRLiveRuntimeSession` on iOS / visionOS.
final class DomainFixturesParityTests: XCTestCase {

  private func loadFixture(_ filename: String) throws -> String {
    // Resolve `<repo>/evals/fixtures/<filename>` relative to this test file,
    // falling back to the test bundle's resources (iOS Simulator / Blaze `.xctest`).
    let thisFile = URL(fileURLWithPath: #filePath)
    let repoRoot = thisFile
      .deletingLastPathComponent() // ThreeLiveCompilerTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // mobile
      .deletingLastPathComponent() // repo root
    let spmURL = repoRoot
      .appendingPathComponent("evals")
      .appendingPathComponent("fixtures")
      .appendingPathComponent(filename)
    var candidates: [URL] = [spmURL]
    if let resourceURL = Bundle(for: Self.self).resourceURL {
      candidates.append(resourceURL.appendingPathComponent("evals/fixtures").appendingPathComponent(filename))
      candidates.append(resourceURL.appendingPathComponent(filename))
    }
    let fixtureURL = candidates.first { FileManager.default.fileExists(atPath: $0.path) } ?? spmURL
    return try String(contentsOf: fixtureURL, encoding: .utf8)
  }

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  func testM1GearboxFixture() async throws {
    let script = try loadFixture("m1_gearbox.js")
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 2000)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "M1_Gear_Input_16T"))
    XCTAssertNotNil(session.nodeIndex(named: "M1_Gear_Idler_24T"))
    XCTAssertNotNil(session.nodeIndex(named: "M1_Gear_Output_32T"))
    XCTAssertNotNil(session.nodeIndex(named: "M1_HousingPlate"))
    XCTAssertNotNil(session.nodeIndex(named: "M1_Bolt_0"))
  }

  func testN1KitchenFixtureAndInteractiveIsland() async throws {
    let script = try loadFixture("n1_kitchen.js")
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 2000)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "N1_WallCabinetRun"))
    XCTAssertNotNil(session.nodeIndex(named: "N1_TallPantry"))
    XCTAssertNotNil(session.nodeIndex(named: "N1_KitchenSink"))
    XCTAssertEqual(session.cameraBookmarks.count, 3)

    let drawer = try XCTUnwrap(session.nodeIndex(named: "N1_IslandCab_drawer0"))
    let beforeZ = try XCTUnwrap(session.nodeTransform(at: drawer)).translation.z
    session.dispatchSelect(nodeIndex: drawer)
    advance(session, seconds: 0.6)
    let afterZ = try XCTUnwrap(session.nodeTransform(at: drawer)).translation.z
    XCTAssertGreaterThan(abs(afterZ - beforeZ), 0.15, "Selecting N1_IslandCab_drawer0 should slide drawer open")
  }

  func testA1HouseFixtureStairsBookmarksAndRigs() async throws {
    let script = try loadFixture("a1_house.js")
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 4000)

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "A1_GroundWalls"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_UpperSlab"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_Roof"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_Stair_U"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_Stair_L"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_Stair_Winder"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_Stair_Spiral"))
    XCTAssertNotNil(session.nodeIndex(named: "A1_StairwellCableRail"))
    XCTAssertEqual(session.cameraBookmarks.count, 4)

    let closetPanel = try XCTUnwrap(session.nodeIndex(named: "A1_UpperCloset_leaf1"))
    let closetBefore = try XCTUnwrap(session.nodeTransform(at: closetPanel)).translation.x
    session.dispatchSelect(nodeIndex: closetPanel)
    advance(session, seconds: 0.8)
    let closetAfter = try XCTUnwrap(session.nodeTransform(at: closetPanel)).translation.x
    XCTAssertGreaterThan(abs(closetAfter - closetBefore), 0.5, "A1_UpperCloset bypass panel should slide")

    let doorLeaf = try XCTUnwrap(session.nodeIndex(named: "A1_EntryDoor_leaf0"))
    let doorBefore = try XCTUnwrap(session.nodeTransform(at: doorLeaf)).rotation
    session.dispatchSelect(nodeIndex: doorLeaf)
    advance(session, seconds: 0.7)
    let doorAfter = try XCTUnwrap(session.nodeTransform(at: doorLeaf)).rotation
    XCTAssertGreaterThan(abs(doorAfter.imag.y - doorBefore.imag.y), 0.3, "A1_EntryDoor should swing open")
  }
}
