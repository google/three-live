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

/// Options for `<model-viewer>` / `<three-live>` `appendAnimation(name, options)`.
public struct XRAppendAnimationOptions: Sendable, Equatable {
  /// Number of repetitions (`nil` means loop indefinitely).
  public var repetitions: Int?
  /// Whether playback alternates forward and backward on each repetition.
  public var pingpong: Bool
  /// Target blend weight in `0...1` (default `1`).
  public var weight: Double
  /// Playback speed multiplier (`>= 0`, default `1`).
  public var timeScale: Double
  /// Fade-in duration in seconds (`0` disables fade-in; upstream `fade: true` uses `1.25`).
  public var fadeDuration: Double
  /// Time-scale warp duration in seconds (`0` disables warp; upstream `warp: true` uses `1.25`).
  public var warpDuration: Double
  /// When warping, start from the action's current `timeScale` (`true`) or from `0` (`false`).
  public var relativeWarp: Bool
  /// Optional initial playback timestamp in seconds.
  public var startTime: Double?
  /// When `true`, resets the existing action before re-applying loop and weight.
  public var stop: Bool
  /// Whether to hold the final frame when finite repetitions complete (default `true`).
  public var clampWhenFinished: Bool

  public init(
    repetitions: Int? = nil,
    pingpong: Bool = false,
    weight: Double = 1.0,
    timeScale: Double = 1.0,
    fadeDuration: Double = 0.0,
    warpDuration: Double = 0.0,
    relativeWarp: Bool = true,
    startTime: Double? = nil,
    stop: Bool = false,
    clampWhenFinished: Bool = true
  ) {
    self.repetitions = repetitions.map { max(1, $0) }
    self.pingpong = pingpong
    self.weight = weight.isFinite ? min(1.0, max(0.0, weight)) : 1.0
    self.timeScale = timeScale.isFinite ? max(0.0, timeScale) : 1.0
    self.fadeDuration = fadeDuration.isFinite ? max(0.0, fadeDuration) : 0.0
    self.warpDuration = warpDuration.isFinite ? max(0.0, warpDuration) : 0.0
    self.relativeWarp = relativeWarp
    self.startTime = startTime.flatMap { $0.isFinite ? max(0.0, $0) : nil }
    self.stop = stop
    self.clampWhenFinished = clampWhenFinished
  }
}

/// Options for `<model-viewer>` / `<three-live>` `detachAnimation(name, options)`.
public struct XRDetachAnimationOptions: Sendable, Equatable {
  /// Fade-out duration in seconds (`0` stops immediately; upstream `fade: true` defaults to `1.5`).
  public var fadeDuration: Double

  public init(fadeDuration: Double = 1.5) {
    self.fadeDuration = fadeDuration.isFinite ? max(0.0, fadeDuration) : 1.5
  }
}

/// Runtime state of a single appended animation layer.
public struct XRAppendedAnimationState: Sendable, Equatable {
  public let name: String
  public let clipIndex: Int
  public var duration: Double
  public var weight: Double
  public var effectiveWeight: Double
  public var timeScale: Double
  public var targetTimeScale: Double
  public var warpStartTimeScale: Double
  public var warpDuration: Double
  public var warpElapsed: Double
  public var time: Double
  public var repetitions: Int?
  public var completedLoops: Int
  public var pingpong: Bool
  public var fadeInDuration: Double
  public var fadeOutDuration: Double
  public var fadeElapsed: Double
  public var fadeStartWeight: Double
  public var fadingOut: Bool
  public var clampWhenFinished: Bool
  public var clamped: Bool
}

/// Cross-platform animation blending controller matching `<model-viewer>` v4.4.0
/// `appendAnimation()`, `detachAnimation()`, and `appendedAnimations`.
public struct XRAnimationBlendController: Sendable, Equatable {
  public struct ClipDescriptor: Sendable, Equatable {
    public let name: String
    public let duration: Double
    public init(name: String, duration: Double) {
      self.name = name
      self.duration = duration.isFinite ? max(0.0, duration) : 0.0
    }
  }

  public private(set) var availableClips: [ClipDescriptor] = []
  public private(set) var primaryAnimationName: String?
  public private(set) var isPaused: Bool = true
  public private(set) var layers: [XRAppendedAnimationState] = []

  public init() {}

  /// Names of currently active (non-detaching, non-clamped) appended animations.
  public var appendedAnimations: [String] {
    layers.filter { !$0.fadingOut && !$0.clamped }.map(\.name)
  }

  /// Replaces the available clips for a newly loaded model and clears blended layers.
  public mutating func setAvailableClips(_ clips: [ClipDescriptor]) {
    availableClips = clips
    clear()
  }

  /// Sets the primary `animation-name` and removes any matching blended layer to prevent collision.
  public mutating func setPrimaryAnimation(_ name: String?) {
    primaryAnimationName = name
    if let n = name {
      layers.removeAll { $0.name == n }
    }
  }

  /// Clears all appended animation layers (e.g. on `src` change or disposal).
  public mutating func clear() {
    layers.removeAll()
    isPaused = true
  }

  /// Pauses or resumes blended playback.
  public mutating func setPaused(_ paused: Bool) {
    isPaused = paused
  }

  /// Blends `name` on top of the primary animation. Returns `true` if a valid clip was appended.
  @discardableResult
  public mutating func appendAnimation(
    _ name: String,
    options: XRAppendAnimationOptions = XRAppendAnimationOptions()
  ) -> Bool {
    guard !name.isEmpty, name != primaryAnimationName else { return false }
    guard let clipIdx = availableClips.lastIndex(where: { $0.name == name }) else {
      return false
    }
    let clip = availableClips[clipIdx]
    let clampedTime = options.startTime.map {
      clip.duration > 0 ? min(clip.duration, max(0.0, $0)) : max(0.0, $0)
    }

    if let existingIdx = layers.firstIndex(where: { $0.name == name }) {
      var layer = layers[existingIdx]
      let prevScale = layer.timeScale
      if options.stop || layer.clamped {
        layer.time = 0.0
        layer.completedLoops = 0
        layer.clamped = false
      }
      if let t = clampedTime {
        layer.time = t
      }
      layer.weight = options.weight
      layer.targetTimeScale = options.timeScale
      if options.warpDuration > 0 {
        layer.warpStartTimeScale = options.relativeWarp ? prevScale : 0.0
        layer.timeScale = layer.warpStartTimeScale
        layer.warpDuration = options.warpDuration
        layer.warpElapsed = 0.0
      } else {
        layer.timeScale = options.timeScale
        layer.warpStartTimeScale = options.timeScale
        layer.warpDuration = 0.0
        layer.warpElapsed = 0.0
      }
      layer.repetitions = options.repetitions.map { layer.completedLoops + $0 }
      layer.pingpong = options.pingpong
      layer.clampWhenFinished = options.clampWhenFinished
      layer.fadingOut = false
      layer.fadeOutDuration = 0.0
      if options.fadeDuration > 0 {
        layer.fadeInDuration = options.fadeDuration
        layer.fadeElapsed = 0.0
        layer.fadeStartWeight = 0.0
        layer.effectiveWeight = 0.0
      } else {
        layer.fadeInDuration = 0.0
        layer.effectiveWeight = options.weight
      }
      layers[existingIdx] = layer
    } else {
      let initialWeight = options.fadeDuration > 0 ? 0.0 : options.weight
      let warpStart = options.warpDuration > 0 ? (options.relativeWarp ? 1.0 : 0.0) : options.timeScale
      layers.append(
        XRAppendedAnimationState(
          name: name,
          clipIndex: clipIdx,
          duration: clip.duration,
          weight: options.weight,
          effectiveWeight: initialWeight,
          timeScale: warpStart,
          targetTimeScale: options.timeScale,
          warpStartTimeScale: warpStart,
          warpDuration: options.warpDuration,
          warpElapsed: 0.0,
          time: clampedTime ?? 0.0,
          repetitions: options.repetitions,
          completedLoops: 0,
          pingpong: options.pingpong,
          fadeInDuration: options.fadeDuration,
          fadeOutDuration: 0.0,
          fadeElapsed: 0.0,
          fadeStartWeight: 0.0,
          fadingOut: false,
          clampWhenFinished: options.clampWhenFinished,
          clamped: false
        )
      )
    }
    isPaused = false
    return true
  }

  /// Detaches a blended animation clip, optionally fading it out over `options.fadeDuration`.
  @discardableResult
  public mutating func detachAnimation(
    _ name: String,
    options: XRDetachAnimationOptions = XRDetachAnimationOptions()
  ) -> Bool {
    guard !name.isEmpty, name != primaryAnimationName else { return false }
    guard availableClips.contains(where: { $0.name == name }) else { return false }
    guard let idx = layers.firstIndex(where: { $0.name == name }) else { return false }
    if options.fadeDuration > 0 {
      layers[idx].fadingOut = true
      layers[idx].fadeOutDuration = options.fadeDuration
      layers[idx].fadeElapsed = 0.0
      layers[idx].fadeStartWeight = layers[idx].effectiveWeight
      isPaused = false
    } else {
      layers.remove(at: idx)
    }
    return true
  }

  /// Advances all active blended animation layers by `dt` seconds.
  /// Returns names of repetition-limited layers that finished on this step.
  @discardableResult
  public mutating func step(dt: Double) -> [String] {
    guard !isPaused, dt.isFinite, dt > 0, !layers.isEmpty else { return [] }
    var finishedNames: [String] = []
    var kept: [XRAppendedAnimationState] = []
    kept.reserveCapacity(layers.count)

    for var layer in layers {
      if layer.warpDuration > 0 && layer.warpElapsed < layer.warpDuration {
        layer.warpElapsed += dt
        let wp = min(1.0, layer.warpElapsed / layer.warpDuration)
        layer.timeScale =
          layer.warpStartTimeScale + (layer.targetTimeScale - layer.warpStartTimeScale) * wp
      }

      if !layer.clamped {
        layer.time += dt * layer.timeScale
      }

      if layer.fadingOut {
        layer.fadeElapsed += dt
        let progress =
          layer.fadeOutDuration > 0 ? min(1.0, layer.fadeElapsed / layer.fadeOutDuration) : 1.0
        layer.effectiveWeight = layer.fadeStartWeight * (1.0 - progress)
        if progress >= 1.0 {
          continue
        }
      } else if layer.fadeInDuration > 0 && layer.fadeElapsed < layer.fadeInDuration {
        layer.fadeElapsed += dt
        let progress = min(1.0, layer.fadeElapsed / layer.fadeInDuration)
        layer.effectiveWeight = layer.weight * progress
      } else {
        layer.effectiveWeight = layer.weight
      }

      if !layer.fadingOut, !layer.clamped, layer.duration > 1e-6, let maxReps = layer.repetitions {
        let totalDur = layer.duration * Double(maxReps)
        if layer.time >= totalDur {
          layer.completedLoops = maxReps
          finishedNames.append(layer.name)
          if layer.clampWhenFinished {
            layer.time = layer.duration
            layer.clamped = true
            kept.append(layer)
          }
          continue
        }
        layer.completedLoops = Int(floor(layer.time / layer.duration))
      } else if !layer.clamped, layer.duration > 1e-6 {
        layer.completedLoops = Int(floor(layer.time / layer.duration))
      }

      kept.append(layer)
    }

    layers = kept
    return finishedNames
  }

  /// Returns the normalized playback timestamp in `[0, duration]` for a layer (accounting for pingpong & clamping).
  public static func sampleTime(for layer: XRAppendedAnimationState) -> Double {
    guard layer.duration > 1e-6 else { return 0.0 }
    if layer.clamped {
      return (layer.pingpong && (layer.completedLoops & 1) == 0) ? 0.0 : layer.duration
    }
    let loopIdx = Int(floor(layer.time / layer.duration))
    let rem = layer.time.truncatingRemainder(dividingBy: layer.duration)
    if layer.pingpong && (loopIdx & 1) == 1 {
      return layer.duration - rem
    }
    return rem
  }
}

/// Immutable snapshot of glTF primary-animation transport state (Web/Android/iOS parity).
public struct XRAnimationPlaybackSnapshot: Equatable, Sendable {
  public let names: [String]
  public let durationsSec: [Double]
  public let activeIndex: Int
  public let activeName: String
  public let playing: Bool
  public let currentTimeSec: Double
  public let durationSec: Double
  public let speed: Double
  public let looping: Bool

  public init(
    names: [String] = [],
    durationsSec: [Double] = [],
    activeIndex: Int = -1,
    activeName: String = "",
    playing: Bool = false,
    currentTimeSec: Double = 0.0,
    durationSec: Double = 0.0,
    speed: Double = 1.0,
    looping: Bool = true
  ) {
    self.names = names
    self.durationsSec = durationsSec
    self.activeIndex = activeIndex
    self.activeName = activeName
    self.playing = playing
    self.currentTimeSec = currentTimeSec
    self.durationSec = durationSec
    self.speed = speed
    self.looping = looping
  }
}

/// Public alias matching Android `AnimationClipDescriptor` for cross-platform transport APIs.
public typealias XRAnimationClipDescriptor = XRAnimationBlendController.ClipDescriptor

/// Deterministic glTF primary-animation transport state machine mirroring Android
/// `AnimationTransportController` and Web `<three-live>` playback semantics.
public struct XRAnimationTransportController: Equatable, Sendable {
  private var clips: [XRAnimationClipDescriptor] = []
  public private(set) var activeIndex: Int = -1
  public private(set) var playing: Bool = false
  public private(set) var currentTimeSec: Double = 0.0
  public private(set) var speed: Double = 1.0
  public private(set) var looping: Bool = true

  public init() {}

  public var durationSec: Double {
    (activeIndex >= 0 && activeIndex < clips.count) ? clips[activeIndex].duration : 0.0
  }

  public mutating func setClips(
    _ clips: [XRAnimationClipDescriptor],
    defaultIndex: Int = 0,
    autoPlay: Bool = false
  ) {
    self.clips = clips.map { c in
      XRAnimationClipDescriptor(name: c.name, duration: (c.duration.isFinite && c.duration > 0.0) ? c.duration : 0.0)
    }
    if self.clips.isEmpty {
      self.activeIndex = -1
    } else if defaultIndex >= 0 && defaultIndex < self.clips.count {
      self.activeIndex = defaultIndex
    } else {
      self.activeIndex = 0
    }
    self.playing = autoPlay && self.activeIndex >= 0
    self.currentTimeSec = 0.0
    self.speed = 1.0
    self.looping = true
  }

  @discardableResult
  public mutating func selectClip(index: Int, autoPlay: Bool? = nil) -> Bool {
    guard index >= 0 && index < clips.count else { return false }
    activeIndex = index
    currentTimeSec = 0.0
    if let autoPlay = autoPlay { playing = autoPlay }
    return true
  }

  @discardableResult
  public mutating func selectClip(named name: String, autoPlay: Bool? = nil) -> Bool {
    guard let idx = clips.firstIndex(where: { $0.name == name }) else { return false }
    return selectClip(index: idx, autoPlay: autoPlay)
  }

  public mutating func setPlaying(_ playing: Bool) {
    if !playing {
      self.playing = false
      return
    }
    guard !clips.isEmpty else { return }
    if activeIndex < 0 || activeIndex >= clips.count { activeIndex = 0 }
    let dur = durationSec
    if !looping && dur > 1e-6 && currentTimeSec >= dur - 1e-4 {
      currentTimeSec = 0.0
    }
    self.playing = true
  }

  /// Sets playback speed multiplier for transport UI presets (`[0.1, 4.0]`, default `1.0`).
  public mutating func setSpeed(_ speed: Double) {
    self.speed = speed.isFinite ? min(4.0, max(0.1, speed)) : 1.0
  }

  public mutating func setLoop(_ looping: Bool) {
    self.looping = looping
  }

  public mutating func seek(to timeSec: Double) {
    guard !clips.isEmpty else {
      currentTimeSec = 0.0
      return
    }
    if activeIndex < 0 || activeIndex >= clips.count { activeIndex = 0 }
    let dur = durationSec
    let clamped = timeSec.isFinite ? max(0.0, timeSec) : 0.0
    currentTimeSec = dur > 1e-6 ? min(dur, clamped) : 0.0
  }

  /// Advances transport time by `dt * speed`. Returns `true` when pose evaluation is needed
  /// (`false` when paused or empty so idle frames do zero work).
  @discardableResult
  public mutating func step(dt: Double) -> Bool {
    guard playing, activeIndex >= 0, activeIndex < clips.count, dt.isFinite, dt > 0 else {
      return false
    }
    let dur = durationSec
    if dur <= 1e-6 {
      currentTimeSec = 0.0
      if !looping { playing = false }
      return true
    }
    let delta = dt * speed
    var next = currentTimeSec + delta
    guard next.isFinite else { return false }
    if looping {
      let rem = next.truncatingRemainder(dividingBy: dur)
      next = rem < 0 ? rem + dur : rem
    } else if next >= dur {
      next = dur
      playing = false
    }
    currentTimeSec = next
    return true
  }

  public func snapshot() -> XRAnimationPlaybackSnapshot {
    XRAnimationPlaybackSnapshot(
      names: clips.map(\.name),
      durationsSec: clips.map(\.duration),
      activeIndex: activeIndex,
      activeName: (activeIndex >= 0 && activeIndex < clips.count) ? clips[activeIndex].name : "",
      playing: playing,
      currentTimeSec: currentTimeSec,
      durationSec: durationSec,
      speed: speed,
      looping: looping
    )
  }
}
