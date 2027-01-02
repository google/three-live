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

// RealityKit binding for `XRLiveRuntimeSession`. Requires tvOS 26 on tvOS, like
// `RealityKitHelper`.
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import Combine
  import CoreGraphics
  import Foundation
  import RealityKit
  import simd

  #if canImport(UIKit)
    import UIKit
    typealias XRPlatformColor = UIColor
  #elseif canImport(AppKit)
    import AppKit
    typealias XRPlatformColor = NSColor
  #endif

  /// Buffers session callbacks so the main-actor binding can apply them after each call.
  final class XRLiveChangeCollector: XRLiveRuntimeSessionDelegate {
    enum AnimationRequest {
      case start(index: Int?, name: String?)
      case stop
      case evaluate(index: Int?, name: String?, timeSec: Double)
    }

    var transforms: [(Int, XRNodeTransform)] = []
    var visibility: [(Int, Bool)] = []
    var materials: [(Int, XRMaterialState)] = []
    var events: [(String, String)] = []
    var animations: [AnimationRequest] = []
    var lights: [(Int, SIMD3<Float>?, Float?)] = []
    var morphWeights: [(Int, [Float])] = []
    var textureOffsets: [(Int, SIMD2<Float>)] = []
    var variantDidChange = false

    func nodeTransformChanged(_ nodeIndex: Int, transform: XRNodeTransform) {
      transforms.append((nodeIndex, transform))
    }

    func visibilityChanged(_ nodeIndex: Int, visible: Bool) {
      visibility.append((nodeIndex, visible))
    }

    func materialChanged(_ materialIndex: Int, material: XRMaterialState) {
      materials.append((materialIndex, material))
    }

    func interactivityEvent(id: String, payloadJSON: String) {
      events.append((id, payloadJSON))
    }

    func animationStart(index: Int?, name: String?) {
      animations.append(.start(index: index, name: name))
    }

    func animationStop() {
      animations.append(.stop)
    }

    func animationEvaluate(index: Int?, name: String?, timeSec: Double) {
      animations.append(.evaluate(index: index, name: name, timeSec: timeSec))
    }

    func lightChanged(_ lightIndex: Int, color: SIMD3<Float>?, intensity: Float?) {
      lights.append((lightIndex, color, intensity))
    }

    func morphWeightsChanged(_ nodeIndex: Int, weights: [Float]) {
      morphWeights.append((nodeIndex, weights))
    }

    func textureOffsetChanged(_ materialIndex: Int, offset: SIMD2<Float>) {
      textureOffsets.append((materialIndex, offset))
    }

    func variantChanged(_ variantName: String?) {
      variantDidChange = true
    }
  }

  /// Drives an `XRLiveRuntimeSession` against a loaded RealityKit entity hierarchy.
  ///
  /// glTF nodes are mapped to entities by name (glTF node names are preserved as USD prim
  /// names, sanitized with `XRLiveGLB.usdPrimName(for:fallback:)`). Behavior-graph changes
  /// are applied to `Entity.transform`, `Entity.isEnabled` and `ModelComponent` materials.
  ///
  /// ```swift
  /// let entity = try await RealityKitHelper.loadEntity(fromGLB: glb)
  /// guard let live = XRLiveRealityKitSession(glbData: glb, root: entity) else { return }
  /// live.installInputTargets()
  /// live.headPoseProvider = { XRPose(matrix: cameraTransform) }
  /// live.start()  // fires event/onStart and steps from SceneEvents.Update once in a scene
  /// // iOS:      live.handleTap(at: point, in: arView)
  /// // tvOS:     live.handleTap(at: reticleCenter, in: arView)  // Siri Remote Select
  /// // visionOS: SpatialTapGesture().targetedToAnyEntity()
  /// //             .onEnded { live.handleTap(on: $0.entity) }
  /// ```
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, tvOS 26.0, *)
  @MainActor
  public final class XRLiveRealityKitSession {
    /// The platform-neutral runtime.
    public let session: XRLiveRuntimeSession
    /// The root of the loaded scene.
    public let root: Entity
    /// Entities bound to glTF node indices.
    public private(set) var entitiesByNode: [Int: Entity] = [:]

    /// Supplies the world-space head pose each frame (lazy follow, `faceUser`, orbit
    /// target `"head"`). `nil` disables head-anchored behavior for that frame.
    public var headPoseProvider: (() -> XRPose?)?
    /// Supplies world-space hand poses each frame for hand-anchored lazy follows.
    public var handPoseProvider: (() -> [XRHand: XRPose])?
    /// When `true` (`xrHands != "none"`), polls `handSource` (or `XRHandJointSources.current()`)
    /// each frame, feeds wrist poses into `session.step` when `handPoseProvider` is `nil`, and
    /// reports gesture changes via `onGesture`.
    public var handsEnabled: Bool = false
    /// Per-session override for `XRHandJointSources.current()`.
    public var handSource: XRHandJointSource?
    /// Called when a hand's gesture changes to a non-`.none` gesture (when `handsEnabled` is `true`).
    public var onGesture: ((XRHandGestureEvent) -> Void)?
    /// Called for every `event/send` with the event id and JSON payload.
    public var onInteractivityEvent: ((String, String) -> Void)?
    /// Called when an animated `KHR_animation_pointer` punctual light changes color or intensity.
    public var onLightChanged: ((Int, SIMD3<Float>?, Float?) -> Void)?
    /// Called when a morphed node's target weights change (`weights` channel).
    public var onMorphWeightsChanged: ((Int, [Float]) -> Void)?
    /// Called when a material's `baseColorTexture` `KHR_texture_transform` UV offset changes.
    public var onTextureOffsetChanged: ((Int, SIMD2<Float>) -> Void)?
    /// Overrides the default `animation/start` handling (play `root.availableAnimations`).
    public var onAnimationStart: ((Int?, String?) -> Void)?
    /// `animation-crossfade-duration` in milliseconds (default `"300"`): how long a newly started
    /// animation blends in over the previous one.
    public var animationCrossfadeDuration: String?
    /// Overrides the default `animation/stop` handling (`root.stopAllAnimations()`).
    public var onAnimationStop: (() -> Void)?
    /// Overrides the default clamped animation scrubbing (`animation/start` with `clamp: true`).
    public var onAnimationEvaluate: ((Int?, String?, Double) -> Void)?
    private var clampedControllers: [String: AnimationPlaybackController] = [:]
    private var animationTransport = XRAnimationTransportController()
    private var transportController: AnimationPlaybackController?
    private var transportControllerClipIndex: Int = -1
    private var transportTookControl: Bool = false
    /// Optional per-session capability policy override (`nil` falls back to `ThreeLiveCapabilities.defaultPolicy`).
    public var capabilities: ThreeLiveCapabilities? {
      didSet { capabilityGuard.reset() }
    }
    /// Active depth shadow-map mode (`"auto"`, `"pcf"`, `"pcss"`, or `"off"`).
    public var shadowMapsMode: XRShadowMapsMode = .auto {
      didSet {
        guard shadowMapsMode != oldValue else { return }
        #if os(visionOS)
          if #available(visionOS 2.0, *) {
            for (nodeIndex, entity) in entitiesByNode where session.hasMesh(at: nodeIndex) {
              syncGroundingShadow(forNode: nodeIndex, entity: entity)
            }
          }
        #else
          if daylightController.isActive {
            applyDaylight()
          } else if let exposure = lastStudioExposure {
            reinstallStudioLightsPreservingBaseline(exposure: exposure)
          }
        #endif
      }
    }

    #if os(visionOS)
      @available(visionOS 2.0, *)
      private func syncGroundingShadow(forNode nodeIndex: Int, entity: Entity) {
        let shadowsEnabled = shadowMapsMode != .off
        let hasShadowCasters =
          shadowsEnabled && session.punctualLights.contains { $0.shadow?.cast == true }
        let promote = shadowMapsMode == .pcf || shadowMapsMode == .pcss
        if shadowsEnabled && (hasShadowCasters || promote) {
          entity.components.set(
            GroundingShadowComponent(castsShadow: session.effectiveCastShadow(forNode: nodeIndex)))
        } else {
          entity.components.remove(GroundingShadowComponent.self)
        }
      }
    #endif
    /// Active ambient occlusion mode (`"off"`, `"gtao"`, `"bake"`, or `"auto"`).
    public var ambientOcclusionMode: XRAmbientOcclusionMode = .off
    /// Active screen-space contact-shadow configuration (`"off"`, `"on"`, or `"auto"`).
    /// RealityKit has no custom depth-raymarch postpass; recorded here for API parity while
    /// relying on RealityKit native shadows (and `GroundingShadowComponent` on visionOS).
    public var screenSpaceContactShadows: XRScreenSpaceContactShadowsOptions = .off

    /// Last camera position used for nearest-N local shadow light selection.
    private var lastLocalShadowCameraPosition: SIMD3<Float> = .zero

    /// Last applied local shadow-caster light indices (avoids rebuilding RealityKit light rig on no-op moves).
    private var lastAppliedLocalShadowSet: Set<Int> = []

    /// Resolves effective daylight/mood intensities for shadow-casting spot lights from immutable
    /// baselines (`per-light xr.moods > mood.roleOverrides > global lamp/decay > baseline`).
    /// Clamps non-finite or sub-`1e-4` lamps to `0` so disabled lamps never consume spot shadows.
    private func resolvedDaylightSpotIntensities() -> [Int: Float] {
      var out: [Int: Float] = [:]
      for (idx, lightDef) in session.punctualLights.enumerated() {
        guard lightDef.type == "spot", lightDef.shadow?.cast == true else { continue }
        let baseline = snapshotLightBaseline(index: idx, lightDef: lightDef)
        let trait = lightDef.nodeIndex.flatMap { session.traits(at: $0)?.lighting }
        let effRole = lightDef.role ?? trait?.role
        let resolved = daylightController.resolveLight(
          baseline: baseline,
          role: effRole,
          perLightMoods: lightDef.moodOverrides,
          trait: trait,
          isLamp: effRole != "sun")
        out[idx] = resolved.intensity.isFinite && resolved.intensity > 1e-4 ? resolved.intensity : 0
      }
      return out
    }

    /// Sets the maximum simultaneous shadow-casting local lights (`0...16`, default `4`).
    public func setMaxLocalShadowLights(_ count: Int) {
      session.setMaxLocalShadowLights(count)
      #if !os(visionOS)
        if daylightController.isActive {
          applyDaylight()
        } else if let exposure = lastStudioExposure {
          reinstallStudioLightsPreservingBaseline(exposure: exposure)
        }
      #endif
    }

    /// Re-evaluates nearest-N local shadow lights for `cameraPosition` when camera moved `> 0.1 m`.
    /// Only rebuilds the RealityKit light container when the selected shadow-caster set actually changes.
    public func updateLocalShadowLights(cameraPosition: SIMD3<Float>) {
      let dx = cameraPosition.x - lastLocalShadowCameraPosition.x
      let dy = cameraPosition.y - lastLocalShadowCameraPosition.y
      let dz = cameraPosition.z - lastLocalShadowCameraPosition.z
      let distSq = dx * dx + dy * dy + dz * dz
      guard distSq.isFinite, distSq > 0.01 else { return }
      lastLocalShadowCameraPosition = cameraPosition
      #if !os(visionOS)
        guard shadowMapsMode != .off else { return }
        let isDaylight = daylightController.isActive
        guard isDaylight || lastStudioExposure != nil else { return }
        let overrides = isDaylight ? resolvedDaylightSpotIntensities() : nil
        let nextSet = Set(
          session.activeLocalShadowLightIndices(
            cameraPosition: cameraPosition,
            allowedTypes: ["spot"],
            intensityOverrides: overrides,
            commitState: false
          )
        )
        guard nextSet != lastAppliedLocalShadowSet else { return }
        if isDaylight {
          applyDaylight()
        } else if let exposure = lastStudioExposure {
          reinstallStudioLightsPreservingBaseline(exposure: exposure)
        }
      #endif
    }

    /// Resolves the active `MOZ_lightmap` binding for `materialIndex` under `mood`.
    /// Note: RealityKit `PhysicallyBasedMaterial` lacks a separate multiplicative diffuse indirect
    /// lightmap slot; USDZ export binds `MOZ_lightmap` (`st1`) to `emissiveColor` when unused.
    public func activeLightMap(
      forMaterial materialIndex: Int,
      mood: String? = nil
    ) -> XRLightMapBinding? {
      session.activeLightMap(forMaterial: materialIndex, mood: mood)
    }

    /// Resolves the active `MOZ_lightmap` binding modulated by `daylightController`'s continuous solar state.
    public func effectiveLightMap(
      forMaterial materialIndex: Int,
      mood: String? = nil
    ) -> XRLightMapBinding? {
      let state = daylightController.evaluate()
      let mode = daylightController.activeMood?.daylightLamps ?? daylightController.daylightLamps
      let effMood = daylightController.effectiveLightMapMood(override: mood)
      return session.effectiveLightMap(
        forMaterial: materialIndex, mood: effMood, daylight: state, lampsMode: mode)
    }

    /// Resolves the optional additive `extras.xr.lightMapElectric` binding modulated with `.electric`
    /// under `daylightController`'s continuous solar state.
    public func effectiveElectricLightMap(
      forMaterial materialIndex: Int
    ) -> XRLightMapBinding? {
      let state = daylightController.evaluate()
      let mode = daylightController.activeMood?.daylightLamps ?? daylightController.daylightLamps
      return session.effectiveElectricLightMap(
        forMaterial: materialIndex, daylight: state, lampsMode: mode)
    }
    private var applyingQualityPreset: Bool = false
    /// Active declarative rendering quality preset (parity with `<three-live quality>`).
    public private(set) var qualityPreset: XRQualityPreset = RenderScalePolicy.defaultQualityPreset
    /// Effective maximum active non-shadow local punctual lights (`nil` = unlimited).
    public private(set) var maxActiveLocalLights: Int? = RenderScalePolicy.defaultMaxActiveLocalLights
    /// Applies a declarative quality preset to the underlying runtime session and syncs effective caps.
    public func setQualityPreset(_ preset: XRQualityPreset) {
      let prevShadowCap = session.maxLocalShadowLights
      session.setQualityPreset(preset)
      applyingQualityPreset = true
      defer { applyingQualityPreset = false }
      qualityPreset = session.qualityPreset
      maxDpr = session.maxDpr
      textureAnisotropy = session.textureAnisotropy
      maxActiveLocalLights = session.maxActiveLocalLights
      if session.maxLocalShadowLights != prevShadowCap {
        #if !os(visionOS)
          if daylightController.isActive {
            applyDaylight()
          } else if let exposure = lastStudioExposure {
            reinstallStudioLightsPreservingBaseline(exposure: exposure)
          }
        #endif
      }
    }
    /// Parses and applies a declarative quality preset string (`auto|low|medium|high|ultra`).
    public func setQualityPreset(_ raw: String) {
      setQualityPreset(RenderScalePolicy.parseQualityPreset(raw))
    }
    /// Maximum device pixel ratio cap (parity with `<three-live max-dpr>`, default `2.0`, clamped `[0.5, 4.0]`).
    public var maxDpr: Double = RenderScalePolicy.defaultMaxDpr {
      didSet {
        let clamped = RenderScalePolicy.clampMaxDpr(maxDpr)
        if clamped != maxDpr { maxDpr = clamped }
        if !applyingQualityPreset { session.setMaxDpr(clamped) }
      }
    }
    /// Maximum sampler anisotropy cap (parity with `<three-live texture-anisotropy>`, default `8`, clamped `[1, 16]`).
    public var textureAnisotropy: Int = RenderScalePolicy.defaultTextureAnisotropy {
      didSet {
        let clamped = RenderScalePolicy.clampTextureAnisotropy(textureAnisotropy)
        if clamped != textureAnisotropy { textureAnisotropy = clamped }
        if !applyingQualityPreset { session.setTextureAnisotropy(clamped) }
      }
    }
    /// Called whenever a sensitive operation on this session is refused by capability policy.
    public var onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?

    private let capabilityGuard = CapabilityGuard()

    func checkCapability(
      _ capability: ThreeLiveCapability,
      feature: String,
      url: String? = nil,
      baseURL: String? = nil,
      dedup: Bool = false
    ) -> Bool {
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      return capabilityGuard.check(
        policy: policy,
        capability: capability,
        feature: feature,
        url: url,
        baseURL: baseURL,
        dedup: dedup,
        onDenied: onCapabilityDenied
      )
    }

    private var nodeByEntity: [ObjectIdentifier: Int] = [:]
    var inverseBakedSceneByNode: [Int: simd_float4x4] = [:]
    var managedSpatialPanels: [ObjectIdentifier: ManagedSpatialPanelState] = [:]
    /// Nodes whose entities a system gesture is moving; the session must not write to them.
    private var systemHeldNodes = Set<Int>()
    /// Bound nodes whose RealityKit parent differs from their expected glTF parent entity
    /// (e.g. an empty `robotics.link` Xform was stripped during USDZ export), so their transform
    /// is computed relative to `entity.parent` from `session.sceneMatrix`.
    private var sceneSpaceNodes: Set<Int> = []
    private var referenceEntity: Entity?

    /// The entity whose space is the session's scene space (the parent of the glTF scene roots):
    /// session world space is this entity's world transform times scene space.
    public var sceneSpaceEntity: Entity { referenceEntity ?? root }
    private var arSurfacePreviewContainer: Entity?
    private var lastStudioExposure: Float?
    private var envBalancedMaterials = Set<Int>()
    private var lightBaselines: [Int: XRLightBaseline] = [:]
    #if !os(visionOS)
      private var daylightRigContainer: Entity?
      private var daylightRigSignature: DaylightRigSignature?
      private var daylightSunEntity: DirectionalLight?
      private var daylightHemiEntity: DirectionalLight?
      private var daylightPunctualEntities: [Int: Entity] = [:]
      private var daylightSkyDomeEntity: ModelEntity?

      private func clearCachedDaylightRig() {
        daylightRigContainer = nil
        daylightRigSignature = nil
        daylightSunEntity = nil
        daylightHemiEntity = nil
        daylightPunctualEntities.removeAll()
        daylightSkyDomeEntity = nil
      }
    #endif
    #if os(iOS) && canImport(CoreImage)
      private var activePostProcessor: AnyObject?
      private var baselineBloom: XRLiveBloom?
      private var hostBloomDisabled: Bool = false
    #endif
    private let collector = XRLiveChangeCollector()
    private var gestureTracker = XRHandGestureTracker()
    private var updateSubscription: Combine.Cancellable?
    private var sceneWait: Task<Void, Never>?
    private var startedAfterWait = false
    var isUpdating: Bool { updateSubscription != nil }
    private var hostOutlineSpec: String = ""
    private var hostOutlineSelected: Bool = false
    private var hostOutlineColor: String = "#38bdf8"
    private var selectionSavedMaterials: [ObjectIdentifier: (Entity, [Material])] = [:]
    private var outlinedNodeIndices: Set<Int> = []

    /// Binds `session` to the entity hierarchy under `root`.
    public init(session: XRLiveRuntimeSession, root: Entity) {
      self.session = session
      self.root = root
      self.qualityPreset = session.qualityPreset
      self.maxDpr = session.maxDpr
      self.textureAnisotropy = session.textureAnisotropy
      self.maxActiveLocalLights = session.maxActiveLocalLights
      self.daylightController.setSceneMoods(session.sceneMoods)
      self.daylightController.setSkyOptions(session.sceneSky)
      self.daylightController.setSolarOptions(session.sceneSolar)
      self.daylightController.setFogOptions(session.fog)
      for (idx, lightDef) in session.punctualLights.enumerated() {
        self.lightBaselines[idx] = XRLightBaseline(
          intensity: lightDef.intensity, color: lightDef.color, decay: lightDef.decay)
      }
      session.delegate = collector
      bindEntities()
      initAnimationTransport()
      applyMaterialEnvBalance(daylightAmbientIntensity: nil)
      if daylightController.isActive {
        applyDaylight()
      }
    }

    /// Creates a session from compiled `.glb` bytes and binds it to `root` (typically the
    /// entity loaded from the same GLB). Returns `nil` when the GLB is malformed.
    public convenience init?(glbData: Data, root: Entity) {
      guard let session = XRLiveRuntimeSession(glbData: glbData) else { return nil }
      self.init(session: session, root: root)
    }

    /// Updates the selected node indices, applying emissive selection tint and selection outlines
    /// matching Web `selected-meshes`, `outline`, `outline-selected`, and `outline-color`.
    public func setSelectedNodes(_ indices: Set<Int>) {
      session.setSelectedNodes(indices)
      applySelectionAndOutlines()
    }

    /// Resolves a `<three-live selected-meshes>` value and updates selection tint & outlines.
    @discardableResult
    public func setSelectedMeshes(_ raw: String?) -> Set<Int> {
      let resolved = session.setSelectedMeshes(raw)
      applySelectionAndOutlines()
      return resolved
    }

    /// Updates host outline options matching `<three-live outline outline-selected outline-color>`.
    public func setOutlineOptions(
      outline: String = "",
      outlineSelected: Bool = false,
      outlineColor: String = "#38bdf8"
    ) {
      hostOutlineSpec = outline
      hostOutlineSelected = outlineSelected
      hostOutlineColor = outlineColor.isEmpty ? "#38bdf8" : outlineColor
      applySelectionAndOutlines()
    }

    private func clearSelectionHighlightMaterials() {
      for (_, pair) in selectionSavedMaterials {
        let (entity, saved) = pair
        if var model = entity.components[ModelComponent.self] {
          model.materials = saved
          entity.components[ModelComponent.self] = model
        }
      }
      selectionSavedMaterials.removeAll()
    }

    private func applySelectionAndOutlines() {
      clearSelectionHighlightMaterials()
      let selected = session.selectedNodeIndices
      let selRgb = XRLiveOutlineResolver.selectionEmissiveRGB
      let selColor = Self.platformColor(SIMD4<Float>(selRgb.x, selRgb.y, selRgb.z, 1))
      for idx in selected {
        guard let entity = entitiesByNode[idx] else { continue }
        func tint(_ e: Entity) {
          if RealityKitHelper.isOutlineShell(e) { return }
          if var model = e.components[ModelComponent.self] {
            let key = ObjectIdentifier(e)
            if selectionSavedMaterials[key] == nil {
              selectionSavedMaterials[key] = (e, model.materials)
            }
            model.materials = model.materials.map { mat in
              if var pbr = mat as? PhysicallyBasedMaterial {
                pbr.emissiveColor = PhysicallyBasedMaterial.EmissiveColor(
                  color: selColor, texture: pbr.emissiveColor.texture)
                pbr.emissiveIntensity = 1.0
                return pbr
              }
              return mat
            }
            e.components[ModelComponent.self] = model
          }
          for child in e.children { tint(child) }
        }
        tint(entity)
      }

      let explicitlyDisabled = XRLiveOutlineResolver.isExplicitlyDisabled(hostOutlineSpec)
      var nextOutlined = Set<Int>()
      for (idx, entity) in entitiesByNode {
        let resolved = XRLiveOutlineResolver.resolveNodeOutline(
          nodeName: session.nodeName(at: idx) ?? entity.name,
          traitOutline: session.traits(at: idx)?.outline,
          isSelected: selected.contains(idx),
          anySelected: !selected.isEmpty,
          outlineSpec: hostOutlineSpec,
          outlineSelected: hostOutlineSelected,
          outlineColor: hostOutlineColor)
        if let ol = resolved {
          RealityKitHelper.applyOutline(ol, to: entity)
          nextOutlined.insert(idx)
        } else if outlinedNodeIndices.contains(idx) || explicitlyDisabled {
          RealityKitHelper.removeOutline(from: entity)
        }
      }
      outlinedNodeIndices = nextOutlined
    }

    // MARK: Entity mapping

    private func bindEntities() {
      var byName: [String: [Entity]] = [:]
      var meshEntitiesInOrder: [Entity] = []
      func visit(_ entity: Entity, depth: Int) {
        // Outline shells from an earlier binding are decoration, never glTF nodes.
        guard depth < 256, !RealityKitHelper.isOutlineShell(entity) else { return }
        // Strip USD-imported rigid-body and anchoring components (`PhysicsBodyAPI` and
        // `preliminary:anchoring:type` in `.usda` are emitted for standalone AR Quick Look;
        // in a live session `XRLiveRuntimeSession.stepPhysics` owns rigid-body motion and the
        // host `AnchorEntity` owns scene placement).
        entity.components.remove(AnchoringComponent.self)
        entity.components.remove(PhysicsBodyComponent.self)
        entity.components.remove(PhysicsMotionComponent.self)
        if !entity.name.isEmpty {
          byName[entity.name, default: []].append(entity)
        }
        if entity !== root && entity.components.has(ModelComponent.self) {
          meshEntitiesInOrder.append(entity)
        }
        for child in entity.children {
          visit(child, depth: depth + 1)
        }
      }
      visit(root, depth: 0)

      var claimed = Set<ObjectIdentifier>()
      var meshOrder = 0
      for index in 0..<session.nodeCount {
        let hasMesh = session.hasMesh(at: index)
        let myMeshOrder = hasMesh ? meshOrder : -1
        if hasMesh { meshOrder += 1 }

        var candidates: [String] = []
        if let name = session.nodeName(at: index), !name.isEmpty {
          candidates.append(name)
          let prim = XRLiveGLB.usdPrimName(for: name, fallback: name)
          if prim != name { candidates.append(prim) }
          if myMeshOrder >= 0 {
            candidates.append("\(prim)_\(myMeshOrder)")
          }
          candidates.append("\(prim)_p0")
        }
        if let mName = session.meshName(forNode: index), !mName.isEmpty {
          if !candidates.contains(mName) { candidates.append(mName) }
          let prim = XRLiveGLB.usdPrimName(for: mName, fallback: mName)
          if !candidates.contains(prim) { candidates.append(prim) }
        }
        candidates.append("Node_\(index)")
        if myMeshOrder >= 0 {
          candidates.append("Mesh_\(myMeshOrder)")
        }
        candidates.append("Mesh_\(index)")

        var matchedEntity: Entity?
        for candidate in candidates {
          if let entity = byName[candidate]?.first(where: {
            !claimed.contains(ObjectIdentifier($0))
          }) {
            matchedEntity = entity
            break
          }
        }
        if matchedEntity == nil && hasMesh {
          matchedEntity = meshEntitiesInOrder.first(where: {
            !claimed.contains(ObjectIdentifier($0))
          })
        }
        guard let entity = matchedEntity else { continue }
        let id = ObjectIdentifier(entity)
        claimed.insert(id)
        entitiesByNode[index] = entity
        nodeByEntity[id] = index
        let w0 = session.sceneMatrix(of: index)
        let det = simd_determinant(w0)
        if det.isFinite && abs(det) > 1e-12 {
          if Self.isInsideUsdMeshesScope(entity, stopAt: root)
            || Self.isApproximatelyIdentity(entity.transform.matrix)
          {
            inverseBakedSceneByNode[index] = w0.inverse
          }
        }
        if referenceEntity == nil && session.parentIndex(of: index) == nil {
          // The parent of a glTF root node defines the session's scene space.
          referenceEntity = entity.parent ?? root
        }
      }
      for index in inverseBakedSceneByNode.keys.filter(isPlacedByHierarchy) {
        inverseBakedSceneByNode[index] = nil
      }

      // Detect non-baked bound entities whose RealityKit parent differs from their expected
      // glTF parent entity (e.g. an empty `robotics.link` Xform stripped during USDZ export,
      // or a child flattened onto `sceneRef`).
      sceneSpaceNodes.removeAll()
      let sceneRef = referenceEntity ?? root
      for (nodeIndex, entity) in entitiesByNode where inverseBakedSceneByNode[nodeIndex] == nil {
        let gltfParent = session.parentIndex(of: nodeIndex)
        let expectedParent: Entity = gltfParent.flatMap { entitiesByNode[$0] } ?? sceneRef
        if entity.parent !== expectedParent {
          sceneSpaceNodes.insert(nodeIndex)
        }
      }

      // Apply calibrated studio materials (sRGB tint + calibrated metallic factor) to all
      // bound entities immediately so initial colors and reflections match Web and Android.
      // One pass over bound nodes (O(nodes x primitives)) rather than per material.
      for (nodeIndex, entity) in entitiesByNode {
        #if os(visionOS)
          if #available(visionOS 2.0, *), session.hasMesh(at: nodeIndex) {
            syncGroundingShadow(forNode: nodeIndex, entity: entity)
          }
        #endif
        let primitives = session.materialIndices(forNode: nodeIndex)
        var seen = Set<Int>()
        for materialIndex in primitives
        where materialIndex >= 0 && seen.insert(materialIndex).inserted {
          guard let state = session.material(at: materialIndex) else { continue }
          recolor(
            entity, state: state, primitives: primitives, materialIndex: materialIndex, depth: 0)
        }
      }

      // Draw `outline` traits, as web post-processing does. Compiled GLBs list parents before
      // children and `applyOutline` resets its whole subtree, so a child's own outline wins.
      for index in 0..<session.nodeCount {
        guard let entity = entitiesByNode[index],
          let outline = session.traits(at: index)?.outline, outline.enabled
        else { continue }
        RealityKitHelper.applyOutline(outline, to: entity)
      }
    }

    /// Whether node `index` has an identity entity because it was authored at its parent's origin,
    /// not because its place is baked into the vertices.
    private func isPlacedByHierarchy(_ index: Int) -> Bool {
      var current = index
      var depth = 0
      while inverseBakedSceneByNode[current] != nil {
        guard depth < 128, let entity = entitiesByNode[current],
          !Self.isInsideUsdMeshesScope(entity, stopAt: root),
          let local = session.nodeTransform(at: current),
          Self.isApproximatelyIdentity(local.matrix)
        else { return false }
        guard let parent = session.parentIndex(of: current) else { return true }
        guard let parentEntity = entitiesByNode[parent], entity.parent === parentEntity
        else { return false }
        current = parent
        depth += 1
      }
      return true
    }

    private static func isInsideUsdMeshesScope(_ entity: Entity, stopAt root: Entity) -> Bool {
      var cur: Entity? = entity.parent
      var depth = 0
      while let p = cur, depth < 64 {
        if p.name == "Meshes" { return true }
        if p === root { break }
        cur = p.parent
        depth += 1
      }
      return false
    }

    private static func removeOutlineShellCollision(under entity: Entity) {
      for child in entity.children {
        if RealityKitHelper.isOutlineShell(child) {
          child.components.remove(CollisionComponent.self)
        } else {
          removeOutlineShellCollision(under: child)
        }
      }
    }

    private static func isApproximatelyIdentity(_ m: simd_float4x4) -> Bool {
      let id = matrix_identity_float4x4
      for col in 0..<4 {
        let d = simd_abs(m[col] - id[col])
        if d.x > 1e-4 || d.y > 1e-4 || d.z > 1e-4 || d.w > 1e-4 {
          return false
        }
      }
      return true
    }

    /// The entity bound to glTF node `index`, if any.
    public func entity(forNode index: Int) -> Entity? { entitiesByNode[index] }

    /// The glTF node index bound to `entity` or its nearest bound ancestor.
    public func nodeIndex(for entity: Entity) -> Int? {
      var current: Entity? = entity
      var depth = 0
      while let e = current, depth < 256 {
        if let index = nodeByEntity[ObjectIdentifier(e)] { return index }
        current = e.parent
        depth += 1
      }
      return nil
    }

    /// Generates collision shapes and input targets for every bound node that a select
    /// trigger targets, so taps and gaze-pinches can hit them. In scenes with dynamic physics
    /// that is every mesh that takes taps, because tapping the floor or a table tosses the bodies.
    public func installInputTargets() {
      let isDynamic = { (index: Int) in self.session.traits(at: index)?.physics == "dynamic" }
      let hasDynamicPhysics = entitiesByNode.keys.contains(where: isDynamic)
      for (index, entity) in entitiesByNode {
        let reacts = session.isSelectable(index) || isDynamic(index)
        guard
          reacts || (hasDynamicPhysics && session.hasMesh(at: index) && isPointerTarget(entity))
        else { continue }
        if !entity.components.has(CollisionComponent.self) {
          entity.generateCollisionShapes(recursive: true)
          // Taps should land on the model, not on its enlarged outline shell.
          Self.removeOutlineShellCollision(under: entity)
        }
        #if os(visionOS)
          entity.components.set(InputTargetComponent(allowedInputTypes: .all))
        #elseif os(iOS) && compiler(>=6.0)
          // `InputTargetComponent` ships in the iOS 18 SDK (Xcode 16 / Swift 6 compiler).
          if #available(iOS 18.0, *) {
            entity.components.set(InputTargetComponent(allowedInputTypes: .all))
          }
        #endif
        #if os(visionOS)
          // Not on a floor or table: only what reacts by itself lights up under the gaze.
          if reacts { entity.components.set(HoverEffectComponent()) }
        #endif
      }
    }

    /// Cross-platform adaptive exposure (eye adaptation) controller.
    public let adaptiveExposureController = AdaptiveExposureController()
    /// Invoked whenever `updateActiveReflectionProbe(cameraPosition:)` changes rooms.
    public var onActiveReflectionProbeChanged: ((ReflectionProbe?) -> Void)?
    private var activeReflectionProbeIndex: Int?
    private var activeReflectionProbeId: String?

    /// Returns the winning reflection probe for `cameraPosition`, or `nil` outside all probes.
    public func activeReflectionProbe(cameraPosition: SIMD3<Float>) -> ReflectionProbe? {
      session.activeReflectionProbe(cameraPosition: cameraPosition)
    }

    /// Evaluates the active reflection probe for `cameraPosition` and notifies
    /// `onActiveReflectionProbeChanged` when entering, leaving, or switching rooms.
    @discardableResult
    public func updateActiveReflectionProbe(cameraPosition: SIMD3<Float>) -> ReflectionProbe? {
      let idx = ReflectionProbeController.resolveActiveIndex(
        probes: session.reflectionProbes, cameraPosition: cameraPosition)
      let next = idx.map { session.reflectionProbes[$0] }
      if idx != activeReflectionProbeIndex || next?.id != activeReflectionProbeId {
        activeReflectionProbeIndex = idx
        activeReflectionProbeId = next?.id
        onActiveReflectionProbeChanged?(next)
      }
      return next
    }
    private var lastSkyProbeTime: TimeInterval = 0
    private var cachedSkyVisibility: Double = 1.0

    private var hasActivePostProcessor: Bool {
      #if os(iOS) && canImport(CoreImage)
        return activePostProcessor != nil
      #else
        return false
      #endif
    }

    /// Rebuilds the studio light rig without double-exposing against an active post-processor
    /// during adaptive exposure and without overwriting `lastStudioExposure`.
    private func reinstallStudioLightsPreservingBaseline(exposure: Float) {
      if adaptiveExposureController.enabled && hasActivePostProcessor {
        let saved = lastStudioExposure
        installStudioLights(exposure: 1.0)
        lastStudioExposure = saved
      } else {
        installStudioLights(exposure: exposure)
      }
    }

    /// Configures `exposure="auto"` and bounds (`exposure-min`, `exposure-max`, `exposure-speed`).
    public func setAutoExposure(
      enabled: Bool,
      min: Double? = nil,
      max: Double? = nil,
      speed: Double? = nil
    ) {
      adaptiveExposureController.configure(min: min, max: max, speed: speed)
      adaptiveExposureController.setAuto(enabled)
    }

    /// Probes sky visibility using 5 upward rays (`AdaptiveExposureController.skyProbeDirections`)
    /// from `cameraPosition` via RealityKit scene raycasting, returning `0.0` (enclosed) to `1.0`
    /// (open sky).
    public func sampleSkyVisibility(
      cameraPosition: SIMD3<Float>,
      maxDistance: Float = 50.0
    ) -> Double {
      guard let scene = root.scene else { return 1.0 }
      let hits = AdaptiveExposureController.skyProbeDirections.map { dir -> Bool in
        let results = scene.raycast(
          origin: cameraPosition + dir * 0.05,
          direction: dir,
          length: maxDistance,
          query: .nearest)
        return results.contains { $0.entity.name != "ThreeLiveDaylightSkyDome" }
      }
      return AdaptiveExposureController.computeSkyVisibility(hits: hits)
    }

    /// Steps adaptive exposure by `dtSec`, refreshing the 5-ray sky-visibility probe at ~5 Hz
    /// when `cameraPosition` is provided, and returns the updated exposure scalar.
    @discardableResult
    public func stepAdaptiveExposure(
      dtSec: Double,
      cameraPosition: SIMD3<Float>? = nil
    ) -> Float {
      guard adaptiveExposureController.enabled else {
        return Float(adaptiveExposureController.currentExposure)
      }
      if let camPos = cameraPosition {
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastSkyProbeTime >= 0.2 {
          lastSkyProbeTime = now
          cachedSkyVisibility = sampleSkyVisibility(cameraPosition: camPos)
        }
      }
      let ambient = Double(daylightController.evaluate()?.ambientIntensity ?? 1.0)
      adaptiveExposureController.updateAnalytic(
        ambientIntensity: ambient, skyVisibility: cachedSkyVisibility)
      let nextExp = Float(adaptiveExposureController.step(dtSec: dtSec))
      if !hasActivePostProcessor {
        lastStudioExposure = nextExp
      }
      return nextExp
    }

    /// Cross-platform physical time-of-day & dusk lamp controller.
    public let daylightController = DaylightController()

    /// Updates `time-of-day` (`0..24`, preset name, or `"off"`) and refreshes the RealityKit rig.
    public func setTimeOfDay(_ value: String?) {
      daylightController.setTimeOfDay(value)
      applyDaylight()
    }

    /// Updates declarative `mood` (named built-in or scene-authored preset, JSON object, or `"off"`).
    public func setMood(_ value: String?) {
      daylightController.setMood(value)
      applyDaylight()
    }

    /// Updates declarative `mood` directly from a structured `MoodPreset`.
    public func setMood(_ preset: MoodPreset?) {
      daylightController.setMood(preset)
      applyDaylight()
    }

    /// Updates `sun-azimuth` (`0..360` degrees) and refreshes the RealityKit rig if active.
    public func setSunAzimuth(_ deg: Double) {
      daylightController.setSunAzimuth(deg)
      if daylightController.isActive {
        applyDaylight()
      }
    }

    /// Updates `daylight-lamps` (`"auto"`, `"all-punctual"`, `"on"`, `"off"`).
    public func setDaylightLamps(_ mode: String?) {
      daylightController.setDaylightLamps(mode)
      if daylightController.isActive {
        applyDaylight()
      }
    }

    /// Updates procedural sky / neutral IBL options (`extras.xr.sky`) and refreshes RealityKit daylight.
    public func setSkyOptions(_ opts: XRSkyOptions?) {
      daylightController.setSkyOptions(opts)
      applyDaylight()
    }

    /// Updates geographic solar ephemeris options (`extras.xr.solar`) and refreshes RealityKit daylight.
    public func setSolarOptions(_ opts: XRSolarOptions?) {
      daylightController.setSolarOptions(opts)
      applyDaylight()
    }

    /// Sets a symbolic solar event shortcut (e.g. `"sunset"`, `"golden-hour"`, `"blue-hour"`),
    /// re-solved automatically on subsequent `setSolarOptions(_:)` calls, and refreshes RealityKit daylight.
    public func setTimeOfDayEvent(_ event: String?) {
      daylightController.setTimeOfDayEvent(event)
      applyDaylight()
    }

    /// Updates parsed distance fog options (`extras.xr.fog`) exposed for host post-process integration.
    public func setFogOptions(_ opts: XRFogOptions?) {
      daylightController.setFogOptions(opts)
    }

    /// Parses and updates `<three-live fog="...">` distance fog specification (`"none"` clears).
    public func setFog(_ raw: String?) {
      daylightController.setFog(raw)
    }

    private func snapshotLightBaseline(index: Int, lightDef: XRPunctualLight) -> XRLightBaseline {
      if let existing = lightBaselines[index] { return existing }
      let snap = XRLightBaseline(
        intensity: lightDef.intensity, color: lightDef.color, decay: lightDef.decay)
      lightBaselines[index] = snap
      return snap
    }

    private static func decayRadiusScale(_ decay: Float?) -> Float {
      guard let d = decay, d.isFinite else { return 1.0 }
      // RealityKit lights use quadratic falloff; soften/tighten effective attenuation radius.
      return max(0.35, min(2.5, pow(2.0, 2.0 - max(0.0, min(4.0, d)))))
    }

    private func syncPostProcessingBloom() {
      #if os(iOS) && canImport(CoreImage)
        if #available(iOS 15.0, *), let proc = activePostProcessor as? XRLivePostProcessor {
          proc.bloom =
            hostBloomDisabled
            ? nil : daylightController.effectiveBloomOptions(baseline: baselineBloom)
        }
      #endif
    }

    /// Effective sky options with active mood `sky` override merged over baseline.
    public var effectiveSkyOptions: XRSkyOptions? {
      daylightController.effectiveSkyOptions()
    }

    /// Effective distance fog options with active mood `fog` override merged over baseline.
    public var effectiveFogOptions: XRFogOptions? {
      daylightController.effectiveFogOptions()
    }

    /// Applies the current `DaylightController` state to RealityKit directional/punctual lights
    /// and emissive lamp meshes, or restores studio lights when `timeOfDay` is `nil`.
    public func applyDaylight() {
      let exp = lastStudioExposure ?? 1.0
      let autoActive = adaptiveExposureController.enabled
      let usePostProcExposure = autoActive && hasActivePostProcessor
      guard let state = daylightController.evaluate() else {
        #if !os(visionOS)
          clearCachedDaylightRig()
        #endif
        reinstallStudioLightsPreservingBaseline(exposure: exp)
        applyMaterialEnvBalance(daylightAmbientIntensity: nil)
        applyDaylightEmissives(active: false)
        syncPostProcessingBloom()
        return
      }
      #if !os(visionOS)
        let effectiveExp = autoActive ? (usePostProcExposure ? 1.0 : exp) : (state.exposure ?? exp)
        let scale = max(0.0, effectiveExp.isFinite ? effectiveExp : 1.0)

        let shadowsDisabled = shadowMapsMode == .off
        let skyOpts = daylightController.effectiveSkyOptions()

        // Rank nearest-N spot shadows by resolved mood intensity (PointLight lacks shadow maps).
        let activeDaylightShadowSet: Set<Int> =
          shadowMapsMode == .off
          ? []
          : Set(
            session.activeLocalShadowLightIndices(
              cameraPosition: lastLocalShadowCameraPosition,
              allowedTypes: ["spot"],
              intensityOverrides: resolvedDaylightSpotIntensities()
            )
          )
        lastAppliedLocalShadowSet = activeDaylightShadowSet
        let punctualBudget = state.hemisphereIntensity > 0 ? 6 : 7
        let indexedPunctuals = session.punctualLights.enumerated().filter { entry in
          let ld = entry.element
          if ld.type == "point" || ld.type == "spot" { return true }
          if ld.type == "directional" {
            let tr = ld.nodeIndex.flatMap { session.traits(at: $0)?.lighting }
            return !daylightController.shouldMuteAuthoredDirectional(
              lightType: ld.type,
              role: ld.role,
              perLightMoods: ld.moodOverrides,
              trait: tr)
          }
          return false
        }
        let orderedPunctuals = Array(
          (indexedPunctuals.filter {
            ($0.element.type == "directional" && $0.element.shadow?.cast == true)
              || activeDaylightShadowSet.contains($0.offset)
          }
            + indexedPunctuals.filter {
              !(($0.element.type == "directional" && $0.element.shadow?.cast == true)
                || activeDaylightShadowSet.contains($0.offset))
            }).prefix(punctualBudget))

        struct ResolvedPunctualEntry {
          let lightIdx: Int
          let lightDef: XRPunctualLight
          let effectiveIntensity: Float
          let resolved: XRResolvedLightState
          let castsShadow: Bool
        }
        var resolvedEntries: [ResolvedPunctualEntry] = []
        var punctualSlots: [DaylightPunctualSlot] = []
        var dirShadowBudget = shadowsDisabled ? 0 : 3
        for (lightIdx, lightDef) in orderedPunctuals {
          if let ni = lightDef.nodeIndex, !session.isEffectivelyVisible(ni) { continue }
          let baseline = snapshotLightBaseline(index: lightIdx, lightDef: lightDef)
          let trait = lightDef.nodeIndex.flatMap { session.traits(at: $0)?.lighting }
          let trimmedRole = lightDef.role?.trimmingCharacters(in: .whitespacesAndNewlines)
          let effRole = (trimmedRole?.isEmpty == false) ? trimmedRole : trait?.role
          let isLamp =
            effRole != "sun"
            && (lightDef.type == "point" || lightDef.type == "spot" || trait != nil)
          let resolved = daylightController.resolveLight(
            baseline: baseline,
            role: effRole,
            perLightMoods: lightDef.moodOverrides,
            trait: trait,
            isLamp: isLamp)
          let effectiveIntensity = max(0, resolved.intensity.isFinite ? resolved.intensity : 0)
          if effectiveIntensity <= 1e-4 { continue }
          let castsShadow: Bool
          if lightDef.type == "directional" {
            if dirShadowBudget > 0 && lightDef.shadow?.cast == true {
              castsShadow = true
              dirShadowBudget -= 1
            } else {
              castsShadow = false
            }
          } else if lightDef.type == "spot" {
            castsShadow = activeDaylightShadowSet.contains(lightIdx)
          } else {
            castsShadow = false
          }
          resolvedEntries.append(
            ResolvedPunctualEntry(
              lightIdx: lightIdx,
              lightDef: lightDef,
              effectiveIntensity: effectiveIntensity,
              resolved: resolved,
              castsShadow: castsShadow))
          punctualSlots.append(
            DaylightPunctualSlot(index: lightIdx, type: lightDef.type, castsShadow: castsShadow))
        }

        let signature = DaylightController.daylightRigSignature(
          shadowsDisabled: shadowsDisabled,
          sunIntensity: state.sunIntensity,
          hemisphereIntensity: state.hemisphereIntensity,
          activeLocalShadowIndices: activeDaylightShadowSet,
          punctuals: punctualSlots)

        let canReuse: Bool = {
          guard daylightRigSignature == signature,
            let existingContainer = daylightRigContainer,
            existingContainer.parent === root
          else { return false }
          if signature.sunActive && daylightSunEntity?.parent !== existingContainer { return false }
          if !signature.sunActive && daylightSunEntity != nil { return false }
          if signature.hasHemi && daylightHemiEntity?.parent !== existingContainer { return false }
          if !signature.hasHemi && daylightHemiEntity != nil { return false }
          if daylightPunctualEntities.count != resolvedEntries.count { return false }
          for entry in resolvedEntries {
            guard let entity = daylightPunctualEntities[entry.lightIdx],
              entity.parent === existingContainer
            else { return false }
          }
          return true
        }()

        let container: Entity
        let sceneBox = shadowsDisabled ? (min: SIMD3<Float>(-1, -1, -1), max: SIMD3<Float>(1, 1, 1)) : self.sceneBoundingBox()
        let sceneRadius = max(0.5, simd_length(sceneBox.max - sceneBox.min) * 0.5)
        if canReuse, let existingContainer = daylightRigContainer {
          container = existingContainer
        } else {
          clearCachedDaylightRig()
          root.findEntity(named: "ThreeLiveStudioLights")?.removeFromParent()
          let fresh = Entity()
          fresh.name = "ThreeLiveStudioLights"
          container = fresh
        }

        if signature.sunActive {
          let sun: DirectionalLight
          if canReuse, let existingSun = daylightSunEntity {
            sun = existingSun
          } else {
            let created = DirectionalLight()
            container.addChild(created)
            daylightSunEntity = created
            sun = created
          }
          if DaylightController.shouldCastDirectionalShadow(
            sunIntensity: state.sunIntensity, shadowsDisabled: shadowsDisabled)
          {
            let tight = RenderScalePolicy.computeTightDirectionalShadowBounds(
              boundsMin: sceneBox.min,
              boundsMax: sceneBox.max,
              lightDirection: state.lightDirection,
              minHalfExtent: 0.5)
            let mapSize = sceneRadius > 8.0 ? 2048 : 1024
            let normalBias = RenderScalePolicy.computeDirectionalShadowNormalBias(
              frustumHalfExtent: tight.halfExtent, mapSize: mapSize)
            var shadow = sun.shadow ?? DirectionalLightComponent.Shadow()
            #if !os(tvOS)
              shadow.maximumDistance = tight.maximumDistance
            #endif
            shadow.depthBias = RenderScalePolicy.computeRealityKitDepthBias(
              normalBiasMeters: normalBias, isExplicit: false)
            sun.shadow = shadow
          } else if sun.shadow != nil {
            sun.shadow = nil
          }
          sun.light.intensity = max(0, state.sunIntensity * 900) * scale
          sun.light.color = XRPlatformColor(
            red: Self.srgbComponent(state.sunColor.x),
            green: Self.srgbComponent(state.sunColor.y),
            blue: Self.srgbComponent(state.sunColor.z),
            alpha: 1.0)
          let sunPos = state.lightDirection * 6.0
          sun.look(at: [0, 0, 0], from: sunPos, relativeTo: container)
        }

        if signature.hasHemi {
          let hemiFill: DirectionalLight
          if canReuse, let existingHemi = daylightHemiEntity {
            hemiFill = existingHemi
          } else {
            let created = DirectionalLight()
            created.look(at: [0, 0, 0], from: [0, 5, 0], relativeTo: container)
            container.addChild(created)
            daylightHemiEntity = created
            hemiFill = created
          }
          hemiFill.light.intensity = 240 * (state.hemisphereIntensity / 0.9) * scale
          let hemiRgb: SIMD3<Float>
          if let rawNeut = skyOpts?.iblNeutrality, rawNeut.isFinite, rawNeut > 0 {
            let nr = DaylightController.neutralizeSkyRGB(
              r: Double(state.skyZenithColor.x),
              g: Double(state.skyZenithColor.y),
              b: Double(state.skyZenithColor.z),
              neutrality: Double(rawNeut))
            hemiRgb = SIMD3<Float>(Float(nr.x), Float(nr.y), Float(nr.z))
          } else {
            hemiRgb = state.skyZenithColor
          }
          hemiFill.light.color = XRPlatformColor(
            red: Self.srgbComponent(hemiRgb.x),
            green: Self.srgbComponent(hemiRgb.y),
            blue: Self.srgbComponent(hemiRgb.z),
            alpha: 1.0)
        }

        // Update or instantiate authored punctual lamps resolved from immutable baselines.
        for entry in resolvedEntries {
          let lightIdx = entry.lightIdx
          let lightDef = entry.lightDef
          let effectiveIntensity = entry.effectiveIntensity
          let resolved = entry.resolved
          let livePos =
            lightDef.nodeIndex.map { XRSpatialMath.decompose(session.worldMatrix(of: $0)).translation }
            ?? lightDef.position
          let color = XRPlatformColor(
            red: Self.srgbComponent(resolved.color.x),
            green: Self.srgbComponent(resolved.color.y),
            blue: Self.srgbComponent(resolved.color.z),
            alpha: 1.0)
          let decayScale = Self.decayRadiusScale(resolved.decay)
          if lightDef.type == "directional" {
            let dirLight: DirectionalLight
            if canReuse, let existing = daylightPunctualEntities[lightIdx] as? DirectionalLight {
              dirLight = existing
            } else {
              let created = DirectionalLight()
              if entry.castsShadow {
                var shadow = DirectionalLightComponent.Shadow()
                let toLight =
                  simd_length_squared(lightDef.direction) > 1e-4
                  ? lightDef.direction : SIMD3<Float>(0.5, 0.7, 0.5)
                let tight = RenderScalePolicy.computeTightDirectionalShadowBounds(
                  boundsMin: sceneBox.min,
                  boundsMax: sceneBox.max,
                  lightDirection: toLight,
                  minHalfExtent: 0.25)
                let mapSize = lightDef.shadow?.mapSize ?? (sceneRadius > 8.0 ? 2048 : 1024)
                let explicitBias = lightDef.shadow?.explicitNormalBias
                let normalBias = RenderScalePolicy.computeDirectionalShadowNormalBias(
                  frustumHalfExtent: tight.halfExtent,
                  mapSize: mapSize,
                  explicitNormalBias: explicitBias)
                #if !os(tvOS)
                  shadow.maximumDistance = tight.maximumDistance
                #endif
                shadow.depthBias = RenderScalePolicy.computeRealityKitDepthBias(
                  normalBiasMeters: normalBias,
                  isExplicit: explicitBias != nil)
                created.shadow = shadow
              }
              container.addChild(created)
              daylightPunctualEntities[lightIdx] = created
              dirLight = created
            }
            dirLight.light.intensity = effectiveIntensity * 800 * scale
            dirLight.light.color = color
            let fromPos =
              simd_length_squared(livePos) > 1e-4
              ? livePos : SIMD3<Float>(1.8, 4.5, 2.2)
            let target =
              simd_length_squared(lightDef.direction) > 1e-4
              ? (fromPos - lightDef.direction) : SIMD3<Float>(0, 0, 0)
            let rawFwd = target - fromPos
            let fwd =
              simd_length_squared(rawFwd) > 1e-6
              ? simd_normalize(rawFwd) : SIMD3<Float>(0, -1, 0)
            let up: SIMD3<Float> =
              abs(fwd.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
            dirLight.look(at: target, from: fromPos, upVector: up, relativeTo: container)
          } else if lightDef.type == "spot" {
            let spot: SpotLight
            if canReuse, let existing = daylightPunctualEntities[lightIdx] as? SpotLight {
              spot = existing
            } else {
              let created = SpotLight()
              if entry.castsShadow {
                created.shadow = SpotLightComponent.Shadow()
              }
              container.addChild(created)
              daylightPunctualEntities[lightIdx] = created
              spot = created
            }
            spot.light.intensity = effectiveIntensity * 600 * scale
            spot.light.color = color
            spot.light.innerAngleInDegrees = lightDef.innerConeAngle * 180 / .pi
            spot.light.outerAngleInDegrees = lightDef.outerConeAngle * 180 / .pi
            if lightDef.range > 0 {
              spot.light.attenuationRadius = lightDef.range * decayScale
            }
            let target = livePos + lightDef.direction
            let rawFwd = target - livePos
            let fwd =
              simd_length_squared(rawFwd) > 1e-6
              ? simd_normalize(rawFwd) : SIMD3<Float>(0, -1, 0)
            let up: SIMD3<Float> =
              abs(fwd.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
            spot.look(at: target, from: livePos, upVector: up, relativeTo: container)
          } else {
            let pt: PointLight
            if canReuse, let existing = daylightPunctualEntities[lightIdx] as? PointLight {
              pt = existing
            } else {
              let created = PointLight()
              container.addChild(created)
              daylightPunctualEntities[lightIdx] = created
              pt = created
            }
            pt.light.intensity = effectiveIntensity * 600 * scale
            pt.light.color = color
            if lightDef.range > 0 {
              pt.light.attenuationRadius = lightDef.range * decayScale
            }
            pt.position = livePos
          }
        }

        if let tex = Self.makeDaylightSkyDomeTexture(state: state, sky: skyOpts) {
          if canReuse,
            let existingDome = daylightSkyDomeEntity,
            existingDome.parent === container,
            var modelComp = existingDome.model
          {
            var mat = UnlitMaterial(color: .white)
            mat.color = .init(texture: .init(tex))
            modelComp.materials = [mat]
            existingDome.model = modelComp
          } else {
            let skyDome = Self.makeDaylightSkyDomeEntity(texture: tex)
            daylightSkyDomeEntity?.removeFromParent()
            container.addChild(skyDome)
            daylightSkyDomeEntity = skyDome
          }
        }

        if !canReuse {
          root.addChild(container)
          daylightRigContainer = container
          daylightRigSignature = signature
        }
      #endif
      applyMaterialEnvBalance(
        daylightAmbientIntensity: state.ambientIntensity,
        glassEnvAttenuation: state.glassEnvAttenuation)
      applyDaylightEmissives(active: true)
      syncPostProcessingBloom()
    }

    private func applyDaylightEmissives(active: Bool) {
      var fixtures: [(nodeName: String, trait: XRLiveLighting)] = []
      for idx in 0..<session.nodeCount {
        guard let lighting = session.traits(at: idx)?.lighting else { continue }
        let name = session.nodeName(at: idx) ?? ""
        if !name.isEmpty || lighting.targetMesh != nil {
          fixtures.append((nodeName: name, trait: lighting))
        }
      }
      if fixtures.isEmpty { return }
      let targets = active ? daylightController.computeTargetMeshEmissives(fixtures: fixtures) : [:]
      for (nodeName, trait) in fixtures {
        let targetName = trait.targetMesh ?? nodeName
        if !targetName.isEmpty,
          let modelEntity = root.findEntity(named: targetName) as? ModelEntity,
          var modelComp = modelEntity.model
        {
          let intensity = targets[targetName] ?? 0
          modelComp.materials = modelComp.materials.map { mat in
            guard var pbr = mat as? PhysicallyBasedMaterial else { return mat }
            pbr.emissiveIntensity = intensity
            return pbr
          }
          modelEntity.model = modelComp
        }
      }
    }

    #if !os(visionOS)
      /// Generates a procedural equirectangular sky-dome `TextureResource` sampled from
      /// `DaylightController.evaluateSkyDomeColor` for iOS/macOS/tvOS RealityKit.
      private static func makeDaylightSkyDomeTexture(
        state: DaylightState,
        sky: XRSkyOptions? = nil
      ) -> TextureResource? {
        let hasClouds = (sky?.clouds ?? 0) > 0
        let width = hasClouds ? 128 : 64
        let height = hasClouds ? 64 : 32
        var rgba = [UInt8](repeating: 255, count: width * height * 4)
        for y in 0..<height {
          let v = (Double(y) + 0.5) / Double(height)
          let phi = v * .pi
          let sinPhi = sin(phi)
          let dy = Float(cos(phi))
          for x in 0..<width {
            let u = (Double(x) + 0.5) / Double(width)
            let theta = u * 2.0 * .pi
            let dx = Float(sinPhi * cos(theta))
            let dz = Float(sinPhi * sin(theta))
            let rgb = DaylightController.evaluateSkyDomeColor(
              direction: SIMD3<Float>(dx, dy, dz), state: state, sky: sky)
            let idx = (y * width + x) * 4
            rgba[idx] = UInt8(max(0, min(255, Int(Self.srgbComponent(rgb.x) * 255.0))))
            rgba[idx + 1] = UInt8(max(0, min(255, Int(Self.srgbComponent(rgb.y) * 255.0))))
            rgba[idx + 2] = UInt8(max(0, min(255, Int(Self.srgbComponent(rgb.z) * 255.0))))
            rgba[idx + 3] = 255
          }
        }
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
          let cgImage = CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
            provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        else { return nil }
        #if !os(tvOS)
          return try? TextureResource.generate(from: cgImage, options: .init(semantic: .color))
        #else
          return try? TextureResource(image: cgImage, options: .init(semantic: .color))
        #endif
      }

      /// Builds an inverted procedural sky-dome `ModelEntity` from a pre-generated sky texture.
      private static func makeDaylightSkyDomeEntity(texture tex: TextureResource) -> ModelEntity {
        var mat = UnlitMaterial(color: .white)
        mat.color = .init(texture: .init(tex))
        let dome = ModelEntity(mesh: .generateSphere(radius: 60.0), materials: [mat])
        dome.name = "ThreeLiveDaylightSkyDome"
        dome.scale = SIMD3<Float>(-1, 1, 1)
        return dome
      }
    #endif

    #if !os(visionOS)
      private func sceneBoundingBox() -> (min: SIMD3<Float>, max: SIMD3<Float>) {
        if let box = session.sceneBoundingBox {
          return box
        }
        let vb = root.visualBounds(recursive: true, relativeTo: root)
        if vb.min.x.isFinite, vb.max.x.isFinite, simd_length(vb.extents) > 1e-4 {
          return (min: vb.min, max: vb.max)
        }
        return (min: SIMD3<Float>(-1, -1, -1), max: SIMD3<Float>(1, 1, 1))
      }

      private func sceneBoundingRadius() -> Float {
        let box = sceneBoundingBox()
        let r = simd_length(box.max - box.min) * 0.5
        return (r.isFinite && r > 0) ? r : 1.0
      }
    #endif

    /// Installs the calibrated studio lighting rig matching Web (`three-view.ts`) and Android
    /// (`ThreeLiveFilamentRenderer.kt`): a predominantly top-down key light plus a cool
    /// front-left fill light so top faces render at their true sRGB color while vertical faces
    /// retain subtle studio shading.
    public func installStudioLights(exposure: Float = 1.0) {
      #if !os(visionOS)
        clearCachedDaylightRig()
        lastStudioExposure = exposure
        root.findEntity(named: "ThreeLiveStudioLights")?.removeFromParent()
        let scale = max(0.0, exposure.isFinite ? exposure : 1.0)
        let container = Entity()
        container.name = "ThreeLiveStudioLights"

        let shadowsDisabled = shadowMapsMode == .off
        let promoteShadows = shadowMapsMode == .pcf || shadowMapsMode == .pcss
        if session.usesDefaultStudioLights {
          let keyLight = DirectionalLight()
          keyLight.light.intensity = 1500 * scale
          keyLight.light.color = XRPlatformColor(red: 1.0, green: 0.99, blue: 0.97, alpha: 1.0)
          if !shadowsDisabled && promoteShadows {
            let sceneBox = self.sceneBoundingBox()
            let sceneRadius = max(0.5, simd_length(sceneBox.max - sceneBox.min) * 0.5)
            let tight = RenderScalePolicy.computeTightDirectionalShadowBounds(
              boundsMin: sceneBox.min,
              boundsMax: sceneBox.max,
              lightDirection: SIMD3<Float>(0.3714, 0.7428, 0.5571),
              minHalfExtent: 0.5)
            let mapSize = sceneRadius > 8.0 ? 2048 : 1024
            let normalBias = RenderScalePolicy.computeDirectionalShadowNormalBias(
              frustumHalfExtent: tight.halfExtent, mapSize: mapSize)
            var shadow = DirectionalLightComponent.Shadow()
            #if !os(tvOS)
              shadow.maximumDistance = tight.maximumDistance
            #endif
            shadow.depthBias = RenderScalePolicy.computeRealityKitDepthBias(
              normalBiasMeters: normalBias, isExplicit: false)
            keyLight.shadow = shadow
          }
          keyLight.look(at: [0, 0, 0], from: [1.8, 4.5, 2.2], relativeTo: container)
          container.addChild(keyLight)

          let fillLight = DirectionalLight()
          fillLight.light.intensity = 220 * scale
          fillLight.light.color = XRPlatformColor(red: 0.85, green: 0.92, blue: 1.0, alpha: 1.0)
          fillLight.look(at: [0, 0, 0], from: [-2.5, 1.5, 2.0], relativeTo: container)
          container.addChild(fillLight)
        } else {
          // Scene defines authored KHR_lights_punctual lights: instantiate them directly
          // without stacking default studio key/fill lights (matches Web & Android).
          // Directional shadows are budgeted independently from local (spot/point) lights,
          // which use deterministic nearest-N selection with 1.25x hysteresis.
          // Filter shadow candidates to `"spot"` so RealityKit PointLights (which cannot cast
          // shadow maps) never starve SpotLight shadow slots.
          let indexedLights = Array(session.punctualLights.enumerated())
          let activeLocalShadowSet: Set<Int> =
            shadowsDisabled
            ? []
            : Set(
              session.activeLocalShadowLightIndices(
                cameraPosition: lastLocalShadowCameraPosition,
                allowedTypes: ["spot"]
              ))
          lastAppliedLocalShadowSet = activeLocalShadowSet
          let orderedLights = Array(
            (indexedLights.filter {
              ($0.element.type == "directional" && $0.element.shadow?.cast == true)
                || activeLocalShadowSet.contains($0.offset)
            }
              + indexedLights.filter {
                !(($0.element.type == "directional" && $0.element.shadow?.cast == true)
                  || activeLocalShadowSet.contains($0.offset))
              }).prefix(8))
          var dirShadowBudget = shadowsDisabled ? 0 : 4
          let sceneBox =
            shadowsDisabled
            ? (min: SIMD3<Float>(-1, -1, -1), max: SIMD3<Float>(1, 1, 1))
            : self.sceneBoundingBox()
          let sceneRadius = max(0.5, simd_length(sceneBox.max - sceneBox.min) * 0.5)
          for (lightIdx, lightDef) in orderedLights {
            let wantsDirShadow =
              lightDef.type == "directional" && dirShadowBudget > 0 && lightDef.shadow?.cast == true
            let wantsLocalShadow =
              (lightDef.type == "spot" || lightDef.type == "point")
              && activeLocalShadowSet.contains(lightIdx)
            let color = XRPlatformColor(
              red: Self.srgbComponent(lightDef.color.x),
              green: Self.srgbComponent(lightDef.color.y),
              blue: Self.srgbComponent(lightDef.color.z),
              alpha: 1.0)
            switch lightDef.type {
            case "directional":
              let dirLight = DirectionalLight()
              dirLight.light.intensity = max(0, lightDef.intensity * 800) * scale
              dirLight.light.color = color
              if wantsDirShadow {
                var shadow = DirectionalLightComponent.Shadow()
                let toLight =
                  simd_length_squared(lightDef.direction) > 1e-4
                  ? lightDef.direction : SIMD3<Float>(0.5, 0.7, 0.5)
                let tight = RenderScalePolicy.computeTightDirectionalShadowBounds(
                  boundsMin: sceneBox.min,
                  boundsMax: sceneBox.max,
                  lightDirection: toLight,
                  minHalfExtent: 0.25)
                let mapSize = lightDef.shadow?.mapSize ?? (sceneRadius > 8.0 ? 2048 : 1024)
                let explicitBias = lightDef.shadow?.explicitNormalBias
                let normalBias = RenderScalePolicy.computeDirectionalShadowNormalBias(
                  frustumHalfExtent: tight.halfExtent,
                  mapSize: mapSize,
                  explicitNormalBias: explicitBias)
                #if !os(tvOS)
                  shadow.maximumDistance = tight.maximumDistance
                #endif
                shadow.depthBias = RenderScalePolicy.computeRealityKitDepthBias(
                  normalBiasMeters: normalBias,
                  isExplicit: explicitBias != nil)
                dirLight.shadow = shadow
                dirShadowBudget -= 1
              }
              let fromPos =
                simd_length_squared(lightDef.position) > 1e-4
                ? lightDef.position : SIMD3<Float>(1.8, 4.5, 2.2)
              let target =
                simd_length_squared(lightDef.direction) > 1e-4
                ? (fromPos - lightDef.direction) : SIMD3<Float>(0, 0, 0)
              let rawFwd = target - fromPos
              let fwd =
                simd_length_squared(rawFwd) > 1e-6
                ? simd_normalize(rawFwd) : SIMD3<Float>(0, -1, 0)
              let up: SIMD3<Float> =
                abs(fwd.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
              dirLight.look(at: target, from: fromPos, upVector: up, relativeTo: container)
              container.addChild(dirLight)
            case "spot":
              let spot = SpotLight()
              spot.light.intensity = max(0, lightDef.intensity * 600) * scale
              spot.light.color = color
              spot.light.innerAngleInDegrees = lightDef.innerConeAngle * 180 / .pi
              spot.light.outerAngleInDegrees = lightDef.outerConeAngle * 180 / .pi
              if lightDef.range > 0 {
                spot.light.attenuationRadius = lightDef.range * Self.decayRadiusScale(lightDef.decay)
              }
              if wantsLocalShadow {
                spot.shadow = SpotLightComponent.Shadow()
              }
              let target = lightDef.position + lightDef.direction
              let rawFwd = target - lightDef.position
              let fwd =
                simd_length_squared(rawFwd) > 1e-6
                ? simd_normalize(rawFwd) : SIMD3<Float>(0, -1, 0)
              let up: SIMD3<Float> =
                abs(fwd.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
              spot.look(at: target, from: lightDef.position, upVector: up, relativeTo: container)
              container.addChild(spot)
            case "point":
              let pt = PointLight()
              pt.light.intensity = max(0, lightDef.intensity * 600) * scale
              pt.light.color = color
              if lightDef.range > 0 {
                pt.light.attenuationRadius = lightDef.range * Self.decayRadiusScale(lightDef.decay)
              }
              pt.position = lightDef.position
              container.addChild(pt)
            default:
              break
            }
          }
        }

        root.addChild(container)
      #endif
    }

    #if os(iOS) && canImport(CoreImage)
      /// Installs full-screen `tone-mapping` and `bloom` post-processing on `arView`, using the
      /// strongest `bloom` trait in the scene (or `bloom` when given). Returns the processor so
      /// hosts can change `toneMapping`, `exposure` or `bloom` at runtime.
      @available(iOS 15.0, *)
      @MainActor
      @discardableResult
      public func enablePostProcessing(
        on arView: ARView, toneMapping: String = "neutral", exposure: Double = 1,
        bloom: XRLiveBloom? = nil
      ) -> XRLivePostProcessor {
        let sceneBloom = XRLivePostProcessing.strongestBloom(
          [session.sceneBloom] + (0..<session.nodeCount).map { session.traits(at: $0)?.bloom })
        let explicitDisable = bloom.map { !$0.enabled || !$0.strength.isFinite || $0.strength <= 0 } ?? false
        self.hostBloomDisabled = explicitDisable
        let baseBloom = explicitDisable ? nil : (bloom ?? sceneBloom)
        self.baselineBloom = baseBloom
        let effectiveBloom =
          explicitDisable ? nil : daylightController.effectiveBloomOptions(baseline: baseBloom)
        let processor = XRLivePostProcessor(
          toneMapping: toneMapping, exposure: exposure, bloom: effectiveBloom)
        self.activePostProcessor = processor
        processor.attach(to: arView)
        return processor
      }
    #endif

    #if os(iOS) || os(macOS) || os(tvOS)
      /// Configures `arView`'s studio environment IBL intensity so PBR materials match Web and
      /// Android without clipping top faces to white.
      public static func configureStudioEnvironment(of arView: ARView) {
        arView.environment.lighting.intensityExponent = -1.0
      }
    #endif

    // MARK: Lifecycle

    /// Fires `event/onStart` and, once `root` is in a scene, steps every frame from
    /// `SceneEvents.Update`. `root` can join the scene after this call, unless you call `step(dt:)`
    /// yourself.
    public func start() {
      session.start()
      applyPendingChanges()
      if let scene = root.scene {
        startUpdates(in: scene)
      } else if updateSubscription == nil, sceneWait == nil {
        // `RealityView` puts entities in a scene only after its `make` closure returns.
        sceneWait = Task { @MainActor [weak self] in
          while !Task.isCancelled {
            if let scene = self?.root.scene {
              self?.startUpdates(in: scene)
              self?.startedAfterWait = true
              return
            }
            guard self != nil else { return }
            try? await Task.sleep(nanoseconds: 16_000_000)
          }
        }
      }
    }

    /// Steps the session from `scene`'s `SceneEvents.Update`.
    public func startUpdates(in scene: RealityKit.Scene) {
      cancelSceneWait()
      guard updateSubscription == nil else { return }
      updateSubscription = scene.subscribe(to: SceneEvents.Update.self) { [weak self] event in
        self?.advance(dt: event.deltaTime)
      }
    }

    /// Stops per-frame updates.
    public func stop() {
      cancelSceneWait()
      updateSubscription?.cancel()
      updateSubscription = nil
      clearSelectionHighlightMaterials()
    }

    private func cancelSceneWait() {
      sceneWait?.cancel()
      sceneWait = nil
      startedAfterWait = false
    }

    /// Advances the session by `dt` seconds and applies the resulting changes.
    public func step(dt: TimeInterval) {
      // The app steps by hand, so don't also step from the scene that `start()` waited for.
      if startedAfterWait {
        updateSubscription?.cancel()
        updateSubscription = nil
      }
      cancelSceneWait()
      advance(dt: dt)
    }

    private func advance(dt: TimeInterval) {
      let reference = referenceEntity ?? root
      session.rootTransform = reference.transformMatrix(relativeTo: nil)
      let hands =
        (handsEnabled && checkCapability(.sensors, feature: "xrHands", dedup: true))
        ? (handSource ?? XRHandJointSources.current())
        : nil
      let poses = handPoseProvider?() ?? XRHandJointSources.handPoses(from: hands)
      session.step(dt: dt, headPose: headPoseProvider?(), handPoses: poses)
      if !session.isLifecyclePaused && dt.isFinite && dt > 0,
        animationTransport.step(dt: min(dt, 0.25))
      {
        applyTransportPose(flushSession: false)
      }
      if let hands = hands {
        gestureTracker.poll(from: hands) { [weak self] event in
          self?.onGesture?(event)
        }
      }
      applyPendingChanges()
    }

    // MARK: Input

    /// Whether taps can land on `entity`: `false` when its node has
    /// `userData.xr.pointerEvents: 'none'`, so taps pass through to what is behind it.
    public func isPointerTarget(_ entity: Entity) -> Bool {
      guard let index = nodeIndex(for: entity) else { return true }
      return session.traits(at: index)?.pointerEventsNone != true
    }

    /// The closest of `hits` that taps can land on.
    func nearestPointerHit<Hit>(
      in hits: [Hit], entity: (Hit) -> Entity, distance: (Hit) -> Float
    ) -> Hit? {
      hits.filter { isPointerTarget(entity($0)) }.min { distance($0) < distance($1) }
    }

    /// Dispatches a select on the node bound to `entity` (or its nearest bound ancestor).
    /// Returns `false` when the entity belongs to no bound node, or to one with
    /// `userData.xr.pointerEvents: 'none'`.
    @discardableResult
    public func handleTap(on entity: Entity, hitPoint: SIMD3<Float>? = nil) -> Bool {
      guard isPointerTarget(entity), let index = nodeIndex(for: entity) else { return false }
      // Entity names are glTF node names, not mesh names, so no `meshName` filter applies.
      session.dispatchSelect(nodeIndex: index, hitPoint: hitPoint, meshName: nil)
      applyPendingChanges()
      return true
    }

    /// Dispatches hover enter / exit on the node bound to `entity` through
    /// `XRLiveRuntimeSession.setHoveredNode(_:)` (per-trigger inside state: hover triggers fire
    /// only when the pointer enters / leaves their target subtree).
    @discardableResult
    public func handleHover(on entity: Entity, hovered: Bool) -> Bool {
      guard isPointerTarget(entity), let index = nodeIndex(for: entity) else { return false }
      if hovered {
        session.setHoveredNode(index)
      } else if session.hoveredNode == index {
        session.setHoveredNode(-1)
      }
      applyPendingChanges()
      return true
    }

    #if os(iOS) || os(macOS) || os(tvOS)
      /// Nearest entity under `point` that taps can land on, looking through nodes with
      /// `userData.xr.pointerEvents: 'none'`.
      public func nearestPointerHit(at point: CGPoint, in arView: ARView) -> CollisionCastHit? {
        nearestPointerHit(
          in: arView.hitTest(point, query: .all, mask: .all),
          entity: { $0.entity }, distance: { $0.distance })
      }

      /// Hit-tests `point` in `arView` and dispatches a select on the nearest entity that taps can
      /// land on.
      @discardableResult
      public func handleTap(at point: CGPoint, in arView: ARView) -> Bool {
        guard let hit = nearestPointerHit(at: point, in: arView) else {
          guard let ray = arView.ray(through: point) else { return false }
          let far = ray.origin + simd_normalize(ray.direction) * 100
          return session.dispatchTapMiss(point: far)
        }
        return handleTap(on: hit.entity, hitPoint: hit.position)
      }
    #endif

    /// Dispatches a custom `event/receive` event into the behavior graph.
    public func sendEvent(_ id: String, payload: [String: Any] = [:]) {
      session.sendEvent(id, payload: payload)
      applyPendingChanges()
    }

    /// Sets a node's local transform in both the session and RealityKit (e.g. from a
    /// `ManipulationHandles.Drag` update or a system gesture).
    public func setNodeTransform(_ index: Int, _ transform: XRNodeTransform) {
      guard session.setNodeTransform(index, transform) else { return }
      applyEntityTransform(forNode: index, fallback: transform)
      if !inverseBakedSceneByNode.isEmpty || !sceneSpaceNodes.isEmpty {
        updateBakedDescendants(of: index)
      }
    }

    /// Hands the entity of node `index` to a system gesture, or takes it back.
    func setSystemHeld(_ index: Int, _ isHeld: Bool) {
      if isHeld {
        systemHeldNodes.insert(index)
      } else {
        systemHeldNodes.remove(index)
      }
      session.setGrabbed(index, isHeld)
    }

    /// Copies the transform a system gesture gave node `index`'s entity into the session.
    func adoptEntityTransform(forNode index: Int) {
      guard let entity = entitiesByNode[index] else { return }
      var local = entity.transform.matrix
      if let invW0 = inverseBakedSceneByNode[index] {
        // This entity's transform is the scene-space change since loading.
        let parent = session.parentIndex(of: index).map { session.sceneMatrix(of: $0) }
        local = (parent?.inverse ?? matrix_identity_float4x4) * local * invW0.inverse
      }
      let trs = XRSpatialMath.decompose(local)
      let transform = XRNodeTransform(
        translation: trs.translation, rotation: trs.rotation, scale: trs.scale)
      guard session.setNodeTransform(index, transform) else { return }
      if !inverseBakedSceneByNode.isEmpty || !sceneSpaceNodes.isEmpty {
        updateBakedDescendants(of: index)
      }
    }

    /// Batch-applies local TRS transforms (`[tx, ty, tz, qx, qy, qz, qw]` per entry) for the
    /// given glTF `nodeIndices` in both the session and RealityKit (including empty parent links).
    @discardableResult
    public func applyNodeLocalTransforms(
      nodeIndices: [Int],
      localTrs: UnsafeBufferPointer<Double>,
      offset: Int = 0,
      count: Int? = nil
    ) -> Int {
      let applied = session.applyNodeLocalTransforms(
        nodeIndices: nodeIndices,
        localTrs: localTrs,
        offset: offset,
        count: count)
      if applied > 0 { applyPendingChanges() }
      return applied
    }

    /// Sets a node's world-space position and orientation (through parent chains and
    /// `rootTransform`) in both the session and RealityKit.
    public func setNodeWorldPose(_ index: Int, position: SIMD3<Float>, rotation: simd_quatf) {
      let reference = referenceEntity ?? root
      session.rootTransform = reference.transformMatrix(relativeTo: nil)
      guard session.setNodeWorldPose(index, position: position, rotation: rotation) else { return }
      applyPendingChanges()
    }

    /// Updates a named `TSL.uniform(initial, name)` on `session` and immediately syncs
    /// RealityKit `PhysicallyBasedMaterial` instances.
    @discardableResult
    public func setMaterialUniform(
      _ materialName: String,
      _ uniformName: String,
      _ value: [Float]
    ) -> Bool {
      let ok = session.setMaterialUniform(materialName, uniformName, value)
      if ok { applyPendingChanges() }
      return ok
    }

    /// Scalar convenience overload for `setMaterialUniform(_:_:_:)`.
    @discardableResult
    public func setMaterialUniform(
      _ materialName: String,
      _ uniformName: String,
      _ value: Float
    ) -> Bool {
      setMaterialUniform(materialName, uniformName, [value])
    }

    /// Shows or hides the built-in 3D AR surface placement reticle and reference floor grid
    /// at height `groundY` (meters) for in-app AR surface placement previews when camera-based
    /// AR Quick Look is unavailable (e.g. on the iOS Simulator).
    public func setArSurfacePreviewEnabled(_ enabled: Bool, groundY: Float = -0.95) {
      arSurfacePreviewContainer?.removeFromParent()
      arSurfacePreviewContainer = nil
      guard enabled else { return }

      let container = Entity()
      container.name = "ThreeLiveArSurfacePreview"
      let gridGeo = XRArSurfaceGeometry.buildFloorGridGeometry(
        y: groundY - 0.01, halfExtent: 2.0, divisions: 8)
      if let gridMesh = XRSpatialRealityKitFeatures.mesh(gridGeo) {
        let gridEntity = ModelEntity(
          mesh: gridMesh,
          materials: [XRSpatialRealityKitFeatures.material(XRArSurfaceGeometry.defaultGridColor)])
        gridEntity.name = "ThreeLiveArFloorGrid"
        container.addChild(gridEntity)
      }
      let reticleGeo = XRArSurfaceGeometry.buildReticleGeometry(
        y: groundY, innerRadius: 0.52, outerRadius: 0.60)
      if let reticleMesh = XRSpatialRealityKitFeatures.mesh(reticleGeo) {
        let reticleEntity = ModelEntity(
          mesh: reticleMesh,
          materials: [XRSpatialRealityKitFeatures.material(XRArSurfaceGeometry.defaultReticleColor)]
        )
        reticleEntity.name = "ThreeLiveArReticle"
        container.addChild(reticleEntity)
      }
      root.addChild(container)
      arSurfacePreviewContainer = container
    }

    // MARK: Applying changes

    /// Applies buffered session changes to RealityKit.
    public func applyPendingChanges() {
      let transforms = collector.transforms
      let visibility = collector.visibility
      let materials = collector.materials
      let events = collector.events
      let animations = collector.animations
      let lights = collector.lights
      let morphWeights = collector.morphWeights
      let textureOffsets = collector.textureOffsets
      let variantChanged = collector.variantDidChange
      collector.transforms.removeAll()
      collector.visibility.removeAll()
      collector.materials.removeAll()
      collector.events.removeAll()
      collector.animations.removeAll()
      collector.lights.removeAll()
      collector.morphWeights.removeAll()
      collector.textureOffsets.removeAll()
      collector.variantDidChange = false

      var changedNodes = Set<Int>()
      for (index, t) in transforms.sorted(by: { ancestorDepth($0.0) < ancestorDepth($1.0) }) {
        changedNodes.insert(index)
        applyEntityTransform(forNode: index, fallback: t)
      }
      if (!inverseBakedSceneByNode.isEmpty || !sceneSpaceNodes.isEmpty) && !changedNodes.isEmpty {
        let descendants = entitiesByNode.keys
          .filter {
            !changedNodes.contains($0)
              && (inverseBakedSceneByNode[$0] != nil || sceneSpaceNodes.contains($0))
              && hasChangedAncestor($0, in: changedNodes)
          }
          .sorted { ancestorDepth($0) < ancestorDepth($1) }
        for index in descendants {
          if let t = session.nodeTransform(at: index) {
            applyEntityTransform(forNode: index, fallback: t)
          }
        }
      }
      for (index, visible) in visibility {
        entitiesByNode[index]?.isEnabled = visible
      }
      #if os(visionOS)
        if #available(visionOS 2.0, *) {
          if variantChanged {
            for (nodeIndex, entity) in entitiesByNode where session.hasMesh(at: nodeIndex) {
              syncGroundingShadow(forNode: nodeIndex, entity: entity)
            }
          } else if !visibility.isEmpty {
            let visNodes = Set(visibility.map { $0.0 })
            for (nodeIndex, entity) in entitiesByNode where session.hasMesh(at: nodeIndex) {
              if visNodes.contains(nodeIndex) || hasChangedAncestor(nodeIndex, in: visNodes) {
                syncGroundingShadow(forNode: nodeIndex, entity: entity)
              }
            }
          }
        }
      #endif
      for (materialIndex, state) in materials {
        applyMaterial(materialIndex, state)
      }
      for (id, payload) in events {
        onInteractivityEvent?(id, payload)
      }
      for (lightIndex, color, intensity) in lights {
        onLightChanged?(lightIndex, color, intensity)
      }
      for (nodeIndex, weights) in morphWeights {
        onMorphWeightsChanged?(nodeIndex, weights)
      }
      for (materialIndex, offset) in textureOffsets {
        onTextureOffsetChanged?(materialIndex, offset)
      }
      for request in animations {
        switch request {
        case .start(let index, let name):
          if let handler = onAnimationStart {
            handler(index, name)
          } else {
            playAnimation(index: index, name: name)
          }
        case .stop:
          clampedControllers.removeAll()
          transportController = nil
          transportControllerClipIndex = -1
          transportTookControl = false
          animationTransport.setPlaying(false)
          if let handler = onAnimationStop {
            handler()
          } else {
            root.stopAllAnimations(recursive: true)
          }
        case .evaluate(let index, let name, let timeSec):
          if let handler = onAnimationEvaluate {
            handler(index, name, timeSec)
          } else {
            evaluateClampedAnimation(index: index, name: name, timeSec: timeSec)
          }
        }
      }
    }

    private func evaluateClampedAnimation(index: Int?, name: String?, timeSec: Double) {
      let key = name ?? (index.map { "#\($0)" } ?? "__default__")
      if let controller = clampedControllers[key] {
        controller.time = max(0.0, timeSec)
        return
      }
      let available = root.availableAnimations
      var chosen: AnimationResource?
      if let i = index, i >= 0, i < available.count {
        chosen = available[i]
      } else if let name = name {
        chosen = available.first { $0.definition.name == name }
      }
      if let animation = chosen {
        let controller = root.playAnimation(
          animation,
          transitionDuration: 0,
          startsPaused: true)
        controller.time = max(0.0, timeSec)
        clampedControllers[key] = controller
      }
    }

    // MARK: Primary Animation Transport (Web / Android / iOS parity)

    private func initAnimationTransport() {
      let rkAnims = root.availableAnimations
      var descriptors: [XRAnimationClipDescriptor] = []
      if session.animationCount > 0 {
        let names = session.availableAnimations
        for i in 0..<names.count {
          var dur = session.animationDuration(at: i)
          if dur <= 0.0, i < rkAnims.count {
            dur = rkAnims[i].definition.duration
          }
          descriptors.append(XRAnimationClipDescriptor(name: names[i], duration: dur))
        }
      } else if !rkAnims.isEmpty {
        for (i, a) in rkAnims.enumerated() {
          let rawDef = a.definition.name.trimmingCharacters(in: .whitespacesAndNewlines)
          let rawRes = a.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
          let raw = rawDef.isEmpty ? rawRes : rawDef
          let name = raw.isEmpty ? "animation_\(i)" : raw
          descriptors.append(XRAnimationClipDescriptor(name: name, duration: a.definition.duration))
        }
      }
      let defIdx = session.defaultAutoplayAnimationIndex ?? 0
      animationTransport.setClips(descriptors, defaultIndex: defIdx, autoPlay: false)
      session.externalAnimationTransportControlled = !descriptors.isEmpty
    }

    private func ensureTransportOwnership() {
      guard !transportTookControl else { return }
      root.stopAllAnimations(recursive: true)
      clampedControllers.removeAll()
      transportController = nil
      transportControllerClipIndex = -1
      transportTookControl = true
    }

    private func applyTransportPose(flushSession: Bool) {
      let idx = animationTransport.activeIndex
      guard idx >= 0 else { return }
      ensureTransportOwnership()
      let t = animationTransport.currentTimeSec
      let available = root.availableAnimations
      if idx < available.count {
        if transportController == nil || transportController?.isValid != true || transportControllerClipIndex != idx {
          transportController?.stop()
          transportController = root.playAnimation(
            available[idx],
            transitionDuration: 0,
            startsPaused: true)
          transportControllerClipIndex = idx
        }
        transportController?.time = max(0.0, t)
      } else {
        transportController?.stop()
        transportController = nil
        transportControllerClipIndex = -1
      }
      session.setAnimationDuration(animationTransport.durationSec)
      session.evaluatePointerAnimation(clipIndex: idx, timeSec: t)
      if flushSession {
        applyPendingChanges()
      }
    }

    /// Returns the current glTF primary-animation transport state.
    public func animationPlaybackState() -> XRAnimationPlaybackSnapshot {
      animationTransport.snapshot()
    }

    /// Selects the glTF clip at `index` and optionally starts or pauses playback.
    @discardableResult
    public func selectAnimation(index: Int, autoPlay: Bool? = nil) -> Bool {
      guard animationTransport.selectClip(index: index, autoPlay: autoPlay) else { return false }
      applyTransportPose(flushSession: true)
      return true
    }

    /// Selects the glTF clip matching `name` and optionally starts or pauses playback.
    @discardableResult
    public func selectAnimation(named name: String, autoPlay: Bool? = nil) -> Bool {
      guard animationTransport.selectClip(named: name, autoPlay: autoPlay) else { return false }
      applyTransportPose(flushSession: true)
      return true
    }

    /// Pauses or resumes the active glTF animation without resetting `currentTimeSec`.
    public func setAnimationPlaying(_ playing: Bool) {
      if !playing {
        ensureTransportOwnership()
      }
      animationTransport.setPlaying(playing)
      if playing { applyTransportPose(flushSession: true) }
    }

    /// Sets glTF animation playback speed multiplier (`[0.1, 4.0]`, default `1.0`).
    public func setAnimationSpeed(_ speed: Double) {
      animationTransport.setSpeed(speed)
    }

    /// Toggles glTF animation looping (`true` wraps modulo duration; `false` clamps and pauses at end).
    public func setAnimationLoop(_ looping: Bool) {
      animationTransport.setLoop(looping)
    }

    /// Deterministically seeks the active glTF animation clip to `timeSec` seconds.
    public func seekAnimation(timeSec: Double) {
      animationTransport.seek(to: timeSec)
      applyTransportPose(flushSession: true)
    }

    private func ancestorDepth(_ index: Int) -> Int {
      var depth = 0
      var cur = session.parentIndex(of: index)
      while let p = cur, depth < 128 {
        depth += 1
        cur = session.parentIndex(of: p)
      }
      return depth
    }

    private func applyEntityTransform(forNode index: Int, fallback t: XRNodeTransform) {
      guard let entity = entitiesByNode[index], !systemHeldNodes.contains(index) else { return }
      if let invW0 = inverseBakedSceneByNode[index] {
        let delta = session.sceneMatrix(of: index) * invW0
        let trs = XRSpatialMath.decompose(delta)
        entity.transform = Transform(
          scale: trs.scale, rotation: trs.rotation, translation: trs.translation)
      } else if sceneSpaceNodes.contains(index) {
        let sceneRef = referenceEntity ?? root
        let desiredInScene = session.sceneMatrix(of: index)
        let relativeMatrix: simd_float4x4
        if entity.parent === sceneRef || entity.parent == nil {
          relativeMatrix = desiredInScene
        } else if let parent = entity.parent, let parentNode = nodeByEntity[ObjectIdentifier(parent)] {
          let pMat = session.sceneMatrix(of: parentNode)
          let det = simd_determinant(pMat)
          relativeMatrix = (det.isFinite && abs(det) > 1e-12) ? pMat.inverse * desiredInScene : desiredInScene
        } else if let parent = entity.parent {
          let pMat = parent.transformMatrix(relativeTo: sceneRef)
          let det = simd_determinant(pMat)
          relativeMatrix = (det.isFinite && abs(det) > 1e-12) ? pMat.inverse * desiredInScene : desiredInScene
        } else {
          relativeMatrix = desiredInScene
        }
        let trs = XRSpatialMath.decompose(relativeMatrix)
        entity.transform = Transform(
          scale: trs.scale, rotation: trs.rotation, translation: trs.translation)
      } else {
        entity.transform = Transform(
          scale: t.scale, rotation: t.rotation, translation: t.translation)
      }
    }

    private func hasChangedAncestor(_ index: Int, in changedNodes: Set<Int>) -> Bool {
      var cur = session.parentIndex(of: index)
      var depth = 0
      while let p = cur, depth < 128 {
        if changedNodes.contains(p) { return true }
        cur = session.parentIndex(of: p)
        depth += 1
      }
      return false
    }

    private func updateBakedDescendants(of ancestor: Int) {
      let changed: Set<Int> = [ancestor]
      let descendants = entitiesByNode.keys
        .filter {
          $0 != ancestor
            && (inverseBakedSceneByNode[$0] != nil || sceneSpaceNodes.contains($0))
            && hasChangedAncestor($0, in: changed)
        }
        .sorted { ancestorDepth($0) < ancestorDepth($1) }
      for index in descendants {
        if let t = session.nodeTransform(at: index) {
          applyEntityTransform(forNode: index, fallback: t)
        }
      }
    }

    private func playAnimation(
      index: Int?, name: String?, repetitions: Int? = nil, pingpong: Bool = false
    ) {
      if let reps = repetitions, reps <= 0 {
        return
      }
      transportController?.stop()
      transportController = nil
      transportControllerClipIndex = -1
      transportTookControl = false
      animationTransport.setPlaying(false)
      let available = root.availableAnimations
      var chosen: AnimationResource?
      if let i = index, i >= 0, i < available.count {
        chosen = available[i]
      } else if let name = name {
        chosen = available.first { $0.definition.name == name }
      }
      if let animation = chosen {
        let resource: AnimationResource
        if let reps = repetitions {
          resource = reps > 1 ? animation.repeat(count: reps) : animation
        } else {
          resource = animation.repeat()
        }
        _ = pingpong
        _ = root.playAnimation(
          resource,
          transitionDuration: XRAnimationCrossfade.transitionDuration(animationCrossfadeDuration),
          startsPaused: false)
      }
    }

    private func applyMaterial(_ materialIndex: Int, _ state: XRMaterialState) {
      for (nodeIndex, entity) in entitiesByNode {
        let primitives = session.materialIndices(forNode: nodeIndex)
        guard primitives.contains(materialIndex) else { continue }
        recolor(
          entity, state: state, primitives: primitives, materialIndex: materialIndex, depth: 0)
      }
    }

    /// Re-evaluates per-material `extras.envMapIntensity` and clearcoat glass IBL balance
    /// across all bound entities, dimming glazing reflections naturally at dusk/night.
    public func applyMaterialEnvBalance(
      daylightAmbientIntensity: Float?,
      glassEnvAttenuation: Float = 1.0
    ) {
      let defaultDielec: Float? = session.defaultStudioDielectricEnv
      let dielecEnv: Float? =
        (daylightAmbientIntensity == nil && session.sceneEnvironmentIntensity == nil)
        ? defaultDielec : nil
      let sceneEnv: Float =
        daylightAmbientIntensity ?? session.sceneEnvironmentIntensity ?? defaultDielec ?? 1.0
      for mIdx in 0..<session.materialCount {
        guard let state = session.material(at: mIdx) else { continue }
        guard state.envMapIntensity != nil || state.clearcoatFactor > 0 || state.alphaBlend else {
          continue
        }
        let targetEnv = DaylightController.evaluateMaterialEnvIntensity(
          transparent: state.alphaBlend,
          metallic: state.metallicFactor,
          roughness: state.roughnessFactor,
          clearcoat: state.clearcoatFactor,
          explicitEnvMapIntensity: state.envMapIntensity,
          dielecEnv: dielecEnv,
          daylightAmbientIntensity: daylightAmbientIntensity,
          glassEnvAttenuation: glassEnvAttenuation)
        if targetEnv != nil {
          envBalancedMaterials.insert(mIdx)
        } else if envBalancedMaterials.remove(mIdx) == nil {
          // Material was never decoupled (e.g. matte/frosted glass): leave its authored
          // specular/clearcoat untouched.
          continue
        }
        for (nodeIndex, entity) in entitiesByNode {
          let primitives = session.materialIndices(forNode: nodeIndex)
          guard primitives.contains(mIdx) else { continue }
          applyEnvBalance(
            entity, state: state, targetEnv: targetEnv, sceneEnv: sceneEnv,
            daylightAmbientIntensity: daylightAmbientIntensity,
            primitives: primitives, materialIndex: mIdx, depth: 0)
        }
      }
    }

    private func applyEnvBalance(
      _ entity: Entity, state: XRMaterialState, targetEnv: Float?, sceneEnv: Float,
      daylightAmbientIntensity: Float?, primitives: [Int], materialIndex: Int, depth: Int
    ) {
      guard !RealityKitHelper.isOutlineShell(entity) else { return }
      if var model = entity.components[ModelComponent.self] {
        let count = model.materials.count
        for k in 0..<count {
          let applies = primitives.count == count ? primitives[k] == materialIndex : true
          if applies {
            model.materials[k] = RealityKitHelper.applyEnvBalance(
              to: model.materials[k],
              state: state,
              targetEnvIntensity: targetEnv,
              sceneEnvIntensity: sceneEnv,
              daylightAmbientIntensity: daylightAmbientIntensity)
          }
        }
        entity.components.set(model)
      }
      guard depth < 4 else { return }
      for child in entity.children where nodeByEntity[ObjectIdentifier(child)] == nil {
        applyEnvBalance(
          child, state: state, targetEnv: targetEnv, sceneEnv: sceneEnv,
          daylightAmbientIntensity: daylightAmbientIntensity,
          primitives: primitives, materialIndex: materialIndex, depth: depth + 1)
      }
    }

    private func recolor(
      _ entity: Entity, state: XRMaterialState, primitives: [Int], materialIndex: Int, depth: Int
    ) {
      // Outline shells keep their own unlit color through material changes.
      guard !RealityKitHelper.isOutlineShell(entity) else { return }
      if var model = entity.components[ModelComponent.self] {
        let count = model.materials.count
        for k in 0..<count {
          // USDZ subsets follow primitive order; when counts differ recolor every slot.
          let applies = primitives.count == count ? primitives[k] == materialIndex : true
          if applies {
            model.materials[k] = Self.recolored(model.materials[k], state)
          }
        }
        entity.components.set(model)
      }
      guard depth < 4 else { return }
      for child in entity.children where nodeByEntity[ObjectIdentifier(child)] == nil {
        recolor(
          child, state: state, primitives: primitives, materialIndex: materialIndex,
          depth: depth + 1)
      }
    }

    private static let studioMetallicScale: Float = 0.68

    /// Compiled scenes carry Three.js hex colors as sRGB `hex / 255` factors, which
    /// `XRPlatformColor(red:green:blue:alpha:)` (`UIColor` / `NSColor`) expects directly and
    /// RealityKit linearizes internally, so components are only clamped here.
    private static func srgbComponent(_ value: Float) -> CGFloat {
      let c = max(0, min(1, value.isFinite ? value : 0))
      return CGFloat(c)
    }

    private static func effectiveMetallic(_ metallic: Float) -> Float {
      guard metallic.isFinite else { return 0 }
      return max(0, min(1, metallic * studioMetallicScale))
    }

    private static func platformColor(_ c: SIMD4<Float>) -> XRPlatformColor {
      let alpha = CGFloat(max(0, min(1, c.w.isFinite ? c.w : 1)))
      return XRPlatformColor(
        red: srgbComponent(c.x), green: srgbComponent(c.y), blue: srgbComponent(c.z), alpha: alpha)
    }

    /// Splits an effective (possibly > 1) emissive RGB into a [0, 1] color and an intensity
    /// multiplier (`1` when the emission already fits in [0, 1]).
    static func emissiveColorAndIntensity(_ e: SIMD3<Float>) -> (SIMD3<Float>, Float) {
      let r = e.x.isFinite ? max(0, e.x) : 0
      let g = e.y.isFinite ? max(0, e.y) : 0
      let b = e.z.isFinite ? max(0, e.z) : 0
      let m = max(r, max(g, b))
      if m > 1 { return (SIMD3<Float>(r / m, g / m, b / m), m) }
      return (SIMD3<Float>(r, g, b), 1)
    }

    private static func recolored(_ material: Material, _ state: XRMaterialState) -> Material {
      let base = platformColor(state.baseColorFactor)
      let calMetallic = effectiveMetallic(state.metallicFactor)
      let calRoughness = max(
        0.04, min(1, state.roughnessFactor.isFinite ? state.roughnessFactor : 0.5))
      if var pbr = material as? PhysicallyBasedMaterial {
        pbr.baseColor = PhysicallyBasedMaterial.BaseColor(
          tint: base, texture: pbr.baseColor.texture)
        pbr.metallic = PhysicallyBasedMaterial.Metallic(floatLiteral: calMetallic)
        pbr.roughness = PhysicallyBasedMaterial.Roughness(floatLiteral: calRoughness)
        // `emissiveFactor` is the effective emission (KHR_materials_emissive_strength
        // premultiplied). Colors clamp to [0, 1], so carry the HDR scale in `emissiveIntensity`.
        let (eColor, eIntensity) = Self.emissiveColorAndIntensity(state.emissiveFactor)
        pbr.emissiveColor = PhysicallyBasedMaterial.EmissiveColor(
          color: platformColor(SIMD4<Float>(eColor.x, eColor.y, eColor.z, 1)),
          texture: pbr.emissiveColor.texture)
        pbr.emissiveIntensity = eIntensity
        // Only alpha-masked materials carry a threshold; leave blended / opaque ones alone.
        if pbr.opacityThreshold != nil || state.alphaMask {
          pbr.opacityThreshold = max(0, min(1, state.alphaCutoff))
        }
        return pbr
      }
      if var simple = material as? SimpleMaterial {
        simple.color = SimpleMaterial.BaseColor(tint: base, texture: simple.color.texture)
        simple.metallic = .float(calMetallic)
        simple.roughness = .float(calRoughness)
        return simple
      }
      if var unlit = material as? UnlitMaterial {
        unlit.color = UnlitMaterial.BaseColor(tint: base, texture: unlit.color.texture)
        return unlit
      }
      // Leave other material kinds (e.g. ShaderGraph / custom materials) untouched: replacing them
      // would silently drop their textures, shader graphs, and blending settings.
      return material
    }
  }
#endif
