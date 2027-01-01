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

// visionOS has no ARView, and RealityKit reached tvOS in tvOS 26 (Swift 6.2).
#if canImport(RealityKit) && !os(visionOS) && (!os(tvOS) || compiler(>=6.2))
  import Foundation
  import RealityKit
  import simd

  #if canImport(UIKit)
    import UIKit
  #elseif canImport(AppKit)
    import AppKit
  #endif

  /// Experimental. Draws many copies of a few USDZ models ("prefabs") at the positions it is given
  /// each frame. It is separate from the ThreeLive scene classes and knows nothing about games or
  /// physics.
  ///
  /// Add `view` to your view hierarchy and call `draw` once per displayed frame. RealityKit renders
  /// on its own display loop: if you stop calling `draw` the picture freezes, and removing `view`
  /// from its window stops the rendering.
  ///
  /// Models are in meters, Y up, facing +Z, with the origin at the feet.
  @available(iOS 15.0, macOS 12.0, tvOS 26.0, *)
  @MainActor
  public final class PrefabRenderer {
    /// Shows the scene. RealityKit follows the view's size.
    public let view: ARView

    private let models = AnchorEntity(world: .zero)
    private let camera = PerspectiveCamera()
    private var prefabs: [Entity] = []
    private var instances: [Entity] = []
    private var pool = PrefabPool(prefabCount: 0)
    private var loadID = 0
    private var disposed = false

    /// - Parameter shadows: Whether the directional light casts shadows.
    public init(shadows: Bool = true) {
      #if os(iOS)
        view = ARView(frame: .zero, cameraMode: .nonAR, automaticallyConfigureSession: false)
      #else
        view = ARView(frame: .zero)
      #endif
      // Same default on web and Android.
      view.environment.background = .color(
        XRPlatformColor(red: 0x9A / 255, green: 0xD4 / 255, blue: 0xF5 / 255, alpha: 1))
      XRLiveRealityKitSession.configureStudioEnvironment(of: view)

      let light = DirectionalLight()
      light.light.intensity = 1500
      if shadows {
        var shadow = DirectionalLightComponent.Shadow()
        #if !os(tvOS)
          shadow.maximumDistance = 60
        #endif
        light.shadow = shadow
      }
      light.look(at: .zero, from: [0.5, 1, 0.8], relativeTo: nil)
      camera.camera = PerspectiveCameraComponent(near: 0.1, far: 500, fieldOfViewInDegrees: 50)

      let rig = AnchorEntity(world: .zero)
      rig.addChild(light)
      rig.addChild(camera)
      view.scene.addAnchor(rig)
      view.scene.addAnchor(models)
    }

    /// Loads USDZ files, replacing any earlier models. See `load(_:)`.
    public func load(contentsOf urls: [URL]) async throws {
      let files = try await Task.detached {
        try urls.map { try Data(contentsOf: $0, options: .mappedIfSafe) }
      }.value
      try await load(files)
    }

    /// Loads USDZ models, replacing any earlier ones. A model's place in the list is its prefab
    /// index. If one fails to load, the earlier models stay. Throws `CancellationError` if a later
    /// `load` or `dispose` came first.
    public func load(_ prefabs: [Data]) async throws {
      guard !disposed else { throw CancellationError() }
      loadID += 1
      let id = loadID
      var loaded: [Entity] = []
      for usdz in prefabs {
        loaded.append(try await RealityKitHelper.loadEntity(fromUSDZ: usdz))
      }
      guard id == loadID, !disposed else { throw CancellationError() }
      clearPrefabs()
      self.prefabs = loaded
      pool = PrefabPool(prefabCount: loaded.count)
    }

    /// Moves every copy and the camera for the next frame. Does nothing after `dispose`.
    ///
    /// - Parameters:
    ///   - poses: 12 floats per slot: prefab index + 1 (0 when empty), generation, position xyz,
    ///     unit quaternion xyzw, and scale xyz (positive). Drawn as given, without smoothing.
    ///   - camera: Position xyz, look-at target xyz, and vertical field of view in degrees. If a
    ///     number isn't finite, or there are fewer than 7, the last view is kept.
    public func draw(poses: UnsafeBufferPointer<Float>, camera: UnsafeBufferPointer<Float>) {
      guard !disposed else { return }
      pool.update(poses, host: self)
      aimCamera(camera)
    }

    /// Same as above, for Swift arrays.
    public func draw(poses: [Float], camera: [Float]) {
      poses.withUnsafeBufferPointer { poses in
        camera.withUnsafeBufferPointer { camera in
          draw(poses: poses, camera: camera)
        }
      }
    }

    /// Sets the sky color.
    #if canImport(UIKit)
      public func setBackground(_ color: UIColor) {
        view.environment.background = .color(color)
      }
    #else
      public func setBackground(_ color: NSColor) {
        view.environment.background = .color(color)
      }
    #endif

    /// Removes the view and frees the models. The renderer can't be used afterwards.
    public func dispose() {
      guard !disposed else { return }
      disposed = true
      clearPrefabs()
      view.scene.anchors.removeAll()
      view.removeFromSuperview()
    }

    private func aimCamera(_ c: UnsafeBufferPointer<Float>) {
      guard c.count >= 7, c[0..<7].allSatisfy({ $0.isFinite }) else { return }
      let position = SIMD3<Float>(c[0], c[1], c[2])
      let target = SIMD3<Float>(c[3], c[4], c[5])
      guard position != target else { return }
      // Looking straight up or down, "up" on screen is -Z on every platform.
      let vertical = simd_length(SIMD2<Float>(c[3] - c[0], c[5] - c[2])) < 1e-4
      camera.look(
        at: target, from: position, upVector: vertical ? [0, 0, -1] : [0, 1, 0], relativeTo: nil)
      let fov = min(170, max(1, c[6]))
      if fov != camera.camera.fieldOfViewInDegrees { camera.camera.fieldOfViewInDegrees = fov }
    }

    private func clearPrefabs() {
      for instance in instances { instance.removeFromParent() }
      instances = []
      prefabs = []
      pool = PrefabPool(prefabCount: 0)
    }
  }

  @available(iOS 15.0, macOS 12.0, tvOS 26.0, *)
  extension PrefabRenderer: PrefabPoolHost {
    func createInstance(of prefab: Int) -> Int {
      // The wrapper takes the pose, so the model's own root transform (such as a unit conversion)
      // is kept. Clones share meshes and materials, which lets RealityKit batch them.
      let instance = Entity()
      instance.addChild(prefabs[prefab].clone(recursive: true))
      models.addChild(instance)
      instances.append(instance)
      return instances.count - 1
    }

    func setVisible(_ visible: Bool, instance: Int) {
      instances[instance].isEnabled = visible
    }

    func place(instance: Int, poses: UnsafeBufferPointer<Float>, offset o: Int) {
      instances[instance].transform = Transform(
        scale: SIMD3<Float>(poses[o + 9], poses[o + 10], poses[o + 11]),
        rotation: simd_quatf(
          ix: poses[o + 5], iy: poses[o + 6], iz: poses[o + 7], r: poses[o + 8]),
        translation: SIMD3<Float>(poses[o + 2], poses[o + 3], poses[o + 4]))
    }
  }
#endif
