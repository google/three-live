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
/// compiled live through `ThreeCompiler` and loaded in `XRLiveRuntimeSession` on iOS / visionOS.
final class DomainFixturesN11ParityTests: XCTestCase {

  private func loadFixture(_ filename: String) throws -> String {
    let thisFile = URL(fileURLWithPath: #filePath)
    let repoRoot = thisFile
      .deletingLastPathComponent() // ThreeLiveCompilerTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // mobile
      .deletingLastPathComponent() // repo root
    let fixtureURL = repoRoot
      .appendingPathComponent("evals")
      .appendingPathComponent("fixtures")
      .appendingPathComponent(filename)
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
      XCTAssertNotNil(
        session.nodeIndex(named: name),
        "\(filename) missing expected node \(name)"
      )
    }
    return session
  }

  func testM2CrankSliderFixture() async throws {
    _ = try await compileAndVerify(
      "m2_crank_slider.js",
      expectedNodes: [
        "M2_BasePlate",
        "M2_MainBearing",
        "M2_CrankShaft",
        "M2_CrankArm",
        "M2_ConnectingRod",
        "M2_PistonSlider",
        "M2_GuideRail",
      ]
    )
  }

  func testI1PumpSkidFixture() async throws {
    let session = try await compileAndVerify(
      "i1_pump_skid.js",
      expectedNodes: [
        "I1_SkidBase",
        "I1_ProcessTank",
        "I1_CentrifugalPump",
        "I1_SuctionLine",
        "I1_DischargeLoop",
        "I1_IsolationValve",
        "I1_FlowDirectionArrow",
      ]
    )
    let valveIdx = try XCTUnwrap(session.nodeIndex(named: "I1_IsolationValve"))
    let extras = session.nodeExtras(at: valveIdx)
    XCTAssertEqual(extras?["tag"] as? String, "XV-101")
  }

  func testI2ConveyorCellFixture() async throws {
    let session = try await compileAndVerify(
      "i2_conveyor_cell.js",
      expectedNodes: [
        "I2_MainConveyor",
        "I2_SafetyGuard",
        "I2_BufferRack",
        "I2_RobotArm_URDF",
        "I2_MovingTote",
      ]
    )
    let robotIdx = try XCTUnwrap(session.nodeIndex(named: "I2_RobotArm_URDF"))
    let extras = session.nodeExtras(at: robotIdx)
    let asset = extras?["asset"] as? [String: Any]
    XCTAssertEqual(asset?["id"] as? String, "urdf-6dof-arm")
  }

  func testS1ProteinLigandFixture() async throws {
    let session = try await compileAndVerify(
      "s1_protein_ligand.js",
      expectedNodes: ["S1_ProteinRibbon", "S1_HetatmLigand"]
    )
    let ligIdx = try XCTUnwrap(session.nodeIndex(named: "S1_HetatmLigand"))
    let extras = session.nodeExtras(at: ligIdx)
    XCTAssertEqual(extras?["recordType"] as? String, "HETATM")
    XCTAssertEqual(extras?["resName"] as? String, "LIG")
  }

  func testS2ScalarVectorFieldFixture() async throws {
    let session = try await compileAndVerify(
      "s2_scalar_vector_field.js",
      expectedNodes: [
        "S2_ScalarIsosurface",
        "S2_VectorField",
        "S2_Streamlines",
        "S2_Axes3D",
      ]
    )
    let isoIdx = try XCTUnwrap(session.nodeIndex(named: "S2_ScalarIsosurface"))
    let extras = session.nodeExtras(at: isoIdx)
    XCTAssertEqual(extras?["colormap"] as? String, "viridis")
  }

  func testE1PcbEnclosureFixture() async throws {
    let session = try await compileAndVerify(
      "e1_pcb_enclosure.js",
      expectedNodes: [
        "E1_EnclosureBase",
        "E1_Standoff_0",
        "E1_TscircuitBoard",
        "E1_GpioHeader_J1",
        "E1_McuHeatsink",
      ]
    )
    let boardIdx = try XCTUnwrap(session.nodeIndex(named: "E1_TscircuitBoard"))
    let extras = session.nodeExtras(at: boardIdx)
    let asset = extras?["asset"] as? [String: Any]
    XCTAssertEqual(asset?["id"] as? String, "tscircuit-mcu-board")
  }

  func testE2BreadboardCircuitFixture() async throws {
    let session = try await compileAndVerify(
      "e2_breadboard_circuit.js",
      expectedNodes: [
        "E2_Breadboard",
        "E2_TimerIC_U1",
        "E2_Resistor_R1",
        "E2_Jumper_VCC",
        "E2_Jumper_GND",
      ]
    )
    let icIdx = try XCTUnwrap(session.nodeIndex(named: "E2_TimerIC_U1"))
    let extras = session.nodeExtras(at: icIdx)
    XCTAssertEqual(extras?["part"] as? String, "NE555")
  }

  func testN2BathroomDressingFixture() async throws {
    let session = try await compileAndVerify(
      "n2_bathroom_dressing.js",
      expectedNodes: [
        "N2_SoakingTub",
        "N2_WalkInShower",
        "N2_Toilet",
        "N2_DressingWardrobe",
        "N2_CoveLightStrip",
      ]
    )
    XCTAssertEqual(session.cameraBookmarks.count, 3)
  }
}
