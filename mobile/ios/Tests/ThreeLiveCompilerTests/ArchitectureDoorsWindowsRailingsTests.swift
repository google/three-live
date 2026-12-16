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

/// iOS parity for the `kit-architecture` additions: 3-panel `bypass` closet rig (per-panel
/// `KHR_interactivity` slides), trimless pocket door with return grille, clad two-finish casement
/// rig, `round` / `corner-90` windows, polyline `cable` railing, and recessed cove / linear channel
/// housings with their ceiling `cutout` rect.
final class ArchitectureDoorsWindowsRailingsTests: XCTestCase {

  private func advance(_ session: XRLiveRuntimeSession, seconds: Double) {
    var remaining = seconds
    while remaining > 1e-6 {
      let dt = min(0.1, remaining)
      session.step(dt: dt)
      remaining -= dt
    }
  }

  func testBypassClosetTrimlessCladWindowsCableRailAndCoves() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
      const metal = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });
      const closet = THREE.Architecture.createDoorGroup(
        { name: 'PR2_Closet', operation: 'bypass', leaves: 3, width: 2.4, trimless: true },
        [mat, mat, metal]
      );
      scene.add(closet);
      const pocketGeo = new THREE.Architecture.DoorGeometry({ operation: 'pocket', trimless: true, returnGrille: true });
      const pocket = new THREE.Mesh(
        pocketGeo,
        THREE.Architecture.materials(pocketGeo, { frame: mat, hardware: metal })
      );
      pocket.name = 'PR2_TrimlessPocket';
      pocket.position.set(3, 0, 0);
      scene.add(pocket);
      const clad = THREE.Architecture.createWindowGroup(
        { name: 'PR2_CladCasement', style: 'casement' },
        { extFrame: metal, intFrame: mat }
      );
      clad.position.set(-3, 0.9, 0);
      scene.add(clad);
      const oculus = new THREE.Mesh(new THREE.Architecture.WindowGeometry({ style: 'round', width: 0.8 }), [mat, mat]);
      oculus.name = 'PR2_Oculus';
      oculus.position.set(-3, 2.6, 0);
      scene.add(oculus);
      const corner = new THREE.Mesh(
        new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0 }),
        [metal, mat]
      );
      corner.name = 'PR2_CornerWindow';
      corner.position.set(5, 0.9, 0);
      scene.add(corner);
      const rail = new THREE.Mesh(
        new THREE.Architecture.RailingGeometry({ style: 'cable', path: [[0, 0, 0], [2.6, 1.6, 0], [3.6, 1.6, 0]] }),
        metal
      );
      rail.name = 'PR2_CableRail';
      rail.position.set(0, 0, 2);
      scene.add(rail);
      const cove = THREE.Architecture.createRecessedCove({ profile: 'shelf', length: 2 });
      const coveMesh = new THREE.Mesh(cove, [mat, mat]);
      coveMesh.name = 'PR2_Cove';
      coveMesh.position.set(0, 2.7, -1.5);
      coveMesh.userData.cutout = cove.userData.cutout;
      scene.add(coveMesh);
      const chan = THREE.Architecture.createRecessedLinearChannel({ length: 1.2 });
      const chanMesh = new THREE.Mesh(chan, [metal, mat]);
      chanMesh.name = 'PR2_LinearChannel';
      chanMesh.position.set(2, 2.7, -1.5);
      chanMesh.userData.cutout = chan.userData.cutout;
      scene.add(chanMesh);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    for expected in [
      "PR2_Closet", "PR2_Closet_frame", "PR2_Closet_leaf0", "PR2_Closet_leaf1", "PR2_Closet_leaf2",
      "PR2_TrimlessPocket", "PR2_CladCasement_frame", "PR2_CladCasement_sash0", "PR2_Oculus",
      "PR2_CornerWindow", "PR2_CableRail", "PR2_Cove", "PR2_LinearChannel",
    ] {
      XCTAssertNotNil(session.nodeIndex(named: expected), "Missing expected node \(expected)")
    }

    // Every bypass panel slides on its own track when selected.
    for i in 0..<3 {
      let panel = try XCTUnwrap(session.nodeIndex(named: "PR2_Closet_leaf\(i)"))
      let before = try XCTUnwrap(session.nodeTransform(at: panel)).translation
      session.dispatchSelect(nodeIndex: panel)
      advance(session, seconds: 0.8)
      let after = try XCTUnwrap(session.nodeTransform(at: panel)).translation
      XCTAssertGreaterThan(abs(after.x - before.x), 0.5, "Selecting PR2_Closet_leaf\(i) should slide the bypass panel")
      XCTAssertLessThan(abs(after.z - before.z), 1e-4)
    }

    // Recessed housings carry their ceiling cutout rect.
    let coveIdx = try XCTUnwrap(session.nodeIndex(named: "PR2_Cove"))
    let cutout = try XCTUnwrap(session.nodeExtras(at: coveIdx)?["cutout"] as? [String: Any])
    XCTAssertEqual(cutout["shape"] as? String, "rect")
    XCTAssertEqual((cutout["width"] as? NSNumber)?.doubleValue ?? 0, 2.0, accuracy: 1e-6)
  }

  func testFlushPocketTrackRevealAndGolaCabinetParity() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
      const blackHw = new THREE.MeshStandardMaterial({ color: 0x18181b, metalness: 0.85, roughness: 0.35 });
      const closet = THREE.Architecture.createDoorGroup(
        { name: 'PR2_Closet', operation: 'bypass', leaves: 2, width: 1.8, trimless: true },
        { frame: mat, leaf: mat, hardware: blackHw }
      );
      scene.add(closet);
      const flushPocket = THREE.Architecture.createDoorGroup(
        { name: 'PR2_FlushPocket', operation: 'pocket', width: 0.9144, pocketRecess: 'flush', trimless: true },
        { frame: mat, leaf: mat, hardware: blackHw }
      );
      flushPocket.position.set(2.5, 0, 0);
      scene.add(flushPocket);
      const golaGeo = new THREE.Interior.CabinetGeometry({ type: 'base', width: 0.9, doorStyle: 'gola', hardware: 'none' });
      const golaCab = new THREE.Mesh(
        golaGeo,
        THREE.Interior.materials(golaGeo, { cabinet_front: 'matte-white', hardware: 'matte-black' })
      );
      golaCab.name = 'PR2_GolaCab';
      golaCab.position.set(-2.5, 0, 0);
      scene.add(golaCab);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    // Flush pocket door slides the full leaf width (~0.9104m) rather than 88% proud (~0.801m).
    let fpLeaf = try XCTUnwrap(session.nodeIndex(named: "PR2_FlushPocket_leaf0"))
    let fpBefore = try XCTUnwrap(session.nodeTransform(at: fpLeaf)).translation
    session.dispatchSelect(nodeIndex: fpLeaf)
    advance(session, seconds: 0.8)
    let fpAfter = try XCTUnwrap(session.nodeTransform(at: fpLeaf)).translation
    XCTAssertGreaterThan(abs(fpAfter.x - fpBefore.x), 0.89, "Flush pocket leaf should retract full width")

    // Verify PR2_Closet_frame emits 2 primitives (frame + satin clear aluminum track),
    // PR2_FlushPocket_frame emits 2 primitives (frame + trimless reveal), and PR2_GolaCab has no matte-black bleed.
    if let jsonLen = glb.count >= 20 ? Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) }) : nil,
       glb.count >= 20 + jsonLen,
       let gltf = try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any],
       let nodes = gltf["nodes"] as? [[String: Any]],
       let meshes = gltf["meshes"] as? [[String: Any]],
       let mats = gltf["materials"] as? [[String: Any]],
       let closetFrame = nodes.first(where: { ($0["name"] as? String) == "PR2_Closet_frame" }),
       let cfIdx = closetFrame["mesh"] as? Int,
       let cfPrims = meshes[cfIdx]["primitives"] as? [[String: Any]],
       let fpFrame = nodes.first(where: { ($0["name"] as? String) == "PR2_FlushPocket_frame" }),
       let fpIdx = fpFrame["mesh"] as? Int,
       let fpPrims = meshes[fpIdx]["primitives"] as? [[String: Any]],
       let golaNode = nodes.first(where: { ($0["name"] as? String) == "PR2_GolaCab" }),
       let golaIdx = golaNode["mesh"] as? Int,
       let golaPrims = meshes[golaIdx]["primitives"] as? [[String: Any]] {
      XCTAssertEqual(cfPrims.count, 2, "PR2_Closet_frame should emit 2 primitives (frame + satin track)")
      XCTAssertEqual(fpPrims.count, 2, "PR2_FlushPocket_frame should emit 2 primitives (frame + trimless reveal)")
      if let trackMatIdx = cfPrims[1]["material"] as? Int, trackMatIdx < mats.count,
         let pbr = mats[trackMatIdx]["pbrMetallicRoughness"] as? [String: Any],
         let baseColor = pbr["baseColorFactor"] as? [NSNumber], let r = baseColor.first?.doubleValue {
        let met = (pbr["metallicFactor"] as? NSNumber)?.doubleValue ?? 1.0
        XCTAssertLessThanOrEqual(met, 0.35, "Bypass track should default to low-metalness satin clear aluminum")
        XCTAssertGreaterThan(r, 0.45, "Bypass track should default to bright clear aluminum")
      } else {
        XCTFail("Unable to inspect PR2_Closet_frame track PBR material")
      }
      for prim in golaPrims {
        if let mi = prim["material"] as? Int, mi < mats.count,
           let pbr = mats[mi]["pbrMetallicRoughness"] as? [String: Any],
           let baseColor = pbr["baseColorFactor"] as? [NSNumber], let r = baseColor.first?.doubleValue {
          XCTAssertGreaterThan(r, 0.12, "PR2_GolaCab reveal channel must not inherit matte-black hardware")
        }
      }
    } else {
      XCTFail("Unable to inspect PR2_Closet_frame / PR2_FlushPocket_frame / PR2_GolaCab primitives in GLB")
    }
  }

  func testP7aDoorAndWindowFramingOptionsParity() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
      const dark = new THREE.MeshStandardMaterial({ color: 0x262626, roughness: 0.45 });
      const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });
      scene.add(THREE.Architecture.createDoorGroup(
        { name: 'P7a_BypassRec', operation: 'bypass', leaves: 2, width: 1.8, height: 2.4, trimless: true, recessedTrack: true, grainDirection: 'vertical' },
        { frame: mat, leaf: mat }
      ));
      const pocket = THREE.Architecture.createDoorGroup(
        { name: 'P7a_Pocket', operation: 'pocket', width: 0.9, height: 2.4, trimless: true },
        { frame: mat, leaf: mat }
      );
      pocket.position.set(3, 0, 0);
      scene.add(pocket);
      const cornerButt = new THREE.Mesh(
        new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0, height: 1.8 }),
        [dark, glass]
      );
      cornerButt.name = 'P7a_CornerButt';
      cornerButt.position.set(-2, 0, 0);
      scene.add(cornerButt);
      const cornerPost = new THREE.Mesh(
        new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0, height: 1.8, cornerPostWidth: 0.1 }),
        [dark, glass]
      );
      cornerPost.name = 'P7a_CornerPost';
      cornerPost.position.set(-4, 0, 0);
      scene.add(cornerPost);
      const flushWin = THREE.Architecture.createWindowGroup(
        { name: 'P7a_FlushCasement', style: 'casement', width: 1.0, height: 1.4, frameDepth: 0.1, wallDepth: 0.3, casing: true, sill: true, interiorFrame: 'flush-return', recess: -0.06 },
        { frame: dark, glass }
      );
      flushWin.position.set(0, 0.9, -2);
      scene.add(flushWin);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    let sashIdx = try XCTUnwrap(session.nodeIndex(named: "P7a_FlushCasement_sash0"))
    let sashPos = try XCTUnwrap(session.nodeTransform(at: sashIdx)).translation
    XCTAssertGreaterThan(sashPos.z, 0.06, "recess=-0.06 shifts casement sash pivot toward +Z")

    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any]
    )
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    func posAcc(_ name: String) throws -> [String: Any] {
      let n = try XCTUnwrap(nodes.first(where: { ($0["name"] as? String) == name }))
      let mi = try XCTUnwrap(n["mesh"] as? Int)
      let prims = try XCTUnwrap(meshes[mi]["primitives"] as? [[String: Any]])
      let attrs = try XCTUnwrap(prims[0]["attributes"] as? [String: Any])
      let ai = try XCTUnwrap(attrs["POSITION"] as? Int)
      return accs[ai]
    }
    let byMaxY = ((try posAcc("P7a_BypassRec_leaf0_mesh")["max"] as? [NSNumber])?[1])?.doubleValue ?? 0
    let pkMaxY = ((try posAcc("P7a_Pocket_leaf0_mesh")["max"] as? [NSNumber])?[1])?.doubleValue ?? -1
    XCTAssertEqual(byMaxY, pkMaxY, accuracy: 1e-4, "recessedTrack bypass leaf aligns with pocket door")
    let flushMinZ = ((try posAcc("P7a_FlushCasement_frame")["min"] as? [NSNumber])?[2])?.doubleValue ?? -1
    XCTAssertGreaterThanOrEqual(flushMinZ, 0.01 - 1e-4, "flush-return omits interior frame/casing/sill overhang")
    let buttCount = (try posAcc("P7a_CornerButt")["count"] as? NSNumber)?.intValue ?? 0
    let postCount = (try posAcc("P7a_CornerPost")["count"] as? NSNumber)?.intValue ?? 0
    XCTAssertGreaterThan(postCount, buttCount, "cornerPostWidth must add corner post geometry")
  }
}
