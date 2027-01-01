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
  import QuartzCore

  /// Errors thrown when starting visionOS head tracking.
  public enum XRHeadTrackingError: Error, LocalizedError {
    case capabilityDenied(String)

    public var errorDescription: String? {
      switch self {
      case .capabilityDenied(let message): return message
      }
    }
  }

  /// Supplies the head pose on visionOS for lazy follow, `faceUser`, and orbit target `"head"`.
  ///
  /// ```swift
  /// let head = XRHeadTrackingSource()
  /// live.headPoseProvider = { head.headPose }
  /// try await head.start()
  /// ```
  ///
  /// Start it once your `ImmersiveSpace` is open, and stop it when the space closes. visionOS
  /// doesn't report a usable head pose without one.
  @MainActor
  public final class XRHeadTrackingSource {
    /// Optional capability policy override (`nil` falls back to `ThreeLiveCapabilities.defaultPolicy`).
    public var capabilities: ThreeLiveCapabilities?
    /// Optional callback notified whenever head tracking is refused by capability policy.
    public var onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?

    private let arSession = ARKitSession()
    private var provider: WorldTrackingProvider?

    /// Whether the device supports ARKit world tracking.
    public static var isSupported: Bool { WorldTrackingProvider.isSupported }

    public init() {}

    /// The current world-space head pose, or `nil` while it isn't tracked.
    public var headPose: XRPose? {
      guard let provider, provider.state == .running,
        let device = provider.queryDeviceAnchor(atTimestamp: CACurrentMediaTime()),
        device.isTracked
      else { return nil }
      return XRPose(matrix: device.originFromAnchorTransform)
    }

    /// Starts head tracking. Does nothing if it is already started.
    public func start() async throws {
      guard provider == nil else { return }
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      guard policy.check(.sensors, feature: "headTracking", onDenied: onCapabilityDenied) else {
        throw XRHeadTrackingError.capabilityDenied(
          "Capability 'sensors' is disabled in ThreeLiveCapabilities.")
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
    }

    /// Stops head tracking. `start()` can be called again.
    public func stop() {
      provider = nil
      arSession.stop()
    }
  }
#endif
