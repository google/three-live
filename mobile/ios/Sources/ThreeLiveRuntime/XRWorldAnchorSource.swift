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

#if os(visionOS)
  import ARKit
  import Foundation

  /// Errors thrown by `XRWorldAnchorSource`.
  public enum XRWorldAnchorError: Error, LocalizedError {
    case capabilityDenied(String)
    /// Call `start()` first.
    case notStarted

    public var errorDescription: String? {
      switch self {
      case .capabilityDenied(let message): return message
      case .notStarted: return "Call start() on XRWorldAnchorSource first."
      }
    }
  }

  /// Keeps a model at the same place in the room across launches on visionOS.
  ///
  /// The world origin changes each time the app runs. This saves one place as a system world
  /// anchor, and reports where it is now:
  ///
  /// ```swift
  /// let place = XRWorldAnchorSource(name: "room-a")
  /// place.onUpdate = { pose in
  ///   root.setPosition(pose.position, relativeTo: nil)
  ///   root.setOrientation(pose.orientation, relativeTo: nil)
  /// }
  /// try await place.start()
  /// // When the user has placed the model:
  /// try await place.save(XRPose(matrix: root.transformMatrix(relativeTo: nil)))
  /// ```
  ///
  /// Nodes moved inside the model are saved relative to it, by `savePersistedAnchors()`.
  ///
  /// Requires an immersive space. The simulator can't save world anchors, so `save(_:)` throws
  /// there.
  @MainActor
  public final class XRWorldAnchorSource {
    /// Optional capability policy override (`nil` falls back to `ThreeLiveCapabilities.defaultPolicy`).
    public var capabilities: ThreeLiveCapabilities?
    /// Optional callback notified whenever world anchors are refused by capability policy.
    public var onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?
    /// Called with the world-space pose when visionOS finds the saved place, and when it corrects
    /// it. Ignore it while the user is moving the model.
    public var onUpdate: ((XRPose) -> Void)?
    /// The world-space pose of the saved place, or `nil` until visionOS finds it.
    public private(set) var pose: XRPose?

    private let storageKey: String
    private let defaults: UserDefaults
    private let arSession = ARKitSession()
    private var provider: WorldTrackingProvider?
    private var updatesTask: Task<Void, Never>?

    /// Whether the device supports ARKit world tracking.
    public static var isSupported: Bool { WorldTrackingProvider.isSupported }

    /// - Parameters:
    ///   - name: Identifies the saved place. Use a different name for each model.
    ///   - defaults: Where the ID of the system anchor is stored.
    public init(name: String, defaults: UserDefaults = .standard) {
      storageKey = "xr-live:world-anchor:" + name
      self.defaults = defaults
    }

    /// Whether a place is saved, even if visionOS hasn't found it yet.
    public var hasSavedPlace: Bool { savedID != nil }

    private(set) var savedID: UUID? {
      get { defaults.string(forKey: storageKey).flatMap(UUID.init(uuidString:)) }
      set { defaults.set(newValue?.uuidString, forKey: storageKey) }
    }

    /// Anchors that are no longer used but may still be in the system. They are removed when
    /// ARKit next reports them.
    private(set) var leftoverIDs: Set<UUID> {
      get {
        let stored = defaults.stringArray(forKey: storageKey + ":leftover") ?? []
        return Set(stored.compactMap(UUID.init(uuidString:)))
      }
      set {
        let strings = newValue.isEmpty ? nil : newValue.map(\.uuidString)
        defaults.set(strings, forKey: storageKey + ":leftover")
      }
    }

    /// Starts looking for the saved place. Does nothing if it is already started.
    public func start() async throws {
      guard provider == nil else { return }
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      for capability in [ThreeLiveCapability.sensors, .storage] {
        guard policy.check(capability, feature: "worldAnchor", onDenied: onCapabilityDenied) else {
          throw XRWorldAnchorError.capabilityDenied(
            "Capability '\(capability.rawValue)' is disabled in ThreeLiveCapabilities.")
        }
      }
      // ARKit can't run a stopped provider again, so each start needs a new one.
      let next = WorldTrackingProvider()
      provider = next
      do {
        try await arSession.run([next])
      } catch {
        if provider === next { provider = nil }
        throw error
      }
      // stop() or task cancellation may have run while ARKit was starting.
      guard provider === next, !Task.isCancelled else {
        if provider === next {
          provider = nil
          arSession.stop()
        } else if provider == nil {
          arSession.stop()
        }
        return
      }
      let updates = next.anchorUpdates
      updatesTask = Task { @MainActor [weak self] in
        defer {
          if let self, self.provider === next {
            self.updatesTask = nil
            self.provider = nil
          }
        }
        for await update in updates {
          guard let self, !Task.isCancelled, self.provider === next else { return }
          if update.event == .added, self.leftoverIDs.contains(update.anchor.id) {
            try? await self.remove(update.anchor.id, from: next)
            continue
          }
          self.update(
            update.anchor.id, pose: XRPose(matrix: update.anchor.originFromAnchorTransform),
            tracked: update.anchor.isTracked, removed: update.event == .removed)
        }
      }
    }

    /// Stops looking for the saved place, and keeps it for the next `start()`.
    public func stop() {
      updatesTask?.cancel()
      updatesTask = nil
      provider = nil
      pose = nil
      arSession.stop()
    }

    /// Saves this world-space pose, and replaces the place that was saved before.
    public func save(_ pose: XRPose) async throws {
      guard let provider else { throw XRWorldAnchorError.notStarted }
      let anchor = WorldAnchor(originFromAnchorTransform: pose.matrix)
      try await provider.addAnchor(anchor)
      let previous = savedID
      savedID = anchor.id
      if self.provider === provider { self.pose = pose }
      if let previous { try? await remove(previous, from: provider) }
    }

    /// Forgets the saved place.
    public func clear() async throws {
      guard let provider else { throw XRWorldAnchorError.notStarted }
      guard let id = savedID else { return }
      savedID = nil
      pose = nil
      try await remove(id, from: provider)
    }

    /// Remembers the anchor until it is gone, because `stop()` or an error can prevent this.
    private func remove(_ id: UUID, from provider: WorldTrackingProvider) async throws {
      leftoverIDs.insert(id)
      try await provider.removeAnchor(forID: id)
      leftoverIDs.remove(id)
    }

    /// Applies an anchor update from ARKit, which also reports the app's other anchors.
    func update(_ id: UUID, pose: XRPose, tracked: Bool, removed: Bool) {
      if removed { leftoverIDs.remove(id) }
      guard id == savedID else { return }
      if removed {
        savedID = nil
        self.pose = nil
      } else if tracked {
        self.pose = pose
        onUpdate?(pose)
      }
    }
  }
#endif
