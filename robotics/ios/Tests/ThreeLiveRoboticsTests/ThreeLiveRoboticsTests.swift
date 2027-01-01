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
import ThreeLiveRobotics
import ThreeLiveRuntime
import XCTest
import simd
#if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
  import RealityKit
#endif

final class ThreeLiveRoboticsTests: XCTestCase {
  private func testdataURL() -> URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("testdata")
  }

  private func packGlb(_ jsonData: Data) -> Data {
    let pad = (4 - (jsonData.count % 4)) % 4
    let jsonLen = UInt32(jsonData.count + pad)
    let totalLen = UInt32(20) + jsonLen
    var out = Data()
    out.append(contentsOf: [0x67, 0x6C, 0x54, 0x46])  // "glTF"
    var v: UInt32 = UInt32(2).littleEndian
    withUnsafeBytes(of: &v) { out.append(contentsOf: $0) }
    var tl = totalLen.littleEndian
    withUnsafeBytes(of: &tl) { out.append(contentsOf: $0) }
    var jl = jsonLen.littleEndian
    withUnsafeBytes(of: &jl) { out.append(contentsOf: $0) }
    var jt = UInt32(0x4E4F_534A).littleEndian
    withUnsafeBytes(of: &jt) { out.append(contentsOf: $0) }
    out.append(jsonData)
    if pad > 0 { out.append(Data(repeating: 0x20, count: pad)) }
    return out
  }

  private func vec3Err(_ a: [Double], _ b: [Double]) -> Double {
    let dx = a[0] - b[0]
    let dy = a[1] - b[1]
    let dz = a[2] - b[2]
    return sqrt(dx * dx + dy * dy + dz * dz)
  }

  private func quatAngleErr(_ a: [Double], _ b: [Double]) -> Double {
    let (ax, ay, az, aw) = (-a[0], -a[1], -a[2], a[3])
    let (bx, by, bz, bw) = (b[0], b[1], b[2], b[3])
    let rx = aw * bx + ax * bw + ay * bz - az * by
    let ry = aw * by - ax * bz + ay * bw + az * bx
    let rz = aw * bz + ax * by - ay * bx + az * bw
    let rw = aw * bw - ax * bx - ay * by - az * bz
    return 2.0 * atan2(sqrt(rx * rx + ry * ry + rz * rz), abs(rw))
  }

  func testSharedFkGoldensMatchViaCAbi() throws {
    XCTAssertEqual(ThreeLiveRoboticsModel.abiVersion(), ThreeLiveRoboticsModel.expectedAbiVersion)

    let td = testdataURL()
    let raw = try Data(contentsOf: td.appendingPathComponent("fk_goldens.json"))
    let goldens = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    let defaultPosTol = try XCTUnwrap(goldens["positionToleranceMeters"] as? Double)
    let defaultRotTol = try XCTUnwrap(goldens["rotationToleranceRadians"] as? Double)
    let cases = try XCTUnwrap(goldens["cases"] as? [[String: Any]])
    var totalPoses = 0

    for c in cases {
      let modelRel = try XCTUnwrap(c["model"] as? String)
      let posTol = (c["positionToleranceMeters"] as? Double) ?? defaultPosTol
      let rotTol = (c["rotationToleranceRadians"] as? Double) ?? defaultRotTol
      let modelJson = try Data(contentsOf: td.appendingPathComponent(modelRel))
      let glb = packGlb(modelJson)
      let model = try ThreeLiveRoboticsModel(data: glb)

      var linkIdx: [String: Int] = [:]
      for (i, l) in model.metadata.links.enumerated() {
        linkIdx["\(l.robotId)/\(l.semanticId)"] = i
      }
      var frameIdx: [String: Int] = [:]
      for (i, f) in model.metadata.frames.enumerated() {
        frameIdx["\(f.robotId)/\(f.id)"] = i
      }

      let poses = try XCTUnwrap(c["poses"] as? [[String: Any]])
      for pose in poses {
        totalPoses += 1
        let pname = (pose["name"] as? String) ?? "pose"
        let input = try XCTUnwrap(pose["input"] as? [Double])
        let expResolved = try XCTUnwrap(pose["resolvedJoints"] as? [Double])
        try model.solve(input)

        for j in 0..<expResolved.count {
          XCTAssertEqual(
            model.resolvedJoint(at: j), expResolved[j], accuracy: 1e-12,
            "\(modelRel)/\(pname) joint[\(j)]")
        }

        let expLinks = try XCTUnwrap(pose["linksWorld"] as? [String: [String: [Double]]])
        for (key, ev) in expLinks {
          let li = try XCTUnwrap(linkIdx[key])
          let got = model.linkWorldPose(at: li)
          XCTAssertLessThanOrEqual(
            vec3Err(got.translation, try XCTUnwrap(ev["translation"])), posTol,
            "\(modelRel)/\(pname) link \(key) pos")
          XCTAssertLessThanOrEqual(
            quatAngleErr(got.rotation, try XCTUnwrap(ev["rotation"])), rotTol,
            "\(modelRel)/\(pname) link \(key) rot")
        }

        let expFrames = try XCTUnwrap(pose["framesWorld"] as? [String: [String: [Double]]])
        for (key, ev) in expFrames {
          let fi = try XCTUnwrap(frameIdx[key])
          let got = model.frameWorldPose(at: fi)
          XCTAssertLessThanOrEqual(
            vec3Err(got.translation, try XCTUnwrap(ev["translation"])), posTol,
            "\(modelRel)/\(pname) frame \(key) pos")
          XCTAssertLessThanOrEqual(
            quatAngleErr(got.rotation, try XCTUnwrap(ev["rotation"])), rotTol,
            "\(modelRel)/\(pname) frame \(key) rot")
        }
      }
    }
    XCTAssertGreaterThanOrEqual(totalPoses, 30)
  }

  @MainActor
  func testControllerDrivesEmptyParentLinkAndMovesOffsetVisualChild() throws {
    let td = testdataURL()
    let raw = try Data(contentsOf: td.appendingPathComponent("synthetic/two_link_arm.gltf.json"))
    var gltf = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    var nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
    // Attach an offset visual child under empty parent link `forearm` (node 3) at local (+0.5, 0, 0).
    let visualIdx = nodes.count
    nodes.append([
      "name": "forearm__visual_0",
      "translation": [0.5, 0.0, 0.0],
    ])
    var forearmChildren = (nodes[3]["children"] as? [Int]) ?? []
    forearmChildren.append(visualIdx)
    nodes[3]["children"] = forearmChildren
    gltf["nodes"] = nodes

    let jsonData = try JSONSerialization.data(withJSONObject: gltf)
    let glb = packGlb(jsonData)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let controller = try ThreeLiveRoboticsController(session: session, data: glb)

    XCTAssertEqual(controller.joints.count, 2)
    // At zero pose: shoulder=0, elbow=0 -> forearm visual child at (1.5, 0, 0) ROS -> (0, 0, 1.5) glTF!
    let m0 = session.sceneMatrix(of: visualIdx)
    XCTAssertEqual(Double(m0.columns.3.x), 0.0, accuracy: 1e-5)
    XCTAssertEqual(Double(m0.columns.3.y), 0.0, accuracy: 1e-5)
    XCTAssertEqual(Double(m0.columns.3.z), 1.5, accuracy: 1e-5)

    // Rotate empty parent `upper_arm` (shoulder = +90 deg) -> visual child must swing to (+1.5, 0, 0) glTF!
    XCTAssertTrue(controller.setJoint("shoulder", value: .pi / 2.0))
    XCTAssertFalse(controller.setJoint("nonexistent", value: 0.5))
    let m1 = session.sceneMatrix(of: visualIdx)
    XCTAssertEqual(Double(m1.columns.3.x), 1.5, accuracy: 1e-5)
    XCTAssertEqual(Double(m1.columns.3.y), 0.0, accuracy: 1e-5)
    XCTAssertEqual(Double(m1.columns.3.z), 0.0, accuracy: 1e-5)

    // Link selection walks from offset visual child up to `forearm` link + `elbow` joint + `tool0` frame.
    let sel = try XCTUnwrap(controller.resolveLink(forNode: visualIdx))
    XCTAssertEqual(sel.link.semanticId, "forearm")
    XCTAssertEqual(sel.joint?.jointId, "elbow")
    XCTAssertTrue(sel.frames.contains(where: { $0.id == "tool0" }))

    let toolPose = try XCTUnwrap(controller.getFramePose("tool0"))
    XCTAssertEqual(toolPose.translation[0], 2.0, accuracy: 1e-9)
    XCTAssertEqual(toolPose.translation[1], 0.0, accuracy: 1e-9)
    XCTAssertEqual(toolPose.translation[2], 0.0, accuracy: 1e-9)

    let toolRobotPose = try XCTUnwrap(controller.getFramePoseInRobotSpace("tool0"))
    XCTAssertEqual(toolRobotPose.translation[0], 0.0, accuracy: 1e-5)
    XCTAssertEqual(toolRobotPose.translation[1], 2.0, accuracy: 1e-5)
    XCTAssertEqual(toolRobotPose.translation[2], 0.0, accuracy: 1e-5)

    controller.resetPose()
    let resetPose = try XCTUnwrap(controller.getFramePose("tool0"))
    XCTAssertEqual(resetPose.translation[0], 0.0, accuracy: 1e-9)
    XCTAssertEqual(resetPose.translation[2], 2.0, accuracy: 1e-9)
  }

  #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
    @MainActor
    func testRealityKitHierarchyAvoidsDoubleTransformAndHandlesStrippedEmptyLinks() throws {
      let td = testdataURL()
      let raw = try Data(contentsOf: td.appendingPathComponent("synthetic/two_link_arm.gltf.json"))
      var gltf = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
      var nodes = try XCTUnwrap(gltf["nodes"] as? [[String: Any]])
      // Visual child with IDENTITY local transform under forearm (regression for 2x double-transform).
      let identityVisualIdx = nodes.count
      nodes.append(["name": "forearm__identity_visual"])
      // Visual child with OFFSET local transform (+0.5, 0, 0) under forearm.
      let offsetVisualIdx = nodes.count
      nodes.append(["name": "forearm__offset_visual", "translation": [0.5, 0.0, 0.0]])
      var forearmChildren = (nodes[3]["children"] as? [Int]) ?? []
      forearmChildren.append(contentsOf: [identityVisualIdx, offsetVisualIdx])
      nodes[3]["children"] = forearmChildren
      gltf["nodes"] = nodes

      let glb = packGlb(try JSONSerialization.data(withJSONObject: gltf))

      // Case A: Full RealityKit hierarchy (bound parent links + identity local visual child).
      do {
        let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
        let root = Entity()
        let robotRoot = Entity(); robotRoot.name = "two_link_arm"
        robotRoot.transform.rotation = simd_quatf(ix: -0.5, iy: -0.5, iz: -0.5, r: 0.5)
        let baseLink = Entity(); baseLink.name = "base_link"
        let upperArm = Entity(); upperArm.name = "upper_arm"
        let forearm = Entity(); forearm.name = "forearm"
        forearm.transform.translation = SIMD3<Float>(1, 0, 0)
        let idVis = Entity(); idVis.name = "forearm__identity_visual"
        let offVis = Entity(); offVis.name = "forearm__offset_visual"
        offVis.transform.translation = SIMD3<Float>(0.5, 0, 0)
        root.addChild(robotRoot)
        robotRoot.addChild(baseLink)
        baseLink.addChild(upperArm)
        upperArm.addChild(forearm)
        forearm.addChild(idVis)
        forearm.addChild(offVis)

        let rk = XRLiveRealityKitSession(session: session, root: root)
        let ctrl = try ThreeLiveRoboticsController(realityKit: rk, data: glb)
        XCTAssertTrue(ctrl.setJoint("shoulder", value: .pi / 2.0))

        // Identity visual must land at (+1, 0, 0) — NOT double-rotated to (0, 0, -1)!
        let idPos = idVis.transformMatrix(relativeTo: root).columns.3
        XCTAssertEqual(Double(idPos.x), 1.0, accuracy: 1e-4)
        XCTAssertEqual(Double(idPos.y), 0.0, accuracy: 1e-4)
        XCTAssertEqual(Double(idPos.z), 0.0, accuracy: 1e-4)

        let offPos = offVis.transformMatrix(relativeTo: root).columns.3
        XCTAssertEqual(Double(offPos.x), 1.5, accuracy: 1e-4)
        XCTAssertEqual(Double(offPos.y), 0.0, accuracy: 1e-4)
        XCTAssertEqual(Double(offPos.z), 0.0, accuracy: 1e-4)
      }

      // Case B: Stripped empty intermediate links (`upper_arm`, `forearm` omitted), with
      // `forearm__offset_visual` reparented directly under bound `two_link_arm` root!
      do {
        let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
        let root = Entity()
        let robotRoot = Entity(); robotRoot.name = "two_link_arm"
        robotRoot.transform.rotation = simd_quatf(ix: -0.5, iy: -0.5, iz: -0.5, r: 0.5)
        let offVis = Entity(); offVis.name = "forearm__offset_visual"
        offVis.transform.translation = SIMD3<Float>(1.5, 0, 0)
        root.addChild(robotRoot)
        robotRoot.addChild(offVis)

        let rk = XRLiveRealityKitSession(session: session, root: root)
        let ctrl = try ThreeLiveRoboticsController(realityKit: rk, data: glb)
        XCTAssertTrue(ctrl.setJoint("shoulder", value: .pi / 2.0))

        let offPos = offVis.transformMatrix(relativeTo: root).columns.3
        XCTAssertEqual(Double(offPos.x), 1.5, accuracy: 1e-4)
        XCTAssertEqual(Double(offPos.y), 0.0, accuracy: 1e-4)
        XCTAssertEqual(Double(offPos.z), 0.0, accuracy: 1e-4)
      }
    }
  #endif
}
