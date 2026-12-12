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

/// Phase G6 cross-platform verification of Science P0 bounded 3D grids
/// (`IsoSurfaceGeometry` / `VectorFieldGeometry`) and instanced atom identity
/// (`createMoleculeGroup` -> `EXT_mesh_gpu_instancing` + `instanceIds` picking) on iOS.
final class ScienceGridsAtomsG6Tests: XCTestCase {

  func testG6BoundedGridsAndInstancedAtomPicking() async throws {
    let script = """
      const n = 9;
      const vals = new Float32Array(n * n * n);
      for (let iz = 0; iz < n; iz++) {
        const z = -1 + (2 * iz) / (n - 1);
        for (let iy = 0; iy < n; iy++) {
          const y = -1 + (2 * iy) / (n - 1);
          for (let ix = 0; ix < n; ix++) {
            const x = -1 + (2 * ix) / (n - 1);
            vals[ix + n * (iy + n * iz)] = 0.36 - (x * x + y * y + z * z);
          }
        }
      }
      const isoGeom = new THREE.Science.IsoSurfaceGeometry({
        grid: { dims: [n, n, n], values: vals, bounds: 1.0, unit: 'e/A^3', range: [-1.0, 0.36] },
        isoLevel: 0,
        colormap: 'viridis',
        vertexColors: true,
      });
      const iso = new THREE.Mesh(isoGeom, new THREE.MeshStandardMaterial({ vertexColors: true }));
      iso.name = 'G6_GridIso';
      iso.userData = { unit: isoGeom.userData.unit, range: isoGeom.userData.range, colormap: isoGeom.userData.colormap };
      scene.add(iso);

      const vVals = new Float32Array(3 * 3 * 3 * 3);
      for (let i = 0; i < 27; i++) {
        vVals[i * 3] = 0;
        vVals[i * 3 + 1] = 1;
        vVals[i * 3 + 2] = 0;
      }
      const vf = new THREE.Mesh(
        new THREE.Science.VectorFieldGeometry({
          grid: { dims: [3, 3, 3], values: vVals, bounds: 0.8, unit: 'm/s' },
        }),
        new THREE.MeshStandardMaterial({ color: 0xf59e0b })
      );
      vf.name = 'G6_GridVectors';
      vf.position.set(1.8, 0, 0);
      scene.add(vf);

      const mol = THREE.Science.createMoleculeGroup({
        name: 'G6_Ligand',
        layer: 'ligand',
        atoms: [
          { id: 'A:LIG201:C1', element: 'C', position: [0, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C1', recordType: 'HETATM' },
          { id: 'A:LIG201:C2', element: 'C', position: [1.53, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C2', recordType: 'HETATM' },
          { id: 'A:LIG201:O1', element: 'O', position: [-0.48, 1.35, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O1', recordType: 'HETATM' },
        ],
        bonds: [[0, 1], [0, 2]],
        representations: ['ball-and-stick', 'space-filling'],
        scale: 0.1,
      });
      mol.position.set(-1.6, 0, 0);
      scene.add(mol);

      // 40-atom chain (> 32-element sanitizeSelectionExtrasJson cap) verifies full instanceIds picking.
      const chainAtoms = [];
      for (let i = 0; i < 40; i++) {
        chainAtoms.push({ id: `B:ALA${i + 1}:CA`, element: 'C', position: [i * 1.5, 0, 0] });
      }
      const chainMol = THREE.Science.createMoleculeGroup({
        name: 'G6_Chain40',
        atoms: chainAtoms,
        bonds: [],
        style: 'space-filling',
        scale: 0.05,
      });
      chainMol.position.set(0, -1.5, 0);
      scene.add(chainMol);
    """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    XCTAssertNotNil(session.nodeIndex(named: "G6_GridIso"))
    XCTAssertNotNil(session.nodeIndex(named: "G6_GridVectors"))
    XCTAssertNotNil(session.nodeIndex(named: "G6_Ligand"))

    let atomsNodeIdx = try XCTUnwrap(session.nodeIndex(named: "G6_Ligand_ball-and-stick_Atoms"))
    let hit0 = try XCTUnwrap(session.selectionDetail(forNode: atomsNodeIdx, instanceId: 0))
    XCTAssertEqual(hit0.instanceId, 0)
    XCTAssertEqual(hit0.instanceTag, "A:LIG201:C1")

    let hit2 = try XCTUnwrap(session.selectionDetail(forNode: atomsNodeIdx, instanceId: 2))
    XCTAssertEqual(hit2.instanceId, 2)
    XCTAssertEqual(hit2.instanceTag, "A:LIG201:O1")

    let chainAtomsIdx = try XCTUnwrap(session.nodeIndex(named: "G6_Chain40_space-filling_Atoms"))
    let hit39 = try XCTUnwrap(session.selectionDetail(forNode: chainAtomsIdx, instanceId: 39))
    XCTAssertEqual(hit39.instanceId, 39)
    XCTAssertEqual(hit39.instanceTag, "B:ALA40:CA")
  }
}
