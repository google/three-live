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
import ThreeLiveRoboticsC

public struct RobotMimicSpec: Codable, Equatable, Sendable {
  public let joint: String
  public let multiplier: Double
  public let offset: Double
}

public struct RobotRootMeta: Codable, Equatable, Sendable {
  public let id: String
  public let nodeIndex: Int
  public let sourceFormat: String?
  public let sourceFrame: String?
}

public struct RobotJointMeta: Codable, Equatable, Sendable {
  public let id: String
  public let robotId: String
  public let nodeIndex: Int
  public let linkSemanticId: String
  public let kind: String
  public let axis: [Double]
  public let lower: Double?
  public let upper: Double?
  public let defaultValue: Double
  public let mimic: RobotMimicSpec?
}

public struct RobotMovableNodeMeta: Codable, Equatable, Sendable {
  public let nodeIndex: Int
  public let jointIndex: Int
  public let jointId: String
  public let robotId: String
  public let linkSemanticId: String
}

public struct RobotLinkMeta: Codable, Equatable, Sendable {
  public let nodeIndex: Int
  public let semanticId: String
  public let robotId: String
  public let parentNodeIndex: Int?
  public let jointIndex: Int?
}

public struct RobotFrameMeta: Codable, Equatable, Sendable {
  public let id: String
  public let robotId: String
  public let linkSemanticId: String
  public let nodeIndex: Int?
}

public struct RobotMetadata: Codable, Equatable, Sendable {
  public let schemaVersion: Int
  public let robots: [RobotRootMeta]
  public let joints: [RobotJointMeta]
  public let movableNodes: [RobotMovableNodeMeta]
  public let links: [RobotLinkMeta]
  public let frames: [RobotFrameMeta]
}

public struct RobotPose: Equatable, Sendable {
  public let translation: [Double]
  public let rotation: [Double]
}

public enum ThreeLiveRoboticsError: Error, LocalizedError {
  case abiMismatch(expected: UInt32, actual: UInt32)
  case createFailed(code: Int64, message: String)
  case nativeCallFailed(name: String, code: Int32)
  case invalidJointCount(expected: Int, actual: Int)
  case invalidArgument(String)

  public var errorDescription: String? {
    switch self {
    case .abiMismatch(let expected, let actual):
      return "three_live_robotics ABI mismatch: expected \(expected), got \(actual)"
    case .createFailed(let code, let message):
      return "three_live_robotics_create failed (\(code)): \(message)"
    case .nativeCallFailed(let name, let code):
      return "\(name) failed with status \(code)"
    case .invalidJointCount(let expected, let actual):
      return "Expected \(expected) joint values, got \(actual)"
    case .invalidArgument(let message):
      return message
    }
  }
}

/// Thin Swift wrapper over the shared Rust `three-live-robotics-core` C ABI.
/// Owns a single reused `[Double]` buffer for zero-allocation per-frame FK evaluation.
public final class ThreeLiveRoboticsModel {
  public static let expectedAbiVersion: UInt32 = UInt32(THREE_LIVE_ROBOTICS_ABI_VERSION)
  public static let trsStride: Int = Int(THREE_LIVE_ROBOTICS_TRS_STRIDE)

  public static func abiVersion() -> UInt32 {
    three_live_robotics_abi_version()
  }

  private let lock = NSLock()
  private var handle: Int64
  public let metadata: RobotMetadata
  public let jointCount: Int
  public let movableNodeCount: Int
  public let linkCount: Int
  public let frameCount: Int
  public let resolvedJointsOffset: Int
  public let movableLocalTrsOffset: Int
  public let linkWorldTrsOffset: Int
  public let frameWorldTrsOffset: Int
  public let totalDoubles: Int
  public let robotCount: Int
  public let rootLocalTrsOffset: Int
  public let recordingBufferDoubles: Int
  public let movableNodeIndices: [Int]
  public let robotRootNodeIndices: [Int]

  private var sharedBuffer: [Double]

  public init(data: Data) throws {
    let actualAbi = three_live_robotics_abi_version()
    guard actualAbi == Self.expectedAbiVersion else {
      throw ThreeLiveRoboticsError.abiMismatch(expected: Self.expectedAbiVersion, actual: actualAbi)
    }

    var errBuf = [UInt8](repeating: 0, count: 512)
    let createdHandle: Int64 = data.withUnsafeBytes { raw in
      let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self)
      return errBuf.withUnsafeMutableBufferPointer { errPtr in
        three_live_robotics_create(ptr, raw.count, errPtr.baseAddress, errPtr.count)
      }
    }
    guard createdHandle > 0 else {
      let msg = String(cString: errBuf)
      throw ThreeLiveRoboticsError.createFailed(
        code: createdHandle,
        message: msg.isEmpty ? "unknown error" : msg)
    }

    var layout = [Int32](repeating: 0, count: Int(THREE_LIVE_ROBOTICS_LAYOUT_LEN))
    let total = layout.withUnsafeMutableBufferPointer { lp in
      three_live_robotics_layout(createdHandle, lp.baseAddress, lp.count)
    }
    guard total >= 0 else {
      three_live_robotics_destroy(createdHandle)
      throw ThreeLiveRoboticsError.nativeCallFailed(name: "three_live_robotics_layout", code: total)
    }

    let metaLen = three_live_robotics_metadata_json(createdHandle, nil, 0)
    guard metaLen > 0 else {
      three_live_robotics_destroy(createdHandle)
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_metadata_json", code: metaLen)
    }
    var metaBytes = [UInt8](repeating: 0, count: Int(metaLen))
    let copied = metaBytes.withUnsafeMutableBufferPointer { mp in
      three_live_robotics_metadata_json(createdHandle, mp.baseAddress, mp.count)
    }
    guard copied == metaLen else {
      three_live_robotics_destroy(createdHandle)
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_metadata_json", code: copied)
    }

    do {
      let decoded = try JSONDecoder().decode(RobotMetadata.self, from: Data(metaBytes))
      self.handle = createdHandle
      self.metadata = decoded
      self.jointCount = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_JOINT_COUNT)])
      self.movableNodeCount = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_MOVABLE_NODE_COUNT)])
      self.linkCount = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_LINK_COUNT)])
      self.frameCount = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_FRAME_COUNT)])
      self.resolvedJointsOffset = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_RESOLVED_JOINTS_OFFSET)])
      self.movableLocalTrsOffset = Int(
        layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_MOVABLE_LOCAL_TRS_OFFSET)])
      self.linkWorldTrsOffset = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_LINK_WORLD_TRS_OFFSET)])
      self.frameWorldTrsOffset = Int(layout[Int(THREE_LIVE_ROBOTICS_LAYOUT_FRAME_WORLD_TRS_OFFSET)])
      self.totalDoubles = Int(total)
      self.robotCount = decoded.robots.count
      self.rootLocalTrsOffset = Int(total)
      self.recordingBufferDoubles = Int(total) + decoded.robots.count * Self.trsStride
      self.movableNodeIndices = decoded.movableNodes.map { $0.nodeIndex }
      self.robotRootNodeIndices = decoded.robots.map { $0.nodeIndex }
      self.sharedBuffer = [Double](repeating: 0.0, count: max(self.recordingBufferDoubles, 1))
    } catch {
      three_live_robotics_destroy(createdHandle)
      throw error
    }
  }

  deinit {
    if handle > 0 {
      three_live_robotics_destroy(handle)
      handle = 0
    }
  }

  public func defaultJointValues() -> [Double] {
    metadata.joints.map { $0.defaultValue }
  }

  /// Solves forward kinematics inside the shared Rust core.
  public func solve(_ jointValues: [Double]) throws {
    guard jointValues.count == jointCount else {
      throw ThreeLiveRoboticsError.invalidJointCount(
        expected: jointCount, actual: jointValues.count)
    }
    lock.lock()
    defer { lock.unlock() }
    for i in 0..<jointCount {
      sharedBuffer[i] = jointValues[i]
    }
    let status: Int32 = sharedBuffer.withUnsafeMutableBufferPointer { buf in
      three_live_robotics_solve(handle, buf.baseAddress, totalDoubles)
    }
    guard status == Int32(THREE_LIVE_ROBOTICS_OK) else {
      throw ThreeLiveRoboticsError.nativeCallFailed(name: "three_live_robotics_solve", code: status)
    }
  }

  internal func createRecordingHandle(data: Data) throws -> Int64 {
    lock.lock()
    defer { lock.unlock() }
    var errBuf = [UInt8](repeating: 0, count: 512)
    let recHandle: Int64 = data.withUnsafeBytes { raw in
      let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self)
      return errBuf.withUnsafeMutableBufferPointer { errPtr in
        three_live_robotics_recording_create(handle, ptr, raw.count, errPtr.baseAddress, errPtr.count)
      }
    }
    guard recHandle > 0 else {
      let msg = String(cString: errBuf)
      throw ThreeLiveRoboticsError.createFailed(
        code: recHandle,
        message: msg.isEmpty ? "unknown recording error" : msg)
    }
    return recHandle
  }

  internal func createEmbeddedRecordingHandleOrNil(glbData: Data) throws -> Int64? {
    lock.lock()
    defer { lock.unlock() }
    var errBuf = [UInt8](repeating: 0, count: 512)
    let recHandle: Int64 = glbData.withUnsafeBytes { raw in
      let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self)
      return errBuf.withUnsafeMutableBufferPointer { errPtr in
        three_live_robotics_recording_create_from_glb(
          handle, ptr, raw.count, errPtr.baseAddress, errPtr.count)
      }
    }
    if recHandle == 0 { return nil }
    guard recHandle > 0 else {
      let msg = String(cString: errBuf)
      throw ThreeLiveRoboticsError.createFailed(
        code: recHandle,
        message: msg.isEmpty ? "unknown embedded recording error" : msg)
    }
    return recHandle
  }

  internal func sampleRecordingIntoSharedBuffer(
    recordingHandle: Int64,
    timeNs: UInt64,
    trackStatuses: inout [UInt8],
    gapInfo: inout [UInt64]
  ) throws {
    lock.lock()
    defer { lock.unlock() }
    let status: Int32 = sharedBuffer.withUnsafeMutableBufferPointer { buf in
      trackStatuses.withUnsafeMutableBufferPointer { stPtr in
        gapInfo.withUnsafeMutableBufferPointer { gapPtr in
          three_live_robotics_recording_sample(
            handle,
            recordingHandle,
            timeNs,
            buf.baseAddress,
            recordingBufferDoubles,
            stPtr.baseAddress,
            stPtr.count,
            gapPtr.baseAddress,
            gapPtr.count)
        }
      }
    }
    guard status == Int32(THREE_LIVE_ROBOTICS_OK) else {
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_recording_sample", code: status)
    }
  }

  /// Samples `recordingHandle` at `timeNs` and copies root + movable local TRS and resolved joints
  /// atomically under a single `lock` acquisition, releasing `lock` before returning so callers
  /// never hold `model.lock` across `session` / `RealityKit` callbacks.
  internal func sampleRecordingAtomic(
    recordingHandle: Int64,
    timeNs: UInt64,
    trackStatuses: inout [UInt8],
    gapInfo: inout [UInt64],
    combinedLocalTrs: inout [Double],
    resolvedJoints: inout [Double]
  ) throws {
    lock.lock()
    defer { lock.unlock() }
    let status: Int32 = sharedBuffer.withUnsafeMutableBufferPointer { buf in
      trackStatuses.withUnsafeMutableBufferPointer { stPtr in
        gapInfo.withUnsafeMutableBufferPointer { gapPtr in
          three_live_robotics_recording_sample(
            handle,
            recordingHandle,
            timeNs,
            buf.baseAddress,
            recordingBufferDoubles,
            stPtr.baseAddress,
            stPtr.count,
            gapPtr.baseAddress,
            gapPtr.count)
        }
      }
    }
    guard status == Int32(THREE_LIVE_ROBOTICS_OK) else {
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_recording_sample", code: status)
    }
    let rootDoubles = robotCount * Self.trsStride
    let movableDoubles = movableNodeCount * Self.trsStride
    if combinedLocalTrs.count < rootDoubles + movableDoubles {
      combinedLocalTrs = [Double](repeating: 0.0, count: rootDoubles + movableDoubles)
    }
    for i in 0..<rootDoubles {
      combinedLocalTrs[i] = sharedBuffer[rootLocalTrsOffset + i]
    }
    for i in 0..<movableDoubles {
      combinedLocalTrs[rootDoubles + i] = sharedBuffer[movableLocalTrsOffset + i]
    }
    if resolvedJoints.count != jointCount {
      resolvedJoints = [Double](repeating: 0.0, count: jointCount)
    }
    for i in 0..<jointCount {
      resolvedJoints[i] = sharedBuffer[resolvedJointsOffset + i]
    }
  }

  public func resolvedJointsCopy() -> [Double] {
    lock.lock()
    defer { lock.unlock() }
    return Array(sharedBuffer[resolvedJointsOffset..<(resolvedJointsOffset + jointCount)])
  }

  public func withRootLocalTrs<R>(_ body: (UnsafeBufferPointer<Double>, Int) -> R) -> R {
    lock.lock()
    defer { lock.unlock() }
    return sharedBuffer.withUnsafeBufferPointer { buf in
      body(buf, rootLocalTrsOffset)
    }
  }

  public func withSharedBuffer<R>(_ body: (UnsafeBufferPointer<Double>) -> R) -> R {
    lock.lock()
    defer { lock.unlock() }
    return sharedBuffer.withUnsafeBufferPointer { buf in
      body(buf)
    }
  }

  public func resolvedJoint(at index: Int) -> Double {
    precondition(index >= 0 && index < jointCount, "joint index out of range")
    lock.lock()
    defer { lock.unlock() }
    return sharedBuffer[resolvedJointsOffset + index]
  }

  public func withMovableLocalTrs<R>(_ body: (UnsafeBufferPointer<Double>, Int) -> R) -> R {
    lock.lock()
    defer { lock.unlock() }
    return sharedBuffer.withUnsafeBufferPointer { buf in
      body(buf, movableLocalTrsOffset)
    }
  }

  public func linkWorldPose(at linkIndex: Int) -> RobotPose {
    precondition(linkIndex >= 0 && linkIndex < linkCount, "link index out of range")
    lock.lock()
    defer { lock.unlock() }
    let base = linkWorldTrsOffset + linkIndex * Self.trsStride
    return RobotPose(
      translation: [sharedBuffer[base], sharedBuffer[base + 1], sharedBuffer[base + 2]],
      rotation: [
        sharedBuffer[base + 3], sharedBuffer[base + 4], sharedBuffer[base + 5],
        sharedBuffer[base + 6],
      ])
  }

  public func frameWorldPose(at frameIndex: Int) -> RobotPose {
    precondition(frameIndex >= 0 && frameIndex < frameCount, "frame index out of range")
    lock.lock()
    defer { lock.unlock() }
    let base = frameWorldTrsOffset + frameIndex * Self.trsStride
    return RobotPose(
      translation: [sharedBuffer[base], sharedBuffer[base + 1], sharedBuffer[base + 2]],
      rotation: [
        sharedBuffer[base + 3], sharedBuffer[base + 4], sharedBuffer[base + 5],
        sharedBuffer[base + 6],
      ])
  }
}
