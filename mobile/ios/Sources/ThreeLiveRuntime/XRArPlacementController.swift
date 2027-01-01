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

#if os(iOS) && canImport(ARKit)
  import ARKit
  import RealityKit
  import UIKit
  import UIKit.UIGestureRecognizerSubclass

  /// One-finger drag for `XRArPlacementController.handlePan(_:at:)`. A second finger ends it until
  /// every finger lifts, so pinching or twisting never moves the model (matches Android).
  @available(iOS 15.0, *)
  @MainActor
  public final class XRArDragGestureRecognizer: UIPanGestureRecognizer {
    public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesBegan(touches, with: event)
      let down = (event.touches(for: self) ?? touches).filter {
        $0.phase != .ended && $0.phase != .cancelled
      }
      guard down.count > 1 else { return }
      state = state == .began || state == .changed ? .cancelled : .failed
    }
  }

  /// Runs an `ARView` in the real room: live camera, surface detection, tap to place, drag to move,
  /// pinch to scale, twist to turn, and lighting estimated from the camera.
  ///
  /// Create the view with `cameraMode: .ar`, call `start()`, call `step()` every frame, and forward
  /// gestures. `handleTap()` and `handlePan(_:at:)` return `true` when they used the gesture;
  /// otherwise it belongs to the scene.
  @available(iOS 15.0, *)
  @MainActor
  public final class XRArPlacementController: NSObject {
    /// What the user should do next.
    public enum Status: Sendable {
      case searching
      case readyToPlace
      case placed
    }

    public private(set) var placement: XRArPlacement
    public private(set) var status: Status = .searching
    public var onStatus: ((Status) -> Void)?

    private weak var arView: ARView?
    private let root: Entity
    private let wallPlacement: Bool
    private let coaching = ARCoachingOverlayView()
    private var anchor: ARAnchor?
    private var dragPoint: CGPoint?

    /// - Parameters:
    ///   - root: Entity that holds the model and has no other transform. It is hidden until
    ///     a surface is found.
    ///   - fixedScale: Keep the model at its real size instead of fitting it to a tabletop.
    ///   - wallPlacement: Detect vertical planes (`ar-placement="wall"`) instead of horizontal ones.
    public init(
      arView: ARView, root: Entity, center: SIMD3<Float>, halfExtents: SIMD3<Float>,
      fixedScale: Bool = false, wallPlacement: Bool = false
    ) {
      self.arView = arView
      self.root = root
      self.wallPlacement = wallPlacement
      placement = XRArPlacement(
        center: center, halfExtents: halfExtents, fixedScale: fixedScale,
        wallPlacement: wallPlacement)
      super.init()
    }

    public func start() {
      guard let arView else { return }
      root.isEnabled = false
      arView.automaticallyConfigureSession = false
      arView.environment.background = .cameraFeed()
      let config = ARWorldTrackingConfiguration()
      config.planeDetection = wallPlacement ? [.vertical] : [.horizontal]
      config.environmentTexturing = .automatic
      arView.session.run(config, options: [.resetTracking, .removeExistingAnchors])

      // Apple's own "move your iPhone" guide. It hides itself once a surface is found.
      coaching.session = arView.session
      coaching.goal = wallPlacement ? .verticalPlane : .horizontalPlane
      coaching.activatesAutomatically = true
      coaching.isUserInteractionEnabled = false
      coaching.frame = arView.bounds
      coaching.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      arView.addSubview(coaching)
    }

    public func stop() {
      coaching.removeFromSuperview()
      if let anchor { arView?.session.remove(anchor: anchor) }
      anchor = nil
      arView?.session.pause()
    }

    /// Call once per rendered frame.
    public func step() {
      guard let arView else { return }
      if !placement.placed {
        let middle = CGPoint(x: arView.bounds.midX, y: arView.bounds.midY)
        if let hit = surface(at: middle, in: arView) {
          placement.preview(at: Self.position(of: hit.worldTransform), camera: cameraPosition(arView))
        }
        report(placement.position == nil ? .searching : .readyToPlace)
      } else if let dragPoint {
        if let hit = surface(at: dragPoint, in: arView) {
          placement.move(to: Self.position(of: hit.worldTransform))
        }
      } else if let id = anchor?.identifier,
        let live = arView.session.currentFrame?.anchors.first(where: { $0.identifier == id })
      {
        // ARKit refines anchors as it learns the room.
        placement.move(to: Self.position(of: live.transform))
      }
      if let m = placement.matrix {
        root.setTransformMatrix(m, relativeTo: nil)
        root.isEnabled = true
      }
    }

    /// Places the model on the first tap. Returns `false` afterwards, so taps select as usual.
    public func handleTap() -> Bool {
      guard !placement.placed else { return false }
      if placement.place() {
        dropAnchor()
        report(.placed)
      }
      return true
    }

    /// Drags the placed model along real surfaces. Use with `XRArDragGestureRecognizer`; a plain pan
    /// also follows two fingers, which would move the model during a pinch or twist.
    @discardableResult
    public func handlePan(_ state: UIGestureRecognizer.State, at point: CGPoint) -> Bool {
      guard placement.placed else { return true }
      switch state {
      case .began, .changed:
        dragPoint = point
      default:
        if dragPoint != nil {
          dragPoint = nil
          dropAnchor()
        }
      }
      return true
    }

    /// - Parameter factor: Change in scale since the last call.
    public func handlePinch(factor: CGFloat) {
      placement.pinch(factor: Float(factor), twist: 0)
    }

    /// - Parameter radians: Change in rotation since the last call, clockwise.
    public func handleRotation(radians: CGFloat) {
      placement.pinch(factor: 1, twist: Float(radians))
    }

    private func report(_ next: Status) {
      guard status != next else { return }
      status = next
      onStatus?(next)
    }

    private func dropAnchor() {
      guard let arView, let p = placement.position else { return }
      if let anchor { arView.session.remove(anchor: anchor) }
      var t = matrix_identity_float4x4
      t.columns.3 = SIMD4(p, 1)
      let next = ARAnchor(name: "three-live-model", transform: t)
      arView.session.add(anchor: next)
      anchor = next
    }

    private func surface(at point: CGPoint, in arView: ARView) -> ARRaycastResult? {
      let alignment: ARRaycastQuery.TargetAlignment = wallPlacement ? .vertical : .horizontal
      return arView.raycast(from: point, allowing: .existingPlaneGeometry, alignment: alignment).first
        ?? arView.raycast(from: point, allowing: .estimatedPlane, alignment: alignment).first
    }

    private func cameraPosition(_ arView: ARView) -> SIMD3<Float> {
      arView.cameraTransform.translation
    }

    private static func position(of m: simd_float4x4) -> SIMD3<Float> {
      SIMD3(m.columns.3.x, m.columns.3.y, m.columns.3.z)
    }
  }
#endif
