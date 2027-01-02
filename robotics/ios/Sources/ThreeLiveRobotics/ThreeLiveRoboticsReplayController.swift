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
import ThreeLiveRoboticsC
import ThreeLiveRuntime

/// Apple-platform deterministic recording replay controller connecting the shared Rust recording
/// sampler (`ThreeLiveRoboticsRecording` + `ThreeLiveRoboticsModel`) to `XRLiveRuntimeSession`
/// (and optional `XRLiveRealityKitSession`).
///
/// Updates both robot base-root local transforms (for mobile `/tf` robots) and movable link
/// local transforms in a single RealityKit sync step per frame.
@MainActor
public final class ThreeLiveRoboticsReplayController: ObservableObject {
  public let model: ThreeLiveRoboticsModel
  public let recording: ThreeLiveRoboticsRecording
  private let session: XRLiveRuntimeSession
  #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
    private weak var realityKitSession: XRLiveRealityKitSession?
  #endif

  private var clock: RobotReplayClock
  private var trackStatusScratch: [UInt8]
  private var gapInfoScratch: [UInt64] = [0, 0, 0]
  private var combinedNodeIndices: [Int] = []
  private var combinedLocalTrsScratch: [Double] = []
  private var resolvedJointsScratch: [Double] = []
  private var frameIndexById: [String: Int] = [:]
  private var robotRootNodeById: [String: Int] = [:]

  @Published public private(set) var state: RobotReplayState

  public var speed: Double {
    get { clock.speed }
    set { setSpeed(newValue) }
  }

  public var isLooping: Bool {
    get { clock.isLooping }
    set { setLooping(newValue) }
  }

  #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
    public init(
      session: XRLiveRuntimeSession,
      realityKit: XRLiveRealityKitSession? = nil,
      model: ThreeLiveRoboticsModel,
      recording: ThreeLiveRoboticsRecording
    ) throws {
      self.session = session
      self.realityKitSession = realityKit
      self.model = model
      self.recording = recording
      self.clock = RobotReplayClock(durationNs: recording.durationNs)
      self.trackStatusScratch = [UInt8](
        repeating: 0,
        count: model.jointCount + model.robotCount
          + (recording.metadata.boundObjectNodeIndices?.count ?? 0))
      self.state = RobotReplayState(
        isPlaying: false,
        currentTimeNs: 0,
        durationNs: recording.durationNs,
        speed: 1.0,
        isLooping: false,
        overallStatus: .valid,
        activeGapStartNs: nil,
        activeGapEndNs: nil,
        jointStatuses: [],
        robotBaseStatuses: [],
        objectStatuses: [],
        resolvedJoints: [],
        metadata: recording.metadata)
      self.buildLookupTables()
      try self.sampleAndApply(timeNs: 0)
    }

    public convenience init(
      session: XRLiveRuntimeSession,
      realityKit: XRLiveRealityKitSession? = nil,
      glbData: Data,
      tlrecData: Data
    ) throws {
      let model = try ThreeLiveRoboticsModel(data: glbData)
      let rec = try ThreeLiveRoboticsRecording(model: model, data: tlrecData)
      try self.init(session: session, realityKit: realityKit, model: model, recording: rec)
    }

    public convenience init(
      realityKit: XRLiveRealityKitSession,
      glbData: Data,
      tlrecData: Data
    ) throws {
      try self.init(
        session: realityKit.session, realityKit: realityKit, glbData: glbData, tlrecData: tlrecData)
    }

    public static func fromEmbeddedGlb(
      session: XRLiveRuntimeSession,
      realityKit: XRLiveRealityKitSession? = nil,
      glbData: Data
    ) throws -> ThreeLiveRoboticsReplayController? {
      let model = try ThreeLiveRoboticsModel(data: glbData)
      guard let rec = try ThreeLiveRoboticsRecording.fromEmbeddedGlb(model: model, glbData: glbData)
      else {
        return nil
      }
      return try ThreeLiveRoboticsReplayController(
        session: session, realityKit: realityKit, model: model, recording: rec)
    }

    public static func fromEmbeddedGlb(
      realityKit: XRLiveRealityKitSession,
      glbData: Data
    ) throws -> ThreeLiveRoboticsReplayController? {
      try fromEmbeddedGlb(session: realityKit.session, realityKit: realityKit, glbData: glbData)
    }
  #else
    public init(
      session: XRLiveRuntimeSession,
      model: ThreeLiveRoboticsModel,
      recording: ThreeLiveRoboticsRecording
    ) throws {
      self.session = session
      self.model = model
      self.recording = recording
      self.clock = RobotReplayClock(durationNs: recording.durationNs)
      self.trackStatusScratch = [UInt8](
        repeating: 0,
        count: model.jointCount + model.robotCount
          + (recording.metadata.boundObjectNodeIndices?.count ?? 0))
      self.state = RobotReplayState(
        isPlaying: false,
        currentTimeNs: 0,
        durationNs: recording.durationNs,
        speed: 1.0,
        isLooping: false,
        overallStatus: .valid,
        activeGapStartNs: nil,
        activeGapEndNs: nil,
        jointStatuses: [],
        robotBaseStatuses: [],
        objectStatuses: [],
        resolvedJoints: [],
        metadata: recording.metadata)
      self.buildLookupTables()
      try self.sampleAndApply(timeNs: 0)
    }

    public convenience init(
      session: XRLiveRuntimeSession,
      glbData: Data,
      tlrecData: Data
    ) throws {
      let model = try ThreeLiveRoboticsModel(data: glbData)
      let rec = try ThreeLiveRoboticsRecording(model: model, data: tlrecData)
      try self.init(session: session, model: model, recording: rec)
    }

    public static func fromEmbeddedGlb(
      session: XRLiveRuntimeSession,
      glbData: Data
    ) throws -> ThreeLiveRoboticsReplayController? {
      let model = try ThreeLiveRoboticsModel(data: glbData)
      guard let rec = try ThreeLiveRoboticsRecording.fromEmbeddedGlb(model: model, glbData: glbData)
      else {
        return nil
      }
      return try ThreeLiveRoboticsReplayController(session: session, model: model, recording: rec)
    }
  #endif

  private func buildLookupTables() {
    let objectNodes = recording.metadata.boundObjectNodeIndices ?? []
    combinedNodeIndices = model.robotRootNodeIndices + model.movableNodeIndices + objectNodes
    combinedLocalTrsScratch = [Double](
      repeating: 0.0, count: combinedNodeIndices.count * ThreeLiveRoboticsModel.trsStride)
    resolvedJointsScratch = [Double](repeating: 0.0, count: model.jointCount)
    for (idx, f) in model.metadata.frames.enumerated() {
      if frameIndexById[f.id] == nil { frameIndexById[f.id] = idx }
      frameIndexById["\(f.robotId)/\(f.id)"] = idx
    }
    for r in model.metadata.robots {
      robotRootNodeById[r.id] = r.nodeIndex
    }
  }

  public func play() {
    let saved = clock
    let prevT = clock.currentTimeNs
    clock.play()
    if clock.currentTimeNs != prevT {
      do {
        try sampleAndApply(timeNs: clock.currentTimeNs)
      } catch {
        clock = saved
      }
    } else {
      publishMetadataOnly()
    }
  }

  public func pause() {
    guard clock.isPlaying else { return }
    clock.pause()
    publishMetadataOnly()
  }

  @discardableResult
  public func seek(toNs timeNs: UInt64) -> RobotReplayState {
    let saved = clock
    let clamped = clock.seek(toNs: timeNs)
    do {
      try sampleAndApply(timeNs: clamped)
    } catch {
      clock = saved
    }
    return state
  }

  public func setSpeed(_ newSpeed: Double) {
    guard (try? clock.setSpeed(newSpeed)) != nil else { return }
    publishMetadataOnly()
  }

  public func setLooping(_ looping: Bool) {
    clock.setLooping(looping)
    publishMetadataOnly()
  }

  @discardableResult
  public func advance(dtSeconds: Double) -> RobotReplayState {
    guard clock.isPlaying, dtSeconds.isFinite, dtSeconds > 0 else { return state }
    let clampedSec = min(dtSeconds, Double(RobotReplayClock.maxSafeTimeNs) / 1e9)
    let dtNanos = UInt64((clampedSec * 1e9).rounded())
    return advance(dtNanos: dtNanos)
  }

  @discardableResult
  public func advance(dtNanos: UInt64) -> RobotReplayState {
    guard clock.isPlaying, dtNanos > 0 else { return state }
    let saved = clock
    let prevT = clock.currentTimeNs
    let wasPlaying = clock.isPlaying
    let nextT = clock.advance(dtNanos: dtNanos)
    if nextT != prevT || clock.isPlaying != wasPlaying {
      do {
        try sampleAndApply(timeNs: nextT)
      } catch {
        clock = saved
      }
    }
    return state
  }

  /// Returns the named frame's latest world pose in glTF scene space (`Y-up`).
  public func getFramePose(_ frameId: String) -> RobotPose? {
    guard let idx = frameIndexById[frameId] else { return nil }
    return model.frameWorldPose(at: idx)
  }

  /// Returns the named frame's latest pose in its robot's native base-root coordinate frame
  /// (e.g. ROS REP-103 `Z-up`), matching `getFramePoseInRobotSpace` on Android and Web.
  public func getFramePoseInRobotSpace(_ frameId: String) -> RobotPose? {
    guard let idx = frameIndexById[frameId] else { return nil }
    let meta = model.metadata.frames[idx]
    let world = model.frameWorldPose(at: idx)
    guard let rootNi = robotRootNodeById[meta.robotId] else { return world }
    #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
      let activeSession = realityKitSession?.session ?? session
    #else
      let activeSession = session
    #endif
    return ThreeLiveRoboticsController.transformWorldPoseToRobotSpace(
      session: activeSession, rootNodeIndex: rootNi, world: world)
  }

  private func publishMetadataOnly() {
    state = RobotReplayState(
      isPlaying: clock.isPlaying,
      currentTimeNs: clock.currentTimeNs,
      durationNs: clock.durationNs,
      speed: clock.speed,
      isLooping: clock.isLooping,
      overallStatus: state.overallStatus,
      activeGapStartNs: state.activeGapStartNs,
      activeGapEndNs: state.activeGapEndNs,
      jointStatuses: state.jointStatuses,
      robotBaseStatuses: state.robotBaseStatuses,
      objectStatuses: state.objectStatuses,
      resolvedJoints: state.resolvedJoints,
      metadata: recording.metadata)
  }

  /// Restores all bound scene object nodes to their original glTF bind-pose local TRS.
  /// Does not pause active playback; the next `advance()` will overwrite transforms if playing.
  public func resetBoundObjects() {
    let nodes = recording.metadata.boundObjectNodeIndices ?? []
    let defaults = recording.metadata.boundObjectDefaultTrs ?? []
    guard !nodes.isEmpty, defaults.count == nodes.count,
      defaults.allSatisfy({ $0.count == ThreeLiveRoboticsModel.trsStride })
    else { return }
    var trs = [Double](repeating: 0.0, count: nodes.count * ThreeLiveRoboticsModel.trsStride)
    for i in 0..<nodes.count {
      let off = i * ThreeLiveRoboticsModel.trsStride
      for k in 0..<ThreeLiveRoboticsModel.trsStride {
        trs[off + k] = defaults[i][k]
      }
    }
    trs.withUnsafeBufferPointer { buf in
      #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
        if let rk = realityKitSession {
          rk.applyNodeLocalTransforms(
            nodeIndices: nodes, localTrs: buf, offset: 0, count: nodes.count)
          return
        }
      #endif
      session.applyNodeLocalTransforms(
        nodeIndices: nodes, localTrs: buf, offset: 0, count: nodes.count)
    }
  }

  private func sampleAndApply(timeNs: UInt64) throws {
    let objectCount = recording.metadata.boundObjectNodeIndices?.count ?? 0
    // Acquire and release `model.lock` atomically BEFORE invoking `session`/`RealityKit`,
    // eliminating any re-entrant deadlock if a delegate reads poses during `flush()`.
    try model.sampleRecordingAtomic(
      recordingHandle: recording.nativeHandle(),
      timeNs: timeNs,
      trackStatuses: &trackStatusScratch,
      gapInfo: &gapInfoScratch,
      combinedLocalTrs: &combinedLocalTrsScratch,
      resolvedJoints: &resolvedJointsScratch,
      objectCount: objectCount)

    if !combinedNodeIndices.isEmpty {
      combinedLocalTrsScratch.withUnsafeBufferPointer { buf in
        #if canImport(RealityKit) && (os(iOS) || os(visionOS) || os(macOS))
          if let rk = realityKitSession {
            rk.applyNodeLocalTransforms(
              nodeIndices: combinedNodeIndices,
              localTrs: buf,
              offset: 0,
              count: combinedNodeIndices.count)
            return
          }
        #endif
        session.applyNodeLocalTransforms(
          nodeIndices: combinedNodeIndices,
          localTrs: buf,
          offset: 0,
          count: combinedNodeIndices.count)
      }
    }

    let overall = RobotReplayOverallStatus(rawCode: gapInfoScratch[0])
    // Matches `THREE_LIVE_ROBOTICS_NO_GAP_SENTINEL` (`UINT64_MAX`).
    let noGap = UInt64.max
    let gapStart: UInt64? = gapInfoScratch[1] == noGap ? nil : gapInfoScratch[1]
    let gapEnd: UInt64? = gapInfoScratch[2] == noGap ? nil : gapInfoScratch[2]
    let jStatuses = (0..<model.jointCount).map { RobotTrackStatus(rawCode: trackStatusScratch[$0]) }
    let bStatuses = (0..<model.robotCount).map {
      RobotTrackStatus(rawCode: trackStatusScratch[model.jointCount + $0])
    }
    let oStatuses = (0..<objectCount).map {
      RobotTrackStatus(rawCode: trackStatusScratch[model.jointCount + model.robotCount + $0])
    }

    state = RobotReplayState(
      isPlaying: clock.isPlaying,
      currentTimeNs: timeNs,
      durationNs: clock.durationNs,
      speed: clock.speed,
      isLooping: clock.isLooping,
      overallStatus: overall,
      activeGapStartNs: gapStart,
      activeGapEndNs: gapEnd,
      jointStatuses: jStatuses,
      robotBaseStatuses: bStatuses,
      objectStatuses: oStatuses,
      resolvedJoints: resolvedJointsScratch,
      metadata: recording.metadata)
  }
}
