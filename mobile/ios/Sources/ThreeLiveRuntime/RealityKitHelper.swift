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

// RealityKit reached tvOS in tvOS 26 (Xcode 26, Swift 6.2), so on tvOS this helper requires
// tvOS 26 while the compiler itself (`ThreeCompiler`) keeps the package's tvOS 15 floor.
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import Combine
  import Dispatch
  import Foundation
  import RealityKit

  /// Errors thrown while bridging compiled USDZ bytes into RealityKit.
  public enum RealityKitHelperError: Error, LocalizedError {
    /// The RealityKit load publisher completed without producing an entity.
    case entityLoadProducedNoResult

    public var errorDescription: String? {
      switch self {
      case .entityLoadProducedNoResult:
        return "RealityKit finished loading without producing an Entity"
      }
    }
  }

  /// Helper utilities for loading procedural Three.js models directly into Apple RealityKit.
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, tvOS 26.0, *)
  public enum RealityKitHelper {

    /// Serial queue for temporary-file writes, kept off both the main actor and the
    /// cooperative thread pool.
    private static let ioQueue = DispatchQueue(
      label: "com.google.threelive.realitykit.io",
      qos: .userInitiated
    )

    /// Compiles a Three.js script on a background thread and streams it into a RealityKit
    /// `Entity` via native USDZ.
    ///
    /// - Parameters:
    ///   - script: The procedural Three.js JavaScript code.
    ///   - ambientOcclusion: Optional ambient occlusion settings. When `.auto`, `.bake`, or
    ///     `.gtao` is passed, static meshes automatically receive native Rust baked vertex AO
    ///     in `primvars:displayColor` (skipping scenes that already called `AOBaker.bake`).
    /// - Returns: A RealityKit `Entity` loaded from the compiled USDZ bytes.
    @MainActor
    public static func loadEntity(
      from script: String,
      ambientOcclusion: XRAmbientOcclusionOptions = .off
    ) async throws -> Entity {
      let usdzData = try await ThreeCompiler.compileUSDZ(
        script, ambientOcclusion: ambientOcclusion)
      return try await loadEntity(fromUSDZ: usdzData)
    }

    /// Loads a RealityKit `Entity` directly from binary USDZ Data.
    ///
    /// - Parameter usdzData: The binary USDZ archive data.
    /// - Returns: A RealityKit `Entity`.
    @MainActor
    public static func loadEntity(fromUSDZ usdzData: Data) async throws -> Entity {
      let tempURL = try await writeTemporaryUSDZ(usdzData)

      defer {
        try? FileManager.default.removeItem(at: tempURL)
      }

      let entity: Entity
      if #available(iOS 18.0, macOS 15.0, visionOS 1.0, *) {
        entity = try await Entity(contentsOf: tempURL)
      } else {
        entity = try await loadEntityWithoutBlocking(contentsOf: tempURL)
      }
      stripEmbeddedAnchoring(entity, depth: 0)
      return entity
    }

    /// Loads a RealityKit `Entity` from binary GLB Data by transcoding directly to USDZ.
    ///
    /// - Parameters:
    ///   - glbData: The binary GLB data.
    ///   - ambientOcclusion: Optional ambient occlusion settings. When `.auto`, `.bake`, or
    ///     `.gtao` is passed, static meshes automatically receive native Rust baked vertex AO
    ///     in `primvars:displayColor` (skipping GLBs already marked `threeLiveAOBaked`).
    /// - Returns: A RealityKit `Entity`.
    @MainActor
    public static func loadEntity(
      fromGLB glbData: Data,
      ambientOcclusion: XRAmbientOcclusionOptions = .off
    ) async throws -> Entity {
      let usdzData = try await ThreeCompiler.glbToUSDZ(
        glbData, ambientOcclusion: ambientOcclusion)
      return try await loadEntity(fromUSDZ: usdzData)
    }

    /// Applies decoupled per-material glass/explicit `envMapIntensity` calibration to a
    /// RealityKit `PhysicallyBasedMaterial`, preserving clearcoat/specular sky reflections
    /// when scene diffuse IBL is lowered and dimming smoothly at dusk/night.
    @MainActor
    public static func applyEnvBalance(
      to material: Material,
      state: XRMaterialState,
      targetEnvIntensity: Float?,
      sceneEnvIntensity: Float,
      daylightAmbientIntensity: Float? = nil
    ) -> Material {
      guard var pbr = material as? PhysicallyBasedMaterial else { return material }
      let ccRough = max(
        0.0,
        min(1.0, state.clearcoatRoughnessFactor.isFinite ? state.clearcoatRoughnessFactor : 0.0))
      if let target = targetEnvIntensity {
        let factors = DaylightController.evaluateGlassReflectionFactors(
          clearcoat: state.clearcoatFactor,
          targetEnvIntensity: target,
          sceneEnvIntensity: sceneEnvIntensity,
          daylightAmbientIntensity: daylightAmbientIntensity)
        if state.clearcoatFactor > 0 {
          pbr.clearcoat = PhysicallyBasedMaterial.Clearcoat(
            scale: factors.clearcoat, texture: pbr.clearcoat.texture)
          pbr.clearcoatRoughness = PhysicallyBasedMaterial.ClearcoatRoughness(
            scale: ccRough, texture: pbr.clearcoatRoughness.texture)
        }
        pbr.specular = PhysicallyBasedMaterial.Specular(
          scale: factors.specular, texture: pbr.specular.texture)
      } else {
        if state.clearcoatFactor > 0 {
          let cc = max(0.0, min(1.0, state.clearcoatFactor.isFinite ? state.clearcoatFactor : 0.0))
          pbr.clearcoat = PhysicallyBasedMaterial.Clearcoat(
            scale: cc, texture: pbr.clearcoat.texture)
          pbr.clearcoatRoughness = PhysicallyBasedMaterial.ClearcoatRoughness(
            scale: ccRough, texture: pbr.clearcoatRoughness.texture)
        }
        pbr.specular = PhysicallyBasedMaterial.Specular(
          scale: 0.5, texture: pbr.specular.texture)
      }
      return pbr
    }

    // MARK: - Private helpers

    /// Writes USDZ bytes to a unique temporary file without blocking the main actor.
    private static func writeTemporaryUSDZ(_ usdzData: Data) async throws -> URL {
      try await withCheckedThrowingContinuation { continuation in
        ioQueue.async {
          continuation.resume(
            with: Result {
              let url = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension("usdz")
              #if os(iOS) || os(visionOS) || os(tvOS)
                try usdzData.write(
                  to: url,
                  options: [.atomic, .completeFileProtectionUnlessOpen]
                )
              #else
                try usdzData.write(to: url, options: .atomic)
              #endif
              return url
            })
        }
      }
    }

    /// Non-blocking `Entity` load for OS versions predating the `async` initializer.
    ///
    /// `Entity.load(contentsOf:)` is synchronous and is annotated by Apple as blocking the
    /// main actor (it also carries `@available(*, noasync)`, which is a warning today and a
    /// hard error under the Swift 6 language mode). `Entity.loadAsync(contentsOf:)` has been
    /// available since iOS 13 / macOS 10.15, comfortably below this package's deployment
    /// floor, so there is never a reason to take the blocking path.
    @MainActor
    private static func loadEntityWithoutBlocking(contentsOf url: URL) async throws -> Entity {
      #if !os(tvOS)
        for try await entity in Entity.loadAsync(contentsOf: url).values {
          return entity
        }
        throw RealityKitHelperError.entityLoadProducedNoResult
      #else
        // Not reached on tvOS: RealityKit there starts at tvOS 26, which always has the `async`
        // initializer. tvOS has no `loadAsync`, so this branch only keeps the fallback compiling.
        return try await Entity(contentsOf: url)
      #endif
    }

    /// Removes USD-imported `AnchoringComponent` instances (`preliminary:anchoring:type` in `.usda`
    /// is emitted for standalone system AR Quick Look; when hosting inside a studio or custom
    /// `AnchorEntity` in `ARView` / `RealityView`, a nested `AnchoringComponent(.plane(...))`
    /// causes RealityKit to mark `Root` and its children inactive (`isActive = false`) whenever
    /// no matching ARKit plane is tracked).
    @MainActor
    private static func stripEmbeddedAnchoring(_ entity: Entity, depth: Int) {
      guard depth < 256 else { return }
      entity.components.remove(AnchoringComponent.self)
      for child in entity.children {
        stripEmbeddedAnchoring(child, depth: depth + 1)
      }
    }
  }
#endif
