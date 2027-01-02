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
@testable import ThreeLiveRobotics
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

    @MainActor
    func testRealityKitReplayMovesRobotRootAndJointsIdenticallyOnSeekVsPlay() throws {
      let td = testdataURL()
      let raw = try Data(contentsOf: td.appendingPathComponent("mujoco/go2_mjcf.gltf.json"))
      let tlrec = try Data(contentsOf: td.appendingPathComponent("recordings/quadruped_walk_tf.tlrec"))
      let glb = packGlb(raw)
      let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

      let root = Entity()
      let robotRoot = Entity(); robotRoot.name = "go2"
      robotRoot.transform.rotation = simd_quatf(ix: -0.5, iy: -0.5, iz: -0.5, r: 0.5)
      let baseLink = Entity(); baseLink.name = "base"
      root.addChild(robotRoot)
      robotRoot.addChild(baseLink)

      let rk = XRLiveRealityKitSession(session: session, root: root)
      let replay = try ThreeLiveRoboticsReplayController(realityKit: rk, glbData: glb, tlrecData: tlrec)

      replay.play()
      replay.advance(dtNanos: 400_000_000)
      replay.advance(dtNanos: 600_000_000)
      let playedPos = robotRoot.transformMatrix(relativeTo: root).columns.3
      let playedState = replay.state

      replay.pause()
      replay.seek(toNs: 0)
      let soughtState = replay.seek(toNs: 1_000_000_000)
      let soughtPos = robotRoot.transformMatrix(relativeTo: root).columns.3

      XCTAssertEqual(soughtState.overallStatus, playedState.overallStatus)
      XCTAssertEqual(soughtState.resolvedJoints, playedState.resolvedJoints)
      XCTAssertEqual(Double(soughtPos.x), Double(playedPos.x), accuracy: 1e-5)
      XCTAssertEqual(Double(soughtPos.y), Double(playedPos.y), accuracy: 1e-5)
      XCTAssertEqual(Double(soughtPos.z), Double(playedPos.z), accuracy: 1e-5)
      // Verify the quadruped root actually translated away from the origin during the walk.
      let dist = sqrt(Double(soughtPos.x * soughtPos.x + soughtPos.y * soughtPos.y + soughtPos.z * soughtPos.z))
      XCTAssertGreaterThan(dist, 0.1)
    }
  #endif

  private func packGlbWithEmbeddedRecording(_ modelJsonData: Data, tlrec: Data) throws -> Data {
    var root = try XCTUnwrap(JSONSerialization.jsonObject(with: modelJsonData) as? [String: Any])
    let binPad = (8 - (tlrec.count % 8)) % 8
    var bin = tlrec
    if binPad > 0 { bin.append(Data(repeating: 0, count: binPad)) }
    root["buffers"] = [["byteLength": bin.count]]
    root["bufferViews"] = [["buffer": 0, "byteOffset": 0, "byteLength": tlrec.count]]

    var scenes = (root["scenes"] as? [[String: Any]]) ?? []
    let sceneIdx = (root["scene"] as? Int) ?? 0
    if scenes.isEmpty {
      scenes = [["nodes": [0]]]
      root["scene"] = 0
    }
    var sc = scenes[sceneIdx]
    var ex = (sc["extras"] as? [String: Any]) ?? [:]
    var tl = (ex["threeLive"] as? [String: Any]) ?? [:]
    var rob = (tl["robotics"] as? [String: Any]) ?? [:]
    rob["recording"] = ["version": 1, "bufferView": 0, "byteLength": tlrec.count]
    tl["robotics"] = rob
    ex["threeLive"] = tl
    sc["extras"] = ex
    scenes[sceneIdx] = sc
    root["scenes"] = scenes

    let rawJson = try JSONSerialization.data(withJSONObject: root)
    var jsonLen = rawJson.count
    while jsonLen % 8 != 4 { jsonLen += 1 }
    let totalLen = UInt32(20 + jsonLen + 8 + bin.count)

    var out = Data()
    out.append(contentsOf: [0x67, 0x6C, 0x54, 0x46])
    var v: UInt32 = UInt32(2).littleEndian
    withUnsafeBytes(of: &v) { out.append(contentsOf: $0) }
    var tlLe = totalLen.littleEndian
    withUnsafeBytes(of: &tlLe) { out.append(contentsOf: $0) }
    var jlLe = UInt32(jsonLen).littleEndian
    withUnsafeBytes(of: &jlLe) { out.append(contentsOf: $0) }
    var jtLe = UInt32(0x4E4F_534A).littleEndian
    withUnsafeBytes(of: &jtLe) { out.append(contentsOf: $0) }
    out.append(rawJson)
    if jsonLen > rawJson.count { out.append(Data(repeating: 0x20, count: jsonLen - rawJson.count)) }
    var blLe = UInt32(bin.count).littleEndian
    withUnsafeBytes(of: &blLe) { out.append(contentsOf: $0) }
    var btLe = UInt32(0x004E_4942).littleEndian
    withUnsafeBytes(of: &btLe) { out.append(contentsOf: $0) }
    out.append(bin)
    return out
  }

  @MainActor
  func testReplayGoldensSeekVsPlayEquivalenceAndEmbeddedGlb() throws {
    let td = testdataURL()
    let raw = try Data(contentsOf: td.appendingPathComponent("replay_goldens.json"))
    let goldens = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    let jTol = try XCTUnwrap(goldens["jointTolerance"] as? Double)
    let posTol = try XCTUnwrap(goldens["positionToleranceMeters"] as? Double)
    let rotTol = try XCTUnwrap(goldens["rotationToleranceRadians"] as? Double)
    let cases = try XCTUnwrap(goldens["cases"] as? [[String: Any]])

    let overallMap: [String: RobotReplayOverallStatus] = [
      "valid": .valid,
      "partial_gap": .partialGap,
      "all_gap": .allGap,
      "no_data": .noData,
    ]

    for c in cases {
      let name = try XCTUnwrap(c["name"] as? String)
      let modelData = try Data(contentsOf: td.appendingPathComponent(try XCTUnwrap(c["model"] as? String)))
      let tlrecData = try Data(contentsOf: td.appendingPathComponent(try XCTUnwrap(c["recording"] as? String)))
      let embGlb = try packGlbWithEmbeddedRecording(modelData, tlrec: tlrecData)

      // Unembedded GLB must return nil (not throw).
      let unembGlb = packGlb(modelData)
      let unembSession = try XCTUnwrap(XRLiveRuntimeSession(glbData: unembGlb))
      XCTAssertNil(try ThreeLiveRoboticsReplayController.fromEmbeddedGlb(session: unembSession, glbData: unembGlb))

      let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: embGlb))
      let replay = try XCTUnwrap(
        ThreeLiveRoboticsReplayController.fromEmbeddedGlb(session: session, glbData: embGlb),
        "\(name): expected embedded recording controller")
      let expDuration = try XCTUnwrap(c["durationNs"] as? UInt64)
      XCTAssertEqual(replay.state.durationNs, expDuration)

      let samples = try XCTUnwrap(c["samples"] as? [[String: Any]])
      let sorted = samples.sorted {
        (($0["queryTimeNs"] as? UInt64) ?? 0) < (($1["queryTimeNs"] as? UInt64) ?? 0)
      }

      var playedByQuery: [UInt64: RobotReplayState] = [:]
      var playedRootMat: [UInt64: simd_float4x4] = [:]
      let rootNodeIdx = replay.model.metadata.robots[0].nodeIndex

      replay.play()
      var prevT: UInt64 = 0
      for s in sorted {
        let qT = try XCTUnwrap(s["queryTimeNs"] as? UInt64)
        let target = min(qT, expDuration)
        if target > prevT {
          replay.advance(dtNanos: target - prevT)
        }
        prevT = replay.state.currentTimeNs
        playedByQuery[qT] = replay.state
        playedRootMat[qT] = session.sceneMatrix(of: rootNodeIdx)
      }

      replay.pause()
      for s in samples.reversed() {
        let qT = try XCTUnwrap(s["queryTimeNs"] as? UInt64)
        let sought = replay.seek(toNs: qT)
        let played = try XCTUnwrap(playedByQuery[qT])
        let expOverall = try XCTUnwrap(overallMap[try XCTUnwrap(s["overallStatus"] as? String)])

        XCTAssertEqual(sought.overallStatus, expOverall, "\(name) t=\(qT)")
        XCTAssertEqual(sought.overallStatus, played.overallStatus)
        XCTAssertEqual(sought.activeGapStartNs, played.activeGapStartNs)
        XCTAssertEqual(sought.activeGapEndNs, played.activeGapEndNs)
        XCTAssertEqual(sought.jointStatuses, played.jointStatuses)
        XCTAssertEqual(sought.robotBaseStatuses, played.robotBaseStatuses)
        XCTAssertEqual(sought.resolvedJoints, played.resolvedJoints)

        let expResolved = try XCTUnwrap(s["resolvedJoints"] as? [Double])
        for ji in 0..<expResolved.count {
          XCTAssertEqual(sought.resolvedJoints[ji], expResolved[ji], accuracy: jTol)
        }

        let curMat = session.sceneMatrix(of: rootNodeIdx)
        let prevMat = try XCTUnwrap(playedRootMat[qT])
        for col in 0..<4 {
          XCTAssertEqual(Double(curMat[col].x), Double(prevMat[col].x), accuracy: 1e-6)
          XCTAssertEqual(Double(curMat[col].y), Double(prevMat[col].y), accuracy: 1e-6)
          XCTAssertEqual(Double(curMat[col].z), Double(prevMat[col].z), accuracy: 1e-6)
          XCTAssertEqual(Double(curMat[col].w), Double(prevMat[col].w), accuracy: 1e-6)
        }

        let expFrames = try XCTUnwrap(s["frameWorldTrs"] as? [[String: [Double]]])
        for (fi, ef) in expFrames.enumerated() {
          let gf = replay.model.frameWorldPose(at: fi)
          XCTAssertLessThanOrEqual(vec3Err(gf.translation, try XCTUnwrap(ef["translation"])), posTol)
          XCTAssertLessThanOrEqual(quatAngleErr(gf.rotation, try XCTUnwrap(ef["rotation"])), rotTol)
        }
      }

      if let firstFrame = replay.model.metadata.frames.first {
        XCTAssertNotNil(replay.getFramePose(firstFrame.id))
        XCTAssertNotNil(replay.getFramePoseInRobotSpace(firstFrame.id))
      }
    }

    // Verify RobotReplayClock.setSpeed throws on invalid speeds & SwiftUI helpers round/bucket cleanly.
    var clk = RobotReplayClock(durationNs: 1_000_000_000)
    XCTAssertThrowsError(try clk.setSpeed(0.0))
    XCTAssertThrowsError(try clk.setSpeed(.nan))
    #if canImport(SwiftUI)
      XCTAssertEqual(RobotReplayControlsView.formatTime(9_999_000_000), "00:10.00")
      XCTAssertEqual(RobotReplayControlsView.formatTime(59_999_000_000), "01:00.00")
      let manyGaps: [RobotTimelineGap] = (0..<50_000).map { i in
        let s = UInt64(i) * 20_000
        return RobotTimelineGap(startNs: s, endNs: s + 10_000, kind: i == 25_000 ? .all : .partial)
      }
      let bucketed = RobotReplayControlsView.bucketGaps(manyGaps, durationNs: 1_000_000_000)
      XCTAssertLessThanOrEqual(bucketed.count, 256)
      XCTAssertTrue(bucketed.contains(where: { $0.kind == .all }))
    #endif
  }

  @MainActor
  func testObjectTracksBindSampleGapAndReset() throws {
    let gltfJson = """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1]}],
        "nodes": [
          {"name": "r0", "extras": {"semanticId": "r0", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
          {"name": "cube_raw", "translation": [0.1, 0.2, 0.3], "extras": {"semanticId": "cube_a"}}
        ]
      }
      """
    var payload = Data()
    for ts: UInt64 in [1_000_000_000, 2_000_000_000, 4_000_000_000] {
      var le = ts.littleEndian
      withUnsafeBytes(of: &le) { payload.append(contentsOf: $0) }
    }
    for pose in [
      [1.0, 2.0, 3.0, 0.0, 0.0, 0.0, 1.0],
      [3.0, 4.0, 5.0, 0.0, 0.0, 0.0, 1.0],
      [9.0, 9.0, 9.0, 0.0, 0.0, 0.0, 1.0],
    ] {
      for v in pose {
        var bits = v.bitPattern.littleEndian
        withUnsafeBytes(of: &bits) { payload.append(contentsOf: $0) }
      }
    }
    let hdrRaw = Data("""
      {
        "version": 1,
        "sourceFormat": "synthetic",
        "durationNs": 4000000000,
        "timeTables": [{"count": 3, "byteOffset": 0, "gaps": [[2000000000, 4000000000]]}],
        "jointTracks": [],
        "basePoseTracks": [],
        "objectTracks": [
          {"nodeId": "cube_a", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": 24},
          {"nodeId": "missing", "frame": "gltf", "timeTable": 0, "interpolation": "step", "byteOffset": 24}
        ]
      }
      """.utf8)
    let hPad = (8 - (hdrRaw.count % 8)) % 8
    var tlrec = Data([0x54, 0x4C, 0x52, 0x43])
    var ver = UInt16(1).littleEndian
    var flags = UInt16(0).littleEndian
    var hLen = UInt32(hdrRaw.count + hPad).littleEndian
    var pLen = UInt32(payload.count).littleEndian
    withUnsafeBytes(of: &ver) { tlrec.append(contentsOf: $0) }
    withUnsafeBytes(of: &flags) { tlrec.append(contentsOf: $0) }
    withUnsafeBytes(of: &hLen) { tlrec.append(contentsOf: $0) }
    withUnsafeBytes(of: &pLen) { tlrec.append(contentsOf: $0) }
    tlrec.append(hdrRaw)
    if hPad > 0 { tlrec.append(Data(repeating: 0x20, count: hPad)) }
    tlrec.append(payload)

    let embGlb = try packGlbWithEmbeddedRecording(Data(gltfJson.utf8), tlrec: tlrec)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: embGlb))
    let replay = try XCTUnwrap(
      ThreeLiveRoboticsReplayController.fromEmbeddedGlb(session: session, glbData: embGlb))
    XCTAssertEqual(replay.recording.metadata.boundObjectNodeIndices, [1])
    XCTAssertEqual(replay.recording.metadata.unmatchedObjectIds, ["missing"])

    let s0 = replay.seek(toNs: 500_000_000)
    XCTAssertEqual(s0.objectStatuses, [.noData])
    XCTAssertEqual(Double(session.sceneMatrix(of: 1)[3].x), 0.1, accuracy: 1e-6)

    let s1 = replay.seek(toNs: 1_500_000_000)
    XCTAssertEqual(s1.objectStatuses, [.valid])
    XCTAssertEqual(Double(session.sceneMatrix(of: 1)[3].x), 2.0, accuracy: 1e-6)

    let sg = replay.seek(toNs: 3_000_000_000)
    XCTAssertEqual(sg.objectStatuses, [.gap])
    XCTAssertEqual(Double(session.sceneMatrix(of: 1)[3].x), 3.0, accuracy: 1e-6)

    replay.resetBoundObjects()
    XCTAssertEqual(Double(session.sceneMatrix(of: 1)[3].x), 0.1, accuracy: 1e-6)
  }
}
