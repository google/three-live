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

/// Cross-platform `AssetResolver` multi-node splicing tests using the vendored glTF fixtures in
/// `evals/assets/` (articulated robot arm, multi-layer PCB), plus Science ribbon / instanced
/// HETATM picking, inspected via `XRLiveRuntimeSession` and `LayersController` on iOS / visionOS.
final class AssetSplicingFixturesTests: XCTestCase {

  private static var repoRoot: URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent() // ThreeLiveCompilerTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // mobile
      .deletingLastPathComponent() // repo root
  }

  private func resolveRepoResource(_ subpath: String, _ filename: String) -> URL {
    let spmURL = Self.repoRoot
      .appendingPathComponent(subpath)
      .appendingPathComponent(filename)
    var candidates: [URL] = [spmURL]
    if let resourceURL = Bundle(for: Self.self).resourceURL {
      candidates.append(resourceURL.appendingPathComponent(subpath).appendingPathComponent(filename))
      candidates.append(resourceURL.appendingPathComponent(filename))
    }
    return candidates.first { FileManager.default.fileExists(atPath: $0.path) } ?? spmURL
  }

  private func loadFixture(_ filename: String) throws -> String {
    return try String(contentsOf: resolveRepoResource("evals/fixtures", filename), encoding: .utf8)
  }

  private func loadAsset(_ filename: String) throws -> Data {
    return try Data(contentsOf: resolveRepoResource("evals/assets", filename))
  }

  func testRobotArmGlbSplicedIntoFixtureI2() async throws {
    let script = try loadFixture("i2_conveyor_cell.js")
    let baseGlb = try await ThreeCompiler.compile(script)
    let urdfGlb = try loadAsset("urdf-6dof-arm.glb")

    let res = AssetResolver.resolve(sceneGlb: baseGlb) { id, _ in
      id == "urdf-6dof-arm" ? urdfGlb : nil
    }
    XCTAssertEqual(res.resolved.count, 1)
    XCTAssertTrue(res.diagnostics.isEmpty, "Unexpected diagnostics: \(res.diagnostics)")

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: res.glb))
    session.start()

    let j1Idx = try XCTUnwrap(session.nodeIndex(named: "j1_base_yaw"))
    let j8Idx = try XCTUnwrap(session.nodeIndex(named: "j8_gripper_right"))
    XCTAssertEqual(session.explicitLayer(at: j1Idx), "robotics")
    XCTAssertNotNil(session.nodeExtras(at: j1Idx)?["urdfJoint"])
    XCTAssertNotNil(session.nodeExtras(at: j8Idx)?["urdfJoint"])
    XCTAssertNotNil(session.nodeIndex(named: "I2_GuardGate"))
  }

  func testPcbGlbSplicedWithLayerIsolation() async throws {
    let script = """
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.01, 0.08), new THREE.MeshStandardMaterial());
      base.name = 'EnclosureBase';
      scene.add(base);
      const board = new THREE.Group();
      board.name = 'TscircuitBoard';
      board.userData.asset = { id: 'tscircuit-mcu-board' };
      scene.add(board);
      """
    let baseGlb = try await ThreeCompiler.compile(script)
    let pcbGlb = try loadAsset("tscircuit-mcu-board.glb")

    let res = AssetResolver.resolve(sceneGlb: baseGlb) { id, _ in
      id == "tscircuit-mcu-board" ? pcbGlb : nil
    }
    XCTAssertEqual(res.resolved.count, 1)
    XCTAssertTrue(res.diagnostics.isEmpty, "Unexpected diagnostics: \(res.diagnostics)")

    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: res.glb))
    session.start()

    let compU1 = try XCTUnwrap(session.nodeIndex(named: "Comp_U1"))
    let compJ1 = try XCTUnwrap(session.nodeIndex(named: "Comp_J1"))
    let traceSck = try XCTUnwrap(session.nodeIndex(named: "Trace_SPI_SCK_0"))
    let pourGnd = try XCTUnwrap(session.nodeIndex(named: "Pour_B.Cu_GND"))
    let silkJ1 = try XCTUnwrap(session.nodeIndex(named: "Silk_J1_SPI"))

    XCTAssertEqual(session.nodeExtras(at: compU1)?["designator"] as? String, "U1")
    XCTAssertEqual(session.nodeExtras(at: compJ1)?["designator"] as? String, "J1")
    XCTAssertEqual(session.nodeExtras(at: traceSck)?["net"] as? String, "SPI_SCK")
    XCTAssertEqual(session.explicitLayer(at: traceSck), "F.Cu")
    XCTAssertEqual(session.explicitLayer(at: pourGnd), "B.Cu")
    XCTAssertEqual(session.explicitLayer(at: silkJ1), "F.SilkS")

    // Verify LayersController isolates copper layers cleanly
    let layers = LayersController(session: session)
    layers.soloLayer("F.Cu")
    XCTAssertTrue(session.isNodeVisible(at: traceSck))
    XCTAssertFalse(session.isNodeVisible(at: pourGnd))
    layers.soloLayer("B.Cu")
    XCTAssertTrue(session.isNodeVisible(at: pourGnd))
    XCTAssertFalse(session.isNodeVisible(at: traceSck))
    layers.soloLayer(nil)
  }

  func testScienceRibbonAndHetatmInstancedPicking() async throws {
    let script = """
      const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.15, roughness: 0.42 });
      const ligandMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.1, roughness: 0.35 });
      const ribbon_A = new THREE.Mesh(
        new THREE.Science.RibbonGeometry({
          points: [
            [-7.5,0,0],[-4.5,2.3,0],[-3,-0.4,2.265],[-1.5,-2.161,-0.787],[0,1.15,-1.992],
            [1.5,1.762,1.478],[3,-1.762,1.478],[4.5,-1.15,-1.992],[6,2.161,-0.787],[7.5,0.4,2.265],
            [9,-2.3,0],[10.8,-2.6,-2.6],[11.6,-0.8,-5.4],[9.8,1.4,-6.8],[6.6,2.2,-6.4],
            [3.4,1.4,-6.8],[0.2,2.2,-6.4],[-3,1.4,-6.8],[-6.2,2.2,-6.4],[-9.4,1.4,-6.8],
            [-11.8,0.2,-5.2],[-13.2,-1.4,-3]
          ],
          spans: [
            { from: 0, to: 0, kind: 'coil' },
            { from: 1, to: 10, kind: 'helix' },
            { from: 11, to: 13, kind: 'coil' },
            { from: 14, to: 19, kind: 'sheet' },
            { from: 20, to: 21, kind: 'coil' }
          ],
          scale: 0.1,
          colorScheme: 'secondary'
        }),
        ribbonMat
      );
      ribbon_A.name = 'PDB_Ribbon_A';
      ribbon_A.userData = { layer: 'ribbon', chain: 'A', structureId: '7TL1', residueCount: 22 };
      scene.add(ribbon_A);

      const ligand_0 = THREE.Science.createMoleculeGroup({
        name: 'PDB_Ligand_LIG_201',
        layer: 'ligand',
        style: 'ball-and-stick',
        atoms: [
          { id: 'A:LIG201:P1', element: 'P', position: [2, 0.6, -3.6], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'P1', recordType: 'HETATM' },
          { id: 'A:LIG201:O1', element: 'O', position: [2, 2.08, -3.6], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O1', recordType: 'HETATM' },
          { id: 'A:LIG201:O2', element: 'O', position: [0.58, 0.08, -3.6], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O2', recordType: 'HETATM' },
          { id: 'A:LIG201:O3', element: 'O', position: [2.72, 0.08, -2.38], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O3', recordType: 'HETATM' },
          { id: 'A:LIG201:O4', element: 'O', position: [2.72, 0.08, -4.84], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O4', recordType: 'HETATM' },
          { id: 'A:LIG201:C1', element: 'C', position: [4.16, 0.08, -4.84], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C1', recordType: 'HETATM' },
          { id: 'A:LIG201:C2', element: 'C', position: [4.72, 1.48, -4.84], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C2', recordType: 'HETATM' },
          { id: 'A:LIG201:N1', element: 'N', position: [6.18, 1.48, -4.84], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'N1', recordType: 'HETATM' }
        ],
        bonds: [[0,1],[0,2],[0,3],[0,4],[4,5],[5,6],[6,7]],
        scale: 0.1,
        sphereSegments: 10
      }, { atom: ligandMat, bond: ligandMat });
      scene.add(ligand_0);
    """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    XCTAssertNotNil(session.nodeIndex(named: "PDB_Ribbon_A"))
    let atomsIdx = try XCTUnwrap(session.nodeIndex(named: "PDB_Ligand_LIG_201_ball-and-stick_Atoms"))
    let hit0 = try XCTUnwrap(session.selectionDetail(forNode: atomsIdx, instanceId: 0))
    XCTAssertEqual(hit0.instanceTag, "A:LIG201:P1")
    let hit7 = try XCTUnwrap(session.selectionDetail(forNode: atomsIdx, instanceId: 7))
    XCTAssertEqual(hit7.instanceTag, "A:LIG201:N1")
  }
}
