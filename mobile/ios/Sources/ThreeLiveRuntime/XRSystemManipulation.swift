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

// Connects the `grab` trait to visionOS's system-managed `ManipulationComponent`. The bookkeeping
// is platform-neutral, so its tests also run on macOS.
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import Foundation
  import RealityKit
  import simd

  /// Why a grab was canceled. Raw values match `detail.reason` of the web `xr-select-cancel` event.
  public enum XRGrabCancelReason: String, Sendable {
    /// The system canceled the input that was holding the node.
    case inputLost = "input-lost"
    /// The app is no longer active.
    case sessionHidden = "session-hidden"
    /// The content is going away.
    case sessionEnd = "session-end"
  }

  /// A flat surface in the room that a node can rest on, in world space.
  struct XRRoomSurface: Equatable {
    var orientation: WorldUnderstanding.TrackedPlane.Orientation
    /// `floor`, `wall`, `ceiling` or `table`, if the system knows.
    var label: String?
    /// Points into the room.
    var normal: SIMD3<Float>
    /// The surface fills `size` around the origin of this transform's XY plane.
    var worldFromExtent: simd_float4x4
    var size: SIMD2<Float>

    /// How near a released node has to be, in meters. `MagneticSnap` uses the same distance.
    static let reach: Float = 0.35

    init(
      orientation: WorldUnderstanding.TrackedPlane.Orientation, label: String?,
      normal: SIMD3<Float>, worldFromExtent: simd_float4x4, size: SIMD2<Float>
    ) {
      self.orientation = orientation
      self.label = label
      // Only a ceiling faces down.
      let facesAway = orientation == .horizontal && (normal.y < 0) != (label == "ceiling")
      self.normal = facesAway ? -normal : normal
      self.worldFromExtent = worldFromExtent
      self.size = size
    }

    /// Whether the `anchor` trait value `anchor` allows this surface.
    func matches(_ anchor: String) -> Bool { anchor == orientation.rawValue || anchor == label }

    /// The move that puts a box with these `corners` on the nearest surface that `anchor` allows,
    /// or `nil` if none is near.
    static func move(
      corners: [SIMD3<Float>], anchor: String, surfaces: [XRRoomSurface]
    ) -> SIMD3<Float>? {
      guard !corners.isEmpty else { return nil }
      let center = corners.reduce(.zero, +) / Float(corners.count)
      var nearest: (gap: Float, normal: SIMD3<Float>)?
      for surface in surfaces where surface.matches(anchor) {
        let local = surface.worldFromExtent.inverse * SIMD4<Float>(center, 1)
        guard abs(local.x) <= surface.size.x / 2, abs(local.y) <= surface.size.y / 2 else {
          continue
        }
        let origin = surface.worldFromExtent.columns.3
        let onSurface = SIMD3<Float>(origin.x, origin.y, origin.z)
        let gap = corners.map { simd_dot($0 - onSurface, surface.normal) }.min() ?? 0
        if abs(gap) <= reach, abs(gap) < abs(nearest?.gap ?? .infinity) {
          nearest = (gap, surface.normal)
        }
      }
      return nearest.map { -$0.gap * $0.normal }
    }
  }

  /// Tracks which nodes the system is moving and keeps the session in step with their entities.
  ///
  /// Every `onStart` is followed by exactly one `onEnd` or `onCancel`.
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, tvOS 26.0, *)
  @MainActor
  final class XRSystemGrabTracker {
    var onStart: ((Int) -> Void)?
    var onMove: ((Int) -> Void)?
    var onEnd: ((Int) -> Void)?
    var onCancel: ((Int, XRGrabCancelReason) -> Void)?

    /// The surfaces that released nodes can rest on.
    var surfaces: () -> [XRRoomSurface] = { [] }

    private let live: XRLiveRealityKitSession
    /// Scene-space scale of each held node when its grab started.
    private var startScales: [Int: Float] = [:]

    init(live: XRLiveRealityKitSession) {
      self.live = live
    }

    var heldNodes: [Int] { startScales.keys.sorted() }

    func begin(_ node: Int) {
      guard startScales[node] == nil else { return }
      startScales[node] = sceneScale(of: node)
      live.setSystemHeld(node, true)
      onStart?(node)
    }

    func move(_ node: Int) {
      guard startScales[node] != nil else { return }
      live.adoptEntityTransform(forNode: node)
      onMove?(node)
    }

    /// Ends the grab of `node`, as a cancel when there is a `reason`.
    func end(_ node: Int, canceledBy reason: XRGrabCancelReason? = nil) {
      guard let startScale = startScales.removeValue(forKey: node) else { return }
      live.adoptEntityTransform(forNode: node)
      live.setSystemHeld(node, false)
      clampScale(of: node, from: startScale)
      if let reason {
        onCancel?(node, reason)
      } else {
        restOnSurface(node)
        onEnd?(node)
      }
    }

    /// Moves a node with an `anchor` trait onto the surface it was released near. It keeps its
    /// rotation.
    private func restOnSurface(_ node: Int) {
      guard let anchor = live.session.traits(at: node)?.anchor,
        let entity = live.entity(forNode: node)
      else { return }
      let bounds = entity.visualBounds(relativeTo: entity)
      guard !bounds.isEmpty else { return }
      let world = entity.transformMatrix(relativeTo: nil)
      let corners = (0..<8).map { i -> SIMD3<Float> in
        let corner = world * SIMD4<Float>(
          i & 1 == 0 ? bounds.min.x : bounds.max.x, i & 2 == 0 ? bounds.min.y : bounds.max.y,
          i & 4 == 0 ? bounds.min.z : bounds.max.z, 1)
        return SIMD3<Float>(corner.x, corner.y, corner.z)
      }
      guard let move = XRRoomSurface.move(corners: corners, anchor: anchor, surfaces: surfaces())
      else { return }
      entity.setPosition(entity.position(relativeTo: nil) + move, relativeTo: nil)
      live.adoptEntityTransform(forNode: node)
    }

    /// Applies the trait's scale range, as the web does for two-hand grabs. A node that was not
    /// resized keeps its authored scale, even outside the range.
    private func clampScale(of node: Int, from startScale: Float) {
      let scale = sceneScale(of: node)
      guard scale > 0, abs(scale - startScale) > startScale * 1e-3,
        var transform = live.session.nodeTransform(at: node)
      else { return }
      let range = live.session.traits(at: node)?.scale ?? XRLiveScaleRange()
      let clamped = min(max(scale, range.min), range.max)
      guard clamped != scale else { return }
      transform.scale *= clamped / scale
      live.setNodeTransform(node, transform)
    }

    private func sceneScale(of node: Int) -> Float {
      XRSpatialMath.decompose(live.session.sceneMatrix(of: node)).scale.x
    }
  }
#endif

#if os(visionOS) && compiler(>=6.2)
  import SwiftUI

  /// Makes nodes with a `grab` trait movable with visionOS's own `ManipulationComponent`: look and
  /// pinch, direct touch, and passing an object from hand to hand.
  ///
  /// The session follows the entity, so behaviors, physics and child nodes see where the user put
  /// it. Every `onGrabStart` is followed by exactly one `onGrabEnd` or `onGrabCancel`.
  ///
  /// ```swift
  /// RealityView { content in
  ///   content.add(root)
  ///   live.start()
  ///   grabs.onGrabEnd = { node in print("released", node) }
  ///   grabs.onGrabCancel = { node, reason in print("canceled", node, reason.rawValue) }
  ///   grabs.start(in: content)
  /// }
  /// .onChange(of: scenePhase) { _, phase in
  ///   if phase != .active { grabs.cancelGrabs(reason: .sessionHidden) }
  /// }
  /// .onDisappear { grabs.stop() }
  /// ```
  @available(visionOS 26.0, *)
  @MainActor
  public final class XRSystemManipulation {
    /// The user picked up the node with this glTF index.
    public var onGrabStart: ((_ node: Int) -> Void)? {
      get { tracker.onStart }
      set { tracker.onStart = newValue }
    }
    /// The held node moved. Read its pose from the session.
    public var onGrabMove: ((_ node: Int) -> Void)? {
      get { tracker.onMove }
      set { tracker.onMove = newValue }
    }
    /// The user let go of the node.
    public var onGrabEnd: ((_ node: Int) -> Void)? {
      get { tracker.onEnd }
      set { tracker.onEnd = newValue }
    }
    /// The grab was interrupted. The node stays where it was last moved to.
    public var onGrabCancel: ((_ node: Int, _ reason: XRGrabCancelReason) -> Void)? {
      get { tracker.onCancel }
      set { tracker.onCancel = newValue }
    }

    /// Set this to let nodes that also have an `anchor` trait rest on the surfaces it detects. A node
    /// released near a matching surface is moved onto it before `onGrabEnd`.
    public var surfaces: XRPlaneDetectionSource?

    let tracker: XRSystemGrabTracker
    private let live: XRLiveRealityKitSession
    private var subscriptions: [EventSubscription] = []

    public init(live: XRLiveRealityKitSession) {
      self.live = live
      tracker = XRSystemGrabTracker(live: live)
      tracker.surfaces = { [weak self] in self?.surfaces?.surfaces ?? [] }
    }

    /// Makes the grabbable nodes movable. Call it once their entities are loaded.
    ///
    /// Each node's collision shape becomes its bounding box.
    public func start(in content: some RealityViewContentProtocol) {
      guard subscriptions.isEmpty else { return }
      attach()
      subscriptions = [
        content.subscribe(to: ManipulationEvents.WillBegin.self) { [weak self] event in
          self?.withNode(of: event.entity) { $0.begin($1) }
        },
        content.subscribe(to: ManipulationEvents.DidUpdateTransform.self) { [weak self] event in
          self?.withNode(of: event.entity) { $0.move($1) }
        },
        content.subscribe(to: ManipulationEvents.WillRelease.self) { [weak self] event in
          let reason: XRGrabCancelReason? = event.wasCancelled ? .inputLost : nil
          self?.withNode(of: event.entity) { $0.end($1, canceledBy: reason) }
        },
        // Ends a grab that stopped without a release. After a release this does nothing.
        content.subscribe(to: ManipulationEvents.WillEnd.self) { [weak self] event in
          self?.withNode(of: event.entity) { $0.end($1, canceledBy: .inputLost) }
        },
      ]
    }

    /// Takes held nodes out of the user's hands. They can be grabbed again right away.
    ///
    /// The system does not report a hidden app, so call this when `scenePhase` leaves `.active`.
    public func cancelGrabs(reason: XRGrabCancelReason) {
      for node in tracker.heldNodes {
        tracker.end(node, canceledBy: reason)
        // Replacing the component makes the system drop its own hold.
        attach(node)
      }
    }

    /// Cancels held grabs and makes the nodes no longer grabbable.
    public func stop() {
      subscriptions = []
      for node in grabbableNodes { detach(node) }
      for node in tracker.heldNodes { tracker.end(node, canceledBy: .sessionEnd) }
    }

    func attach() {
      for node in grabbableNodes { attach(node) }
    }

    private var grabbableNodes: [Int] {
      (0..<live.session.nodeCount).filter {
        guard let traits = live.session.traits(at: $0) else { return false }
        return traits.grabbable && !traits.pointerEventsNone
      }
    }

    private func attach(_ node: Int) {
      detach(node)
      guard let entity = live.entity(forNode: node), let traits = live.session.traits(at: node)
      else { return }
      let bounds = entity.visualBounds(relativeTo: entity)
      guard !bounds.isEmpty else { return }
      let box = ShapeResource.generateBox(size: bounds.extents).offsetBy(translation: bounds.center)
      ManipulationComponent.configureEntity(entity, collisionShapes: [box])
      var manipulation = ManipulationComponent()
      // By default a released entity flies back to where it was.
      manipulation.releaseBehavior = .stay
      let twoHands = traits.grab == "2-hand"
      if !twoHands { manipulation.dynamics.secondaryRotationBehavior = .none }
      if !twoHands && traits.scale == nil { manipulation.dynamics.scalingBehavior = .none }
      entity.components.set(manipulation)
    }

    private func detach(_ node: Int) {
      live.entity(forNode: node)?.components.remove(ManipulationComponent.self)
    }

    private func withNode(of entity: Entity, _ body: (XRSystemGrabTracker, Int) -> Void) {
      guard let node = live.nodeIndex(for: entity), live.entity(forNode: node) === entity
      else { return }
      body(tracker, node)
    }
  }
#endif
