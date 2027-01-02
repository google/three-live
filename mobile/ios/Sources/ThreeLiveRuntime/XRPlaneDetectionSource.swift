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
  import simd

  /// Errors thrown when starting visionOS plane detection.
  public enum XRPlaneDetectionError: Error, LocalizedError {
    case capabilityDenied(String)
    /// Plane detection isn't available here, as in the simulator.
    case unsupported

    public var errorDescription: String? {
      switch self {
      case .capabilityDenied(let message): return message
      case .unsupported: return "Plane detection isn't supported on this device."
      }
    }
  }

  /// Supplies the real-world planes that visionOS detects, such as floors, tables, and walls.
  ///
  /// ```swift
  /// let surfaces = XRPlaneDetectionSource()
  /// try await surfaces.start()
  /// let hit = WorldUnderstanding.hitTestPlanes(
  ///   surfaces.planes, origin: origin, direction: direction)
  /// ```
  ///
  /// Requires an immersive space and `NSWorldSensingUsageDescription` in Info.plist.
  @MainActor
  public final class XRPlaneDetectionSource {
    /// Optional capability policy override (`nil` falls back to `ThreeLiveCapabilities.defaultPolicy`).
    public var capabilities: ThreeLiveCapabilities?
    /// Optional callback notified whenever plane detection is refused by capability policy.
    public var onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?
    /// The detected planes, largest first, up to `WorldUnderstanding.maxTrackedPlanes`. Empty until
    /// visionOS finds one, and when the user doesn't allow world sensing.
    public private(set) var planes: [WorldUnderstanding.TrackedPlane] = []

    private let arSession = ARKitSession()
    private var provider: PlaneDetectionProvider?
    private var updatesTask: Task<Void, Never>?
    private var tracked: [UUID: WorldUnderstanding.TrackedPlane] = [:]
    private var surfacesByID: [UUID: XRRoomSurface] = [:]

    /// Every detected plane, with its edges and what the system thinks it is.
    var surfaces: [XRRoomSurface] { Array(surfacesByID.values) }

    /// Whether the device supports ARKit plane detection.
    public static var isSupported: Bool { PlaneDetectionProvider.isSupported }

    public init() {}

    /// Starts plane detection (prompts for authorization on first use). Does nothing if it is
    /// already started.
    public func start() async throws {
      guard provider == nil else { return }
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      guard policy.check(.sensors, feature: "planeDetection", onDenied: onCapabilityDenied) else {
        throw XRPlaneDetectionError.capabilityDenied(
          "Capability 'sensors' is disabled in ThreeLiveCapabilities.")
      }
      guard Self.isSupported else { throw XRPlaneDetectionError.unsupported }
      // ARKit can't run a stopped provider again, so each start needs a new one.
      let next = PlaneDetectionProvider(alignments: [.horizontal, .vertical])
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
          let anchor = update.anchor
          let extent = anchor.geometry.extent
          let orientation: WorldUnderstanding.TrackedPlane.Orientation =
            anchor.alignment == .vertical ? .vertical : .horizontal
          let up = anchor.originFromAnchorTransform.columns.1
          self.update(
            anchor.id,
            surface: update.event == .removed
              ? nil
              : XRRoomSurface(
                orientation: orientation, label: Self.label(anchor.classification),
                normal: simd_normalize(SIMD3<Float>(up.x, up.y, up.z)),
                worldFromExtent: anchor.originFromAnchorTransform
                  * extent.anchorFromExtentTransform,
                size: SIMD2<Float>(extent.width, extent.height)))
          self.update(
            anchor.id,
            plane: update.event == .removed
              ? nil
              : Self.trackedPlane(
                orientation: orientation,
                originFromAnchor: anchor.originFromAnchorTransform,
                anchorFromExtent: extent.anchorFromExtentTransform,
                width: extent.width, height: extent.height))
        }
      }
    }

    /// Stops plane detection and clears `planes`. `start()` can be called again.
    public func stop() {
      updatesTask?.cancel()
      updatesTask = nil
      provider = nil
      arSession.stop()
      tracked.removeAll()
      surfacesByID.removeAll()
      planes = []
    }

    func update(_ id: UUID, surface: XRRoomSurface?) { surfacesByID[id] = surface }

    static func label(_ classification: PlaneAnchor.Classification) -> String? {
      switch classification {
      case .floor: return "floor"
      case .wall: return "wall"
      case .ceiling: return "ceiling"
      case .table: return "table"
      default: return nil
      }
    }

    /// Adds or replaces the plane with this ID, or removes it when `plane` is `nil`.
    func update(_ id: UUID, plane: WorldUnderstanding.TrackedPlane?) {
      tracked[id] = plane
      planes = Array(
        tracked.values.sorted { $0.radius > $1.radius }.prefix(WorldUnderstanding.maxTrackedPlanes))
    }

    /// Converts ARKit's plane to the shared type. The anchor's +Y axis is the plane normal. The
    /// plane is centered on its extent, which can be away from the anchor's origin.
    static func trackedPlane(
      orientation: WorldUnderstanding.TrackedPlane.Orientation, originFromAnchor: simd_float4x4,
      anchorFromExtent: simd_float4x4, width: Float, height: Float
    ) -> WorldUnderstanding.TrackedPlane {
      var transform = originFromAnchor
      transform.columns.3 = (originFromAnchor * anchorFromExtent).columns.3
      return WorldUnderstanding.TrackedPlane(
        anchorTransform: transform, radius: simd_length(SIMD2<Float>(width, height)) / 2,
        orientation: orientation)
    }
  }
#endif
