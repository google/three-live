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

import Foundation
import ThreeLiveCompiler
import ThreeLiveRuntime
import XCTest

/// P2b cross-platform parity test verifying compile-time world-space metric
/// `TEXCOORD_0` projection (`uvSpace: 'world-metric'`, `tileSizeMeters`),
/// welded-corner seam splitting, rotated isotropic texel density, instanced
/// local-scaled projection, and multi-material group isolation in the shared
/// iOS `ThreeCompiler` + `XRLiveRuntimeSession` stack.
final class WorldMetricUvParityTests: XCTestCase {
  private func parseGlb(_ glb: Data) throws -> ([String: Any], Int) {
    guard glb.count >= 28 else {
      XCTFail("GLB too short: \(glb.count) bytes")
      throw NSError(domain: "WorldMetricUvParityTests", code: 1)
    }
    let jsonLen = glb.withUnsafeBytes { raw in
      Int(raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian)
    }
    let binStart = 20 + jsonLen + 8
    guard binStart <= glb.count else {
      XCTFail("GLB JSON chunk out of bounds: \(jsonLen) / \(glb.count)")
      throw NSError(domain: "WorldMetricUvParityTests", code: 2)
    }
    let jsonRange = (glb.startIndex + 20)..<(glb.startIndex + 20 + jsonLen)
    let gltf = try XCTUnwrap(
      JSONSerialization.jsonObject(with: glb.subdata(in: jsonRange)) as? [String: Any]
    )
    return (gltf, binStart)
  }

  private func readFloats(
    _ gltf: [String: Any], _ glb: Data, binStart: Int, accessor accIdx: Int, comps: Int
  ) throws -> [Float] {
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    let bvs = try XCTUnwrap(gltf["bufferViews"] as? [[String: Any]])
    let acc = accs[accIdx]
    XCTAssertEqual(acc["componentType"] as? Int, 5126)
    let bv = bvs[try XCTUnwrap(acc["bufferView"] as? Int)]
    let off = binStart + ((bv["byteOffset"] as? Int) ?? 0) + ((acc["byteOffset"] as? Int) ?? 0)
    let n = try XCTUnwrap(acc["count"] as? Int) * comps
    return glb.withUnsafeBytes { raw in
      (0..<n).map { i in
        Float(bitPattern: raw.loadUnaligned(fromByteOffset: off + i * 4, as: UInt32.self).littleEndian)
      }
    }
  }

  private func readU16(
    _ gltf: [String: Any], _ glb: Data, binStart: Int, accessor accIdx: Int
  ) throws -> [Int] {
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    let bvs = try XCTUnwrap(gltf["bufferViews"] as? [[String: Any]])
    let acc = accs[accIdx]
    let ct = try XCTUnwrap(acc["componentType"] as? Int)
    let bv = bvs[try XCTUnwrap(acc["bufferView"] as? Int)]
    let off = binStart + ((bv["byteOffset"] as? Int) ?? 0) + ((acc["byteOffset"] as? Int) ?? 0)
    let n = try XCTUnwrap(acc["count"] as? Int)
    return glb.withUnsafeBytes { raw in
      switch ct {
      case 5121:
        return (0..<n).map { i in
          Int(raw.loadUnaligned(fromByteOffset: off + i, as: UInt8.self))
        }
      case 5123:
        return (0..<n).map { i in
          Int(raw.loadUnaligned(fromByteOffset: off + i * 2, as: UInt16.self).littleEndian)
        }
      case 5125:
        return (0..<n).map { i in
          Int(raw.loadUnaligned(fromByteOffset: off + i * 4, as: UInt32.self).littleEndian)
        }
      default:
        XCTFail("Unexpected index componentType: \(ct)")
        return []
      }
    }
  }

  func testWorldMetricUvSeamSplitAndIsotropicDensity() async throws {
    let script = """
      function makeWeldedBox(w, h, d, withUv) {
        const hw = w / 2, hh = h / 2, hd = d / 2;
        const pos = new Float32Array([
          -hw,-hh,-hd,  hw,-hh,-hd,  hw,hh,-hd, -hw,hh,-hd,
          -hw,-hh, hd,  hw,-hh, hd,  hw,hh, hd, -hw,hh, hd,
        ]);
        const idx = new Uint16Array([
          4,5,6, 4,6,7,  1,0,3, 1,3,2,
          5,1,2, 5,2,6,  0,4,7, 0,7,3,
          7,6,2, 7,2,3,  0,1,5, 0,5,4,
        ]);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        if (withUv) {
          const u = new Float32Array(16);
          for (let i = 0; i < 8; i++) { u[i * 2] = i * 0.1; u[i * 2 + 1] = 1 - i * 0.1; }
          g.setAttribute('uv', new THREE.BufferAttribute(u, 2));
        }
        return g;
      }
      const mat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1 });
      const welded = new THREE.Mesh(makeWeldedBox(4, 2, 1, false), mat);
      welded.name = 'Welded4x2';
      welded.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
      scene.add(welded);

      const rot45 = new THREE.Mesh(makeWeldedBox(4, 2, 1, false), mat);
      rot45.name = 'Rot45Box';
      rot45.rotation.y = Math.PI / 4;
      rot45.position.set(0, 1, -4);
      rot45.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
      scene.add(rot45);

      const inst = new THREE.InstancedMesh(makeWeldedBox(1, 1, 1, false), mat, 2);
      inst.name = 'InstBox';
      inst.position.set(50, 20, 10);
      inst.scale.set(3, 2, 1);
      inst.setMatrixAt(0, new THREE.Matrix4());
      inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 0));
      inst.userData.xr = { material: { uvSpace: 'world-metric' } };
      scene.add(inst);

      const mg = makeWeldedBox(4, 2, 1, true);
      mg.clearGroups();
      mg.addGroup(0, 6, 0);
      mg.addGroup(6, 6, 1);
      const mWm = new THREE.MeshStandardMaterial({ color: 0xffffff });
      mWm.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
      const mMesh = new THREE.MeshStandardMaterial({ color: 0x888888 });
      const multi = new THREE.Mesh(mg, [mWm, mMesh]);
      multi.name = 'MultiMatBox';
      scene.add(multi);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "Welded4x2"))

    let (gltf, binStart) = try parseGlb(glb)
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    let accs = try XCTUnwrap(gltf["accessors"] as? [[String: Any]])
    func primOf(_ name: String, _ pi: Int = 0) throws -> [String: Any] {
      let n = try XCTUnwrap(nodes.first(where: { ($0["name"] as? String) == name }))
      let mi = try XCTUnwrap(n["mesh"] as? Int)
      let prims = try XCTUnwrap(meshes[mi]["primitives"] as? [[String: Any]])
      return prims[pi]
    }

    for name in ["Welded4x2", "Rot45Box"] {
      let prim = try primOf(name)
      let attrs = try XCTUnwrap(prim["attributes"] as? [String: Any])
      let posAi = try XCTUnwrap(attrs["POSITION"] as? Int)
      let uvAi = try XCTUnwrap(attrs["TEXCOORD_0"] as? Int)
      let idxAi = try XCTUnwrap(prim["indices"] as? Int)
      XCTAssertEqual(accs[posAi]["count"] as? Int, 24, "\(name) splits 8 -> 24 verts")
      XCTAssertEqual(accs[uvAi]["count"] as? Int, 24)
      let pos = try readFloats(gltf, glb, binStart: binStart, accessor: posAi, comps: 3)
      let uv = try readFloats(gltf, glb, binStart: binStart, accessor: uvAi, comps: 2)
      let idx = try readU16(gltf, glb, binStart: binStart, accessor: idxAi)
      for t in stride(from: 0, to: idx.count, by: 3) {
        let (i0, i1, i2) = (idx[t], idx[t + 1], idx[t + 2])
        let len1 = hypot(hypot(pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1]), pos[i1 * 3 + 2] - pos[i0 * 3 + 2])
        let len2 = hypot(hypot(pos[i2 * 3] - pos[i0 * 3], pos[i2 * 3 + 1] - pos[i0 * 3 + 1]), pos[i2 * 3 + 2] - pos[i0 * 3 + 2])
        let uv1 = hypot((uv[i1 * 2] - uv[i0 * 2]) * 2.0, uv[i1 * 2 + 1] - uv[i0 * 2 + 1])
        let uv2 = hypot((uv[i2 * 2] - uv[i0 * 2]) * 2.0, uv[i2 * 2 + 1] - uv[i0 * 2 + 1])
        XCTAssertEqual(uv1, len1, accuracy: 1e-4, "\(name) edge1 metric mismatch")
        XCTAssertEqual(uv2, len2, accuracy: 1e-4, "\(name) edge2 metric mismatch")
      }
    }

    let instAttrs = try XCTUnwrap((try primOf("InstBox"))["attributes"] as? [String: Any])
    let instUv = try readFloats(gltf, glb, binStart: binStart, accessor: try XCTUnwrap(instAttrs["TEXCOORD_0"] as? Int), comps: 2)
    let us = stride(from: 0, to: instUv.count, by: 2).map { instUv[$0] }
    let vs = stride(from: 1, to: instUv.count, by: 2).map { instUv[$0] }
    XCTAssertEqual(us.min() ?? 0, -1.5, accuracy: 1e-4)
    XCTAssertEqual(us.max() ?? 0, 1.5, accuracy: 1e-4)
    XCTAssertEqual(vs.min() ?? 0, -1.0, accuracy: 1e-4)
    XCTAssertEqual(vs.max() ?? 0, 1.0, accuracy: 1e-4)

    let mm0Attrs = try XCTUnwrap((try primOf("MultiMatBox", 0))["attributes"] as? [String: Any])
    let mm1Attrs = try XCTUnwrap((try primOf("MultiMatBox", 1))["attributes"] as? [String: Any])
    XCTAssertEqual(accs[try XCTUnwrap(mm0Attrs["POSITION"] as? Int)]["count"] as? Int, 4)
    XCTAssertEqual(accs[try XCTUnwrap(mm1Attrs["POSITION"] as? Int)]["count"] as? Int, 8)
  }

  func testWorldMetricUvOffsetMetersAndRotationDegZeroShear() async throws {
    let script = """
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
      const base = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
      base.name = 'BaseBox';
      base.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
      scene.add(base);

      const shifted = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
      shifted.name = 'ShiftBox';
      shifted.userData.xr = {
        material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvOffsetMeters: [1.0, -0.5] }
      };
      scene.add(shifted);

      const rot90 = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
      rot90.name = 'Rot90Box';
      rot90.userData.xr = {
        material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvRotationDeg: 90 }
      };
      scene.add(rot90);

      const rot45 = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
      rot45.name = 'Rot45TileBox';
      rot45.userData.xr = {
        material: {
          uvSpace: 'world-metric',
          tileSizeMeters: [2, 1],
          uvOffsetMeters: [0.5, 0.25],
          uvRotationDeg: 45
        }
      };
      scene.add(rot45);
      """

    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()
    XCTAssertNotNil(session.nodeIndex(named: "Rot45TileBox"))

    let (gltf, binStart) = try parseGlb(glb)
    let nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    let meshes = try XCTUnwrap(gltf["meshes"] as? [[String: Any]])
    func primOf(_ name: String) throws -> [String: Any] {
      let n = try XCTUnwrap(nodes.first(where: { ($0["name"] as? String) == name }))
      let mi = try XCTUnwrap(n["mesh"] as? Int)
      let prims = try XCTUnwrap(meshes[mi]["primitives"] as? [[String: Any]])
      return prims[0]
    }
    func uvsOf(_ name: String) throws -> [Float] {
      let prim = try primOf(name)
      let attrs = try XCTUnwrap(prim["attributes"] as? [String: Any])
      let uvAi = try XCTUnwrap(attrs["TEXCOORD_0"] as? Int)
      return try readFloats(gltf, glb, binStart: binStart, accessor: uvAi, comps: 2)
    }

    let baseUv = try uvsOf("BaseBox")
    let shiftUv = try uvsOf("ShiftBox")
    let rot90Uv = try uvsOf("Rot90Box")
    XCTAssertEqual(baseUv.count, shiftUv.count)
    for i in stride(from: 0, to: baseUv.count, by: 2) {
      // Metric offset [1.0, -0.5] divided by tileSizeMeters [2, 1] -> UV shift [+0.5, -0.5]
      XCTAssertEqual(shiftUv[i] - baseUv[i], 0.5, accuracy: 1e-4)
      XCTAssertEqual(shiftUv[i + 1] - baseUv[i + 1], -0.5, accuracy: 1e-4)
      // 90 deg CCW rotation in meters BEFORE tile divide: (u_m, v_m) -> (-v_m, u_m)
      // Base: u_m = baseU * 2, v_m = baseV * 1 -> rot90: u' = -v_m / 2, v' = u_m / 1
      XCTAssertEqual(rot90Uv[i], -baseUv[i + 1] / 2.0, accuracy: 1e-4)
      XCTAssertEqual(rot90Uv[i + 1], baseUv[i] * 2.0, accuracy: 1e-4)
    }

    // 45 deg rotation on non-square tileSizeMeters [2, 1] must remain a rigid metric isometry (zero shear)
    let r45Prim = try primOf("Rot45TileBox")
    let r45Attrs = try XCTUnwrap(r45Prim["attributes"] as? [String: Any])
    let r45PosAi = try XCTUnwrap(r45Attrs["POSITION"] as? Int)
    let r45UvAi = try XCTUnwrap(r45Attrs["TEXCOORD_0"] as? Int)
    let r45IdxAi = try XCTUnwrap(r45Prim["indices"] as? Int)
    let pos = try readFloats(gltf, glb, binStart: binStart, accessor: r45PosAi, comps: 3)
    let uv = try readFloats(gltf, glb, binStart: binStart, accessor: r45UvAi, comps: 2)
    let idx = try readU16(gltf, glb, binStart: binStart, accessor: r45IdxAi)
    for t in stride(from: 0, to: idx.count, by: 3) {
      let (i0, i1, i2) = (idx[t], idx[t + 1], idx[t + 2])
      let len1 = hypot(hypot(pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1]), pos[i1 * 3 + 2] - pos[i0 * 3 + 2])
      let len2 = hypot(hypot(pos[i2 * 3] - pos[i0 * 3], pos[i2 * 3 + 1] - pos[i0 * 3 + 1]), pos[i2 * 3 + 2] - pos[i0 * 3 + 2])
      let uv1 = hypot((uv[i1 * 2] - uv[i0 * 2]) * 2.0, uv[i1 * 2 + 1] - uv[i0 * 2 + 1])
      let uv2 = hypot((uv[i2 * 2] - uv[i0 * 2]) * 2.0, uv[i2 * 2 + 1] - uv[i0 * 2 + 1])
      XCTAssertEqual(uv1, len1, accuracy: 1e-4, "Rot45TileBox edge1 must stay shear-free")
      XCTAssertEqual(uv2, len2, accuracy: 1e-4, "Rot45TileBox edge2 must stay shear-free")
    }
  }
}
