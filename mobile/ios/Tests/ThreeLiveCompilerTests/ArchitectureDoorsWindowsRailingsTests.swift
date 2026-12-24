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

  func testP8aWallNetworkCoreUsabilityParity() async throws {
    let script = """
      const stucco = new THREE.MeshStandardMaterial({ color: 0xd6cfc4, roughness: 0.85 });
      const drywall = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.75 });
      const tile = new THREE.MeshStandardMaterial({ color: 0x94b8c8, roughness: 0.25 });
      const wood = new THREE.MeshStandardMaterial({ color: 0x8c5a32, roughness: 0.55 });
      const trim = new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.5 });
      const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });

      const net = THREE.Architecture.buildWallNetwork(
        {
          defaultHeight: 2.8,
          walls: [
            {
              id: 'ext_n', start: [0, 0], end: [5, 0], thickness: 0.3, align: 'left',
              frontMaterial: 'drywall', backMaterial: 'stucco', returnSplit: 0.5,
              openings: [{ id: 'oculus', shape: 'circle', x: -1.1, y: 1.0, radius: 0.5 }],
            },
            {
              id: 'ext_e', start: [5, 0], end: [5, 4], thickness: 0.2, align: 'left',
              frontMaterial: 'tile', backMaterial: 'stucco', returnMaterial: 'wood',
              openings: [{ id: 'ribbon', anchor: 'fill-clear', y: 1.0, height: 1.8 }],
            },
            {
              id: 'part_t', start: [2.5, 0.3], end: [2.5, 3.6], thickness: 0.12,
              materialKey: 'drywall',
              openings: [{ id: 'entry', anchor: 'clear-start', x: 0.4, y: 0, width: 0.9, height: 2.2 }],
            },
          ],
        },
        { stucco, drywall, tile, wood, trim }
      );
      net.name = 'P8a_WallNetGroup';
      net.children[0].name = 'P8a_WallNet';
      scene.add(net);

      const entry = net.userData.openings.entry;
      const entryFrame = net.userData.frames.entry_sill;
      const door = THREE.Architecture.createDoorGroup(
        { name: 'P8a_EntryDoor', width: entry.width, height: entry.height, frameDepth: entry.thickness, trimless: true },
        { frame: wood, leaf: drywall }
      );
      door.position.set(entryFrame.position[0], entryFrame.position[1], entryFrame.position[2]);
      door.rotation.y = entry.rotationY;
      scene.add(door);

      const oculus = net.userData.openings.oculus;
      const ocWin = THREE.Architecture.createWindowGroup(
        { name: 'P8a_OculusWin', style: 'round', width: oculus.width, height: oculus.height, frameDepth: oculus.thickness },
        { frame: trim, glass }
      );
      ocWin.position.set(oculus.position[0], oculus.position[1], oculus.position[2]);
      ocWin.rotation.y = oculus.rotationY;
      scene.add(ocWin);

      const ribbon = net.userData.openings.ribbon;
      const ribWin = THREE.Architecture.createWindowGroup(
        { name: 'P8a_RibbonWin', style: 'fixed', width: ribbon.width, height: ribbon.height, frameDepth: ribbon.thickness, sill: false },
        { frame: trim, glass }
      );
      ribWin.position.set(ribbon.position[0], ribbon.position[1], ribbon.position[2]);
      ribWin.rotation.y = ribbon.rotationY;
      scene.add(ribWin);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    let doorIdx = try XCTUnwrap(session.nodeIndex(named: "P8a_EntryDoor"))
    let doorPos = try XCTUnwrap(session.nodeTransform(at: doorIdx)).translation
    XCTAssertEqual(Double(doorPos.x), 2.5, accuracy: 1e-4)
    XCTAssertEqual(Double(doorPos.z), 1.15, accuracy: 1e-4, "T-junction face snap + clear-start entry frame")

    let ocIdx = try XCTUnwrap(session.nodeIndex(named: "P8a_OculusWin"))
    let ocPos = try XCTUnwrap(session.nodeTransform(at: ocIdx)).translation
    XCTAssertEqual(Double(ocPos.x), 1.4, accuracy: 1e-4)
    XCTAssertEqual(Double(ocPos.y), 1.0, accuracy: 1e-4)
    XCTAssertEqual(Double(ocPos.z), 0.15, accuracy: 1e-4)

    let ribIdx = try XCTUnwrap(session.nodeIndex(named: "P8a_RibbonWin"))
    let ribPos = try XCTUnwrap(session.nodeTransform(at: ribIdx)).translation
    XCTAssertEqual(Double(ribPos.x), 4.9, accuracy: 1e-4)
    XCTAssertEqual(Double(ribPos.z), 2.15, accuracy: 1e-4, "fill-clear ribbon window centered in aligned clear span")

    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any]
    )
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    let wnNode = try XCTUnwrap(nodes.first(where: { ($0["name"] as? String) == "P8a_WallNet" }))
    let wnMi = try XCTUnwrap(wnNode["mesh"] as? Int)
    let wnPrims = try XCTUnwrap(meshes[wnMi]["primitives"] as? [[String: Any]])
    XCTAssertEqual(wnPrims.count, 5, "named material map must produce 5 distinct primitives")

    var minZ = Double.infinity
    var maxX = -Double.infinity
    var totalVerts = 0
    var seenAcc = Set<Int>()
    for pr in wnPrims {
      let attrs = try XCTUnwrap(pr["attributes"] as? [String: Any])
      let ai = try XCTUnwrap(attrs["POSITION"] as? Int)
      let acc = accs[ai]
      if let lo = acc["min"] as? [NSNumber], lo.count >= 3 { minZ = min(minZ, lo[2].doubleValue) }
      if let hi = acc["max"] as? [NSNumber], hi.count >= 3 { maxX = max(maxX, hi[0].doubleValue) }
      if seenAcc.insert(ai).inserted {
        totalVerts += (acc["count"] as? NSNumber)?.intValue ?? 0
      }
    }
    XCTAssertEqual(minZ, 0.0, accuracy: 1e-4, "align:left north outer face sits at z=0")
    XCTAssertEqual(maxX, 5.0, accuracy: 1e-4, "align:left east outer face sits at x=5")
    XCTAssertGreaterThan(totalVerts, 600, "64-segment circular opening with returnSplit barrel")
  }

  func testP8bWallNetworkHubsAndProfilesParity() async throws {
    let script = """
      const stucco = new THREE.MeshStandardMaterial({ color: 0xd6cfc4, roughness: 0.85 });
      const drywall = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.75 });
      const stone = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.9 });
      const wood = new THREE.MeshStandardMaterial({ color: 0x8c5a32, roughness: 0.55 });
      const trim = new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.5 });
      const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });

      const net = THREE.Architecture.buildWallNetwork(
        {
          defaultHeight: 2.8,
          defaultThickness: 0.2,
          walls: [
            {
              id: 'gable_n', start: [0, 0], end: [6, 0],
              topYProfile: [[0, 2.8], [0.5, 4.4], [1, 2.8]],
              frontMaterial: 'drywall', backMaterial: 'stucco', returnMaterial: 'wood',
              openings: [{ id: 'apex_oculus', shape: 'circle', x: 0, y: 2.8, radius: 0.45 }],
            },
            {
              id: 'side_w', start: [0, 0], end: [0, 4],
              frontMaterial: 'stucco', backMaterial: 'drywall',
            },
            {
              id: 'south', start: [0, 4], end: [6, 4],
              frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
              openings: [{ id: 'cw_s', wrapCorner: 'end', width: 1.5, y: 0.9, height: 1.4 }],
            },
            {
              id: 'east', start: [6, 4], end: [6, 0],
              frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
              openings: [{ id: 'cw_e', wrapCorner: 'start', width: 1.1, y: 0.9, height: 1.4 }],
            },
            {
              id: 'retain_w', start: [0, 4], end: [-4, 4], thickness: 0.24,
              baseYProfile: [[0, 0], [1, -1.5]], height: 2.8,
              materialKey: 'stone', returnMaterial: 'wood',
              openings: [{ id: 'ret_win', x: 0, y: 0.9, width: 1.0, height: 1.1 }],
            },
          ],
        },
        { stucco, drywall, stone, wood, trim }
      );
      net.name = 'P8b_WallNetGroup';
      net.children[0].name = 'P8b_WallNet';
      scene.add(net);

      const cws = net.userData.openings.cw_s;
      const cwe = net.userData.openings.cw_e;
      const c90W = cws.width + cws.thickness * 0.5;
      const c90R = cwe.width + cwe.thickness * 0.5;
      const cornerWin = THREE.Architecture.createWindowGroup(
        { name: 'P8b_CornerWin', style: 'corner-90', width: c90W, returnWidth: c90R, height: cws.height, frameDepth: cws.thickness, sill: false },
        { frame: trim, glass }
      );
      cornerWin.position.set(cws.cornerHub[0] - c90W * 0.5, cws.sill, cws.cornerHub[1]);
      scene.add(cornerWin);

      const oc = net.userData.openings.apex_oculus;
      const ocWin = THREE.Architecture.createWindowGroup(
        { name: 'P8b_GableOculus', style: 'round', width: oc.width, height: oc.height, frameDepth: oc.thickness },
        { frame: trim, glass }
      );
      ocWin.position.set(oc.position[0], oc.position[1], oc.position[2]);
      ocWin.rotation.y = oc.rotationY;
      scene.add(ocWin);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    let cwIdx = try XCTUnwrap(session.nodeIndex(named: "P8b_CornerWin"))
    let cwPos = try XCTUnwrap(session.nodeTransform(at: cwIdx)).translation
    XCTAssertEqual(Double(cwPos.x), 5.2, accuracy: 1e-4)
    XCTAssertEqual(Double(cwPos.y), 0.9, accuracy: 1e-4)
    XCTAssertEqual(Double(cwPos.z), 4.0, accuracy: 1e-4, "corner-90 window aligned to wrapped L-hub")

    let ocIdx = try XCTUnwrap(session.nodeIndex(named: "P8b_GableOculus"))
    let ocPos = try XCTUnwrap(session.nodeTransform(at: ocIdx)).translation
    XCTAssertEqual(Double(ocPos.x), 3.0, accuracy: 1e-4)
    XCTAssertEqual(Double(ocPos.y), 2.8, accuracy: 1e-4)
    XCTAssertEqual(Double(ocPos.z), 0.0, accuracy: 1e-4, "circular oculus centered under gable apex")

    let jsonLen = Int(glb.subdata(in: 12..<16).withUnsafeBytes { $0.load(as: UInt32.self) })
    let gltf = try XCTUnwrap(
      JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jsonLen))) as? [String: Any]
    )
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    let wnNode = try XCTUnwrap(nodes.first(where: { ($0["name"] as? String) == "P8b_WallNet" }))
    let wnMi = try XCTUnwrap(wnNode["mesh"] as? Int)
    let wnPrims = try XCTUnwrap(meshes[wnMi]["primitives"] as? [[String: Any]])
    XCTAssertEqual(wnPrims.count, 5, "named material map must produce 5 distinct primitives")

    var minX = Double.infinity
    var maxX = -Double.infinity
    var minY = Double.infinity
    var maxY = -Double.infinity
    var minZ = Double.infinity
    var maxZ = -Double.infinity
    var totalVerts = 0
    var seenAcc = Set<Int>()
    for pr in wnPrims {
      let attrs = try XCTUnwrap(pr["attributes"] as? [String: Any])
      let ai = try XCTUnwrap(attrs["POSITION"] as? Int)
      let acc = accs[ai]
      if let lo = acc["min"] as? [NSNumber], lo.count >= 3 {
        minX = min(minX, lo[0].doubleValue)
        minY = min(minY, lo[1].doubleValue)
        minZ = min(minZ, lo[2].doubleValue)
      }
      if let hi = acc["max"] as? [NSNumber], hi.count >= 3 {
        maxX = max(maxX, hi[0].doubleValue)
        maxY = max(maxY, hi[1].doubleValue)
        maxZ = max(maxZ, hi[2].doubleValue)
      }
      if seenAcc.insert(ai).inserted {
        totalVerts += (acc["count"] as? NSNumber)?.intValue ?? 0
      }
    }
    XCTAssertEqual(minY, -1.5, accuracy: 1e-4, "sloped baseYProfile retaining leg reaches y=-1.5")
    XCTAssertEqual(maxY, 4.4, accuracy: 1e-4, "gable topYProfile apex reaches y=4.4")
    XCTAssertEqual(minX, -4.0, accuracy: 1e-4)
    XCTAssertEqual(maxX, 6.1, accuracy: 1e-4)
    XCTAssertEqual(minZ, -0.1, accuracy: 1e-4)
    XCTAssertEqual(maxZ, 4.12, accuracy: 1e-4)
    XCTAssertGreaterThan(totalVerts, 800, "gable oculus + wrapCorner + sloped retaining unique verts")
  }

  func testCheckPocketCavityAndSplitGlassShadowFreeParity() async throws {
    let script = """
      const chk = THREE.Architecture.checkPocketCavity({
        name: 'IosPocket',
        wallStart: [0, 0],
        wallEnd: [4, 0],
        slideToward: '+X',
        openingDistFromStart: 1.0,
        openingWidth: 0.85,
        wallThickness: 0.14,
      });
      if (!chk.ok || chk.slideSide !== 'right') { throw new Error('checkPocketCavity failed'); }
      const frameMat = new THREE.MeshStandardMaterial({ color: 0x22262b });
      const glassMat = new THREE.MeshStandardMaterial({ color: 0xcfe4f0, transparent: true, opacity: 0.25 });
      const win = THREE.Architecture.createWindowGroup(
        { name: 'IosWin', style: 'picture', width: 1.6, height: 1.4 },
        [frameMat, glassMat]
      );
      win.castShadow = true;
      scene.add(win);
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let frameIdx = try XCTUnwrap(session.nodeIndex(named: "IosWin_frame"))
    let glassIdx = try XCTUnwrap(session.nodeIndex(named: "IosWin_frame_glass"))
    XCTAssertFalse(session.isGlassNode(at: frameIdx), "opaque frame should not be classified as glass")
    XCTAssertTrue(session.castsShadow(at: frameIdx), "opaque frame should still cast shadows")
    XCTAssertTrue(session.isGlassNode(at: glassIdx), "split glass child must be pure glass")
    XCTAssertFalse(session.castsShadow(at: glassIdx), "split glass child must not cast shadows even under castShadow=true parent")
    XCTAssertFalse(session.receivesShadow(at: glassIdx), "split glass child must not receive shadows")
  }
}
