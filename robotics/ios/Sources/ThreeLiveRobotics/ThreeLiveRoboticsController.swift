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

import Combine
import Foundation
import ThreeLiveRuntime
import simd

public struct RobotJointState: Identifiable, Equatable, Sendable {
  /// Globally unique identifier across robots in multi-robot scenes (`"<robotId>/<jointId>"`).
  public var id: String { qualifiedId }
  /// Unqualified joint ID from `extras.threeLive.robotics.joint.id`.
  public let jointId: String
  public let robotId: String
  public let linkSemanticId: String
  public let kind: String
  public let value: Double
  public let defaultValue: Double
  public let lower: Double?
  public let upper: Double?
  public let mimic: RobotMimicSpec?

  public var qualifiedId: String { "\(robotId)/\(jointId)" }
}

public struct RobotLinkSelection: Equatable, Sendable {
  public let link: RobotLinkMeta
  public let joint: RobotJointState?
  public let frames: [RobotFrameMeta]
}

/// Thin Apple-platform controller connecting the shared Rust kinematics core
/// (`ThreeLiveRoboticsModel`) to `XRLiveRuntimeSession` (and optional `XRLiveRealityKitSession`).
@MainActor
public final class ThreeLiveRoboticsController: ObservableObject {
  public let model: ThreeLiveRoboticsModel
  private let session: XRLiveRuntimeSession
  #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
    private weak var realityKitSession: XRLiveRealityKitSession?
  #endif

  @Published public private(set) var joints: [RobotJointState] = []
  private var jointValues: [Double]
  private var jointIndexById: [String: Int] = [:]
  private var frameIndexById: [String: Int] = [:]
  private var robotRootNodeById: [String: Int] = [:]
  private var linkByNodeIndex: [Int: RobotLinkMeta] = [:]

  public var frames: [RobotFrameMeta] { model.metadata.frames }
  public var links: [RobotLinkMeta] { model.metadata.links }

  #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
    public init(
      session: XRLiveRuntimeSession,
      realityKit: XRLiveRealityKitSession? = nil,
      data: Data
    ) throws {
      self.session = session
      self.realityKitSession = realityKit
      self.model = try ThreeLiveRoboticsModel(data: data)
      self.jointValues = self.model.defaultJointValues()
      self.buildLookupTables()
      try self.solveAndApply()
    }

    /// Convenience initializer binding directly to a `XRLiveRealityKitSession` and its owning
    /// `XRLiveRuntimeSession`, guaranteeing the two can never be mismatched.
    public convenience init(realityKit: XRLiveRealityKitSession, data: Data) throws {
      try self.init(session: realityKit.session, realityKit: realityKit, data: data)
    }
  #else
    public init(session: XRLiveRuntimeSession, data: Data) throws {
      self.session = session
      self.model = try ThreeLiveRoboticsModel(data: data)
      self.jointValues = self.model.defaultJointValues()
      self.buildLookupTables()
      try self.solveAndApply()
    }
  #endif

  private func buildLookupTables() {
    for (idx, j) in model.metadata.joints.enumerated() {
      if jointIndexById[j.id] == nil { jointIndexById[j.id] = idx }
      jointIndexById["\(j.robotId)/\(j.id)"] = idx
    }
    for (idx, f) in model.metadata.frames.enumerated() {
      if frameIndexById[f.id] == nil { frameIndexById[f.id] = idx }
      frameIndexById["\(f.robotId)/\(f.id)"] = idx
    }
    for r in model.metadata.robots {
      robotRootNodeById[r.id] = r.nodeIndex
    }
    for link in model.metadata.links {
      linkByNodeIndex[link.nodeIndex] = link
    }
  }

  @discardableResult
  public func setJoint(_ id: String, value: Double) -> Bool {
    guard value.isFinite, let idx = jointIndexById[id] else { return false }
    jointValues[idx] = value
    return (try? solveAndApply()) != nil
  }

  @discardableResult
  public func setJoints(_ values: [String: Double]) -> Bool {
    var changed = false
    for (id, v) in values where v.isFinite {
      if let idx = jointIndexById[id] {
        jointValues[idx] = v
        changed = true
      }
    }
    guard changed else { return false }
    return (try? solveAndApply()) != nil
  }

  @discardableResult
  public func setJoints(_ values: [Double]) -> Bool {
    guard values.count == jointValues.count, values.allSatisfy({ $0.isFinite }) else { return false }
    jointValues = values
    return (try? solveAndApply()) != nil
  }

  public func resetPose() {
    jointValues = model.defaultJointValues()
    _ = try? solveAndApply()
  }

  /// Returns the named frame's pose in glTF scene space (`Y-up`).
  public func getFramePose(_ frameId: String) -> RobotPose? {
    guard let idx = frameIndexById[frameId] else { return nil }
    return model.frameWorldPose(at: idx)
  }

  /// Returns the named frame's pose in its robot's native base-root coordinate frame
  /// (e.g. ROS REP-103 `Z-up`), matching `worldPoseToRobotSpace` on Web and Android.
  public func getFramePoseInRobotSpace(_ frameId: String) -> RobotPose? {
    guard let idx = frameIndexById[frameId] else { return nil }
    let meta = model.metadata.frames[idx]
    let world = model.frameWorldPose(at: idx)
    guard let rootNi = robotRootNodeById[meta.robotId] else { return world }
    return Self.transformWorldPoseToRobotSpace(
      session: session, rootNodeIndex: rootNi, world: world)
  }

  internal static func transformWorldPoseToRobotSpace(
    session: XRLiveRuntimeSession,
    rootNodeIndex: Int,
    world: RobotPose
  ) -> RobotPose {
    let m = session.sceneMatrix(of: rootNodeIndex)
    let trs = XRSpatialMath.decompose(m)
    let scale = Double(trs.scale.x + trs.scale.y + trs.scale.z) / 3.0
    guard scale.isFinite, scale > 1e-12 else { return world }
    let rq = trs.rotation.vector
    let invQ = [-Double(rq.x), -Double(rq.y), -Double(rq.z), Double(rq.w)]
    let dx = (world.translation[0] - Double(trs.translation.x)) / scale
    let dy = (world.translation[1] - Double(trs.translation.y)) / scale
    let dz = (world.translation[2] - Double(trs.translation.z)) / scale
    let t = quatRotate(invQ, dx, dy, dz)
    let q = quatNormalize(quatMul(invQ, world.rotation))
    return RobotPose(translation: t, rotation: q)
  }

  private static func quatMul(_ a: [Double], _ b: [Double]) -> [Double] {
    [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
  }

  private static func quatNormalize(_ q: [Double]) -> [Double] {
    let l = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
    guard l.isFinite, l > 1e-12 else { return [0, 0, 0, 1] }
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
  }

  private static func quatRotate(_ q: [Double], _ vx: Double, _ vy: Double, _ vz: Double) -> [Double] {
    let (qx, qy, qz, qw) = (q[0], q[1], q[2], q[3])
    let tx = 2.0 * (qy * vz - qz * vy)
    let ty = 2.0 * (qz * vx - qx * vz)
    let tz = 2.0 * (qx * vy - qy * vx)
    return [
      vx + qw * tx + (qy * tz - qz * ty),
      vy + qw * ty + (qz * tx - qx * tz),
      vz + qw * tz + (qx * ty - qy * tx),
    ]
  }

  /// Walks from a picked glTF `nodeIndex` up its parent chain to the nearest `robotics.link`.
  public func resolveLink(forNode nodeIndex: Int) -> RobotLinkSelection? {
    var cur: Int? = nodeIndex
    var guardCount = 0
    while let ni = cur, ni >= 0, guardCount < 256 {
      if let link = linkByNodeIndex[ni] {
        let driving = link.jointIndex.flatMap { $0 < joints.count ? joints[$0] : nil }
        let attachedFrames = model.metadata.frames.filter {
          $0.robotId == link.robotId && $0.linkSemanticId == link.semanticId
        }
        return RobotLinkSelection(link: link, joint: driving, frames: attachedFrames)
      }
      cur = session.parentIndex(of: ni)
      guardCount += 1
    }
    return nil
  }

  private func solveAndApply() throws {
    try model.solve(jointValues)
    for i in 0..<jointValues.count {
      jointValues[i] = model.resolvedJoint(at: i)
    }
    joints = model.metadata.joints.enumerated().map { idx, j in
      RobotJointState(
        jointId: j.id,
        robotId: j.robotId,
        linkSemanticId: j.linkSemanticId,
        kind: j.kind,
        value: jointValues[idx],
        defaultValue: j.defaultValue,
        lower: j.lower,
        upper: j.upper,
        mimic: j.mimic)
    }
    if model.movableNodeCount > 0 {
      model.withMovableLocalTrs { buf, offset in
        #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
          if let rk = realityKitSession {
            rk.applyNodeLocalTransforms(
              nodeIndices: model.movableNodeIndices,
              localTrs: buf,
              offset: offset,
              count: model.movableNodeCount)
            return
          }
        #endif
        session.applyNodeLocalTransforms(
          nodeIndices: model.movableNodeIndices,
          localTrs: buf,
          offset: offset,
          count: model.movableNodeCount)
      }
    }
  }
}
