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

public enum RobotTrackStatus: UInt8, Equatable, Sendable {
  case valid = 0
  case gap = 1
  case noData = 2
  case untracked = 3

  public init(rawCode: UInt8) {
    self = RobotTrackStatus(rawValue: rawCode) ?? .untracked
  }
}

public enum RobotReplayOverallStatus: UInt64, Equatable, Sendable {
  case valid = 0
  case partialGap = 1
  case allGap = 2
  case noData = 3

  public init(rawCode: UInt64) {
    self = RobotReplayOverallStatus(rawValue: rawCode) ?? .noData
  }
}

public enum RobotTimelineGapKind: String, Codable, Equatable, Sendable {
  case all
  case partial
}

public struct RobotTimelineGap: Codable, Equatable, Sendable {
  public let startNs: UInt64
  public let endNs: UInt64
  public let kind: RobotTimelineGapKind

  public init(startNs: UInt64, endNs: UInt64, kind: RobotTimelineGapKind) {
    self.startNs = startNs
    self.endNs = endNs
    self.kind = kind
  }
}

public struct RobotRecordingExtraMetadata: Codable, Equatable, Sendable {
  public let taskId: String?
  public let taskInstruction: String?
  public let fixedFrame: String?
  public let originOffsetRos: [Double]?
}

public struct RobotBoundRecordingMetadata: Codable, Equatable, Sendable {
  public let schemaVersion: UInt32
  public let sourceFormat: String
  public let startTimeNs: String?
  public let durationNs: UInt64
  public let metadata: RobotRecordingExtraMetadata
  public let boundJointIndices: [Int]
  public let boundRobotIndices: [Int]
  public let boundObjectNodeIndices: [Int]?
  public let boundObjectIds: [String]?
  public let boundObjectDefaultTrs: [[Double]]?
  public let ignoredMimicJointIds: [String]?
  public let unmatchedJointIds: [String]
  public let unmatchedRobotIds: [String]
  public let unmatchedObjectIds: [String]?
  public let timelineGaps: [RobotTimelineGap]
}

public struct RobotReplayState: Equatable, Sendable {
  public let isPlaying: Bool
  public let currentTimeNs: UInt64
  public let durationNs: UInt64
  public let speed: Double
  public let isLooping: Bool
  public let overallStatus: RobotReplayOverallStatus
  public let activeGapStartNs: UInt64?
  public let activeGapEndNs: UInt64?
  public let jointStatuses: [RobotTrackStatus]
  public let robotBaseStatuses: [RobotTrackStatus]
  public let objectStatuses: [RobotTrackStatus]
  public let resolvedJoints: [Double]
  public let metadata: RobotBoundRecordingMetadata

  public var isInGap: Bool { overallStatus != .valid }
}

/// Owns a native Rust `BoundRecording` handle bound to a `ThreeLiveRoboticsModel`.
public final class ThreeLiveRoboticsRecording {
  private let lock = NSLock()
  private var handle: Int64
  public let metadata: RobotBoundRecordingMetadata
  public var durationNs: UInt64 { metadata.durationNs }

  private init(handle: Int64, metadata: RobotBoundRecordingMetadata) {
    self.handle = handle
    self.metadata = metadata
  }

  public convenience init(model: ThreeLiveRoboticsModel, data: Data) throws {
    let recHandle = try model.createRecordingHandle(data: data)
    let meta = try Self.loadMetadataOrDestroy(recHandle)
    self.init(handle: recHandle, metadata: meta)
  }

  public static func fromEmbeddedGlb(
    model: ThreeLiveRoboticsModel,
    glbData: Data
  ) throws -> ThreeLiveRoboticsRecording? {
    guard let recHandle = try model.createEmbeddedRecordingHandleOrNil(glbData: glbData) else {
      return nil
    }
    let meta = try loadMetadataOrDestroy(recHandle)
    return ThreeLiveRoboticsRecording(handle: recHandle, metadata: meta)
  }

  private static func loadMetadataOrDestroy(_ recHandle: Int64) throws -> RobotBoundRecordingMetadata {
    let metaLen = three_live_robotics_recording_metadata_json(recHandle, nil, 0)
    guard metaLen > 0 else {
      three_live_robotics_recording_destroy(recHandle)
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_recording_metadata_json", code: metaLen)
    }
    var metaBytes = [UInt8](repeating: 0, count: Int(metaLen))
    let copied = metaBytes.withUnsafeMutableBufferPointer { mp in
      three_live_robotics_recording_metadata_json(recHandle, mp.baseAddress, mp.count)
    }
    guard copied == metaLen else {
      three_live_robotics_recording_destroy(recHandle)
      throw ThreeLiveRoboticsError.nativeCallFailed(
        name: "three_live_robotics_recording_metadata_json", code: copied)
    }
    do {
      return try JSONDecoder().decode(RobotBoundRecordingMetadata.self, from: Data(metaBytes))
    } catch {
      three_live_robotics_recording_destroy(recHandle)
      throw error
    }
  }

  internal func nativeHandle() -> Int64 {
    lock.lock()
    defer { lock.unlock() }
    return handle
  }

  deinit {
    if handle > 0 {
      three_live_robotics_recording_destroy(handle)
      handle = 0
    }
  }
}

/// Pure, deterministic playback clock matching `robotics/core/src/recording.rs:ReplayClock`.
public struct RobotReplayClock: Equatable, Sendable {
  public static let minSpeed: Double = 0.0625
  public static let maxSpeed: Double = 16.0
  public static let maxSafeTimeNs: UInt64 = 9_007_199_254_740_991

  public let durationNs: UInt64
  public private(set) var currentTimeNs: UInt64 = 0
  private var fracNs: Double = 0.0
  public private(set) var isPlaying: Bool = false
  public private(set) var speed: Double = 1.0
  public private(set) var isLooping: Bool = false

  public init(durationNs: UInt64) {
    self.durationNs = min(durationNs, Self.maxSafeTimeNs)
  }

  public mutating func play() {
    if durationNs > 0 && currentTimeNs >= durationNs {
      currentTimeNs = 0
      fracNs = 0.0
    }
    isPlaying = true
  }

  public mutating func pause() {
    isPlaying = false
  }

  @discardableResult
  public mutating func seek(toNs timeNs: UInt64) -> UInt64 {
    currentTimeNs = min(timeNs, durationNs)
    fracNs = 0.0
    return currentTimeNs
  }

  public mutating func setSpeed(_ newSpeed: Double) throws {
    guard newSpeed.isFinite, newSpeed > 0 else {
      throw ThreeLiveRoboticsError.invalidArgument("playback speed must be finite and positive")
    }
    speed = min(max(newSpeed, Self.minSpeed), Self.maxSpeed)
  }

  public mutating func setLooping(_ looping: Bool) {
    isLooping = looping
  }

  @discardableResult
  public mutating func advance(dtNanos: UInt64) -> UInt64 {
    guard isPlaying, dtNanos > 0 else { return currentTimeNs }
    if durationNs == 0 {
      if !isLooping { isPlaying = false }
      currentTimeNs = 0
      fracNs = 0.0
      return 0
    }
    let scaled = Double(dtNanos) * speed + fracNs
    let stepNs: UInt64
    if !scaled.isFinite || scaled <= 0 {
      fracNs = 0.0
      stepNs = 0
    } else if scaled >= Double(Self.maxSafeTimeNs) {
      fracNs = 0.0
      stepNs = Self.maxSafeTimeNs
    } else {
      let whole = floor(scaled)
      fracNs = scaled - whole
      stepNs = UInt64(whole)
    }
    let (next, overflow) = currentTimeNs.addingReportingOverflow(stepNs)
    if overflow || next >= durationNs {
      if isLooping {
        currentTimeNs = overflow ? (UInt64.max % durationNs) : (next % durationNs)
      } else {
        currentTimeNs = durationNs
        fracNs = 0.0
        isPlaying = false
      }
    } else {
      currentTimeNs = next
    }
    return currentTimeNs
  }
}
