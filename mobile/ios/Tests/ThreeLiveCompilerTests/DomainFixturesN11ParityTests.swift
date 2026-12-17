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

/// Phase N11 cross-platform domain fixture tests (M2, I1, I2, S1, S2, E1, E2, N2)
/// compiled live through `ThreeCompiler` and exercised in `XRLiveRuntimeSession` on iOS / visionOS.
final class DomainFixturesN11ParityTests: XCTestCase {

  private func loadFixture(_ filename: String) throws -> String {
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

  private func compileAndVerify(
    _ filename: String,
    expectedNodes: [String]
  ) async throws -> XRLiveRuntimeSession {
    let script = try loadFixture(filename)
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertGreaterThan(glb.count, 1000, "\(filename) should produce non-empty GLB")
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    for name in expectedNodes {
      XCTAssertNotNil(session.nodeIndex(named: name), "\(filename) missing expected node \(name)")
    }
    return session
  }

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  /// Selects `owner` and asserts that `moving` rotates by more than `minDelta` (quaternion y).
  private func assertSelectRotates(
    _ session: XRLiveRuntimeSession, owner: String, moving: String, seconds: Double = 0.6
  ) throws {
    let ownerIdx = try XCTUnwrap(session.nodeIndex(named: owner))
    let movingIdx = try XCTUnwrap(session.nodeIndex(named: moving))
    let before = try XCTUnwrap(session.nodeTransform(at: movingIdx)).rotation
    session.dispatchSelect(nodeIndex: ownerIdx)
    advance(session, seconds: seconds)
    let after = try XCTUnwrap(session.nodeTransform(at: movingIdx)).rotation
    let delta = abs(after.vector.x - before.vector.x) + abs(after.vector.y - before.vector.y)
      + abs(after.vector.z - before.vector.z)
    XCTAssertGreaterThan(delta, 0.3, "Selecting \(owner) should rotate \(moving)")
  }

  func testM2CrankSliderFixture() async throws {
    let session = try await compileAndVerify(
      "m2_crank_slider.js",
      expectedNodes: [
        "M2_BasePlate", "M2_BearingPedestal", "M2_MainBearing", "M2_CrankShaft", "M2_CrankArm",
        "M2_CrankPin", "M2_ConnectingRod", "M2_GuideRail", "M2_RailPost_0", "M2_PistonSlider",
      ]
    )
    XCTAssertGreaterThan(session.animationDuration, 0, "M2 should bake crank-slider animation")
  }

  func testI1PumpSkidFixtureAndValveRig() async throws {
    let session = try await compileAndVerify(
      "i1_pump_skid.js",
      expectedNodes: [
        "I1_SkidBase", "I1_ProcessTank", "I1_CentrifugalPump", "I1_SuctionLine",
        "I1_DischargeLine", "I1_IsolationValve", "I1_IsolationValve_Lever", "I1_ReturnLine",
        "I1_FlowArrow_Suction",
      ]
    )
    let valveIdx = try XCTUnwrap(session.nodeIndex(named: "I1_IsolationValve"))
    XCTAssertEqual(session.nodeExtras(at: valveIdx)?["tag"] as? String, "XV-101")
    try assertSelectRotates(session, owner: "I1_IsolationValve", moving: "I1_IsolationValve_Lever")
  }

  func testI2ConveyorCellFixtureAndGuardGate() async throws {
    let session = try await compileAndVerify(
      "i2_conveyor_cell.js",
      expectedNodes: [
        "I2_MainConveyor", "I2_SafetyFence", "I2_GuardGate", "I2_BufferRack", "I2_RobotArm_URDF",
        "I2_MovingTote",
      ]
    )
    let robotIdx = try XCTUnwrap(session.nodeIndex(named: "I2_RobotArm_URDF"))
    let asset = session.nodeExtras(at: robotIdx)?["asset"] as? [String: Any]
    XCTAssertEqual(asset?["id"] as? String, "urdf-6dof-arm")
    XCTAssertGreaterThan(session.animationDuration, 0, "I2 should bake conveyor tote animation")
    try assertSelectRotates(session, owner: "I2_GuardGate", moving: "I2_GuardGate")
  }

  func testS1ProteinLigandFixture() async throws {
    let session = try await compileAndVerify(
      "s1_protein_ligand.js",
      expectedNodes: ["S1_ProteinRibbon", "S1_CalphaTrace", "S1_HetatmLigand"]
    )
    let ligIdx = try XCTUnwrap(session.nodeIndex(named: "S1_HetatmLigand"))
    let extras = session.nodeExtras(at: ligIdx)
    XCTAssertEqual(extras?["recordType"] as? String, "HETATM")
    XCTAssertEqual((extras?["atoms"] as? [Any])?.count, 7)
    XCTAssertEqual(session.explicitLayer(at: ligIdx), "ligand")
    XCTAssertGreaterThan(session.animationDuration, 0, "S1 should bake ligand thermal trajectory")
  }

  func testS2ScalarVectorFieldFixture() async throws {
    let session = try await compileAndVerify(
      "s2_scalar_vector_field.js",
      expectedNodes: [
        "S2_ScalarIsosurface", "S2_ColormapLegend", "S2_VectorField", "S2_Streamlines", "S2_Axes3D",
      ]
    )
    let isoIdx = try XCTUnwrap(session.nodeIndex(named: "S2_ScalarIsosurface"))
    XCTAssertEqual(session.nodeExtras(at: isoIdx)?["colormap"] as? String, "viridis")
  }

  func testN2BathroomDressingFixtureAndRigs() async throws {
    let session = try await compileAndVerify(
      "n2_bathroom_dressing.js",
      expectedNodes: [
        "N2_Floor", "N2_BackWall", "N2_SoakingTub", "N2_WalkInShower", "N2_Toilet",
        "N2_DoubleVanity", "N2_DressingWardrobe", "N2_Washer", "N2_Dryer", "N2_CoveLightStrip",
        "N2_CoveLight",
      ]
    )
    XCTAssertEqual(session.cameraBookmarks.count, 3)
    try assertSelectRotates(session, owner: "N2_Toilet_lid", moving: "N2_Toilet_lid")
  }
}
