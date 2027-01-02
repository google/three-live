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

// Platform-neutral iOS / visionOS runtime for compiled three-live scenes: a sandboxed
// `KHR_interactivity` behavior-graph VM (port of `three-live/src/plugins/interactivity.ts`)
// plus the Lazy-follow and orbit traits (`xr-live/src/plugins/head-follow.ts`).
// Pure Swift + simd; the RealityKit binding lives in `XRLiveRealityKitSession.swift`.

import Foundation
import simd

/// Thrown inside `followFlow` when a value evaluation hit a cap or a value cycle; aborts the
/// executing flow node (no side effects, no output flows) instead of substituting defaults.
private struct EvalAbort: Error {
  let reason: String
}

// MARK: - Public value types

/// A value flowing through a `KHR_interactivity` graph. JavaScript `undefined` is `nil`.
public enum XRInteractivityValue: Equatable, Sendable {
  case bool(Bool)
  case number(Double)
  case string(String)
  /// Numeric vector (`float2/3/4`, quaternions, colors). Non-numeric JSON entries are NaN.
  case vector([Double])

  /// Converts a `JSONSerialization` value. Returns `nil` for `null`, objects and unknown types.
  public init?(json value: Any?) {
    guard let value = value, !(value is NSNull) else { return nil }
    if let b = XRJSON.bool(value) {
      self = .bool(b)
    } else if let d = XRJSON.number(value) {
      self = .number(d)
    } else if let s = XRJSON.string(value) {
      self = .string(s)
    } else if let a = XRJSON.array(value) {
      self = .vector(a.map { XRJSON.number($0) ?? .nan })
    } else {
      return nil
    }
  }

  /// A `JSONSerialization`-safe representation (non-finite numbers become `NSNull`).
  public var jsonObject: Any {
    switch self {
    case .bool(let b): return b
    case .number(let d): return d.isFinite ? d : NSNull()
    case .string(let s): return s
    case .vector(let v): return v.map { $0.isFinite ? ($0 as Any) : (NSNull() as Any) }
    }
  }
}

/// Local TRS transform of a glTF node.
public struct XRNodeTransform: Sendable, Equatable {
  public var translation: SIMD3<Float>
  public var rotation: simd_quatf
  public var scale: SIMD3<Float>

  public init(
    translation: SIMD3<Float> = .zero,
    rotation: simd_quatf = XRSpatialMath.identityQuat,
    scale: SIMD3<Float> = SIMD3<Float>(1, 1, 1)
  ) {
    self.translation = translation
    self.rotation = rotation
    self.scale = scale
  }

  /// Column-major local matrix.
  public var matrix: simd_float4x4 {
    XRSpatialMath.compose(translation: translation, rotation: rotation, scale: scale)
  }

  public static func == (lhs: XRNodeTransform, rhs: XRNodeTransform) -> Bool {
    lhs.translation == rhs.translation && lhs.rotation.vector == rhs.rotation.vector
      && lhs.scale == rhs.scale
  }
}

/// PBR material factors addressable by `KHR_interactivity` pointers.
public struct XRMaterialState: Sendable, Equatable {
  /// RGBA base color factor as stored in the compiled glTF (Three.js colors are sRGB `hex / 255`).
  public var baseColorFactor: SIMD4<Float>
  public var metallicFactor: Float
  public var roughnessFactor: Float
  /// RGB emissive factor as stored in the compiled glTF.
  public var emissiveFactor: SIMD3<Float>
  public var alphaCutoff: Float
  /// True when the glTF material declares `alphaMode == "BLEND"`.
  public var alphaBlend: Bool
  /// True when the glTF material declares `alphaMode == "MASK"`.
  public var alphaMask: Bool
  /// `KHR_materials_clearcoat` clearcoat factor (`0..1`).
  public var clearcoatFactor: Float
  /// `KHR_materials_clearcoat` clearcoat roughness factor (`0..1`).
  public var clearcoatRoughnessFactor: Float
  /// Optional explicit per-material IBL intensity (`materials[i].extras.envMapIntensity`).
  public var envMapIntensity: Float?
  /// Khronos PBR Next material extension properties (emissive strength, clearcoat, IOR, sheen,
  /// transmission, volume, specular, iridescence, anisotropy).
  public var extensions: XRMaterialExtensionsState

  public init(
    baseColorFactor: SIMD4<Float>,
    metallicFactor: Float,
    roughnessFactor: Float,
    emissiveFactor: SIMD3<Float>,
    alphaCutoff: Float,
    alphaBlend: Bool = false,
    alphaMask: Bool = false,
    clearcoatFactor: Float = 0,
    clearcoatRoughnessFactor: Float = 0,
    envMapIntensity: Float? = nil,
    extensions: XRMaterialExtensionsState = XRMaterialExtensionsState()
  ) {
    self.baseColorFactor = baseColorFactor
    self.metallicFactor = metallicFactor
    self.roughnessFactor = roughnessFactor
    self.emissiveFactor = emissiveFactor
    self.alphaCutoff = alphaCutoff
    self.alphaBlend = alphaBlend
    self.alphaMask = alphaMask
    self.clearcoatFactor = clearcoatFactor
    self.clearcoatRoughnessFactor = clearcoatRoughnessFactor
    self.envMapIntensity = envMapIntensity
    self.extensions = extensions
  }
}

/// Host depth shadow-map mode (`"auto"`, `"pcf"`, `"pcss"`, or `"off"`).
public enum XRShadowMapsMode: String, Sendable, Equatable {
  case auto
  case pcf
  case pcss
  case off

  public init(parsing raw: String?) {
    switch raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "pcf": self = .pcf
    case "pcss": self = .pcss
    case "off": self = .off
    default: self = .auto
    }
  }

  /// Always `false`: depth PCF/PCSS is used instead of VSM to prevent Chebyshev light
  /// bleeding from distant overhead occluders through closed doors and interior walls.
  public var usesVarianceShadowMap: Bool { false }

  /// Soft PCF filter radius in texels (parity with Web `resolveShadowFilterConfig`).
  public var pcfRadius: Float {
    switch self {
    case .off: return 0.0
    case .pcf: return 1.0
    case .pcss: return 3.5
    case .auto: return 2.0
    }
  }
}

/// Host ambient occlusion mode (`"off"`, `"gtao"`, `"bake"`, or `"auto"`).
public enum XRAmbientOcclusionMode: String, Sendable, Equatable {
  case off
  case gtao
  case bake
  case auto

  public init(parsing raw: String?) {
    switch raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "gtao": self = .gtao
    case "bake": self = .bake
    case "auto": self = .auto
    default: self = .off
    }
  }

  /// Whether USDZ export / RealityKit loading should automatically bake static vertex AO into
  /// `primvars:displayColor` (since RealityKit and AR Quick Look have no real-time GTAO toggle).
  public var shouldBakeForUSDZ: Bool {
    self != .off
  }

  /// Numeric code matching `THREE_LIVE_AO_*` in `ThreeLiveCompiler.h`.
  public var ffiCode: UInt32 {
    switch self {
    case .off: return 0
    case .gtao: return 1
    case .bake: return 2
    case .auto: return 3
    }
  }
}

/// Configuration for automatic static vertex AO baking on iOS/visionOS USDZ export and
/// RealityKit loading (`ThreeCompiler` / `RealityKitHelper` / `QuickLookHelper`).
public struct XRAmbientOcclusionOptions: Sendable, Equatable {
  /// Ambient occlusion mode (`.auto`, `.bake`, and `.gtao` all bake static vertex AO into USDZ).
  public var mode: XRAmbientOcclusionMode
  /// Strength multiplier applied to baked occlusion (`0...2`, default `1.0`).
  public var intensity: Float
  /// World-space AO radius in meters (`0.05...10`), or `nil` for automatic scene-scaled radius
  /// (`0.08 * sceneRadius` clamped to `0.05...1.5` m).
  public var radius: Float?

  public init(
    mode: XRAmbientOcclusionMode = .off,
    intensity: Float = 1.0,
    radius: Float? = nil
  ) {
    self.mode = mode
    self.intensity = intensity
    self.radius = radius
  }

  /// Convenience preset matching `<three-live ambient-occlusion="auto">`.
  public static let auto = XRAmbientOcclusionOptions(mode: .auto)

  /// Convenience preset matching `<three-live ambient-occlusion="off">`.
  public static let off = XRAmbientOcclusionOptions(mode: .off)

  /// Normalized FFI radius (`0.0` signals automatic scene-scaled radius).
  public var ffiRadius: Float {
    guard let r = radius, r.isFinite, r > 0 else { return 0 }
    return min(10.0, max(0.05, r))
  }

  /// Clamped FFI intensity in `0...2`.
  public var clampedIntensity: Float {
    guard intensity.isFinite else { return 1.0 }
    return min(2.0, max(0.0, intensity))
  }
}

/// Host screen-space directional contact-shadow mode (`"off"`, `"on"`, or `"auto"`).
///
/// RealityKit and AR Quick Look do not expose a custom depth-raymarch post-process pass, so on
/// Apple platforms micro-contact grounding relies on RealityKit's native directional shadows
/// (plus `GroundingShadowComponent` on visionOS and Rust-baked vertex AO when enabled).
public enum XRScreenSpaceContactShadowsMode: String, Sendable, Equatable {
  case off
  case on
  case auto

  public init(parsing raw: String?) {
    guard let raw else {
      self = .off
      return
    }
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "", "on": self = .on
    case "auto": self = .auto
    default: self = .off
    }
  }
}

/// Normalized configuration matching `<three-live screen-space-contact-shadows*>` attributes.
public struct XRScreenSpaceContactShadowsOptions: Sendable, Equatable {
  public var mode: XRScreenSpaceContactShadowsMode
  /// Maximum world-space raymarch distance in meters (`0.05...2.0`, default `0.3`).
  public var distance: Float
  /// Darkening strength (`0...1`, default `0.55`).
  public var intensity: Float

  public init(
    mode: XRScreenSpaceContactShadowsMode = .off,
    distance: Float = 0.3,
    intensity: Float = 0.55
  ) {
    self.mode = mode
    self.distance = (distance.isFinite && distance > 0) ? min(2.0, max(0.05, distance)) : 0.3
    self.intensity = intensity.isFinite ? min(1.0, max(0.0, intensity)) : 0.55
  }

  public var isEnabled: Bool {
    mode != .off && intensity > 0
  }

  public static let off = XRScreenSpaceContactShadowsOptions(mode: .off)
}

/// Navigation mode for a scene-authored camera bookmark.
public enum BookmarkMode: String, Sendable, Equatable {
  case orbit
  case walk
  case fly
}

/// Spherical orbit camera pose derived from a `CameraBookmark`.
/// `phiDeg` is the polar angle from `+Y` (`90°` = level, matching `<model-viewer>`).
public struct OrbitBookmarkPose: Sendable, Equatable {
  public var target: SIMD3<Double>
  public var thetaDeg: Double
  public var phiDeg: Double
  public var distance: Double

  public init(
    target: SIMD3<Double>,
    thetaDeg: Double,
    phiDeg: Double,
    distance: Double
  ) {
    self.target = target
    self.thetaDeg = thetaDeg
    self.phiDeg = phiDeg
    self.distance = distance
  }
}

/// Named camera bookmark parsed strictly from glTF `scenes[activeScene].extras.threeLive.bookmarks`.
public struct CameraBookmark: Sendable, Equatable {
  public static let maxBookmarks: Int = 64
  public static let maxNameLength: Int = 120
  public static let maxPitchDeg: Double = 85.0
  public static let minEyeHeight: Double = 0.2
  public static let maxEyeHeight: Double = 4.0
  public static let minFovDeg: Double = 12.0
  public static let maxFovDeg: Double = 110.0
  public static let maxLensShift: Double = 0.35

  public var name: String
  public var mode: BookmarkMode
  public var eye: SIMD3<Double>
  public var target: SIMD3<Double>?
  public var yawDeg: Double?
  public var pitchDeg: Double?
  public var eyeHeight: Double?
  public var fovDeg: Double?
  public var lensShift: Double?

  public init(
    name: String,
    mode: BookmarkMode = .orbit,
    eye: SIMD3<Double>,
    target: SIMD3<Double>? = nil,
    yawDeg: Double? = nil,
    pitchDeg: Double? = nil,
    eyeHeight: Double? = nil,
    fovDeg: Double? = nil,
    lensShift: Double? = nil
  ) {
    self.name = name
    self.mode = mode
    self.eye = eye
    self.target = target
    self.yawDeg = yawDeg
    self.pitchDeg = pitchDeg
    self.eyeHeight = eyeHeight
    self.fovDeg = fovDeg
    self.lensShift = lensShift
  }

  /// Validates and clamps a camera bookmark without deriving orientation or subtracting eye height.
  public static func normalized(
    name: String,
    mode: BookmarkMode = .orbit,
    eye: SIMD3<Double>,
    target: SIMD3<Double>? = nil,
    yawDeg: Double? = nil,
    pitchDeg: Double? = nil,
    eyeHeight: Double? = nil,
    fovDeg: Double? = nil,
    lensShift: Double? = nil
  ) -> CameraBookmark? {
    let trimmed = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxNameLength))
    guard !trimmed.isEmpty, eye.x.isFinite, eye.y.isFinite, eye.z.isFinite else { return nil }
    let resolvedTarget: SIMD3<Double>?
    if let t = target {
      guard t.x.isFinite, t.y.isFinite, t.z.isFinite else { return nil }
      resolvedTarget = t
    } else {
      resolvedTarget = nil
    }
    let resolvedYaw: Double?
    if let y = yawDeg, y.isFinite {
      resolvedYaw = (y == 0.0) ? 0.0 : y
    } else {
      resolvedYaw = nil
    }
    let resolvedPitch: Double?
    if let p = pitchDeg, p.isFinite {
      let clamped = max(-maxPitchDeg, min(maxPitchDeg, p))
      resolvedPitch = (clamped == 0.0) ? 0.0 : clamped
    } else {
      resolvedPitch = nil
    }
    let resolvedEyeHeight: Double?
    if let eh = eyeHeight, eh.isFinite, eh > 0.0 {
      resolvedEyeHeight = max(minEyeHeight, min(maxEyeHeight, eh))
    } else {
      resolvedEyeHeight = nil
    }
    let resolvedFov: Double?
    if let fov = fovDeg, fov.isFinite, fov > 0.0 {
      resolvedFov = max(minFovDeg, min(maxFovDeg, fov))
    } else {
      resolvedFov = nil
    }
    let resolvedShift: Double?
    if let s = lensShift, s.isFinite {
      let clamped = max(-maxLensShift, min(maxLensShift, s))
      resolvedShift = (clamped == 0.0) ? 0.0 : clamped
    } else {
      resolvedShift = nil
    }
    return CameraBookmark(
      name: trimmed,
      mode: mode,
      eye: eye,
      target: resolvedTarget,
      yawDeg: resolvedYaw,
      pitchDeg: resolvedPitch,
      eyeHeight: resolvedEyeHeight,
      fovDeg: resolvedFov,
      lensShift: resolvedShift
    )
  }

  /// Converts this bookmark to a spherical orbit pose.
  public func toOrbitPose() -> OrbitBookmarkPose {
    let resolvedTarget: SIMD3<Double>
    if let t = target {
      resolvedTarget = t
    } else if yawDeg != nil || pitchDeg != nil {
      let yaw = (yawDeg ?? 0.0) * .pi / 180.0
      let clampedPitchDeg = max(-Self.maxPitchDeg, min(Self.maxPitchDeg, pitchDeg ?? 0.0))
      let pitch = clampedPitchDeg * .pi / 180.0
      let fx = -sin(yaw) * cos(pitch)
      let fy = sin(pitch)
      let fz = -cos(yaw) * cos(pitch)
      resolvedTarget = SIMD3<Double>(eye.x + fx, eye.y + fy, eye.z + fz)
    } else {
      resolvedTarget = .zero
    }
    let ox = eye.x - resolvedTarget.x
    let oy = eye.y - resolvedTarget.y
    let oz = eye.z - resolvedTarget.z
    let rawDist = sqrt(ox * ox + oy * oy + oz * oz)
    let distance = max(0.05, rawDist)
    let thetaDeg: Double
    let phiDeg: Double
    if rawDist > 1e-6 {
      let rawTheta = atan2(ox, oz) * 180.0 / .pi
      thetaDeg = (rawTheta == 0.0) ? 0.0 : rawTheta
      let rawPhi = acos(max(-1.0, min(1.0, oy / rawDist))) * 180.0 / .pi
      phiDeg = (rawPhi == 0.0) ? 0.0 : rawPhi
    } else {
      thetaDeg = 0.0
      phiDeg = 90.0
    }
    return OrbitBookmarkPose(
      target: resolvedTarget,
      thetaDeg: thetaDeg,
      phiDeg: phiDeg,
      distance: distance
    )
  }
}

/// Shadow map configuration parsed from `KHR_lights_punctual` `extras.shadow`.
public struct XRShadowSpec: Sendable, Equatable {
  public var cast: Bool
  public var mapSize: Int
  public var bias: Float
  public var normalBias: Float
  /// Non-nil only when `extras.shadow.normalBias` was explicitly authored (> 0); `nil` enables
  /// texel-scaled bounded auto bias so omitted or untouched Three.js default `0` values scale safely.
  public var explicitNormalBias: Float?
  public var radius: Float
  public var lightSize: Float

  public init(
    cast: Bool = true,
    mapSize: Int = 1024,
    bias: Float = -0.0005,
    normalBias: Float = 0.015,
    explicitNormalBias: Float? = nil,
    radius: Float = 1.5,
    lightSize: Float = 0.15
  ) {
    self.cast = cast
    self.mapSize = mapSize
    self.bias = bias
    self.normalBias = normalBias
    self.explicitNormalBias = explicitNormalBias
    self.radius = radius
    self.lightSize = lightSize
  }
}

/// Punctual light parsed from `KHR_lights_punctual` (or `asset.extras.lights`).
public struct XRPunctualLight: Sendable, Equatable {
  public var nodeIndex: Int?
  public var name: String?
  public var type: String
  public var color: SIMD3<Float>
  public var intensity: Float
  public var position: SIMD3<Float>
  public var direction: SIMD3<Float>
  public var range: Float
  public var innerConeAngle: Float
  public var outerConeAngle: Float
  public var shadow: XRShadowSpec?
  public var rectWidth: Float? = nil
  public var rectHeight: Float? = nil
  public var role: String? = nil
  public var decay: Float? = nil
  public var moodOverrides: [String: XRMoodLightOverride] = [:]
}

/// Receives scene changes produced by an `XRLiveRuntimeSession`. All methods have no-op
/// default implementations. Transform / visibility / material callbacks are batched and
/// delivered at the end of each `start()`, `dispatchSelect`, `dispatchHover`, `sendEvent`
/// and `step` call; events and animation requests are delivered immediately.
public protocol XRLiveRuntimeSessionDelegate: AnyObject {
  /// A node's local transform changed (behavior graph, lazy follow, or orbit).
  func nodeTransformChanged(_ nodeIndex: Int, transform: XRNodeTransform)
  /// A node's `KHR_node_visibility` flag changed.
  func visibilityChanged(_ nodeIndex: Int, visible: Bool)
  /// A material's factors changed.
  func materialChanged(_ materialIndex: Int, material: XRMaterialState)
  /// The graph executed `event/send`; `payloadJSON` is a JSON object string.
  func interactivityEvent(id: String, payloadJSON: String)
  /// The graph executed `animation/start` for a glTF animation index and / or name.
  func animationStart(index: Int?, name: String?)
  /// Clamped forward/reverse animation (`toggleAnimation`) evaluated at `timeSec`.
  func animationEvaluate(index: Int?, name: String?, timeSec: Double)
  /// The graph executed `animation/stop` (or `animation/resetAt`).
  func animationStop()
  /// The active `KHR_materials_variants` variant changed (`nil` when reset to default).
  func variantChanged(_ variantName: String?)
  /// A punctual light's animated `color` or `intensity` changed (`KHR_animation_pointer`).
  func lightChanged(_ lightIndex: Int, color: SIMD3<Float>?, intensity: Float?)
  /// A morphed node's target weights changed (`weights` channel).
  func morphWeightsChanged(_ nodeIndex: Int, weights: [Float])
  /// A material's `baseColorTexture` `KHR_texture_transform` offset changed (`KHR_animation_pointer`).
  func textureOffsetChanged(_ materialIndex: Int, offset: SIMD2<Float>)
}

extension XRLiveRuntimeSessionDelegate {
  public func nodeTransformChanged(_ nodeIndex: Int, transform: XRNodeTransform) {}
  public func visibilityChanged(_ nodeIndex: Int, visible: Bool) {}
  public func materialChanged(_ materialIndex: Int, material: XRMaterialState) {}
  public func interactivityEvent(id: String, payloadJSON: String) {}
  public func animationStart(index: Int?, name: String?) {}
  public func animationEvaluate(index: Int?, name: String?, timeSec: Double) {}
  public func animationStop() {}
  public func variantChanged(_ variantName: String?) {}
  public func lightChanged(_ lightIndex: Int, color: SIMD3<Float>?, intensity: Float?) {}
  public func morphWeightsChanged(_ nodeIndex: Int, weights: [Float]) {}
  public func textureOffsetChanged(_ materialIndex: Int, offset: SIMD2<Float>) {}
}

/// Live clamped forward/reverse animation state driven by `toggleAnimation` / `animation/start(clamp: true)`.
public struct XRLiveClampedAnimationState: Equatable, Sendable {
  public let index: Int?
  public let name: String
  public var progress: Double
  public var targetProgress: Double
  public var duration: Double
  public var clipDuration: Double
  public var easing: String
  public var running: Bool
  public var evaluatedTime: Double
}

// MARK: - Session

/// Platform-neutral runtime for one compiled scene: per-node TRS / visibility / material
/// state from the glTF JSON, a sandboxed `KHR_interactivity` VM, and lazy follow / orbit.
///
/// Not thread-safe: drive it from a single thread (the RealityKit binding uses the main
/// actor). Malformed graphs never crash; graphs exceeding `maxGraphNodes` or
/// `maxVariables` are disabled and `interactivityError` describes why.
public final class XRLiveRuntimeSession {
  /// Maximum number of nodes permitted in a single behavior graph.
  public static let maxGraphNodes = 1024
  /// Maximum number of mutable state variables permitted in a single graph.
  public static let maxVariables = 256
  /// Maximum synchronous flow steps executed per event invocation.
  public static let maxStepsPerInvocation = 2048
  /// Maximum concurrent property / variable tweens.
  public static let maxActiveTweens = 128
  /// Maximum concurrent scheduled delays.
  public static let maxActiveDelays = 64
  /// Maximum value-graph (`evalSocket`) evaluations (memo misses) per top-level invocation.
  /// Shared with Web `MAX_EVALS_PER_INVOCATION`, Rust `sim.rs` and Android.
  public static let maxEvaluationsPerInvocation = 10_000
  /// Maximum nested `flow/for` bodies.
  public static let maxForDepth = 8
  /// Maximum flows / values / configuration entries kept per graph node.
  public static let maxSocketsPerNode = 64
  /// Maximum glTF nodes / materials / meshes / animations loaded from one scene.
  public static let maxSceneElements = 65_536
  static let maxEventNestingDepth = 16
  static let maxFlowDepth = 32
  /// Maximum nested value-node evaluation depth. Shared with Web `MAX_EVAL_DEPTH`, Rust `sim.rs`
  /// and Android.
  public static let maxEvalDepth = 128
  static let forbiddenSegments: Set<String> = ["__proto__", "constructor", "prototype"]

  typealias Value = XRInteractivityValue

  // MARK: Graph model

  struct FlowTarget {
    let node: Int
    let socket: String?
  }

  enum ValueSocket {
    case literal(Value?)
    case link(node: Int, socket: String)
  }

  struct GraphNode {
    var op = ""
    var config: [String: Value] = [:]
    var values: [String: ValueSocket] = [:]
    var valueKeys: [String] = []
    var flows: [String: FlowTarget] = [:]
  }

  enum VarKey: Hashable {
    case index(Int)
    case name(String)
  }

  struct Tween {
    let key: String
    let pointer: String?
    let varKey: VarKey?
    let from: Value
    let to: Value
    let duration: Double
    var elapsed: Double
    let quat: Bool
    let linear: Bool
    let done: FlowTarget?
  }

  struct Delay {
    let id: Int
    let nodeIndex: Int
    var remaining: Double
    let done: FlowTarget?
  }

  // MARK: Scene model

  struct NodeState {
    var name: String?
    var translation = SIMD3<Double>(0, 0, 0)
    var rotation = SIMD4<Double>(0, 0, 0, 1)
    var scale = SIMD3<Double>(1, 1, 1)
    var visible = true
    var mesh: Int?
    var skin: Int?
    var explicitLayer: String?
    var sanitizedExtrasJson: String?
    var instanceIds: [String]?
    var traits: XRLiveNodeTraits?
    var rawCastShadow: Bool?
    var ancestorCastShadow: Bool?
    var rawReceiveShadow: Bool?
    var rawNoOcclusion: Bool?
    var hasGpuInstancing = false
    var gpuInstanceCount: Int?
    var castShadow = true
    var receiveShadow = true
  }

  struct MaterialData {
    var name = ""
    var baseColor = SIMD4<Double>(1, 1, 1, 1)
    var metallic = 1.0
    var roughness = 1.0
    var emissive = SIMD3<Double>(0, 0, 0)
    var alphaCutoff = 0.5
    var alphaBlend = false
    var alphaMask = false
    var alphaOpaque = true
    var doubleSided = false
    var clearcoat = 0.0
    var clearcoatRoughness = 0.0
    var extensions = XRMaterialExtensionsState()
    var envMapIntensity: Double?
    var tslGraph: XRTslValidatedGraph?
    var tslBuffer: [Float]?
  }

  struct FollowState {
    var spring: XRSpringState
    var following: Bool
  }

  struct PhysicsBodyState {
    var position: SIMD3<Float>
    var velocity: SIMD3<Float>
    var angularVelocity: SIMD3<Float>
    var spawnPosition: SIMD3<Float>
    var radius: Float
    var sleepTimer: Float
  }

  struct StaticAabb {
    let min: SIMD3<Float>
    let max: SIMD3<Float>
  }

  // MARK: Stored state

  /// Receives batched scene changes.
  public weak var delegate: XRLiveRuntimeSessionDelegate?

  /// World placement of the scene root (e.g. the RealityKit root entity's world matrix).
  /// Parent of every root glTF node for lazy follow / orbit world-space math.
  public var rootTransform: simd_float4x4 = matrix_identity_float4x4

  /// Why the behavior graph was disabled, or `nil` when it loaded (or none was present).
  public private(set) var interactivityError: String?

  /// Ordered list of `KHR_materials_variants` variant names defined at the glTF root.
  public private(set) var availableVariants: [String] = []

  /// Currently selected `KHR_materials_variants` variant name, or `nil` for default.
  public private(set) var activeVariantName: String?

  /// Punctual lights declared via `KHR_lights_punctual` (or `asset.extras.lights`).
  public private(set) var punctualLights: [XRPunctualLight] = []

  /// Maximum simultaneous shadow-casting local punctual lights (`0...16`, default `4`).
  public private(set) var maxLocalShadowLights: Int = RenderScalePolicy.defaultMaxLocalShadowLights
  /// Active declarative rendering quality preset (parity with `<three-live quality>`).
  public private(set) var qualityPreset: XRQualityPreset = RenderScalePolicy.defaultQualityPreset
  /// Effective maximum device pixel ratio cap (parity with `<three-live max-dpr>`).
  public private(set) var maxDpr: Double = RenderScalePolicy.defaultMaxDpr
  /// Effective maximum simultaneous active non-shadow local punctual lights (`nil` = unlimited).
  public private(set) var maxActiveLocalLights: Int? = RenderScalePolicy.defaultMaxActiveLocalLights

  private var maxDprOverride: Double? = nil
  private var textureAnisotropyOverride: Int? = nil
  private var maxLocalShadowLightsOverride: Int? = nil
  private var hasMaxActiveLocalLightsOverride: Bool = false
  private var maxActiveLocalLightsOverride: Int? = nil

  /// Currently active local shadow-casting light indices (used for 1.25x hysteresis).
  private var activeLocalShadowLightIds: Set<Int> = []

  /// Updates `maxLocalShadowLights`, clamping into `0...16` (persists as explicit override across presets).
  public func setMaxLocalShadowLights(_ count: Int) {
    let clamped = RenderScalePolicy.clampMaxLocalShadowLights(count)
    maxLocalShadowLightsOverride = clamped
    maxLocalShadowLights = clamped
  }

  /// Clears any explicit `maxLocalShadowLights` override so the active `qualityPreset` controls it.
  public func clearMaxLocalShadowLightsOverride() {
    maxLocalShadowLightsOverride = nil
    maxLocalShadowLights =
      getQualityPresetConfig().maxLocalShadowLights ?? RenderScalePolicy.defaultMaxLocalShadowLights
  }

  /// Updates `maxDpr`, clamping into `[0.5, 4.0]` (persists as explicit override across presets).
  public func setMaxDpr(_ value: Double) {
    let clamped = RenderScalePolicy.clampMaxDpr(value)
    maxDprOverride = clamped
    maxDpr = clamped
  }

  /// Clears any explicit `maxDpr` override so the active `qualityPreset` controls it.
  public func clearMaxDprOverride() {
    maxDprOverride = nil
    maxDpr = getQualityPresetConfig().maxDpr ?? RenderScalePolicy.defaultMaxDpr
  }

  /// Sets an explicit `maxActiveLocalLights` cap (`nil` or `< 0` = unlimited, else `0...128`).
  public func setMaxActiveLocalLights(_ cap: Int?) {
    let clamped = RenderScalePolicy.clampMaxActiveLocalLights(cap)
    hasMaxActiveLocalLightsOverride = true
    maxActiveLocalLightsOverride = clamped
    maxActiveLocalLights = clamped
  }

  /// Clears any explicit `maxActiveLocalLights` override so the active `qualityPreset` controls it.
  public func clearMaxActiveLocalLightsOverride() {
    hasMaxActiveLocalLightsOverride = false
    maxActiveLocalLightsOverride = nil
    maxActiveLocalLights = getQualityPresetConfig().maxActiveLocalLights
  }

  /// Returns the resolved configuration table for the active `qualityPreset`.
  public func getQualityPresetConfig() -> XRQualityPresetConfig {
    RenderScalePolicy.resolveQualityPresetConfig(qualityPreset)
  }

  /// Parses and applies a declarative quality preset string (`auto|low|medium|high|ultra`).
  public func setQualityPreset(_ raw: String) {
    setQualityPreset(RenderScalePolicy.parseQualityPreset(raw))
  }

  /// Applies a declarative `XRQualityPreset`; explicit per-knob overrides continue to win.
  public func setQualityPreset(_ preset: XRQualityPreset) {
    guard preset != qualityPreset else { return }
    qualityPreset = preset
    perfQualityPreset = preset.rawValue
    let cfg = RenderScalePolicy.resolveQualityPresetConfig(preset)
    maxDpr = maxDprOverride ?? cfg.maxDpr ?? RenderScalePolicy.defaultMaxDpr
    applyEffectiveTextureAnisotropy(
      textureAnisotropyOverride ?? cfg.textureAnisotropy ?? RenderScalePolicy.defaultTextureAnisotropy
    )
    maxLocalShadowLights =
      maxLocalShadowLightsOverride
      ?? cfg.maxLocalShadowLights
      ?? RenderScalePolicy.defaultMaxLocalShadowLights
    maxActiveLocalLights =
      hasMaxActiveLocalLightsOverride ? maxActiveLocalLightsOverride : cfg.maxActiveLocalLights
    let res: AdaptiveQualityStepResult
    if cfg.adaptive {
      _ = adaptiveQuality.setEnabled(true)
      res = adaptiveQuality.resetToFull(settled: false, reason: "preset-change")
    } else {
      let disabled = adaptiveQuality.setEnabled(false)
      res = AdaptiveQualityStepResult(
        changed: disabled.changed,
        dprChanged: disabled.dprChanged,
        previousTier: disabled.previousTier,
        state: disabled.state,
        emaMs: disabled.emaMs,
        settled: false,
        reason: "preset-change"
      )
    }
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    onQualityChange?(res)
  }

  /// Selects up to `maxLocalShadowLights` local punctual lights (`point` / `spot`) whose authored
  /// `shadow?.cast == true` nearest/most important to `cameraPosition`, with 1.25x hysteresis.
  /// Excludes hidden nodes and lights with non-positive effective intensity, evaluates live world
  /// node positions when bound to a node, and never counts directional or non-shadow lights.
  public func activeLocalShadowLightIndices(
    cameraPosition: SIMD3<Float>,
    allowedTypes: Set<String> = ["point", "spot"],
    intensityOverrides: [Int: Float]? = nil,
    commitState: Bool = true
  ) -> [Int] {
    var candidates: [XRLocalShadowLightCandidate] = []
    for (idx, light) in punctualLights.enumerated() {
      guard allowedTypes.contains(light.type), light.shadow?.cast == true else {
        continue
      }
      if let ni = light.nodeIndex, !isEffectivelyVisible(ni) {
        continue
      }
      let rawIntensity = intensityOverrides?[idx] ?? light.intensity
      let effIntensity = Double(rawIntensity)
      guard effIntensity.isFinite, effIntensity > 0.0 else {
        continue
      }
      let pos =
        light.nodeIndex.map { XRSpatialMath.decompose(worldMatrix(of: $0)).translation }
        ?? light.position
      candidates.append(
        XRLocalShadowLightCandidate(
          id: idx,
          position: SIMD3<Double>(
            Double(pos.x),
            Double(pos.y),
            Double(pos.z)
          ),
          intensity: effIntensity,
          range: Double(light.range),
          isCurrentlyActive: activeLocalShadowLightIds.contains(idx)
        )
      )
    }
    let selected = RenderScalePolicy.selectNearestLocalShadowLights(
      candidates: candidates,
      cameraPosition: SIMD3<Double>(
        Double(cameraPosition.x),
        Double(cameraPosition.y),
        Double(cameraPosition.z)
      ),
      maxCount: maxLocalShadowLights
    )
    if commitState {
      activeLocalShadowLightIds = Set(selected)
    }
    return selected
  }

  /// True when the scene has no active authored punctual lights and should use the default studio rig.
  public var usesDefaultStudioLights: Bool { !punctualLights.contains { $0.intensity > 0 } }

  /// Explicit non-default scene `asset.extras.environmentIntensity` when authored, else `nil`.
  public private(set) var sceneEnvironmentIntensity: Float?
  /// Scene-authored declarative mood catalog (`asset.extras.xr.moods`).
  public private(set) var sceneMoods: [String: MoodPreset] = [:]

  /// True when the loaded glTF was exported by `ThreeLiveConvert` (retains balanced diffuse IBL).
  public private(set) var isAuthoredAsset: Bool = false

  /// Built-in studio IBL mode (`"neutral"` default or `"legacy"`, matching `<model-viewer>`).
  public private(set) var studioEnvironmentMode: String = "neutral"

  /// Updates the built-in studio IBL preset (`"legacy"` or `"neutral"`).
  public func setStudioEnvironmentMode(_ mode: String?) {
    let norm = mode?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    studioEnvironmentMode = norm == "legacy" ? "legacy" : "neutral"
  }

  /// Default dielectric studio IBL attenuation (`0.32` with scene lights, `0.56` for authored
  /// `ThreeLiveConvert` assets, `nil` for external glTFs matching `<model-viewer>`'s 1.0 IBL).
  public var defaultStudioDielectricEnv: Float? {
    if !usesDefaultStudioLights { return 0.32 }
    return isAuthoredAsset ? 0.56 : nil
  }

  /// Named camera bookmarks parsed strictly from `scenes[scene].extras.threeLive.bookmarks`.
  public private(set) var cameraBookmarks: [CameraBookmark] = []
  /// Per-room reflection probes parsed from `extras.xr.reflectionProbes`.
  public private(set) var reflectionProbes: [ReflectionProbe] = []

  /// Returns the winning reflection probe for `cameraPosition`, or `nil` outside all probes.
  public func activeReflectionProbe(cameraPosition: SIMD3<Float>) -> ReflectionProbe? {
    guard let idx = ReflectionProbeController.resolveActiveIndex(
      probes: reflectionProbes, cameraPosition: cameraPosition)
    else { return nil }
    return reflectionProbes[idx]
  }

  /// Sanitized scalar/solar value inside `scenes[scene].extras.threeLive.viewer`.
  public enum SceneViewerValue: Sendable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case solar(latitude: Double?, longitude: Double?, northYawDeg: Double?)
  }

  /// Sanitized display-safe defaults parsed from `scenes[scene].extras.threeLive`.
  public struct SceneThreeLiveExtra: Sendable, Equatable {
    public var title: String?
    public var subtitle: String?
    public var cameraOptions: XRSceneCameraOptions?
    public var viewer: [String: SceneViewerValue]?

    public init(
      title: String? = nil,
      subtitle: String? = nil,
      cameraOptions: XRSceneCameraOptions? = nil,
      viewer: [String: SceneViewerValue]? = nil
    ) {
      self.title = title
      self.subtitle = subtitle
      self.cameraOptions = cameraOptions
      self.viewer = viewer
    }
  }

  /// Scene-authored `scenes[scene].extras.threeLive` defaults (strictly allowlisted).
  public private(set) var sceneThreeLive: SceneThreeLiveExtra?

  /// Scene-authored camera option defaults parsed from `scenes[scene].extras.threeLive.cameraOptions`.
  public private(set) var sceneCameraOptions: XRSceneCameraOptions?

  /// Scene-authored bloom options parsed from `scenes[scene].extras.xr.bloom`.
  public private(set) var sceneBloom: XRLiveBloom?

  /// Scene-authored distance fog parsed from `scenes[scene].extras.xr.fog`.
  public private(set) var fog: XRFogOptions?

  /// Scene-authored procedural sky & neutral IBL config (`scenes[scene].extras.xr.sky`).
  public private(set) var sceneSky: XRSkyOptions?

  /// Scene-authored geographic solar ephemeris options (`scenes[scene].extras.xr.solar`).
  public private(set) var sceneSolar: XRSolarOptions?

  /// Resolves effective camera options by applying `sceneCameraOptions` underneath optional `host`
  /// overrides (explicit host options win).
  public func resolvedCameraOptions(host: XRCameraOptions? = nil) -> XRCameraOptions? {
    if let defaults = sceneCameraOptions {
      return defaults.applyAsDefaults(to: host)
    }
    return host
  }

  struct VariantMapping {
    var material: Int
    var variants: [Int]
  }

  private struct VariantEntry {
    let id: Int
    var name: String
  }

  private var variantEntries: [VariantEntry] = []
  private var nextVariantId = 0
  private var materialSlots: [XRMaterialTextureSlots] = []
  private var perfFrameTimeEmaMs: Double = 0.0
  private var perfRenderSubmitMs: Double = 0.0
  private var perfDpr: Double = 1.0
  private var perfDynamicDprScale: Double = 1.0
  private var perfDrawCalls: Int = 0
  private var perfTriangles: Int = 0
  private var perfTextures: Int = 0
  private var perfGeometries: Int = 0
  private var perfShadowBakeCount: Int = 0
  private var perfShadowInvalidationCount: Int = 0
  private var perfActiveMirrors: Int = 0
  private var perfQualityTier: Int = 0
  private var perfQualityPreset: String = "auto"
  private var perfBackend: String = "metal"
  /// Validated deferred procedural preset recipes keyed by glTF material index (`extras.xr.material.deferred == true`).
  public private(set) var deferredProceduralRecipes: [Int: XRDeferredProceduralRecipe] = [:]
  /// Synthesized RGBA8 procedural maps produced by `materializeDeferredProceduralTextures(using:)`, keyed by material index.
  public private(set) var materializedProceduralMaps: [Int: XRDeferredProceduralMaps] = [:]

  private var nodes: [NodeState] = []
  private var hasExplicitShadowCaster = false
  private var nodeInstanceCounts: [Int] = []
  private var nodeInstanceMatrices: [Int: [simd_double4x4]] = [:]
  private var parentOf: [Int: Int] = [:]
  private var materials: [MaterialData] = []
  private var meshDefaultMaterials: [[Int]] = []
  private var meshMaterials: [[Int]] = []
  private var meshVariantMappings: [[[VariantMapping]]] = []
  private var meshNames: [String?] = []
  private var animationNames: [String?] = []
  private var animationClipDurations: [Double] = []
  private var animationSupersededFlags: [Bool] = []
  private var skinJointCounts: [Int] = []
  private var parsedKtx2TextureCount = 0
  private var parsedWebpTextureCount = 0
  private var nodeIndexByName: [String: Int] = [:]

  private var graph: [GraphNode] = []
  private var eventIds: [String?] = []
  private var variableAliases: [Int: String] = [:]
  private var vars: [VarKey: Value] = [:]
  private var outputs: [Int: [String: Value]] = [:]
  private var doNCounts: [Int: Int] = [:]
  private var waitAll: [Int: Set<String>] = [:]
  private var throttles: [Int: Double] = [:]
  private var multiGates: [Int: Int] = [:]
  private var tweens: [Tween] = []
  private var delays: [Delay] = []
  private var nextDelayId = 1
  private var elapsed = 0.0
  private var eventDepth = 0
  private var flowDepth = 0
  private var forDepth = 0
  private var evalCount = 0
  /// Value-socket memo. Spec: output value sockets retain their values until a node with flow
  /// sockets executes, so it is cleared before every flow node runs.
  private var memo: [String: Value?] = [:]
  /// Set (sticky until the next flow node) when an evaluation hits a cap or a value cycle.
  private var evalAborted: String?
  private var evalAborts = 0
  private var started = false

  /// Number of flow nodes aborted because a value evaluation hit `maxEvalDepth`,
  /// `maxEvaluationsPerInvocation` or a value cycle (instead of substituting defaults).
  public var evalAbortCount: Int { evalAborts }

  private var opIndex: [String: [Int]] = [:]

  private var dirtyTransforms = Set<Int>()
  private var dirtyVisibility = Set<Int>()
  /// Nodes currently hidden from the camera by their `cutaway` trait.
  private var cutawayHidden = Set<Int>()
  private var dirtyMaterials = Set<Int>()
  private var hasAnimatedTsl = false
  private var tslElapsedSec: Float = 0

  private var followStates: [Int: FollowState] = [:]
  private var orbitTimes: [Int: Double] = [:]
  private var ikRestOffsets: [Int: [SIMD3<Float>]] = [:]
  private var ikRestRotations: [String: [SIMD4<Double>]] = [:]
  private var lodChildren: [Int: [Int]] = [:]
  private var lodActiveLevels: [Int: Int] = [:]
  private var lodForcedLevels: [Int: Int] = [:]
  private var physicsStates: [Int: PhysicsBodyState] = [:]
  private var staticColliders: [StaticAabb] = []
  /// Visible occluders (plus invisible collider-only nodes) that hide a body from a tap.
  private var touchBlockers: [StaticAabb] = []
  private var touchFrames: [XRTouchTargets.Frame] = []
  private var touchClock: Double = 0
  private var collidersInitialized = false
  private var physicsDefaultFloorY: Float = -0.85
  private var physicsFountainTimer: Float = 0.0
  private var physicsFountainIndex: Int = 0
  private var physicsSettledTime: Float = 0.0
  private struct DecodedMeshTriangles {
    let positions: [Float]
    let indices: [UInt32]?
  }

  private var meshLocalBounds: [(min: SIMD3<Float>, max: SIMD3<Float>)?] = []
  private var meshTriangleData: [Int: DecodedMeshTriangles] = [:]
  private var meshCollisionBvhCache: [Int: PlanarMirrorOcclusionBvh] = [:]
  private var grabbed = Set<Int>()

  // MARK: Initialization

  /// De-normalizes a glTF 2.0 (§3.7.2.1) integer accessor value (e.g. `KHR_mesh_quantization`
  /// `accessor.min`/`max` when `normalized == true`).
  public static func denormalizeAccessorValue(
    _ value: Double,
    componentType: Int?,
    normalized: Bool
  ) -> Double {
    guard normalized, let ct = componentType else { return value }
    switch ct {
    case 5120: return Swift.max(value / 127.0, -1.0)      // BYTE (Int8)
    case 5121: return value / 255.0                        // UNSIGNED_BYTE (Uint8)
    case 5122: return Swift.max(value / 32767.0, -1.0)     // SHORT (Int16)
    case 5123: return value / 65535.0                      // UNSIGNED_SHORT (Uint16)
    case 5125: return value / 4_294_967_295.0              // UNSIGNED_INT (Uint32)
    default: return value
    }
  }

  /// Creates a session from a parsed glTF JSON root (`nodes`, `meshes`, `materials`,
  /// `animations`, `extensions.KHR_interactivity`).
  public init(gltf root: [String: Any]) {
    loadScene(root)
    loadGraph(root)
    if let idx = defaultAutoplayAnimationIndex {
      let name = (idx < animationNames.count ? animationNames[idx] : nil) ?? "animation_\(idx)"
      animationBlend.setPrimaryAnimation(name)
      if hasOnTickInteractivity && idx < animationClipDurations.count {
        animationDuration = animationClipDurations[idx]
      }
    } else if hasOnTickInteractivity && !animationNames.isEmpty {
      animationBlend.setPrimaryAnimation(nil)
      animationDuration = 0.0
    }
  }

  /// Creates a session from a binary `.glb` container, or `nil` when the GLB is malformed.
  public convenience init?(glbData: Data) {
    guard let root = XRLiveGLB.jsonRoot(fromGLB: glbData) else { return nil }
    self.init(gltf: root)
    if let bin = XRLiveGLB.binaryChunk(fromGLB: glbData) {
      self.loadMeshTriangles(root: root, bin: bin)
    }
    // Only drop superseded fallback clips when this session actually runs an onTick graph.
    if let player = KhrAnimationPointerPlayer.fromGLB(
      glbData, skipSuperseded: self.hasOnTickInteractivity)
    {
      // Apply the pointer tracks of the clip the session autoplays (never another clip's).
      player.defaultAnimIndex = self.defaultAutoplayAnimationIndex ?? -1
      self.pointerAnimPlayer = player
      for warning in player.warnings {
        print("W/XRLiveRuntimeSession: \(warning)")
      }
      let pd = player.clip()?.duration ?? 0
      if pd > self.animationDuration {
        self.setAnimationDuration(pd)
      }
    }
  }

  /// Creates a session from glTF JSON bytes, or `nil` when the JSON is malformed.
  public convenience init?(gltfJSONData: Data) {
    guard gltfJSONData.count <= XRLiveGLB.maxJSONChunkBytes,
      let root = (try? JSONSerialization.jsonObject(with: gltfJSONData)) as? [String: Any]
    else { return nil }
    self.init(gltf: root)
  }

  private static func doubles(_ raw: Any?, defaults: [Double]) -> [Double] {
    let arr = XRJSON.array(raw) ?? []
    return defaults.enumerated().map { (i, d) -> Double in
      guard i < arr.count, let v = XRJSON.number(arr[i]), v.isFinite else { return d }
      return v
    }
  }

  private func loadScene(_ root: [String: Any]) {
    let rawNodes = Array((XRJSON.array(root["nodes"]) ?? []).prefix(Self.maxSceneElements))
    let rawAccessors = Array((XRJSON.array(root["accessors"]) ?? []).prefix(Self.maxSceneElements))
    nodes.reserveCapacity(rawNodes.count)
    nodeInstanceCounts = Array(repeating: 1, count: rawNodes.count)
    for (i, raw) in rawNodes.enumerated() {
      var state = NodeState()
      guard let n = XRJSON.object(raw) else {
        nodes.append(state)
        continue
      }
      state.name = XRJSON.string(n["name"])
      if let name = state.name, nodeIndexByName[name] == nil {
        nodeIndexByName[name] = i
      }
      if let m = XRJSON.array(n["matrix"]), m.count == 16, n["translation"] == nil,
        n["rotation"] == nil, n["scale"] == nil
      {
        let v = Self.doubles(m, defaults: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
        let f = v.map { Float($0) }
        let mat = simd_float4x4(
          SIMD4<Float>(f[0], f[1], f[2], f[3]), SIMD4<Float>(f[4], f[5], f[6], f[7]),
          SIMD4<Float>(f[8], f[9], f[10], f[11]), SIMD4<Float>(f[12], f[13], f[14], f[15]))
        let trs = XRSpatialMath.decompose(mat)
        state.translation = SIMD3<Double>(
          Double(trs.translation.x), Double(trs.translation.y), Double(trs.translation.z))
        state.rotation = SIMD4<Double>(
          Double(trs.rotation.imag.x), Double(trs.rotation.imag.y), Double(trs.rotation.imag.z),
          Double(trs.rotation.real))
        state.scale = SIMD3<Double>(Double(trs.scale.x), Double(trs.scale.y), Double(trs.scale.z))
      } else {
        let t = Self.doubles(n["translation"], defaults: [0, 0, 0])
        let r = Self.normalizedQuat(Self.doubles(n["rotation"], defaults: [0, 0, 0, 1]))
        let s = Self.doubles(n["scale"], defaults: [1, 1, 1])
        state.translation = SIMD3<Double>(t[0], t[1], t[2])
        state.rotation = SIMD4<Double>(r[0], r[1], r[2], r[3])
        state.scale = SIMD3<Double>(s[0], s[1], s[2])
      }
      let ext = XRJSON.object(n["extensions"])
      let vis = XRJSON.object(ext?["KHR_node_visibility"])
      state.visible = XRJSON.bool(vis?["visible"]) ?? XRJSON.bool(n["visible"]) ?? true
      if let instExt = XRJSON.object(ext?["EXT_mesh_gpu_instancing"]) {
        state.hasGpuInstancing = true
        if let instAttrs = XRJSON.object(instExt["attributes"]) {
          let accNum = instAttrs["TRANSLATION"] ?? instAttrs["ROTATION"] ?? instAttrs["SCALE"]
          if let accIdx = XRJSON.number(accNum).flatMap({ Int(exactly: $0) }),
            accIdx >= 0, accIdx < rawAccessors.count,
            let accObj = XRJSON.object(rawAccessors[accIdx]),
            let cnt = XRJSON.number(accObj["count"]).flatMap({ Int(exactly: $0) }),
            cnt >= 0
          {
            let clampedCnt = min(cnt, 10000)
            state.gpuInstanceCount = clampedCnt
            if clampedCnt > 0 {
              nodeInstanceCounts[i] = clampedCnt
            }
          }
        }
      }
      if let mesh = XRJSON.number(n["mesh"]), let mi = Int(exactly: mesh), mi >= 0 {
        state.mesh = mi
      }
      if let skin = XRJSON.number(n["skin"]), let si = Int(exactly: skin), si >= 0 {
        state.skin = si
      }
      let nodeExtras = XRJSON.object(n["extras"])
      state.sanitizedExtrasJson = Self.sanitizeSelectionExtrasJson(nodeExtras)
      if let rawInstIds = XRJSON.array(nodeExtras?["instanceIds"]), !rawInstIds.isEmpty {
        let cap = min(rawInstIds.count, 10000)
        var parsedIds: [String] = []
        parsedIds.reserveCapacity(cap)
        for k in 0..<cap {
          if let s = rawInstIds[k] as? String {
            parsedIds.append(String(s.prefix(128)))
          } else {
            parsedIds.append("")
          }
        }
        state.instanceIds = parsedIds
      }
      let meshExtras: [String: Any]? = {
        guard let mi = state.mesh,
          let rawMeshes = XRJSON.array(root["meshes"]),
          mi < rawMeshes.count
        else { return nil }
        return XRJSON.object(XRJSON.object(rawMeshes[mi])?["extras"])
      }()
      state.rawCastShadow =
        Self.parseNodeCastShadow(nodeExtras) ?? Self.parseNodeCastShadow(meshExtras)
      state.rawReceiveShadow =
        Self.parseNodeReceiveShadow(nodeExtras) ?? Self.parseNodeReceiveShadow(meshExtras)
      state.rawNoOcclusion = Self.parseNodeNoOcclusion(
        nodeExtras: nodeExtras, ext: ext, meshExtras: meshExtras
      )
      state.traits = XRLiveTraitParser.normalize(nodeExtras?["xr"])
      if XRJSON.bool(nodeExtras?["boundsIgnore"]) == true
        || XRJSON.bool(XRJSON.object(ext?["ANDROID_xr_scenecore"])?["boundsIgnore"]) == true
        || XRJSON.bool(meshExtras?["boundsIgnore"]) == true
        || XRJSON.bool(XRJSON.object(meshExtras?["xr"])?["boundsIgnore"]) == true
      {
        if state.traits == nil { state.traits = XRLiveNodeTraits() }
        state.traits?.boundsIgnore = true
      }
      if let rawLayer =
        (nodeExtras?["layer"] as? String)
        ?? (XRJSON.object(nodeExtras?["xr"])?["layer"] as? String)
        ?? (meshExtras?["layer"] as? String)
        ?? (XRJSON.object(meshExtras?["xr"])?["layer"] as? String)
      {
        let trimmed = rawLayer.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { state.explicitLayer = trimmed }
      }
      if state.traits?.collider == nil {
        let rawCollider =
          nodeExtras?["collider"]
          ?? XRJSON.object(ext?["ANDROID_xr_scenecore"])?["collider"]
          ?? meshExtras?["collider"]
          ?? XRJSON.object(meshExtras?["xr"])?["collider"]
        if let parsed = XRLiveTraitParser.parseCollider(rawCollider) {
          if state.traits == nil { state.traits = XRLiveNodeTraits() }
          state.traits?.collider = parsed
        }
      }
      if state.traits?.collider == "only" {
        state.visible = false
      }
      if let parsedNav = Self.extractNodeNavigable(
        nodeExtras: nodeExtras, ext: ext, meshExtras: meshExtras
      ) {
        if state.traits == nil { state.traits = XRLiveNodeTraits() }
        state.traits?.navigable = parsedNav
      }
      if state.traits?.lod == nil, XRJSON.object(ext?["MSFT_lod"]) != nil {
        if state.traits == nil { state.traits = XRLiveNodeTraits() }
        state.traits?.lod = XRLiveLod()
      }
      var childIndices: [Int] = []
      for c in XRJSON.array(n["children"]) ?? [] {
        if let cd = XRJSON.number(c), let ci = Int(exactly: cd), ci >= 0, ci < rawNodes.count,
          ci != i
        {
          parentOf[ci] = i
          childIndices.append(ci)
        }
      }
      if state.traits?.lod != nil {
        let fallbackChildren = childIndices.isEmpty && state.mesh != nil ? [i] : childIndices
        let resolvedChildren: [Int]
        if let msftLod = XRJSON.object(ext?["MSFT_lod"]),
          let ids = XRJSON.array(msftLod["ids"])
        {
          let msftIds = ids.compactMap { XRJSON.number($0).flatMap { Int(exactly: $0) } }
            .filter { $0 >= 0 && $0 < rawNodes.count && $0 != i }
          resolvedChildren = msftIds.isEmpty ? fallbackChildren : msftIds
        } else {
          resolvedChildren = fallbackChildren
        }
        if !resolvedChildren.isEmpty {
          lodChildren[i] = resolvedChildren
          lodActiveLevels[i] = 0
        }
      }
      nodes.append(state)
    }
    for (_, ch) in lodChildren {
      for (idx, ci) in ch.enumerated() where ci >= 0 && ci < nodes.count {
        nodes[ci].visible = (idx == 0)
      }
    }

    if let rootExts = XRJSON.object(root["extensions"]),
      let khrRoot = XRJSON.object(rootExts["KHR_lights_punctual"]),
      let khrDefs = XRJSON.array(khrRoot["lights"]),
      !khrDefs.isEmpty
    {
      for (i, raw) in rawNodes.enumerated() {
        guard let n = XRJSON.object(raw),
          let ext = XRJSON.object(n["extensions"]),
          let khrNode = XRJSON.object(ext["KHR_lights_punctual"]),
          let lIdx = XRJSON.number(khrNode["light"]).flatMap({ Int(exactly: $0) }),
          lIdx >= 0, lIdx < khrDefs.count,
          let def = XRJSON.object(khrDefs[lIdx])
        else { continue }
        let lType = XRJSON.string(def["type"]) ?? "directional"
        guard lType == "directional" || lType == "spot" || lType == "point" else { continue }
        let col = Self.doubles(def["color"], defaults: [1, 1, 1])
        let intensity = Float(max(0, XRJSON.number(def["intensity"]) ?? 1))
        let range = Float(max(0, XRJSON.number(def["range"]) ?? 0))
        let spot = XRJSON.object(def["spot"])
        let outerCone = Float(
          min(.pi / 2, max(0.01, XRJSON.number(spot?["outerConeAngle"]) ?? (.pi / 3))))
        let innerCone = Float(
          min(Double(outerCone), max(0, XRJSON.number(spot?["innerConeAngle"]) ?? 0)))
        let world = XRSpatialMath.decompose(worldMatrix(of: i))
        let t = world.translation
        let q = world.rotation
        let dir = simd_normalize(q.act(SIMD3<Float>(0, 0, -1)))
        let pos: SIMD3<Float> =
          lType == "directional" && simd_length_squared(t) < 1e-6 ? -dir * 5.0 : t
        let defExtras = XRJSON.object(def["extras"])
        let rawShObj = XRJSON.object(defExtras?["shadow"])
        let castAlias =
          XRJSON.bool(defExtras?["castShadow"]) == true
          || XRJSON.bool(XRJSON.object(defExtras?["xr"])?["castShadow"]) == true
        let shObj: [String: Any]?
        if var existing = rawShObj {
          if existing["cast"] == nil && castAlias { existing["cast"] = true }
          shObj = existing
        } else if castAlias {
          shObj = ["cast": true]
        } else {
          shObj = nil
        }
        let raObj = XRJSON.object(defExtras?["rectAreaLight"])
        let raW = XRJSON.number(raObj?["width"]).flatMap { $0.isFinite && $0 > 0 ? Float($0) : nil }
        let raH = XRJSON.number(raObj?["height"]).flatMap { $0.isFinite && $0 > 0 ? Float($0) : nil }
        let lDecay = XRJSON.number(defExtras?["decay"]).flatMap {
          $0.isFinite && $0 >= 0 ? Float(min(4.0, $0)) : nil
        }
        let nodeXr = XRJSON.object(XRJSON.object(n["extras"])?["xr"])
        let defXr = XRJSON.object(defExtras?["xr"])
        let lRole =
          DaylightController.parseLightRole(fromXR: defXr)
          ?? DaylightController.parseLightRole(fromXR: nodeXr)
        var lMoods = DaylightController.parseLightMoodOverrides(fromXR: nodeXr)
        for (mk, mov) in DaylightController.parseLightMoodOverrides(fromXR: defXr) {
          lMoods[mk] = mov
        }
        punctualLights.append(
          XRPunctualLight(
            nodeIndex: i,
            name: XRJSON.string(def["name"]) ?? nodes[i].name,
            type: lType,
            color: SIMD3<Float>(Float(col[0]), Float(col[1]), Float(col[2])),
            intensity: intensity,
            position: pos,
            direction: lType == "directional" ? -dir : dir,
            range: range,
            innerConeAngle: innerCone,
            outerConeAngle: outerCone,
            shadow: Self.parseShadowSpec(shObj),
            rectWidth: raW,
            rectHeight: raH,
            role: lRole,
            decay: lDecay,
            moodOverrides: lMoods
          ))
      }
    }
    if punctualLights.isEmpty,
      let assetExtras = XRJSON.object(XRJSON.object(root["asset"])?["extras"]),
      let rawLights = XRJSON.array(assetExtras["lights"])
    {
      for raw in rawLights {
        guard let l = XRJSON.object(raw),
          let lType = XRJSON.string(l["type"]),
          lType == "directional" || lType == "spot" || lType == "point"
        else { continue }
        let col = Self.doubles(l["color"], defaults: [1, 1, 1])
        let pos = Self.doubles(l["position"], defaults: [0, 5, 5])
        let dir = Self.doubles(l["direction"], defaults: [0, -1, 0])
        let outerCone = Float(
          min(.pi / 2, max(0.01, XRJSON.number(l["outerConeAngle"]) ?? (.pi / 3))))
        let innerCone = Float(
          min(Double(outerCone), max(0, XRJSON.number(l["innerConeAngle"]) ?? 0)))
        let raObj = XRJSON.object(l["rectAreaLight"])
        let raW = XRJSON.number(raObj?["width"]).flatMap { $0.isFinite && $0 > 0 ? Float($0) : nil }
        let raH = XRJSON.number(raObj?["height"]).flatMap { $0.isFinite && $0 > 0 ? Float($0) : nil }
        let lDecay = XRJSON.number(l["decay"]).flatMap {
          $0.isFinite && $0 >= 0 ? Float(min(4.0, $0)) : nil
        }
        let lXr = XRJSON.object(XRJSON.object(l["extras"])?["xr"])
        let lRole =
          DaylightController.parseLightRole(fromXR: l)
          ?? DaylightController.parseLightRole(fromXR: lXr)
        var lMoods = DaylightController.parseLightMoodOverrides(fromXR: lXr)
        for key in ["moods", "moodOverrides", "mood_overrides"] {
          for (mk, mov) in DaylightController.parseLightMoodOverrides(l[key]) {
            lMoods[mk] = mov
          }
        }
        punctualLights.append(
          XRPunctualLight(
            nodeIndex: nil,
            name: XRJSON.string(l["name"]),
            type: lType,
            color: SIMD3<Float>(Float(col[0]), Float(col[1]), Float(col[2])),
            intensity: Float(max(0, XRJSON.number(l["intensity"]) ?? 1)),
            position: SIMD3<Float>(Float(pos[0]), Float(pos[1]), Float(pos[2])),
            direction: SIMD3<Float>(Float(dir[0]), Float(dir[1]), Float(dir[2])),
            range: Float(max(0, XRJSON.number(l["range"]) ?? 0)),
            innerConeAngle: innerCone,
            outerConeAngle: outerCone,
            shadow: Self.parseShadowSpec(XRJSON.object(l["shadow"])),
            rectWidth: raW,
            rectHeight: raH,
            role: lRole,
            decay: lDecay,
            moodOverrides: lMoods
          ))
      }
    }

    if let rootExts = XRJSON.object(root["extensions"]),
      let varExt = XRJSON.object(rootExts["KHR_materials_variants"]),
      let rawVars = XRJSON.array(varExt["variants"])
    {
      // Keep variant indices aligned with mappings: unnamed variants get a `Variant_<i>` placeholder.
      for (i, rv) in rawVars.enumerated() {
        let name: String
        if let vo = XRJSON.object(rv), let vName = XRJSON.string(vo["name"]), !vName.isEmpty {
          name = vName
        } else {
          name = "Variant_\(i)"
        }
        variantEntries.append(VariantEntry(id: i, name: name))
      }
      nextVariantId = rawVars.count
      availableVariants = variantEntries.map { $0.name }
    }

    let parseSceneBloom: (Any?) -> XRLiveBloom? = { rawBloom in
      guard let rawBloom = rawBloom, !(rawBloom is NSNull) else { return nil }
      if let bBool = XRJSON.bool(rawBloom) {
        return bBool ? XRLiveBloom(enabled: true, strength: 0.35, threshold: 0.85, radius: 0.4) : nil
      }
      if let bNum = XRJSON.number(rawBloom), bNum.isFinite, bNum > 0 {
        return XRLiveBloom(
          enabled: true, strength: Float(min(5, bNum)), threshold: 0.85, radius: 0.4)
      }
      if let bObj = XRJSON.object(rawBloom), XRJSON.bool(bObj["enabled"]) != false {
        let s = XRJSON.number(bObj["strength"]) ?? XRJSON.number(bObj["intensity"]) ?? 0.35
        if s.isFinite && s > 0 {
          let th = XRJSON.number(bObj["threshold"]) ?? 0.85
          let rad = XRJSON.number(bObj["radius"]) ?? 0.4
          return XRLiveBloom(
            enabled: true,
            strength: Float(s),
            threshold: Float(th.isFinite ? th : 0.85),
            radius: Float(rad.isFinite ? rad : 0.4)
          )
        }
      }
      return nil
    }
    var parsedBookmarks: [CameraBookmark] = []
    var seenBookmarkNames = Set<String>()
    let readBookmarkVec3: (Any?) -> SIMD3<Double>? = { val in
      guard let arr = XRJSON.array(val), arr.count == 3,
        let x = XRJSON.number(arr[0]), x.isFinite,
        let y = XRJSON.number(arr[1]), y.isFinite,
        let z = XRJSON.number(arr[2]), z.isFinite
      else { return nil }
      return SIMD3<Double>(x, y, z)
    }

    var sceneHasBloomKey = false
    if let rawScenes = XRJSON.array(root["scenes"]), !rawScenes.isEmpty {
      let rawSi = XRJSON.number(root["scene"]).flatMap { Int(exactly: $0) } ?? 0
      let sceneIdx = (rawSi >= 0 && rawSi < rawScenes.count) ? rawSi : 0
      if let sceneObj = XRJSON.object(rawScenes[sceneIdx]),
        let sceneExtras = XRJSON.object(sceneObj["extras"])
      {
        if let tlObj = XRJSON.object(sceneExtras["threeLive"]) {
          if let rawBookmarks = XRJSON.array(tlObj["bookmarks"]) {
            for raw in rawBookmarks {
              guard parsedBookmarks.count < CameraBookmark.maxBookmarks else { break }
              guard let bmObj = XRJSON.object(raw),
                let rawName = XRJSON.string(bmObj["name"]),
                let eye = readBookmarkVec3(bmObj["eye"])
              else { continue }
              let mode: BookmarkMode
              if let rawMode = bmObj["mode"] {
                guard
                  let modeStr = XRJSON.string(rawMode)?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased(),
                  let parsedMode = BookmarkMode(rawValue: modeStr)
                else { continue }
                mode = parsedMode
              } else {
                mode = .orbit
              }
              let target: SIMD3<Double>?
              if let rawTarget = bmObj["target"] {
                guard let parsedTarget = readBookmarkVec3(rawTarget) else { continue }
                target = parsedTarget
              } else {
                target = nil
              }
              guard
                let normalized = CameraBookmark.normalized(
                  name: rawName,
                  mode: mode,
                  eye: eye,
                  target: target,
                  yawDeg: XRJSON.number(bmObj["yawDeg"]),
                  pitchDeg: XRJSON.number(bmObj["pitchDeg"]),
                  eyeHeight: XRJSON.number(bmObj["eyeHeight"]),
                  fovDeg: XRJSON.number(bmObj["fovDeg"]),
                  lensShift: XRJSON.number(bmObj["lensShift"])
                )
              else { continue }
              let key = normalized.name.lowercased()
              guard !seenBookmarkNames.contains(key) else { continue }
              seenBookmarkNames.insert(key)
              parsedBookmarks.append(normalized)
            }
          }
          let forbidden: Set<String> = ["__proto__", "constructor", "prototype"]
          let trimNonEmpty: (Any?) -> String? = { val in
            guard let s = XRJSON.string(val)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !s.isEmpty
            else { return nil }
            return s
          }
          let tlTitle = trimNonEmpty(tlObj["title"]).map { String($0.prefix(120)) }
          let tlSubtitle = trimNonEmpty(tlObj["subtitle"]).map { String($0.prefix(200)) }
          var parsedCam: XRSceneCameraOptions? = nil
          if let rawCamOpts = XRJSON.object(tlObj["cameraOptions"]) {
            let parsed = XRSceneCameraOptions(
              cameraOrbit: trimNonEmpty(rawCamOpts["cameraOrbit"]),
              cameraTarget: trimNonEmpty(rawCamOpts["cameraTarget"]),
              fieldOfView: trimNonEmpty(rawCamOpts["fieldOfView"]),
              minFieldOfView: trimNonEmpty(rawCamOpts["minFieldOfView"]),
              maxFieldOfView: trimNonEmpty(rawCamOpts["maxFieldOfView"]),
              minCameraOrbit: trimNonEmpty(rawCamOpts["minCameraOrbit"]),
              maxCameraOrbit: trimNonEmpty(rawCamOpts["maxCameraOrbit"]),
              autoRotate: XRJSON.bool(rawCamOpts["autoRotate"]),
              rotationPerSecond: trimNonEmpty(rawCamOpts["rotationPerSecond"]),
              cameraControls: XRJSON.bool(rawCamOpts["cameraControls"]),
              disablePan: XRJSON.bool(rawCamOpts["disablePan"]),
              disableZoom: XRJSON.bool(rawCamOpts["disableZoom"])
            )
            if parsed != XRSceneCameraOptions() {
              parsedCam = parsed
            }
          }
          var parsedViewer: [String: SceneViewerValue] = [:]
          if let rawViewer = XRJSON.object(tlObj["viewer"]) {
            let allowedAttrKeys = [
              "shadowMaps", "shadowIntensity", "shadowSoftness", "shadowMapSize",
              "ambientOcclusion", "ambientOcclusionIntensity", "ambientOcclusionRadius",
              "ambientOcclusionQuality", "screenSpaceContactShadows",
              "screenSpaceContactShadowDistance", "screenSpaceContactShadowIntensity",
              "bloomThreshold", "bloomRadius", "exposureMin", "exposureMax", "exposureSpeed",
              "daylightLamps", "sky", "skyClouds", "iblNeutrality", "fog", "mood", "quality",
              "maxActiveLocalLights", "maxLocalShadowLights", "autoOpenDoors", "dragLook",
              "hoverRing", "collision", "collisionMaxMeshTris", "interactDistance",
              "minFieldOfView", "maxFieldOfView",
            ]
            let positiveKeys: Set<String> = ["exposureMin", "exposureMax", "exposureSpeed"]
            for k in allowedAttrKeys where !forbidden.contains(k) {
              guard let v = rawViewer[k] else { continue }
              if positiveKeys.contains(k) {
                if let n = XRJSON.number(v), n.isFinite, n > 0 {
                  parsedViewer[k] = .number(n)
                }
                continue
              }
              if let b = XRJSON.bool(v) {
                parsedViewer[k] = .bool(b)
              } else if let n = XRJSON.number(v), n.isFinite {
                parsedViewer[k] = .number(n)
              } else if let s = trimNonEmpty(v) {
                parsedViewer[k] = .string(s)
              }
            }
            if let r = trimNonEmpty(rawViewer["renderer"])?.lowercased(),
              r == "webgl2" || r == "webgpu" || r == "auto"
            {
              parsedViewer["renderer"] = .string(r)
            }
            if let ap = XRJSON.bool(rawViewer["autoplay"]) {
              parsedViewer["autoplay"] = .bool(ap)
            }
            if let exp = XRJSON.number(rawViewer["exposure"]), exp.isFinite {
              parsedViewer["exposure"] = .number(max(0.0, exp))
            } else if let expStr = trimNonEmpty(rawViewer["exposure"])?.lowercased(),
              expStr == "auto"
            {
              parsedViewer["exposure"] = .string("auto")
            }
            if let tm = trimNonEmpty(rawViewer["toneMapping"]) {
              parsedViewer["toneMapping"] = .string(tm)
            }
            if let bl = XRJSON.number(rawViewer["bloom"]), bl.isFinite {
              parsedViewer["bloom"] = .number(bl)
            }
            if let rawSolar = XRJSON.object(rawViewer["solar"]) {
              let lat = XRJSON.number(rawSolar["latitude"]).flatMap { $0.isFinite ? $0 : nil }
              let lon = XRJSON.number(rawSolar["longitude"]).flatMap { $0.isFinite ? $0 : nil }
              let yaw = XRJSON.number(rawSolar["northYawDeg"]).flatMap { $0.isFinite ? $0 : nil }
              if lat != nil || lon != nil || yaw != nil {
                parsedViewer["solar"] = .solar(latitude: lat, longitude: lon, northYawDeg: yaw)
              }
            }
          }
          if let minFovVal = parsedViewer["minFieldOfView"], parsedCam?.minFieldOfView == nil {
            let s: String? = switch minFovVal {
              case .string(let str): str
              case .number(let num): String(num)
              default: nil
            }
            if let s {
              var c = parsedCam ?? XRSceneCameraOptions()
              c.minFieldOfView = s
              parsedCam = c
            }
          }
          if let maxFovVal = parsedViewer["maxFieldOfView"], parsedCam?.maxFieldOfView == nil {
            let s: String? = switch maxFovVal {
              case .string(let str): str
              case .number(let num): String(num)
              default: nil
            }
            if let s {
              var c = parsedCam ?? XRSceneCameraOptions()
              c.maxFieldOfView = s
              parsedCam = c
            }
          }
          if let parsedCam {
            sceneCameraOptions = parsedCam
          }
          let viewerOpt = parsedViewer.isEmpty ? nil : parsedViewer
          if tlTitle != nil || tlSubtitle != nil || parsedCam != nil || viewerOpt != nil {
            sceneThreeLive = SceneThreeLiveExtra(
              title: tlTitle,
              subtitle: tlSubtitle,
              cameraOptions: parsedCam,
              viewer: viewerOpt
            )
          }
        }
        if let xrObj = XRJSON.object(sceneExtras["xr"]),
          xrObj.keys.contains("bloom")
        {
          sceneHasBloomKey = true
          sceneBloom = parseSceneBloom(xrObj["bloom"])
        }
      }
    }

    if let asset = XRJSON.object(root["asset"]) {
      isAuthoredAsset = XRJSON.string(asset["generator"]) == "ThreeLiveConvert"
      if let assetExtras = XRJSON.object(asset["extras"]) {
        if let envInt = XRJSON.number(assetExtras["environmentIntensity"]),
          envInt.isFinite,
          abs(envInt - 1.0) > 1e-4
        {
          sceneEnvironmentIntensity = Float(max(0.0, envInt))
        }
        if let xrObj = XRJSON.object(assetExtras["xr"]) {
          if !sceneHasBloomKey && xrObj.keys.contains("bloom") {
            sceneBloom = parseSceneBloom(xrObj["bloom"])
          }
          if let moodsObj = XRJSON.object(xrObj["moods"]) {
            sceneMoods = DaylightController.parseMoodCatalog(moodsObj)
          }
        }
      }
    }
    cameraBookmarks = parsedBookmarks
    reflectionProbes = ReflectionProbeController.parseFromGLTF(root)
    if let scenes = XRJSON.array(root["scenes"]), !scenes.isEmpty {
      let rawIdx = XRJSON.number(root["scene"]).flatMap { Int(exactly: $0) } ?? 0
      let sIdx = (rawIdx >= 0 && rawIdx < scenes.count) ? rawIdx : 0
      if let sObj = XRJSON.object(scenes[sIdx]),
        let sExtras = XRJSON.object(sObj["extras"]),
        let sXr = XRJSON.object(sExtras["xr"]),
        let moodsObj = XRJSON.object(sXr["moods"])
      {
        for (k, v) in DaylightController.parseMoodCatalog(moodsObj) {
          sceneMoods[k] = v
        }
      }
    }

    let sceneEnvState = XRSceneEnvironmentState.parseFromGLTF(root)
    fog = sceneEnvState.fog
    sceneSky = sceneEnvState.sky
    sceneSolar = sceneEnvState.solar

    for (mIdx, raw) in (XRJSON.array(root["materials"]) ?? []).prefix(Self.maxSceneElements)
      .enumerated()
    {
      var mat = MaterialData()
      if let m = XRJSON.object(raw) {
        let mName = XRJSON.string(m["name"]) ?? ""
        mat.name = mName
        let pbr = XRJSON.object(m["pbrMetallicRoughness"]) ?? [:]
        let c = Self.doubles(pbr["baseColorFactor"], defaults: [1, 1, 1, 1])
        mat.baseColor = SIMD4<Double>(c[0], c[1], c[2], c[3])
        mat.metallic = XRJSON.number(pbr["metallicFactor"]).flatMap { $0.isFinite ? $0 : nil } ?? 1
        mat.roughness =
          XRJSON.number(pbr["roughnessFactor"]).flatMap { $0.isFinite ? $0 : nil } ?? 1
        let e = Self.doubles(m["emissiveFactor"], defaults: [0, 0, 0])
        mat.emissive = SIMD3<Double>(e[0], e[1], e[2])
        mat.alphaCutoff = XRJSON.number(m["alphaCutoff"]).flatMap { $0.isFinite ? $0 : nil } ?? 0.5
        let alphaModeStr = XRJSON.string(m["alphaMode"])
        mat.alphaBlend = alphaModeStr == "BLEND"
        mat.alphaMask = alphaModeStr == "MASK"
        mat.alphaOpaque = alphaModeStr == nil || alphaModeStr == "OPAQUE"
        mat.doubleSided = XRJSON.bool(m["doubleSided"]) == true
        let parsedExts = XRMaterialExtensionsState.parseMaterial(m)
        mat.extensions = parsedExts
        // `emissive` always holds the effective (strength-premultiplied) emission, matching what
        // pointer / interactivity writes store; keep the raw factor as the pointer base.
        let rawEmissive = mat.emissive
        mat.emissive = rawEmissive * Double(parsedExts.emissiveStrength)
        pointerEmissiveBaseByMat[mIdx] = rawEmissive
        mat.clearcoat = Double(parsedExts.clearcoatFactor)
        mat.clearcoatRoughness = Double(parsedExts.clearcoatRoughnessFactor)
        if let extras = XRJSON.object(m["extras"]) {
          if let envInt = XRJSON.number(extras["envMapIntensity"]), envInt.isFinite {
            mat.envMapIntensity = max(0.0, envInt)
          }
          if let rawTsl = extras[XRTslMaterialValidator.extrasKey],
            let g = XRTslMaterialValidator.validate(
              rawTsl, materialLabel: mName.isEmpty ? "Material_\(mIdx)" : mName)
          {
            mat.tslGraph = g
            mat.tslBuffer = g.makeDefaultBuffer()
            if g.usesTime { hasAnimatedTsl = true }
          }
        }
      }
      materials.append(mat)
    }
    materialSlots = XRMaterialTextureSlots.parseFromGLTF(
      root,
      maxMaterials: Self.maxSceneElements
    )
    while materialSlots.count < materials.count {
      materialSlots.append(XRMaterialTextureSlots())
    }
    deferredProceduralRecipes.removeAll(keepingCapacity: false)
    materializedProceduralMaps.removeAll(keepingCapacity: false)
    for (idx, slots) in materialSlots.enumerated() {
      if let recipe = slots.deferredProceduralRecipe {
        deferredProceduralRecipes[idx] = recipe
      }
    }

    for raw in (XRJSON.array(root["meshes"]) ?? []).prefix(Self.maxSceneElements) {
      var list: [Int] = []
      var primMappingsList: [[VariantMapping]] = []
      var bounds: (min: SIMD3<Float>, max: SIMD3<Float>)? = nil
      for p in (XRJSON.array(XRJSON.object(raw)?["primitives"]) ?? []).prefix(
        Self.maxSocketsPerNode)
      {
        let po = XRJSON.object(p)
        let mat = XRJSON.number(po?["material"]).flatMap { Int(exactly: $0) }
        list.append(mat ?? -1)
        var mappings: [VariantMapping] = []
        if let pExt = XRJSON.object(po?["extensions"]),
          let khrVar = XRJSON.object(pExt["KHR_materials_variants"]),
          let rawMaps = XRJSON.array(khrVar["mappings"])
        {
          for rm in rawMaps {
            if let rmObj = XRJSON.object(rm),
              let mTarget = XRJSON.number(rmObj["material"]).flatMap({ Int(exactly: $0) }),
              mTarget >= 0,
              let vArr = XRJSON.array(rmObj["variants"])
            {
              let vIndices = vArr.compactMap { XRJSON.number($0).flatMap { Int(exactly: $0) } }
              mappings.append(VariantMapping(material: mTarget, variants: vIndices))
            }
          }
        }
        primMappingsList.append(mappings)
        if let attrs = XRJSON.object(po?["attributes"]),
          let posIdx = XRJSON.number(attrs["POSITION"]).flatMap({ Int(exactly: $0) }),
          posIdx >= 0, posIdx < rawAccessors.count,
          let acc = XRJSON.object(rawAccessors[posIdx]),
          let minArr = XRJSON.array(acc["min"]), minArr.count >= 3,
          let maxArr = XRJSON.array(acc["max"]), maxArr.count >= 3
        {
          let compType = XRJSON.number(acc["componentType"]).flatMap { Int(exactly: $0) }
          let isNorm = XRJSON.bool(acc["normalized"]) == true
          let mn = (0..<3).map { k -> Double in
            if let v = XRJSON.number(minArr[k]), v.isFinite {
              return Self.denormalizeAccessorValue(v, componentType: compType, normalized: isNorm)
            }
            return -0.08
          }
          let mx = (0..<3).map { k -> Double in
            if let v = XRJSON.number(maxArr[k]), v.isFinite {
              return Self.denormalizeAccessorValue(v, componentType: compType, normalized: isNorm)
            }
            return 0.08
          }
          let rawMin = SIMD3<Float>(Float(mn[0]), Float(mn[1]), Float(mn[2]))
          let rawMax = SIMD3<Float>(Float(mx[0]), Float(mx[1]), Float(mx[2]))
          let pMin = simd_min(rawMin, rawMax)
          let pMax = simd_max(rawMin, rawMax)
          if let existing = bounds {
            bounds = (min: simd_min(existing.min, pMin), max: simd_max(existing.max, pMax))
          } else {
            bounds = (min: pMin, max: pMax)
          }
        }
      }
      meshDefaultMaterials.append(list)
      meshMaterials.append(list)
      meshVariantMappings.append(primMappingsList)
      meshNames.append(XRJSON.string(XRJSON.object(raw)?["name"]))
      meshLocalBounds.append(bounds)
    }

    for i in 0..<nodes.count {
      var ancCast: Bool? = nil
      var cur = parentOf[i]
      var depth = 0
      while let p = cur, depth < 64 {
        if let pc = nodes[p].rawCastShadow {
          ancCast = pc
          break
        }
        cur = parentOf[p]
        depth += 1
      }
      nodes[i].ancestorCastShadow = ancCast
      nodes[i].receiveShadow = nodes[i].rawReceiveShadow ?? true
    }
    hasExplicitShadowCaster = (0..<nodes.count).contains { i in
      nodes[i].mesh != nil
        && nodes[i].rawCastShadow == true
        && !isGlassNode(at: i)
        && nodes[i].ancestorCastShadow != false
    }
    refreshAllNodeCastShadows()

    for raw in (XRJSON.array(root["textures"]) ?? []).prefix(Self.maxSceneElements) {
      if let tObj = XRJSON.object(raw), let tExts = XRJSON.object(tObj["extensions"]) {
        if XRJSON.object(tExts["KHR_texture_basisu"]) != nil {
          parsedKtx2TextureCount += 1
        }
        if XRJSON.object(tExts["EXT_texture_webp"]) != nil {
          parsedWebpTextureCount += 1
        }
      }
    }

    for raw in (XRJSON.array(root["skins"]) ?? []).prefix(32) {
      let joints = (XRJSON.array(XRJSON.object(raw)?["joints"]) ?? []).prefix(128)
      let validCount = joints.reduce(into: 0) { acc, entry in
        if let d = XRJSON.number(entry), let ji = Int(exactly: d), ji >= 0, ji < nodes.count {
          acc += 1
        }
      }
      skinJointCounts.append(validCount)
    }
    for i in nodes.indices {
      if let si = nodes[i].skin, si >= skinJointCounts.count {
        nodes[i].skin = nil
      }
    }

    for raw in (XRJSON.array(root["animations"]) ?? []).prefix(Self.maxSceneElements) {
      let animObj = XRJSON.object(raw)
      animationNames.append(XRJSON.string(animObj?["name"]))
      let superseded =
        XRJSON.bool(XRJSON.object(animObj?["extras"])?["supersededByInteractivity"]) == true
      animationSupersededFlags.append(superseded)
      var clipDur = 0.0
      for sampler in XRJSON.array(animObj?["samplers"]) ?? [] {
        if let sObj = XRJSON.object(sampler),
          let inputIdx = XRJSON.number(sObj["input"]).flatMap({ Int(exactly: $0) }),
          inputIdx >= 0, inputIdx < rawAccessors.count,
          let acc = XRJSON.object(rawAccessors[inputIdx]),
          let maxArr = XRJSON.array(acc["max"]),
          let maxT = XRJSON.number(maxArr.first),
          maxT.isFinite, maxT > clipDur
        {
          clipDur = maxT
        }
      }
      animationClipDurations.append(clipDur)
    }
    if let firstDur = animationClipDurations.first, firstDur > 0 {
      animationDuration = firstDur
    }
    let blendClips = animationNames.enumerated().map { idx, rawName in
      XRAnimationBlendController.ClipDescriptor(
        name: rawName ?? "animation_\(idx)",
        duration: idx < animationClipDurations.count ? animationClipDurations[idx] : 0.0
      )
    }
    animationBlend.setAvailableClips(blendClips)
    if let firstName = blendClips.first?.name {
      animationBlend.setPrimaryAnimation(firstName)
    }
  }

  private func loadGraph(_ root: [String: Any]) {
    guard let ext = XRLiveGLB.interactivityExtension(fromGLTF: root) else { return }
    var rawGraph: [String: Any]? = ext
    if let graphs = XRJSON.array(ext["graphs"]) {
      // Absent/null `graph` selects 0; any other value must be a valid index, else no graph
      // (Web `graphs[ext.graph ?? 0]` / Android parity).
      let rawGi = ext["graph"]
      let gi =
        (rawGi == nil || rawGi is NSNull)
        ? 0 : (XRJSON.number(rawGi).flatMap { Int(exactly: $0) } ?? -1)
      rawGraph = (gi >= 0 && gi < graphs.count) ? XRJSON.object(graphs[gi]) : nil
    }
    guard let g = rawGraph, let rawNodes = XRJSON.array(g["nodes"]) else { return }
    if rawNodes.count > Self.maxGraphNodes {
      interactivityError = "SecurityError: Exceeds MAX_GRAPH_NODES (\(Self.maxGraphNodes))"
      return
    }
    let rawVars = XRJSON.array(g["variables"]) ?? []
    if rawVars.count > Self.maxVariables {
      interactivityError = "SecurityError: Exceeds MAX_VARIABLES (\(Self.maxVariables))"
      return
    }
    let declOps: [String?] = (XRJSON.array(g["declarations"]) ?? []).map {
      XRJSON.string(XRJSON.object($0)?["op"])
    }
    eventIds = (XRJSON.array(g["events"]) ?? []).map { XRJSON.string(XRJSON.object($0)?["id"]) }

    for (i, raw) in rawVars.enumerated() {
      guard let v = XRJSON.object(raw) else { continue }
      let initial = Value(json: Self.unwrapValue(v["value"]))
      if let initial = initial { vars[.index(i)] = initial }
      if let id = XRJSON.string(v["id"]) ?? XRJSON.string(v["name"]), !id.isEmpty,
        !Self.forbiddenSegments.contains(id)
      {
        variableAliases[i] = id
        if let initial = initial { vars[.name(id)] = initial }
      }
    }

    graph.reserveCapacity(rawNodes.count)
    for raw in rawNodes {
      var node = GraphNode()
      guard let n = XRJSON.object(raw) else {
        graph.append(node)
        continue
      }
      if let op = XRJSON.string(n["op"]), !op.isEmpty {
        node.op = op
      } else if let d = XRJSON.number(n["declaration"]), let di = Int(exactly: d), di >= 0,
        di < declOps.count, let op = declOps[di]
      {
        node.op = op
      }
      let config = XRJSON.object(n["configuration"]) ?? [:]
      for k in Self.cappedKeys(config) {
        if let v = Self.configValue(config[k]) { node.config[k] = v }
      }
      let values = XRJSON.object(n["values"]) ?? [:]
      for k in Self.cappedKeys(values) {
        if let s = Self.valueSocket(values[k]) {
          node.values[k] = s
          node.valueKeys.append(k)
        }
      }
      let flows = XRJSON.object(n["flows"]) ?? [:]
      for k in Self.cappedKeys(flows) {
        guard let f = XRJSON.object(flows[k]), let nd = XRJSON.number(f["node"]) else { continue }
        node.flows[k] = FlowTarget(node: Int(exactly: nd) ?? -1, socket: XRJSON.string(f["socket"]))
      }
      opIndex[node.op, default: []].append(graph.count)
      graph.append(node)
    }
  }

  /// Sorted, non-forbidden keys of `dict`, capped at `maxSocketsPerNode`.
  private static func cappedKeys(_ dict: [String: Any]) -> [String] {
    Array(dict.keys.filter { !forbiddenSegments.contains($0) }.sorted().prefix(maxSocketsPerNode))
  }

  /// `unwrapCfg`: `{value: X}` objects unwrap to `X`.
  private static func unwrapValue(_ raw: Any?) -> Any? {
    if let o = XRJSON.object(raw), let inner = o["value"] { return inner }
    return raw
  }

  private static func configValue(_ raw: Any?) -> Value? {
    let v = unwrapValue(raw)
    // Spec-style single-element arrays of strings (`{"value": ["/nodes/0/..."]}`).
    if let a = XRJSON.array(v), a.count == 1, let s = XRJSON.string(a[0]) { return .string(s) }
    return Value(json: v)
  }

  private static func valueSocket(_ raw: Any?) -> ValueSocket? {
    guard let raw = raw, !(raw is NSNull) else { return nil }
    if let o = XRJSON.object(raw) {
      if let nd = XRJSON.number(o["node"]) {
        return .link(node: Int(exactly: nd) ?? -1, socket: XRJSON.string(o["socket"]) ?? "value")
      }
      if let inner = o["value"] { return .literal(Value(json: inner)) }
      return nil
    }
    return .literal(Value(json: raw))
  }

  // MARK: Public scene accessors

  /// Number of glTF nodes.
  public var nodeCount: Int { nodes.count }
  /// Number of glTF materials.
  public var materialCount: Int { materials.count }
  /// Number of glTF skins (`gltf.skins.count`, capped at `32`).
  public var skinCount: Int { skinJointCounts.count }
  /// Number of glTF textures declaring `KHR_texture_basisu` (KTX2).
  public var ktx2TextureCount: Int { parsedKtx2TextureCount }
  /// Number of glTF textures declaring `EXT_texture_webp` (WebP).
  public var webpTextureCount: Int { parsedWebpTextureCount }
  /// Total number of valid joints across all glTF skins.
  public var totalJointCount: Int { skinJointCounts.reduce(0, +) }
  /// Returns the skin index bound to `nodeIndex`, or `nil` when unskinned or out of range.
  public func skinIndex(forNode nodeIndex: Int) -> Int? {
    nodeIndex >= 0 && nodeIndex < nodes.count ? nodes[nodeIndex].skin : nil
  }
  /// Whether a behavior graph is loaded.
  public var hasInteractivity: Bool { !graph.isEmpty }

  /// The glTF name of node `index`, if any.
  public func nodeName(at index: Int) -> String? {
    index >= 0 && index < nodes.count ? nodes[index].name : nil
  }

  /// Maximum number of selected mesh names retained by `parseSelectedMeshes(_:)`.
  public static let maxSelectedMeshes = 50

  /// Parses a `selected-meshes` attribute value matching Web and Android: empty/whitespace/nil
  /// returns `[]`; a value whose trimmed form starts with `[` is parsed as a JSON array of
  /// strings (malformed JSON returns `[]`); any other value is kept as a single literal mesh
  /// name so spaces and commas remain lossless.
  public static func parseSelectedMeshes(_ raw: String?) -> [String] {
    guard let raw else { return [] }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return [] }
    if trimmed.hasPrefix("[") {
      guard let data = raw.data(using: .utf8),
        let arr = (try? JSONSerialization.jsonObject(with: data)) as? [Any]
      else { return [] }
      var out: [String] = []
      var seen = Set<String>()
      out.reserveCapacity(min(arr.count, maxSelectedMeshes))
      for item in arr {
        guard let str = item as? String else { continue }
        let s = String(str.prefix(200))
        if !s.isEmpty && seen.insert(s).inserted {
          out.append(s)
          if out.count >= maxSelectedMeshes { break }
        }
      }
      return out
    }
    return [String(raw.prefix(200))]
  }

  /// Currently selected node indices (driven by `<three-live selected-meshes>`).
  public private(set) var selectedNodeIndices: Set<Int> = []

  /// Updates `selectedNodeIndices` directly.
  public func setSelectedNodes(_ indices: Set<Int>) {
    selectedNodeIndices = indices.filter { $0 >= 0 && $0 < nodes.count }
  }

  /// Resolves a `selected-meshes` attribute value, updates `selectedNodeIndices`, and returns it.
  @discardableResult
  public func setSelectedMeshes(_ raw: String?) -> Set<Int> {
    let resolved = resolveSelectedNodeIndices(raw)
    selectedNodeIndices = resolved
    return resolved
  }

  /// Resolves a `selected-meshes` attribute value into the matching set of node indices.
  public func resolveSelectedNodeIndices(_ raw: String?) -> Set<Int> {
    let names = Self.parseSelectedMeshes(raw)
    guard !names.isEmpty else { return [] }
    var out = Set<Int>()
    for name in names {
      if let idx = nodeIndex(named: name) {
        out.insert(idx)
      }
    }
    return out
  }

  /// The first node index with glTF name `name`.
  public func nodeIndex(named name: String) -> Int? { nodeIndexByName[name] }

  /// The parent node index of `index`, if any.
  public func parentIndex(of index: Int) -> Int? { parentOf[index] }

  /// Explicit `extras.layer` (or `extras.xr.layer`) declared on node `index` or its mesh, if any.
  public func explicitLayer(at index: Int) -> String? {
    index >= 0 && index < nodes.count ? nodes[index].explicitLayer : nil
  }

  /// Bounded, sanitized selection detail for a picked node (matches Web `HitDetail.extras` + `instanceId`).
  public struct SelectionDetail: Sendable, Equatable {
    public var nodeIndex: Int
    public var nodeName: String
    public var extrasJson: String?
    public var instanceId: Int?
    public var instanceTag: String?

    public init(
      nodeIndex: Int,
      nodeName: String,
      extrasJson: String? = nil,
      instanceId: Int? = nil,
      instanceTag: String? = nil
    ) {
      self.nodeIndex = nodeIndex
      self.nodeName = nodeName
      self.extrasJson = extrasJson
      self.instanceId = instanceId
      self.instanceTag = instanceTag
    }
  }

  /// Camera projection mode (`perspective` or `orthographic`, Phase N10).
  public enum CameraProjection: String, Sendable, Equatable {
    case perspective
    case orthographic
  }

  public private(set) var cameraProjection: CameraProjection = .perspective
  public private(set) var isLifecyclePaused: Bool = false
  public private(set) var animationCurrentTime: Double = 0.0
  public private(set) var animationDuration: Double = 0.0
  public private(set) var animationTimeScale: Double = 1.0
  /// Optional `KHR_animation_pointer` & morph `weights` player attached by `init(glbData:)`.
  public internal(set) var pointerAnimPlayer: KhrAnimationPointerPlayer? = nil
  /// When `true`, an external primary-animation transport (e.g. `XRLiveRealityKitSession`) owns
  /// `animationCurrentTime` and invokes `evaluatePointerAnimation(clipIndex:timeSec:)` explicitly
  /// so `KHR_animation_pointer` tracks stay paused/scrubbed/switched in lockstep.
  public var externalAnimationTransportControlled: Bool = false
  /// Raw (un-premultiplied) `emissiveFactor` per material; `materials[i].emissive` is always
  /// `base * extensions.emissiveStrength` (the single strength store).
  private var pointerEmissiveBaseByMat: [Int: SIMD3<Double>] = [:]
  private lazy var pointerAnimSink: KhrAnimationPointerPlayer.Sink = {
    var sink = KhrAnimationPointerPlayer.Sink()
    sink.setNodeVisibility = { [weak self] nodeIdx, vis in
      guard let self = self, nodeIdx >= 0, nodeIdx < self.nodes.count else { return }
      if self.nodes[nodeIdx].visible != vis {
        self.setVisible(nodeIdx, vis)
      }
    }
    sink.setMaterialBaseColor = { [weak self] matIdx, rgba in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count, rgba.count >= 4 else { return }
      self.materials[matIdx].baseColor = SIMD4<Double>(
        Self.clamp01(Double(rgba[0])), Self.clamp01(Double(rgba[1])),
        Self.clamp01(Double(rgba[2])), Self.clamp01(Double(rgba[3])))
      self.dirtyMaterials.insert(matIdx)
    }
    sink.setMaterialRoughness = { [weak self] matIdx, r in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count else { return }
      self.materials[matIdx].roughness = Self.clamp01(Double(r))
      self.dirtyMaterials.insert(matIdx)
    }
    sink.setMaterialMetallic = { [weak self] matIdx, m in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count else { return }
      self.materials[matIdx].metallic = Self.clamp01(Double(m))
      self.dirtyMaterials.insert(matIdx)
    }
    sink.setMaterialEmissive = { [weak self] matIdx, rgb in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count, rgb.count >= 3 else { return }
      let base = SIMD3<Double>(max(0, Double(rgb[0])), max(0, Double(rgb[1])), max(0, Double(rgb[2])))
      self.pointerEmissiveBaseByMat[matIdx] = base
      let s = Double(self.materials[matIdx].extensions.emissiveStrength)
      self.materials[matIdx].emissive = base * s
      self.dirtyMaterials.insert(matIdx)
    }
    sink.setMaterialEmissiveStrength = { [weak self] matIdx, s in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count else { return }
      let strength = max(0.0, Double(s))
      let base = self.emissiveBase(matIdx)
      self.pointerEmissiveBaseByMat[matIdx] = base
      self.materials[matIdx].emissive = base * strength
      self.materials[matIdx].extensions.emissiveStrength = Float(strength)
      self.dirtyMaterials.insert(matIdx)
    }
    sink.setMaterialTextureOffset = { [weak self] matIdx, u, v in
      guard let self = self, matIdx >= 0, matIdx < self.materials.count else { return }
      self.delegate?.textureOffsetChanged(matIdx, offset: SIMD2<Float>(u, v))
    }
    sink.setLightIntensity = { [weak self] lIdx, intensity in
      self?.delegate?.lightChanged(lIdx, color: nil, intensity: intensity)
    }
    sink.setLightColor = { [weak self] lIdx, rgb in
      guard rgb.count >= 3 else { return }
      self?.delegate?.lightChanged(lIdx, color: SIMD3<Float>(rgb[0], rgb[1], rgb[2]), intensity: nil)
    }
    sink.setNodeMorphWeights = { [weak self] nodeIdx, weights in
      guard let self = self, nodeIdx >= 0, nodeIdx < self.nodes.count else { return }
      self.delegate?.morphWeightsChanged(nodeIdx, weights: weights)
    }
    return sink
  }()
  /// Independent clamped animation tracks (P1.2 `toggleAnimation` / `playAnimation(clamp: true)`).
  public private(set) var clampedAnimations: [String: XRLiveClampedAnimationState] = [:]

  /// Normalized `[0, 1]` progress of a clamped animation clip, or `nil` if not started.
  public func clampedAnimationProgress(named name: String) -> Double? {
    clampedAnimations[name]?.progress
  }
  /// Cross-platform animation blending controller (`<model-viewer>` `appendAnimation`/`detachAnimation`).
  public var animationBlend = XRAnimationBlendController()
  /// Cross-platform hotspot registry (`<model-viewer>` `queryHotspot`/`updateHotspot`/`data-surface`).
  public var hotspots = XRHotspotRegistry()
  /// Loaded `<extra-model>` entries (`<model-viewer>` v4.4.0 multi-model parity).
  public private(set) var extraModels: [XRExtraModelSpec] = []
  /// True when an extra-model transform changed and combined bounds have not been flushed yet.
  public private(set) var boundsAndShadowDirty: Bool = false
  /// Optional maximum texture dimension for USDZ export (`ar-usdz-max-texture-size`).
  public private(set) var arUsdzMaxTextureSize: Int? = nil
  /// Whether AR environment lighting estimation is requested (`xr-environment`).
  public var xrEnvironment: Bool = false
  /// Current AR tracking state (`ar-tracking` parity).
  public private(set) var arTrackingStatus: XRARTrackingStatus = .tracking
  /// Callback invoked on AR tracking state transitions (`tracking` <-> `not-tracking`).
  public var onARTrackingChanged: ((XRARTrackingStatus) -> Void)?
  /// Callback invoked when `<extra-model>` entries are added, updated, or removed.
  public var onExtraModelChanged: ((Int, XRExtraModelSpec?) -> Void)?
  /// GPU-paced adaptive quality ladder (tiers 0–4, parity with Web `AdaptiveQualityController`).
  public private(set) var adaptiveQuality = AdaptiveQualityController()
  /// Callback invoked when adaptive quality transitions tiers or settles (`quality-change` parity).
  public var onQualityChange: ((AdaptiveQualityStepResult) -> Void)?

  /// Appends an `<extra-model>` spec and returns its 1-based model index (`0` = primary).
  @discardableResult
  public func addExtraModel(_ spec: XRExtraModelSpec) -> Int {
    extraModels.append(spec)
    boundsAndShadowDirty = true
    let modelIndex = extraModels.count
    onExtraModelChanged?(modelIndex, spec)
    return modelIndex
  }

  /// Removes an `<extra-model>` spec by `id`.
  @discardableResult
  public func removeExtraModel(id: String) -> Bool {
    guard let idx = extraModels.firstIndex(where: { $0.id == id }) else { return false }
    extraModels.remove(at: idx)
    boundsAndShadowDirty = true
    onExtraModelChanged?(idx + 1, nil)
    return true
  }

  /// Dynamically updates an `<extra-model>`'s transform/animation/background attributes without
  /// synchronously recomputing bounds (marks `boundsAndShadowDirty = true`).
  @discardableResult
  public func updateExtraModel(
    id: String,
    offset: SIMD3<Double>? = nil,
    orientation: SIMD3<Double>? = nil,
    scale: SIMD3<Double>? = nil,
    animationName: String?? = nil,
    background: Bool? = nil
  ) -> Bool {
    guard let idx = extraModels.firstIndex(where: { $0.id == id }) else { return false }
    if let o = offset { extraModels[idx].offset = o }
    if let r = orientation { extraModels[idx].orientation = r }
    if let s = scale { extraModels[idx].scale = s }
    if let a = animationName { extraModels[idx].animationName = a }
    if let b = background { extraModels[idx].background = b }
    boundsAndShadowDirty = true
    onExtraModelChanged?(idx + 1, extraModels[idx])
    return true
  }

  /// Flushes `boundsAndShadowDirty` and returns combined world AABB across primary and all
  /// non-`background` extra models.
  public func combinedBounds(
    primaryMin: SIMD3<Double>,
    primaryMax: SIMD3<Double>
  ) -> (min: SIMD3<Double>, max: SIMD3<Double>) {
    boundsAndShadowDirty = false
    var lo = primaryMin
    var hi = primaryMax
    for em in extraModels where !em.background {
      let wb = em.worldBounds()
      lo = simd_min(lo, wb.min)
      hi = simd_max(hi, wb.max)
    }
    return (lo, hi)
  }

  /// Longest animation duration across the primary model and all `<extra-model>` entries.
  public var combinedAnimationDuration: Double {
    let extraMax = extraModels.map(\.animationDuration).max() ?? 0.0
    return max(animationDuration, extraMax)
  }

  /// Transforms a hotspot position/normal by the `<extra-model>` transform at `modelIndex` (`1..N`).
  public func transformHotspot(
    _ position: SIMD3<Double>,
    normal: SIMD3<Double>,
    modelIndex: Int
  ) -> (position: SIMD3<Double>, normal: SIMD3<Double>) {
    let idx = modelIndex - 1
    guard idx >= 0 && idx < extraModels.count else { return (position, normal) }
    let em = extraModels[idx]
    return (em.transformPoint(position), em.transformNormal(normal))
  }

  /// Sets `ar-usdz-max-texture-size` (clamped to `>= 16`, or `nil` for `'auto'`).
  public func setARUsdzMaxTextureSize(_ maxSize: Int?) {
    if let s = maxSize {
      arUsdzMaxTextureSize = max(16, s)
    } else {
      arUsdzMaxTextureSize = nil
    }
  }

  /// Sets `ar-usdz-max-texture-size` from a `<model-viewer>` string value
  /// (`"auto"` / non-numeric / non-finite -> `nil`; finite numeric -> clamped `>= 16`).
  public func setARUsdzMaxTextureSize(string raw: String?) {
    let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if trimmed.isEmpty || trimmed.lowercased() == "auto" {
      arUsdzMaxTextureSize = nil
      return
    }
    if let num = Double(trimmed), num.isFinite {
      let truncated = num.rounded(.towardZero)
      if truncated <= 16.0 {
        arUsdzMaxTextureSize = 16
      } else if truncated >= Double(Int32.max) {
        arUsdzMaxTextureSize = Int(Int32.max)
      } else {
        arUsdzMaxTextureSize = Int(truncated)
      }
    } else {
      arUsdzMaxTextureSize = nil
    }
  }

  /// String representation matching `<model-viewer>` (`"auto"` when uncapped).
  public var arUsdzMaxTextureSizeString: String {
    arUsdzMaxTextureSize.map(String.init) ?? "auto"
  }

  /// Updates AR tracking status and notifies `onARTrackingChanged` on transitions.
  public func setARTrackingStatus(_ status: XRARTrackingStatus) {
    guard arTrackingStatus != status else { return }
    arTrackingStatus = status
    onARTrackingChanged?(status)
  }
  /// Names of currently appended (blended) animation clips.
  public var appendedAnimations: [String] { animationBlend.appendedAnimations }

  /// Blends an additional animation clip on top of the primary animation.
  @discardableResult
  public func appendAnimation(
    _ name: String,
    options: XRAppendAnimationOptions = XRAppendAnimationOptions()
  ) -> Bool {
    animationBlend.appendAnimation(name, options: options)
  }

  /// Detaches a previously appended animation clip.
  @discardableResult
  public func detachAnimation(
    _ name: String,
    options: XRDetachAnimationOptions = XRDetachAnimationOptions()
  ) -> Bool {
    animationBlend.detachAnimation(name, options: options)
  }

  /// Resolves the active glTF material for a raycast-picked node (`materialFromPoint` parity).
  public func material(forNode nodeIndex: Int, primitiveIndex: Int = 0) -> XRMaterialPickResult? {
    XRMaterialPicker.materialFromHit(nodeIndex: nodeIndex, primitiveIndex: primitiveIndex, in: self)
  }
  /// Number of glTF animation clips declared in `animations[]`.
  public var animationCount: Int { animationNames.count }
  /// Names of glTF animation clips declared in `animations[]` (`"animation_<i>"` fallback for empty/unnamed clips).
  public var availableAnimations: [String] {
    animationNames.enumerated().map { idx, raw in
      guard let s = raw, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return "animation_\(idx)"
      }
      return s
    }
  }
  /// Duration in seconds of glTF animation clip `index` (from sampler input accessor `max[0]`).
  public func animationDuration(at index: Int) -> Double {
    (index >= 0 && index < animationClipDurations.count) ? animationClipDurations[index] : 0.0
  }

  /// Returns `true` when the loaded `KHR_interactivity` graph contains an `event/onTick` node.
  public var hasOnTickInteractivity: Bool {
    !(opIndex["event/onTick"] ?? []).isEmpty
  }

  /// Returns `true` when glTF animation clip `index` is marked `extras.supersededByInteractivity`
  /// and an active `KHR_interactivity` `event/onTick` graph supersedes it.
  public func isAnimationSupersededByInteractivity(_ index: Int) -> Bool {
    hasOnTickInteractivity && index >= 0 && index < animationSupersededFlags.count
      && animationSupersededFlags[index]
  }

  /// First non-superseded animation clip index for default autoplay, or `nil` if none.
  public var defaultAutoplayAnimationIndex: Int? {
    for i in animationNames.indices {
      if !isAnimationSupersededByInteractivity(i) { return i }
    }
    return nil
  }

  /// Switches between perspective and orthographic camera projection.
  public func setCameraProjection(_ projection: CameraProjection) {
    cameraProjection = projection
  }

  /// Computes orthographic frustum half-height matching perspective framing at `distance` & `fovDeg`.
  public static func orthographicHalfHeight(distance: Double, fovDeg: Double = 45.0) -> Double {
    let d = distance.isFinite ? max(0.01, distance) : 1.0
    let fov = fovDeg.isFinite ? min(150.0, max(5.0, fovDeg)) : 45.0
    return max(0.05, d * tan((fov * Double.pi) / 360.0))
  }

  /// Pauses or resumes runtime stepping for app background / offscreen lifecycle.
  public func setLifecyclePaused(_ paused: Bool) {
    isLifecyclePaused = paused
  }

  /// Configures the active animation clip duration in seconds (0 if none).
  public func setAnimationDuration(_ seconds: Double) {
    animationDuration = (seconds.isFinite && seconds >= 0) ? seconds : 0.0
    if animationDuration > 0 && animationCurrentTime > animationDuration {
      animationCurrentTime = animationDuration
    }
  }

  /// Deterministically scrubs the animation timeline to `timeSec` seconds.
  public func setAnimationCurrentTime(_ timeSec: Double) {
    let t = timeSec.isFinite ? max(0.0, timeSec) : 0.0
    animationCurrentTime = animationDuration > 0 ? min(animationDuration, t) : t
    if let player = pointerAnimPlayer,
      player.apply(at: animationCurrentTime, sink: pointerAnimSink, loop: false)
    {
      flush()
    }
  }

  /// Evaluates `KHR_animation_pointer` tracks for `clipIndex` at `timeSec` and flushes changes.
  public func evaluatePointerAnimation(clipIndex: Int, timeSec: Double) {
    let t = timeSec.isFinite ? max(0.0, timeSec) : 0.0
    animationCurrentTime = animationDuration > 0 ? min(animationDuration, t) : t
    let idx: Int? = clipIndex >= 0 ? clipIndex : nil
    if let player = pointerAnimPlayer,
      player.apply(at: animationCurrentTime, sink: pointerAnimSink, index: idx, loop: false)
    {
      flush()
    }
  }

  /// Sets the animation playback speed multiplier (`[-10, 10]`, default `1`).
  public func setAnimationTimeScale(_ scale: Double) {
    animationTimeScale = scale.isFinite ? min(10.0, max(-10.0, scale)) : 1.0
  }

  /// Sanitizes untrusted node `extras` into a bounded JSON object string (depth <= 6,
  /// <= 64 values, string <= 512 chars, <= 4096 bytes, no prototype-pollution/`__tl*` keys).
  public static func sanitizeSelectionExtrasJson(_ raw: Any?) -> String? {
    guard let dict = XRJSON.object(raw), !dict.isEmpty else { return nil }
    let forbidden: Set<String> = ["__proto__", "constructor", "prototype"]
    var budget = 64
    func clone(_ val: Any, _ depth: Int) -> Any? {
      if budget <= 0 || depth > 6 { return nil }
      if val is NSNull {
        budget -= 1
        return NSNull()
      }
      if let b = val as? Bool {
        budget -= 1
        return b
      }
      if let n = XRJSON.number(val) {
        budget -= 1
        return n.isFinite ? n : NSNull()
      }
      if let s = val as? String {
        budget -= 1
        return s.count > 512 ? String(s.prefix(512)) : s
      }
      if let arr = val as? [Any] {
        budget -= 1
        var out: [Any] = []
        for item in arr {
          if budget <= 0 || out.count >= 32 { break }
          if let c = clone(item, depth + 1) { out.append(c) }
        }
        return out
      }
      if let obj = val as? [String: Any] {
        budget -= 1
        var out: [String: Any] = [:]
        for key in obj.keys.sorted() {
          if budget <= 0 { break }
          if forbidden.contains(key) || key.hasPrefix("__tl") || key.count > 128 { continue }
          if let v = obj[key], let c = clone(v, depth + 1) {
            out[key] = c
          }
        }
        return out.isEmpty ? nil : out
      }
      return nil
    }
    guard let cleaned = clone(dict, 0) as? [String: Any], !cleaned.isEmpty,
      let data = try? JSONSerialization.data(withJSONObject: cleaned, options: [.sortedKeys]),
      let json = String(data: data, encoding: .utf8)
    else { return nil }
    if json.utf8.count > 4096 {
      return "{\"_bytes\":\(json.utf8.count),\"_truncated\":true}"
    }
    return json
  }

  /// Returns sanitized, bounded `extras` dictionary for node `index`, or `nil` if absent.
  public func nodeExtras(at index: Int) -> [String: Any]? {
    guard index >= 0, index < nodes.count,
      let json = nodes[index].sanitizedExtrasJson,
      let data = json.data(using: .utf8),
      let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    return parsed
  }

  /// Returns structured selection detail (including bounded `extrasJson` and optional `instanceId`) for node `index`.
  public func selectionDetail(forNode index: Int, instanceId: Int? = nil) -> SelectionDetail? {
    guard index >= 0, index < nodes.count else { return nil }
    let name = nodes[index].name ?? "node_\(index)"
    let validInstanceId = (instanceId != nil && instanceId! >= 0) ? instanceId : nil
    var tag: String?
    if let iid = validInstanceId,
      let arr = nodes[index].instanceIds,
      iid < arr.count,
      !arr[iid].isEmpty
    {
      tag = arr[iid]
    }
    return SelectionDetail(
      nodeIndex: index,
      nodeName: name,
      extrasJson: nodes[index].sanitizedExtrasJson,
      instanceId: validInstanceId,
      instanceTag: tag
    )
  }

  /// Local visibility flag of node `index`.
  public func isNodeVisible(at index: Int) -> Bool {
    index >= 0 && index < nodes.count ? nodes[index].visible : false
  }

  /// Canonical XR traits of node `index`, if any.
  public func traits(at index: Int) -> XRLiveNodeTraits? {
    index >= 0 && index < nodes.count ? nodes[index].traits : nil
  }

  /// Effective `navigable` trait (`"walkable"` or `"blocked"`) for node `index`, walking ancestor
  /// nodes up to 64 hops so children inherit parent group tags (child wins over parent).
  public func effectiveNavigable(at index: Int) -> String? {
    var cur: Int? = index
    var depth = 0
    while let c = cur, c >= 0, c < nodes.count, depth < 64 {
      if let nav = nodes[c].traits?.navigable { return nav }
      cur = parentOf[c]
      depth += 1
    }
    return nil
  }

  private static func extractMetaNavigable(_ meta: [String: Any]?) -> String? {
    guard let meta = meta else { return nil }
    let xr = XRJSON.object(meta["xr"])
    let xrWt = XRJSON.object(xr?["walkthrough"])
    let topWt = XRJSON.object(meta["walkthrough"])
    let cands: [Any?] = [
      meta["walkable"],
      xr?["walkable"],
      xr?["navigable"],
      meta["navigable"],
      xrWt?["walkable"],
      xrWt?["navigable"],
      topWt?["walkable"],
      topWt?["navigable"],
    ]
    for c in cands {
      if let p = XRLiveTraitParser.parseNavigable(c) { return p }
    }
    return nil
  }

  private static func extractNodeNavigable(
    nodeExtras: [String: Any]?,
    ext: [String: Any]?,
    meshExtras: [String: Any]?
  ) -> String? {
    if let fromNode = extractMetaNavigable(nodeExtras) { return fromNode }
    let sc = XRJSON.object(ext?["ANDROID_xr_scenecore"])
    if let p = XRLiveTraitParser.parseNavigable(sc?["navigable"]) { return p }
    if let p = XRLiveTraitParser.parseNavigable(sc?["walkable"]) { return p }
    return extractMetaNavigable(meshExtras)
  }

  private static func parseNodeCastShadow(_ extras: [String: Any]?) -> Bool? {
    guard let extras = extras else { return nil }
    if let sh = XRJSON.object(extras["shadow"]), let c = XRJSON.bool(sh["cast"]) {
      return c
    }
    if let c = XRJSON.bool(extras["castShadow"]) {
      return c
    }
    if let xr = XRJSON.object(extras["xr"]) {
      if let xrSh = XRJSON.object(xr["shadow"]), let c = XRJSON.bool(xrSh["cast"]) {
        return c
      }
      if let c = XRJSON.bool(xr["castShadow"]) {
        return c
      }
    }
    return nil
  }

  private static func parseNodeReceiveShadow(_ extras: [String: Any]?) -> Bool? {
    guard let extras = extras else { return nil }
    if let sh = XRJSON.object(extras["shadow"]), let r = XRJSON.bool(sh["receive"]) {
      return r
    }
    if let r = XRJSON.bool(extras["receiveShadow"]) {
      return r
    }
    if let xr = XRJSON.object(extras["xr"]) {
      if let xrSh = XRJSON.object(xr["shadow"]), let r = XRJSON.bool(xrSh["receive"]) {
        return r
      }
      if let r = XRJSON.bool(xr["receiveShadow"]) {
        return r
      }
    }
    return nil
  }

  private static func parseNodeNoOcclusion(
    nodeExtras: [String: Any]?,
    ext: [String: Any]?,
    meshExtras: [String: Any]?
  ) -> Bool? {
    if let b = XRJSON.bool(nodeExtras?["noOcclusion"]) { return b }
    if let b = XRJSON.bool(XRJSON.object(nodeExtras?["xr"])?["noOcclusion"]) { return b }
    if let b = XRJSON.bool(XRJSON.object(ext?["ANDROID_xr_scenecore"])?["noOcclusion"]) { return b }
    if let b = XRJSON.bool(meshExtras?["noOcclusion"]) { return b }
    if let b = XRJSON.bool(XRJSON.object(meshExtras?["xr"])?["noOcclusion"]) { return b }
    return nil
  }

  /// Resolves `extras.noOcclusion` / `extras.xr.noOcclusion` for node `index` walking up to 64
  /// ancestors (an explicit child `false` overrides an ancestor `true`, matching Web/Rust).
  public func isNodeNoOcclusion(_ index: Int) -> Bool {
    var cur: Int? = index
    var depth = 0
    while let i = cur, i >= 0, i < nodes.count, depth < 64 {
      if let explicit = nodes[i].rawNoOcclusion { return explicit }
      cur = parentOf[i]
      depth += 1
    }
    return false
  }

  /// Returns `true` when node `index` uses `EXT_mesh_gpu_instancing`.
  public func isGpuInstancedNode(_ index: Int) -> Bool {
    index >= 0 && index < nodes.count && nodes[index].hasGpuInstancing
  }

  /// Returns decoded local `EXT_mesh_gpu_instancing` TRS matrices (`1...64` instances) for node
  /// `index`, or `nil` when un-instanced, outside the 64-instance cap, or backed by invalid/missing data.
  public func gpuInstanceMatrices(forNode index: Int) -> [simd_double4x4]? {
    nodeInstanceMatrices[index]
  }

  /// Returns `true` when node `index` uses `EXT_mesh_gpu_instancing` and represents foliage,
  /// cutout, translucent, or dense scatter geometry (`MASK`/`BLEND`, non-OPAQUE alpha < 0.99,
  /// transmission > 0.01, or instance count == 0 / > 64), matching Web/Rust/Android.
  public func isInstancedFoliageNode(_ index: Int) -> Bool {
    guard index >= 0, index < nodes.count, nodes[index].hasGpuInstancing else { return false }
    // Cross-platform 64-instance cap (Web/Rust/iOS/Android).
    if let cnt = nodes[index].gpuInstanceCount, cnt <= 0 || cnt > 64 { return true }
    guard let mi = nodes[index].mesh, mi < meshMaterials.count else { return false }
    for matIdx in meshMaterials[mi] {
      guard matIdx >= 0, matIdx < materials.count else { continue }
      let m = materials[matIdx]
      if m.alphaMask || m.alphaBlend || (!m.alphaOpaque && m.baseColor.w < 0.99)
        || m.extensions.transmissionFactor > 0.01
      {
        return true
      }
    }
    return false
  }

  /// Returns `true` when node `index` has at least one opaque primitive material for mirror occlusion.
  /// Per glTF 2.0, `baseColorFactor[3]` is ignored when `alphaMode` is `"OPAQUE"` (or omitted).
  public func isNodeMirrorOccluderOpaque(_ index: Int) -> Bool {
    guard index >= 0, index < nodes.count, let mi = nodes[index].mesh, mi < meshMaterials.count
    else { return true }
    let mats = meshMaterials[mi]
    if mats.isEmpty { return true }
    return mats.contains { matIdx in
      guard matIdx >= 0, matIdx < materials.count else { return true }
      let mat = materials[matIdx]
      let translucent =
        mat.alphaBlend || (!mat.alphaOpaque && mat.baseColor.w < 0.99)
        || mat.extensions.transmissionFactor > 0.01
      return !translucent
    }
  }

  /// Returns `true` when any primitive material of node `index` declares `doubleSided: true`.
  public func isNodeDoubleSided(_ index: Int) -> Bool {
    guard index >= 0, index < nodes.count, let mi = nodes[index].mesh, mi < meshMaterials.count
    else { return false }
    return meshMaterials[mi].contains { $0 >= 0 && $0 < materials.count && materials[$0].doubleSided }
  }

  private func isGlassMaterial(_ materialIndex: Int) -> Bool {
    guard materialIndex >= 0, materialIndex < materials.count else { return false }
    let mat = materials[materialIndex]
    return mat.alphaBlend || mat.baseColor.w < 0.99 || mat.extensions.transmissionFactor > 0.01
  }

  /// Whether node `index` references a mesh whose primitives all use transparent/glass materials.
  public func isGlassNode(at index: Int) -> Bool {
    guard index >= 0, index < nodes.count, let mi = nodes[index].mesh, mi < meshMaterials.count
    else { return false }
    let mats = meshMaterials[mi]
    guard !mats.isEmpty else { return false }
    return mats.allSatisfy { isGlassMaterial($0) }
  }

  private func refreshAllNodeCastShadows() {
    for i in 0..<nodes.count {
      if let ownCast = nodes[i].rawCastShadow {
        nodes[i].castShadow = ownCast
      } else if nodes[i].ancestorCastShadow == false {
        nodes[i].castShadow = false
      } else if isGlassNode(at: i) {
        nodes[i].castShadow = false
      } else if nodes[i].ancestorCastShadow == true {
        nodes[i].castShadow = true
      } else {
        nodes[i].castShadow = !hasExplicitShadowCaster
      }
    }
  }

  /// Base shadow-casting flag for node `index` (accounts for `extras.shadow.cast`,
  /// `extras.castShadow`, transparent/glass materials, and explicit vs auto-caster modes).
  public func baseCastShadow(forNode index: Int) -> Bool {
    castsShadow(at: index)
  }

  /// Effective shadow-casting flag for node `index` (accounts for explicit and auto-caster modes).
  public func castsShadow(at index: Int) -> Bool {
    index >= 0 && index < nodes.count ? nodes[index].castShadow : false
  }

  /// Effective shadow-receiving flag for node `index` (defaults to `true` unless opted out).
  public func receivesShadow(at index: Int) -> Bool {
    index >= 0 && index < nodes.count ? nodes[index].receiveShadow : false
  }

  /// Whether node `index` carries an explicit `extras.shadow` override in the GLB.
  public func hasExplicitShadow(at index: Int) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    return nodes[index].rawCastShadow != nil || nodes[index].rawReceiveShadow != nil
  }

  private static func parseShadowSpec(_ shObj: [String: Any]?) -> XRShadowSpec? {
    guard let shObj = shObj, XRJSON.bool(shObj["cast"]) == true else { return nil }
    let rawSize = Int(XRJSON.number(shObj["mapSize"] ?? shObj["map_size"]) ?? 1024)
    let mapSize: Int
    if rawSize <= 384 {
      mapSize = 256
    } else if rawSize <= 768 {
      mapSize = 512
    } else if rawSize <= 1536 {
      mapSize = 1024
    } else {
      mapSize = 2048
    }
    let bias = Float(min(0.05, max(-0.05, XRJSON.number(shObj["bias"]) ?? -0.0005)))
    let rawNb: Float? = XRJSON.number(shObj["normalBias"] ?? shObj["normal_bias"]).flatMap {
      $0.isFinite ? Float($0) : nil
    }
    let maxNb = RenderScalePolicy.maxExplicitShadowNormalBias
    // Three.js `LightShadow` defaults `normalBias` to 0; treat only finite `> 0` as explicit.
    let explicitNormalBias: Float? = rawNb.flatMap { $0 > 0 ? min(maxNb, $0) : nil }
    let normalBias = min(maxNb, max(0, rawNb ?? 0.015))
    let radius = Float(min(8, max(0, XRJSON.number(shObj["radius"]) ?? 1.5)))
    let rawLightSize = XRJSON.number(shObj["lightSize"] ?? shObj["light_size"])
    let lightSize = Float(
      min(5.0, max(0.01, (rawLightSize?.isFinite == true ? rawLightSize! : 0.15))))
    return XRShadowSpec(
      cast: true, mapSize: mapSize, bias: bias, normalBias: normalBias,
      explicitNormalBias: explicitNormalBias, radius: radius, lightSize: lightSize)
  }

  /// Material index per primitive of node `index`'s mesh (`-1` for the default material).
  public func materialIndices(forNode index: Int) -> [Int] {
    guard index >= 0, index < nodes.count, let mesh = nodes[index].mesh, mesh < meshMaterials.count
    else { return [] }
    return meshMaterials[mesh]
  }

  /// Currently active material index for `meshIndex` and `primitiveIndex`, or `-1`.
  public func meshPrimitiveMaterial(meshIndex: Int, primitiveIndex: Int) -> Int {
    guard meshIndex >= 0, meshIndex < meshMaterials.count else { return -1 }
    let mats = meshMaterials[meshIndex]
    guard primitiveIndex >= 0, primitiveIndex < mats.count else { return -1 }
    return mats[primitiveIndex]
  }

  /// GPU instance count of node `index` (`EXT_mesh_gpu_instancing`), or `1`.
  public func nodeInstanceCount(at index: Int) -> Int {
    guard index >= 0, index < nodeInstanceCounts.count else { return 0 }
    return nodeInstanceCounts[index]
  }

  /// Currently active 0-based LOD child index for `index`, `-1` if culled, or `nil` if not an LOD node.
  public func activeLodLevel(at index: Int) -> Int? {
    lodActiveLevels[index]
  }

  /// Forces `index`'s active LOD level to `level` (`0..N-1`, or `-1` to cull all levels),
  /// or clears the override when `level` is `nil`.
  public func forceLodLevel(at index: Int, level: Int?) {
    guard let ch = lodChildren[index], !ch.isEmpty else { return }
    guard let level = level else {
      lodForcedLevels.removeValue(forKey: index)
      return
    }
    let clamped = level < 0 ? -1 : min(level, ch.count - 1)
    lodForcedLevels[index] = clamped
    applyLodActiveLevel(index, children: ch, nextIdx: clamped)
    flush()
  }

  /// Honors `cutaway` traits (dollhouse view). When `false`, every cut-away node is shown
  /// again on the next `step`.
  public var cutawayEnabled = true

  /// Whether node `index` is currently hidden from the camera by its `cutaway` trait.
  public func isCutAway(_ index: Int) -> Bool {
    cutawayHidden.contains(index)
  }

  /// Whether node `index` (or an ancestor) is cut away AND authored `cutaway.castShadow = false`
  /// so its shadow should be suppressed while hidden.
  public func isCutAwayShadowSuppressed(_ index: Int) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    var cur: Int? = index
    var depth = 0
    while let c = cur, depth < 64 {
      if cutawayHidden.contains(c) && nodes[c].traits?.cutaway?.castShadow == false {
        return true
      }
      cur = parentOf[c]
      depth += 1
    }
    return false
  }

  /// Effective shadow casting for node `index`, respecting base shadow casting
  /// (`extras.shadow.cast`, transparent/glass materials) and `cutaway.castShadow = false`.
  public func effectiveCastShadow(forNode index: Int) -> Bool {
    castsShadow(at: index) && !isCutAwayShadowSuppressed(index)
  }

  /// Effective shadow casting for node `index`, respecting base shadow casting,
  /// caller override `authoredCastShadow`, and `cutaway.castShadow = false`.
  public func effectiveCastShadow(_ index: Int, authoredCastShadow: Bool) -> Bool {
    castsShadow(at: index) && authoredCastShadow && !isCutAwayShadowSuppressed(index)
  }

  /// Hides node `index` from the camera while the camera is on the side its world-space
  /// outward normal points to (port of `isMeshCutAway()` in `three-view.ts`).
  private func stepCutaway(_ index: Int, _ cutaway: XRLiveCutaway, headPose: XRPose?) {
    var hide = false
    if cutawayEnabled, let head = headPose {
      let m = worldMatrix(of: index)
      let n = cutaway.normal
      let w = m * SIMD4<Float>(n.x, n.y, n.z, 0)
      let p = SIMD3<Float>(m.columns.3.x, m.columns.3.y, m.columns.3.z)
      hide = simd_dot(SIMD3<Float>(w.x, w.y, w.z), head.position - p) > 0
    }
    if hide != cutawayHidden.contains(index) {
      if hide { cutawayHidden.insert(index) } else { cutawayHidden.remove(index) }
      dirtyVisibility.insert(index)
    }
  }

  private func stepLod(_ index: Int, lod: XRLiveLod, headPose: XRPose?) {
    guard let ch = lodChildren[index], !ch.isEmpty else { return }
    let nextIdx: Int
    if let forced = lodForcedLevels[index] {
      nextIdx = forced
    } else if let head = headPose {
      let nodePos = readNodeWorldPosition(index)
      let dist = simd_distance(nodePos, head.position)
      let cur = lodActiveLevels[index] ?? 0
      let raw = XRLiveLodController.selectLodLevelIndex(
        distance: dist,
        distances: lod.distances,
        cullDistance: lod.cullDistance,
        currentLevel: cur,
        hysteresis: lod.hysteresis
      )
      nextIdx = raw < 0 ? -1 : min(raw, ch.count - 1)
    } else {
      nextIdx = lodActiveLevels[index] ?? 0
    }
    applyLodActiveLevel(index, children: ch, nextIdx: nextIdx)
  }

  private func applyLodActiveLevel(_ index: Int, children ch: [Int], nextIdx: Int) {
    lodActiveLevels[index] = nextIdx
    for (k, ci) in ch.enumerated() where ci >= 0 && ci < nodes.count {
      let shouldVis = nextIdx >= 0 && k == nextIdx
      if nodes[ci].visible != shouldVis {
        nodes[ci].visible = shouldVis
        dirtyVisibility.insert(ci)
      }
    }
  }

  /// Selects a `KHR_materials_variants` material variant by name, or resets to default when
  /// `name` is `nil` or `""` (a variant literally named `"default"` is selectable). Returns `true`
  /// if the variant was applied.
  @discardableResult
  public func selectVariant(_ name: String?) -> Bool {
    let isReset = name == nil || name == ""
    let variantId: Int
    if isReset {
      variantId = -1
      activeVariantName = nil
    } else if let name = name, let entry = variantEntries.first(where: { $0.name == name }) {
      variantId = entry.id
      activeVariantName = name
    } else {
      return false
    }
    for mi in 0..<meshMaterials.count {
      let defMats = meshDefaultMaterials[mi]
      let primMaps = meshVariantMappings[mi]
      for pi in 0..<meshMaterials[mi].count {
        var target = defMats[pi]
        if !isReset {
          for mp in primMaps[pi] {
            if mp.variants.contains(variantId) {
              target = mp.material
              break
            }
          }
        }
        meshMaterials[mi][pi] = target
      }
    }
    refreshAllNodeCastShadows()
    delegate?.variantChanged(activeVariantName)
    return true
  }

  /// Adds a new `KHR_materials_variants` variant name (no-op if empty or already present).
  public func createVariant(_ name: String) {
    guard !name.isEmpty, !variantEntries.contains(where: { $0.name == name }) else { return }
    variantEntries.append(VariantEntry(id: nextVariantId, name: name))
    nextVariantId += 1
    availableVariants = variantEntries.map { $0.name }
  }

  /// Returns true if a variant with `name` exists on this model.
  public func hasVariant(_ name: String) -> Bool {
    variantEntries.contains { $0.name == name }
  }

  /// Renames an existing variant (updates `activeVariantName` if active).
  public func updateVariantName(from currentName: String, to newName: String) {
    guard !newName.isEmpty, currentName != newName, !hasVariant(newName),
      let idx = variantEntries.firstIndex(where: { $0.name == currentName })
    else { return }
    variantEntries[idx].name = newName
    availableVariants = variantEntries.map { $0.name }
    if activeVariantName == currentName {
      activeVariantName = newName
      delegate?.variantChanged(newName)
    }
  }

  /// Removes a variant from the model and all primitive mappings.
  public func deleteVariant(_ name: String) {
    guard let idx = variantEntries.firstIndex(where: { $0.name == name }) else { return }
    let removedId = variantEntries[idx].id
    variantEntries.remove(at: idx)
    availableVariants = variantEntries.map { $0.name }
    for mi in 0..<meshVariantMappings.count {
      for pi in 0..<meshVariantMappings[mi].count {
        meshVariantMappings[mi][pi] = meshVariantMappings[mi][pi].compactMap { mp in
          let kept = mp.variants.filter { $0 != removedId }
          return kept.isEmpty ? nil : VariantMapping(material: mp.material, variants: kept)
        }
      }
    }
    if activeVariantName == name {
      activeVariantName = nil
      delegate?.variantChanged(nil)
    }
  }

  /// Maps primitives referencing `materialIndex` to `targetVariantName` (skips primitives already mapped).
  public func setMaterialToVariant(materialIndex: Int, targetVariantName: String) {
    guard materialIndex >= 0, materialIndex < materials.count,
      let entry = variantEntries.first(where: { $0.name == targetVariantName })
    else { return }
    for mi in 0..<meshDefaultMaterials.count {
      for pi in 0..<meshDefaultMaterials[mi].count {
        let usesMaterial =
          meshDefaultMaterials[mi][pi] == materialIndex
          || meshVariantMappings[mi][pi].contains { $0.material == materialIndex }
        let alreadyMapped = meshVariantMappings[mi][pi].contains { $0.variants.contains(entry.id) }
        guard usesMaterial, !alreadyMapped else { continue }
        if let existingIdx = meshVariantMappings[mi][pi].firstIndex(where: { $0.material == materialIndex }) {
          meshVariantMappings[mi][pi][existingIdx].variants.append(entry.id)
        } else {
          meshVariantMappings[mi][pi].append(VariantMapping(material: materialIndex, variants: [entry.id]))
        }
      }
    }
  }

  /// Clones `originalMaterialIndex` into a new material for `variantName`, returning the new material
  /// index or `nil` if the material index is invalid or every matching primitive already maps `variantName`.
  @discardableResult
  public func createMaterialInstanceForVariant(
    originalMaterialIndex: Int,
    newMaterialName: String,
    variantName: String,
    activateVariant: Bool = true
  ) -> Int? {
    guard originalMaterialIndex >= 0, originalMaterialIndex < materials.count, !variantName.isEmpty
    else { return nil }
    var createdIndex: Int?
    for mi in 0..<meshDefaultMaterials.count {
      for pi in 0..<meshDefaultMaterials[mi].count {
        let usesOriginal =
          meshDefaultMaterials[mi][pi] == originalMaterialIndex
          || meshVariantMappings[mi][pi].contains { $0.material == originalMaterialIndex }
        guard usesOriginal else { continue }
        if let existing = variantEntries.first(where: { $0.name == variantName }),
          meshVariantMappings[mi][pi].contains(where: { $0.variants.contains(existing.id) })
        {
          continue
        }
        if !hasVariant(variantName) {
          createVariant(variantName)
        }
        guard let entry = variantEntries.first(where: { $0.name == variantName }) else { continue }
        let newIdx: Int
        if let existingIdx = createdIndex {
          newIdx = existingIdx
        } else {
          var cloned = materials[originalMaterialIndex]
          cloned.name = newMaterialName
          let clonedBase = emissiveBase(originalMaterialIndex)
          materials.append(cloned)
          pointerEmissiveBaseByMat[materials.count - 1] = clonedBase
          let clonedSlots =
            originalMaterialIndex < materialSlots.count
            ? materialSlots[originalMaterialIndex]
            : XRMaterialTextureSlots()
          materialSlots.append(clonedSlots)
          newIdx = materials.count - 1
          if let recipe = deferredProceduralRecipes[originalMaterialIndex] {
            deferredProceduralRecipes[newIdx] = recipe
          }
          if let maps = materializedProceduralMaps[originalMaterialIndex] {
            materializedProceduralMaps[newIdx] = maps
          }
          createdIndex = newIdx
        }
        meshVariantMappings[mi][pi].append(VariantMapping(material: newIdx, variants: [entry.id]))
      }
    }
    if activateVariant, createdIndex != nil {
      selectVariant(variantName)
    }
    return createdIndex
  }

  /// Returns true if `materialIndex` participates in `variantName`.
  public func materialHasVariant(materialIndex: Int, variantName: String) -> Bool {
    guard materialIndex >= 0, materialIndex < materials.count,
      let entry = variantEntries.first(where: { $0.name == variantName })
    else { return false }
    for primMaps in meshVariantMappings {
      for maps in primMaps {
        if maps.contains(where: { $0.material == materialIndex && $0.variants.contains(entry.id) }) {
          return true
        }
      }
    }
    return false
  }

  /// Returns true if `materialIndex` is currently active on at least one mesh primitive.
  public func materialIsActive(_ materialIndex: Int) -> Bool {
    guard materialIndex >= 0, materialIndex < materials.count else { return false }
    return meshMaterials.contains { $0.contains(materialIndex) }
  }

  /// Returns the name of `materialIndex`, or `nil` if out of range.
  public func materialName(_ materialIndex: Int) -> String? {
    guard materialIndex >= 0, materialIndex < materials.count else { return nil }
    return materials[materialIndex].name
  }

  /// Updates the name of `materialIndex`.
  public func setMaterialName(_ materialIndex: Int, name: String) {
    guard materialIndex >= 0, materialIndex < materials.count else { return }
    materials[materialIndex].name = name
  }

  /// Returns the texture slot bindings for `materialIndex`, or `nil` if out of range.
  public func materialTextureSlots(for materialIndex: Int) -> XRMaterialTextureSlots? {
    guard materialIndex >= 0, materialIndex < materialSlots.count else { return nil }
    return materialSlots[materialIndex]
  }

  /// Resolves the active `MOZ_lightmap` binding for `materialIndex` under `mood`
  /// (`extras.xr.lightMapMoods[mood] ?? baseLightMap`).
  public func activeLightMap(
    forMaterial materialIndex: Int,
    mood: String? = nil
  ) -> XRLightMapBinding? {
    guard materialIndex >= 0, materialIndex < materialSlots.count else { return nil }
    return materialSlots[materialIndex].activeLightMap(forMood: mood)
  }

  /// Resolves the active `MOZ_lightmap` binding modulated by `daylight`
  /// (`sky-ambient` / `electric` / `combined` + `lightMapIntensityScale`).
  public func effectiveLightMap(
    forMaterial materialIndex: Int,
    mood: String? = nil,
    daylight: DaylightState?,
    lampsMode: DaylightLampsMode = .auto
  ) -> XRLightMapBinding? {
    guard materialIndex >= 0, materialIndex < materialSlots.count else { return nil }
    return materialSlots[materialIndex].effectiveLightMap(
      forMood: mood, daylight: daylight, lampsMode: lampsMode)
  }

  /// Resolves the optional additive `extras.xr.lightMapElectric` binding for `materialIndex`
  /// modulated with `.electric` under `daylight`.
  public func effectiveElectricLightMap(
    forMaterial materialIndex: Int,
    daylight: DaylightState?,
    lampsMode: DaylightLampsMode = .auto
  ) -> XRLightMapBinding? {
    guard materialIndex >= 0, materialIndex < materialSlots.count else { return nil }
    return materialSlots[materialIndex].effectiveElectricLightMap(
      daylight: daylight, lampsMode: lampsMode)
  }

  /// Materializes all pending `deferredProceduralRecipes` using `synthesizer` (e.g. backed by
  /// `ThreeLiveKernels.generateMaterialPreset`), deduplicating synthesis by canonical `memoKey` up
  /// to `XRDeferredProceduralRecipe.maxDeferredRecipes`, restoring pre-fallback PBR factors, and
  /// sharing the packed ORM slot between `.metallicRoughness` and `.occlusion`.
  /// Returns the number of materials newly materialized.
  @discardableResult
  public func materializeDeferredProceduralTextures(
    using synthesizer: XRProceduralPresetSynthesizer
  ) -> Int {
    guard !deferredProceduralRecipes.isEmpty else { return 0 }
    var cache: [String: XRDeferredProceduralMaps] = [:]
    var synthBytes = 0
    for (idx, maps) in materializedProceduralMaps {
      if let rec = deferredProceduralRecipes[idx], cache[rec.memoKey] == nil {
        cache[rec.memoKey] = maps
        synthBytes += maps.size * maps.size * 12
      }
    }
    var hydrated = 0
    for matIdx in deferredProceduralRecipes.keys.sorted() {
      guard matIdx >= 0, matIdx < materials.count, matIdx < materialSlots.count,
        materializedProceduralMaps[matIdx] == nil,
        let recipe = deferredProceduralRecipes[matIdx]
      else { continue }

      let wantBase =
        recipe.slots.contains("map") && materialSlots[matIdx].texture(for: .baseColor) == nil
      let wantNorm =
        recipe.slots.contains("normalMap") && materialSlots[matIdx].texture(for: .normal) == nil
      let wantMr =
        (recipe.slots.contains("roughnessMap") || recipe.slots.contains("metalnessMap"))
        && materialSlots[matIdx].texture(for: .metallicRoughness) == nil
      let wantOcc =
        recipe.expectsOcclusionSlot && materialSlots[matIdx].texture(for: .occlusion) == nil
      guard wantBase || wantNorm || wantMr || wantOcc else { continue }

      let maps: XRDeferredProceduralMaps
      if let hit = cache[recipe.memoKey] {
        maps = hit
      } else {
        let needBytes = recipe.size * recipe.size * 12
        guard cache.count < XRDeferredProceduralRecipe.maxDeferredRecipes,
          synthBytes + needBytes <= XRDeferredProceduralRecipe.maxDeferredSynthBytes
        else { continue }
        guard let produced = synthesizer(recipe),
          produced.size == recipe.size,
          produced.isValid
        else { continue }
        cache[recipe.memoKey] = produced
        synthBytes += needBytes
        maps = produced
      }

      let sampler = XRSamplerState(
        name: "\(recipe.preset)_sampler",
        minFilter: 9987,
        magFilter: 9729,
        wrapS: 10497,
        wrapT: 10497,
        rotation: recipe.rotation,
        scaleU: recipe.repeatScale.x,
        scaleV: recipe.repeatScale.y,
        offsetU: recipe.offset.x,
        offsetV: recipe.offset.y,
        maxAnisotropy: textureAnisotropy
      )

      func makeState(_ role: String) -> XRTextureState {
        let uri = "procedural://\(recipe.memoKey)/\(role)"
        return XRTextureState(
          name: "\(recipe.preset)_\(role)",
          sampler: sampler,
          source: XRImageState(name: uri, uri: uri, bufferView: nil, mimeType: "image/x-rgba8")
        )
      }

      if wantBase {
        materialSlots[matIdx].setTexture(makeState("albedo"), for: .baseColor)
        let alpha = materials[matIdx].baseColor.w
        materials[matIdx].baseColor = SIMD4<Double>(
          Self.clamp01(recipe.baseTint.x),
          Self.clamp01(recipe.baseTint.y),
          Self.clamp01(recipe.baseTint.z),
          alpha
        )
      }
      if wantNorm {
        materialSlots[matIdx].setTexture(makeState("normal"), for: .normal)
      }
      if wantMr || wantOcc {
        // Share the exact same packed ORM texture across metallicRoughness and occlusion (`orm.R`).
        let ormState = makeState("orm")
        if wantMr {
          materialSlots[matIdx].setTexture(ormState, for: .metallicRoughness)
          if recipe.slots.contains("roughnessMap") {
            materials[matIdx].roughness = Self.clamp01(recipe.baseRoughness)
          }
          if recipe.slots.contains("metalnessMap") {
            materials[matIdx].metallic = Self.clamp01(recipe.baseMetalness)
          }
        }
        if wantOcc {
          materialSlots[matIdx].setTexture(ormState, for: .occlusion)
        }
      }
      materializedProceduralMaps[matIdx] = maps
      dirtyMaterials.insert(matIdx)
      hydrated += 1
    }
    return hydrated
  }

  /// Assigns or clears a texture slot on `materialIndex`.
  public func setMaterialTexture(
    _ texture: XRTextureState?,
    materialIndex: Int,
    slot: XRTextureSlot
  ) {
    guard materialIndex >= 0, materialIndex < materialSlots.count else { return }
    materialSlots[materialIndex].setTexture(texture, for: slot)
  }

  /// Active default anisotropic texture filtering cap (parity with `<three-live texture-anisotropy>`).
  public private(set) var textureAnisotropy: Int = RenderScalePolicy.defaultTextureAnisotropy

  /// Updates the anisotropic texture filtering cap (`[1, 16]`) on all loaded material samplers
  /// (persists as an explicit override across `setQualityPreset` calls).
  public func setTextureAnisotropy(_ value: Int) {
    let clamped = RenderScalePolicy.clampTextureAnisotropy(value)
    textureAnisotropyOverride = clamped
    applyEffectiveTextureAnisotropy(clamped)
  }

  /// Clears any explicit `textureAnisotropy` override so the active `qualityPreset` controls it.
  public func clearTextureAnisotropyOverride() {
    textureAnisotropyOverride = nil
    applyEffectiveTextureAnisotropy(
      getQualityPresetConfig().textureAnisotropy ?? RenderScalePolicy.defaultTextureAnisotropy
    )
  }

  private func applyEffectiveTextureAnisotropy(_ value: Int) {
    let clamped = RenderScalePolicy.clampTextureAnisotropy(value)
    textureAnisotropy = clamped
    for i in materialSlots.indices {
      for slot in XRTextureSlot.allCases {
        guard var tex = materialSlots[i].texture(for: slot) else { continue }
        tex.sampler.setMaxAnisotropy(clamped)
        materialSlots[i].setTexture(tex, for: slot)
      }
    }
  }

  /// Mutates the sampler of a bound texture slot on `materialIndex`.
  public func updateMaterialSampler(
    materialIndex: Int,
    slot: XRTextureSlot,
    _ update: (inout XRSamplerState) -> Void
  ) {
    guard materialIndex >= 0, materialIndex < materialSlots.count,
      var tex = materialSlots[materialIndex].texture(for: slot)
    else { return }
    update(&tex.sampler)
    materialSlots[materialIndex].setTexture(tex, for: slot)
  }

  /// Raw `emissiveFactor` of `materialIndex` (before `emissiveStrength`).
  private func emissiveBase(_ materialIndex: Int) -> SIMD3<Double> {
    pointerEmissiveBaseByMat[materialIndex] ?? materials[materialIndex].emissive
  }

  /// Returns the effective emissive RGB of `materialIndex` (`emissiveFactor` premultiplied by
  /// `KHR_materials_emissive_strength`), or `nil` if out of range.
  public func materialEmissiveFactor(_ materialIndex: Int) -> SIMD3<Float>? {
    guard materialIndex >= 0, materialIndex < materials.count else { return nil }
    let e = materials[materialIndex].emissive
    return SIMD3<Float>(Float(e.x), Float(e.y), Float(e.z))
  }

  /// Updates the RGB `emissiveFactor` of `materialIndex` (the raw factor; the material's
  /// `emissiveStrength` still applies) and notifies the delegate.
  public func setMaterialEmissiveFactor(_ rgb: SIMD3<Float>, materialIndex: Int) {
    guard materialIndex >= 0, materialIndex < materials.count,
      rgb.x.isFinite, rgb.y.isFinite, rgb.z.isFinite
    else { return }
    let base = SIMD3<Double>(Double(rgb.x), Double(rgb.y), Double(rgb.z))
    let s = Double(materials[materialIndex].extensions.emissiveStrength)
    let next = base * s
    guard next != materials[materialIndex].emissive || pointerEmissiveBaseByMat[materialIndex] != base
    else { return }
    pointerEmissiveBaseByMat[materialIndex] = base
    materials[materialIndex].emissive = next
    dirtyMaterials.insert(materialIndex)
    flush()
  }

  /// Returns the Khronos PBR Next extension state for `materialIndex`, or `nil` if out of range.
  public func materialExtensions(for materialIndex: Int) -> XRMaterialExtensionsState? {
    guard materialIndex >= 0, materialIndex < materials.count else { return nil }
    return materials[materialIndex].extensions
  }

  /// Mutates Khronos PBR Next material extension properties for `materialIndex` and notifies the delegate.
  public func updateMaterialExtensions(
    materialIndex: Int,
    _ update: (inout XRMaterialExtensionsState) -> Void
  ) {
    guard materialIndex >= 0, materialIndex < materials.count else { return }
    let prev = materials[materialIndex].extensions
    let base = emissiveBase(materialIndex)
    update(&materials[materialIndex].extensions)
    guard materials[materialIndex].extensions != prev else { return }
    if materials[materialIndex].extensions.emissiveStrength != prev.emissiveStrength {
      // Keep the effective emission in sync with the single strength store.
      pointerEmissiveBaseByMat[materialIndex] = base
      materials[materialIndex].emissive =
        base * Double(materials[materialIndex].extensions.emissiveStrength)
    }
    materials[materialIndex].clearcoat = Double(materials[materialIndex].extensions.clearcoatFactor)
    materials[materialIndex].clearcoatRoughness = Double(
      materials[materialIndex].extensions.clearcoatRoughnessFactor
    )
    dirtyMaterials.insert(materialIndex)
    flush()
  }

  public func setMaterialEmissiveStrength(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setEmissiveStrength(value) }
  }

  public func setMaterialClearcoatFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setClearcoatFactor(value) }
  }

  public func setMaterialClearcoatRoughnessFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setClearcoatRoughnessFactor(value) }
  }

  public func setMaterialClearcoatNormalScale(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setClearcoatNormalScale(value) }
  }

  public func setMaterialIor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setIor(value) }
  }

  public func setMaterialSheenColorFactor(_ rgb: SIMD3<Float>, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setSheenColorFactor(rgb) }
  }

  public func setMaterialSheenRoughnessFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setSheenRoughnessFactor(value) }
  }

  public func setMaterialTransmissionFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setTransmissionFactor(value) }
  }

  public func setMaterialThicknessFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setThicknessFactor(value) }
  }

  public func setMaterialAttenuationDistance(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setAttenuationDistance(value) }
  }

  public func setMaterialAttenuationColor(_ rgb: SIMD3<Float>, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setAttenuationColor(rgb) }
  }

  public func setMaterialSpecularFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setSpecularFactor(value) }
  }

  public func setMaterialSpecularColorFactor(_ rgb: SIMD3<Float>, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setSpecularColorFactor(rgb) }
  }

  public func setMaterialIridescenceFactor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setIridescenceFactor(value) }
  }

  public func setMaterialIridescenceIor(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setIridescenceIor(value) }
  }

  public func setMaterialIridescenceThicknessMinimum(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) {
      $0.setIridescenceThicknessMinimum(value)
    }
  }

  public func setMaterialIridescenceThicknessMaximum(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) {
      $0.setIridescenceThicknessMaximum(value)
    }
  }

  public func setMaterialAnisotropyStrength(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setAnisotropyStrength(value) }
  }

  public func setMaterialAnisotropyRotation(_ value: Float, materialIndex: Int) {
    updateMaterialExtensions(materialIndex: materialIndex) { $0.setAnisotropyRotation(value) }
  }

  /// The glTF mesh name (`meshes[nodes[index].mesh].name`) of node `index`, if any. Event
  /// payloads report this as `mesh`, matching the web exporter.
  public func meshName(forNode index: Int) -> String? {
    guard index >= 0, index < nodes.count, let mesh = nodes[index].mesh, mesh < meshNames.count
    else { return nil }
    return meshNames[mesh]
  }

  /// Whether node `index` references a glTF mesh.
  public func hasMesh(at index: Int) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    return nodes[index].mesh != nil
  }

  /// The un-baked local-space AABB (`min`, `max`) of node `index`'s mesh from its glTF
  /// `POSITION` accessor, if present.
  public func localBounds(forNode index: Int) -> (min: SIMD3<Float>, max: SIMD3<Float>)? {
    guard index >= 0, index < nodes.count, let mesh = nodes[index].mesh,
      mesh < meshLocalBounds.count
    else { return nil }
    return meshLocalBounds[mesh]
  }

  /// The glTF mesh index referenced by node `index`, or `nil` when absent.
  public func meshIndex(forNode index: Int) -> Int? {
    guard index >= 0, index < nodes.count else { return nil }
    return nodes[index].mesh
  }

  /// Decoded local-space triangle positions (and optional index buffer) for node `index`'s glTF
  /// mesh when loaded from a `.glb`, or `nil` when unavailable (e.g. JSON-only sessions).
  public func meshTriangles(forNode index: Int) -> (positions: [Float], indices: [UInt32]?)? {
    guard let mesh = meshIndex(forNode: index), let tri = meshTriangleData[mesh] else { return nil }
    return (positions: tri.positions, indices: tri.indices)
  }

  /// Lazily builds and caches a local-space 8-bin SAH BVH (`PlanarMirrorOcclusionBvh`) per glTF
  /// mesh index for exact walkthrough triangle collision (`addColliders(from:)`).
  public func collisionBvh(forNode index: Int) -> PlanarMirrorOcclusionBvh? {
    guard let mesh = meshIndex(forNode: index) else { return nil }
    if let cached = meshCollisionBvhCache[mesh] {
      return cached
    }
    guard let tri = meshTriangleData[mesh] else { return nil }
    let bvh = PlanarMirrorOcclusionBvh(positions: tri.positions, indices: tri.indices)
    guard bvh.triCount > 0 else { return nil }
    meshCollisionBvhCache[mesh] = bvh
    return bvh
  }

  private func loadMeshTriangles(root: [String: Any], bin: Data) {
    let rawMeshes = Array((XRJSON.array(root["meshes"]) ?? []).prefix(Self.maxSceneElements))
    let rawAccessors = Array((XRJSON.array(root["accessors"]) ?? []).prefix(Self.maxSceneElements))
    let rawBufferViews = Array((XRJSON.array(root["bufferViews"]) ?? []).prefix(Self.maxSceneElements))
    guard !rawMeshes.isEmpty, !rawAccessors.isEmpty, !rawBufferViews.isEmpty else { return }

    let rawBuffers = XRJSON.array(root["buffers"]) ?? []
    let binBuffer0Valid: Bool = {
      guard let first = rawBuffers.first, let buf0 = XRJSON.object(first) else { return false }
      if let uri = buf0["uri"], !(uri is NSNull) { return false }
      if let exts = XRJSON.object(buf0["extensions"]) {
        if XRJSON.bool(XRJSON.object(exts["EXT_meshopt_compression"])?["fallback"]) == true
          || XRJSON.bool(XRJSON.object(exts["KHR_meshopt_compression"])?["fallback"]) == true
        {
          return false
        }
      }
      return true
    }()

    let maxTrianglesPerMesh = 500_000
    let maxVerticesPerMesh = maxTrianglesPerMesh * 3
    var decodedBvs: [Int: (data: Data, stride: Int)] = [:]

    func exactNonNegInt(_ raw: Any?) -> Int? {
      guard let num = XRJSON.number(raw), let v = Int(exactly: num), v >= 0 else { return nil }
      return v
    }

    func optionalExactInt(_ dict: [String: Any], _ key: String, defaultValue: Int = 0) -> Int? {
      guard let raw = dict[key], !(raw is NSNull) else { return defaultValue }
      return exactNonNegInt(raw)
    }

    func resolveBufferView(_ bvIdx: Int) -> (data: Data, stride: Int)? {
      guard bvIdx >= 0, bvIdx < rawBufferViews.count,
        let bv = XRJSON.object(rawBufferViews[bvIdx])
      else { return nil }
      if let cached = decodedBvs[bvIdx] {
        return cached
      }
      guard let declaredStride = optionalExactInt(bv, "byteStride") else { return nil }
      if let exts = XRJSON.object(bv["extensions"]),
        let mopt = XRJSON.object(exts["EXT_meshopt_compression"])
          ?? XRJSON.object(exts["KHR_meshopt_compression"])
      {
        guard binBuffer0Valid,
          let bufIdx = optionalExactInt(mopt, "buffer"), bufIdx == 0,
          let mOff = optionalExactInt(mopt, "byteOffset"),
          let mLen = exactNonNegInt(mopt["byteLength"]),
          let mStride = exactNonNegInt(mopt["byteStride"]), mStride > 0,
          let mCount = exactNonNegInt(mopt["count"]),
          let mMode = XRJSON.string(mopt["mode"]),
          mLen <= bin.count, mOff <= bin.count - mLen
        else { return nil }
        let rawFilter = mopt["filter"]
        let mFilter: String
        if rawFilter == nil || rawFilter is NSNull {
          mFilter = "NONE"
        } else if let s = XRJSON.string(rawFilter) {
          mFilter = s
        } else {
          return nil
        }
        let start = bin.startIndex + mOff
        let slice = bin.subdata(in: start..<(start + mLen))
        let decodedOpt = try? MeshoptDecoder.decodeBuffer(
          slice, count: mCount, byteStride: mStride, mode: mMode, filter: mFilter
        )
        guard let decoded = decodedOpt else { return nil }
        let entry = (data: decoded, stride: declaredStride > 0 ? declaredStride : mStride)
        decodedBvs[bvIdx] = entry
        return entry
      }
      guard binBuffer0Valid,
        let bufIdx = optionalExactInt(bv, "buffer"), bufIdx == 0,
        let off = optionalExactInt(bv, "byteOffset"),
        let len = exactNonNegInt(bv["byteLength"]),
        len <= bin.count, off <= bin.count - len
      else { return nil }
      let start = bin.startIndex + off
      let slice = bin.subdata(in: start..<(start + len))
      let entry = (data: slice, stride: declaredStride)
      decodedBvs[bvIdx] = entry
      return entry
    }

    func readU16LE(_ data: Data, at offset: Int) -> UInt16 {
      let s = data.startIndex + offset
      return UInt16(data[s]) | (UInt16(data[s + 1]) << 8)
    }

    func readU32LE(_ data: Data, at offset: Int) -> UInt32 {
      let s = data.startIndex + offset
      let b0 = UInt32(data[s])
      let b1 = UInt32(data[s + 1]) << 8
      let b2 = UInt32(data[s + 2]) << 16
      let b3 = UInt32(data[s + 3]) << 24
      return b0 | b1 | b2 | b3
    }

    func readPositions(_ accIdx: Int) -> [Float]? {
      guard accIdx >= 0, accIdx < rawAccessors.count,
        let acc = XRJSON.object(rawAccessors[accIdx]),
        acc["sparse"] == nil || acc["sparse"] is NSNull,
        XRJSON.string(acc["type"]) == "VEC3",
        let compType = exactNonNegInt(acc["componentType"]),
        let count = exactNonNegInt(acc["count"]),
        count > 0, count <= maxVerticesPerMesh,
        let bvIdx = exactNonNegInt(acc["bufferView"]),
        let resolved = resolveBufferView(bvIdx)
      else { return nil }
      let compSize: Int
      switch compType {
      case 5120, 5121: compSize = 1
      case 5122, 5123: compSize = 2
      case 5126: compSize = 4
      default: return nil
      }
      let elemBytes = 3 * compSize
      let stride = resolved.stride > 0 ? resolved.stride : elemBytes
      guard stride >= elemBytes, stride <= 4096,
        let accOff = optionalExactInt(acc, "byteOffset"),
        accOff <= resolved.data.count
      else { return nil }
      let span = Int64(count - 1) * Int64(stride) + Int64(elemBytes)
      guard span <= Int64(resolved.data.count - accOff) else { return nil }
      let normalized = XRJSON.bool(acc["normalized"]) == true
      let data = resolved.data
      var out = [Float]()
      out.reserveCapacity(count * 3)
      for i in 0..<count {
        let baseOff = accOff + i * stride
        for c in 0..<3 {
          let o = baseOff + c * compSize
          let val: Float
          switch compType {
          case 5126:
            val = Float(bitPattern: readU32LE(data, at: o))
          case 5120:
            let raw = Double(Int8(bitPattern: data[data.startIndex + o]))
            val = Float(Self.denormalizeAccessorValue(raw, componentType: 5120, normalized: normalized))
          case 5121:
            let raw = Double(data[data.startIndex + o])
            val = Float(Self.denormalizeAccessorValue(raw, componentType: 5121, normalized: normalized))
          case 5122:
            let raw = Double(Int16(bitPattern: readU16LE(data, at: o)))
            val = Float(Self.denormalizeAccessorValue(raw, componentType: 5122, normalized: normalized))
          case 5123:
            let raw = Double(readU16LE(data, at: o))
            val = Float(Self.denormalizeAccessorValue(raw, componentType: 5123, normalized: normalized))
          default:
            return nil
          }
          guard val.isFinite else { return nil }
          out.append(val)
        }
      }
      return out
    }

    func readIndices(_ accIdx: Int) -> [UInt32]? {
      guard accIdx >= 0, accIdx < rawAccessors.count,
        let acc = XRJSON.object(rawAccessors[accIdx]),
        acc["sparse"] == nil || acc["sparse"] is NSNull,
        XRJSON.string(acc["type"]) == "SCALAR",
        XRJSON.bool(acc["normalized"]) != true,
        let compType = exactNonNegInt(acc["componentType"]),
        let count = exactNonNegInt(acc["count"]),
        count >= 3, count <= maxTrianglesPerMesh * 3,
        let bvIdx = exactNonNegInt(acc["bufferView"]),
        let resolved = resolveBufferView(bvIdx)
      else { return nil }
      let compSize: Int
      switch compType {
      case 5121: compSize = 1
      case 5123: compSize = 2
      case 5125: compSize = 4
      default: return nil
      }
      let stride = resolved.stride > 0 ? resolved.stride : compSize
      guard stride >= compSize, stride <= 4096,
        let accOff = optionalExactInt(acc, "byteOffset"),
        accOff <= resolved.data.count
      else { return nil }
      let span = Int64(count - 1) * Int64(stride) + Int64(compSize)
      guard span <= Int64(resolved.data.count - accOff) else { return nil }
      let data = resolved.data
      var out = [UInt32]()
      out.reserveCapacity(count)
      for i in 0..<count {
        let o = accOff + i * stride
        switch compType {
        case 5121:
          out.append(UInt32(data[data.startIndex + o]))
        case 5123:
          out.append(UInt32(readU16LE(data, at: o)))
        case 5125:
          out.append(readU32LE(data, at: o))
        default:
          return nil
        }
      }
      return out
    }

    for (meshIdx, rawMesh) in rawMeshes.enumerated() {
      guard let meshObj = XRJSON.object(rawMesh),
        let prims = XRJSON.array(meshObj["primitives"]), !prims.isEmpty
      else { continue }
      var mergedPos: [Float] = []
      var mergedIdx: [UInt32] = []
      var posAccToRange: [Int: (baseVert: Int, vertCount: Int)] = [:]
      var mergedVertCount = 0
      var totalTris = 0
      var meshComplete = true
      var singleNonIndexedPos: [Float]? = nil

      for rawPrim in prims {
        guard let prim = XRJSON.object(rawPrim),
          let mode = optionalExactInt(prim, "mode", defaultValue: 4)
        else {
          meshComplete = false
          break
        }
        // Skip non-surface primitives (POINTS=0, LINES=1, LINE_LOOP=2, LINE_STRIP=3).
        if mode == 0 || mode == 1 || mode == 2 || mode == 3 {
          continue
        }
        // Any other non-TRIANGLES surface primitive (e.g. TRIANGLE_STRIP/FAN) forces box fallback.
        guard mode == 4 else {
          meshComplete = false
          break
        }
        if let primExts = XRJSON.object(prim["extensions"]),
          let draco = primExts["KHR_draco_mesh_compression"], !(draco is NSNull)
        {
          meshComplete = false
          break
        }
        guard let attrs = XRJSON.object(prim["attributes"]),
          let posAcc = exactNonNegInt(attrs["POSITION"])
        else {
          meshComplete = false
          break
        }
        let rawIdx = prim["indices"]
        let idxAcc: Int?
        if rawIdx == nil || rawIdx is NSNull {
          idxAcc = nil
        } else if let parsedIdx = exactNonNegInt(rawIdx) {
          idxAcc = parsedIdx
        } else {
          meshComplete = false
          break
        }

        let decodedPos: [Float]?
        let baseVert: Int
        let vertCount: Int
        if let existing = posAccToRange[posAcc] {
          decodedPos = nil
          baseVert = existing.baseVert
          vertCount = existing.vertCount
        } else {
          guard let positions = readPositions(posAcc) else {
            meshComplete = false
            break
          }
          let vc = positions.count / 3
          guard vc >= 3, vc <= maxVerticesPerMesh - mergedVertCount else {
            meshComplete = false
            break
          }
          decodedPos = positions
          baseVert = mergedVertCount
          vertCount = vc
        }

        if let idxAcc = idxAcc {
          guard let indices = readIndices(idxAcc) else {
            meshComplete = false
            break
          }
          let triCount = indices.count / 3
          guard triCount > 0, triCount <= maxTrianglesPerMesh - totalTris else {
            meshComplete = false
            break
          }
          var indicesValid = true
          for k in 0..<(triCount * 3) {
            if UInt64(indices[k]) >= UInt64(vertCount) {
              indicesValid = false
              break
            }
          }
          guard indicesValid else {
            meshComplete = false
            break
          }
          if let positions = decodedPos {
            if mergedPos.isEmpty {
              mergedPos = positions
            } else {
              mergedPos.append(contentsOf: positions)
            }
            mergedVertCount += vertCount
            posAccToRange[posAcc] = (baseVert: baseVert, vertCount: vertCount)
          }
          if baseVert == 0 && mergedIdx.isEmpty && indices.count == triCount * 3 {
            mergedIdx = indices
          } else {
            let baseU32 = UInt32(baseVert)
            mergedIdx.reserveCapacity(mergedIdx.count + triCount * 3)
            for k in 0..<(triCount * 3) {
              mergedIdx.append(baseU32 + indices[k])
            }
          }
          totalTris += triCount
        } else {
          let triCount = vertCount / 3
          guard triCount > 0, triCount <= maxTrianglesPerMesh - totalTris else {
            meshComplete = false
            break
          }
          if prims.count == 1, let positions = decodedPos {
            singleNonIndexedPos =
              (positions.count == triCount * 9) ? positions : Array(positions.prefix(triCount * 9))
            mergedVertCount += vertCount
            posAccToRange[posAcc] = (baseVert: baseVert, vertCount: vertCount)
            totalTris += triCount
          } else {
            if let positions = decodedPos {
              if mergedPos.isEmpty {
                mergedPos = positions
              } else {
                mergedPos.append(contentsOf: positions)
              }
              mergedVertCount += vertCount
              posAccToRange[posAcc] = (baseVert: baseVert, vertCount: vertCount)
            }
            let baseU32 = UInt32(baseVert)
            mergedIdx.reserveCapacity(mergedIdx.count + triCount * 3)
            for k in 0..<(triCount * 3) {
              mergedIdx.append(baseU32 + UInt32(k))
            }
            totalTris += triCount
          }
        }
      }
      if meshComplete && totalTris > 0 {
        if let fastPos = singleNonIndexedPos {
          meshTriangleData[meshIdx] = DecodedMeshTriangles(positions: fastPos, indices: nil)
        } else {
          meshTriangleData[meshIdx] = DecodedMeshTriangles(
            positions: mergedPos,
            indices: mergedIdx.isEmpty ? nil : mergedIdx
          )
        }
      }
    }

    // Decode per-instance TRS matrices for solid opaque EXT_mesh_gpu_instancing nodes (1...64 instances).
    func readInstVec(_ accIdx: Int, expectedType: String, comps: Int) -> [Double]? {
      guard accIdx >= 0, accIdx < rawAccessors.count,
        let acc = XRJSON.object(rawAccessors[accIdx]),
        acc["sparse"] == nil || acc["sparse"] is NSNull,
        XRJSON.string(acc["type"]) == expectedType,
        let compType = exactNonNegInt(acc["componentType"]),
        let count = exactNonNegInt(acc["count"]),
        count > 0, count <= 64,
        let bvIdx = exactNonNegInt(acc["bufferView"]),
        let resolved = resolveBufferView(bvIdx)
      else { return nil }
      let compSize: Int
      switch compType {
      case 5120, 5121: compSize = 1
      case 5122, 5123: compSize = 2
      case 5126: compSize = 4
      default: return nil
      }
      let elemBytes = comps * compSize
      let stride = resolved.stride > 0 ? resolved.stride : elemBytes
      guard stride >= elemBytes, stride <= 4096,
        let accOff = optionalExactInt(acc, "byteOffset"),
        accOff <= resolved.data.count
      else { return nil }
      let span = Int64(count - 1) * Int64(stride) + Int64(elemBytes)
      guard span <= Int64(resolved.data.count - accOff) else { return nil }
      let normalized = XRJSON.bool(acc["normalized"]) == true
      let data = resolved.data
      var out = [Double]()
      out.reserveCapacity(count * comps)
      for idx in 0..<count {
        let baseOff = accOff + idx * stride
        for c in 0..<comps {
          let o = baseOff + c * compSize
          let val: Double
          switch compType {
          case 5126:
            val = Double(Float(bitPattern: readU32LE(data, at: o)))
          case 5120:
            val = Self.denormalizeAccessorValue(
              Double(Int8(bitPattern: data[data.startIndex + o])),
              componentType: 5120,
              normalized: normalized
            )
          case 5121:
            val = Self.denormalizeAccessorValue(
              Double(data[data.startIndex + o]),
              componentType: 5121,
              normalized: normalized
            )
          case 5122:
            val = Self.denormalizeAccessorValue(
              Double(Int16(bitPattern: readU16LE(data, at: o))),
              componentType: 5122,
              normalized: normalized
            )
          case 5123:
            val = Self.denormalizeAccessorValue(
              Double(readU16LE(data, at: o)),
              componentType: 5123,
              normalized: normalized
            )
          default:
            return nil
          }
          guard val.isFinite else { return nil }
          out.append(val)
        }
      }
      return out
    }

    let rawNodes = Array((XRJSON.array(root["nodes"]) ?? []).prefix(nodes.count))
    for i in 0..<rawNodes.count {
      guard nodes[i].hasGpuInstancing else { continue }
      if let cnt = nodes[i].gpuInstanceCount, cnt <= 0 || cnt > 64 { continue }
      guard let nodeObj = XRJSON.object(rawNodes[i]),
        let exts = XRJSON.object(nodeObj["extensions"]),
        let instExt = XRJSON.object(exts["EXT_mesh_gpu_instancing"]),
        let instAttrs = XRJSON.object(instExt["attributes"])
      else { continue }

      let hasT = instAttrs["TRANSLATION"] != nil && !(instAttrs["TRANSLATION"] is NSNull)
      let hasR = instAttrs["ROTATION"] != nil && !(instAttrs["ROTATION"] is NSNull)
      let hasS = instAttrs["SCALE"] != nil && !(instAttrs["SCALE"] is NSNull)
      guard hasT || hasR || hasS else { continue }

      var tVals: [Double]? = nil
      var rVals: [Double]? = nil
      var sVals: [Double]? = nil
      var count: Int? = nil

      if hasT {
        guard let ai = exactNonNegInt(instAttrs["TRANSLATION"]),
          let vals = readInstVec(ai, expectedType: "VEC3", comps: 3)
        else { continue }
        tVals = vals
        count = vals.count / 3
      }
      if hasR {
        guard let ai = exactNonNegInt(instAttrs["ROTATION"]),
          let vals = readInstVec(ai, expectedType: "VEC4", comps: 4)
        else { continue }
        let c = vals.count / 4
        if let prev = count, prev != c { continue }
        rVals = vals
        count = c
      }
      if hasS {
        guard let ai = exactNonNegInt(instAttrs["SCALE"]),
          let vals = readInstVec(ai, expectedType: "VEC3", comps: 3)
        else { continue }
        let c = vals.count / 3
        if let prev = count, prev != c { continue }
        sVals = vals
        count = c
      }
      guard let instCount = count, instCount > 0, instCount <= 64 else { continue }

      var mats = [simd_double4x4]()
      mats.reserveCapacity(instCount)
      for k in 0..<instCount {
        let tx = tVals != nil ? tVals![k * 3] : 0.0
        let ty = tVals != nil ? tVals![k * 3 + 1] : 0.0
        let tz = tVals != nil ? tVals![k * 3 + 2] : 0.0
        var qx = rVals != nil ? rVals![k * 4] : 0.0
        var qy = rVals != nil ? rVals![k * 4 + 1] : 0.0
        var qz = rVals != nil ? rVals![k * 4 + 2] : 0.0
        var qw = rVals != nil ? rVals![k * 4 + 3] : 1.0
        let qLen = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
        if qLen > 1e-8 {
          qx /= qLen; qy /= qLen; qz /= qLen; qw /= qLen
        } else {
          qx = 0.0; qy = 0.0; qz = 0.0; qw = 1.0
        }
        let sx = sVals != nil ? sVals![k * 3] : 1.0
        let sy = sVals != nil ? sVals![k * 3 + 1] : 1.0
        let sz = sVals != nil ? sVals![k * 3 + 2] : 1.0
        let xx = qx * qx, yy = qy * qy, zz = qz * qz
        let xy = qx * qy, xz = qx * qz, yz = qy * qz
        let wx = qw * qx, wy = qw * qy, wz = qw * qz
        mats.append(
          simd_double4x4(
            SIMD4<Double>((1.0 - 2.0 * (yy + zz)) * sx, (2.0 * (xy + wz)) * sx, (2.0 * (xz - wy)) * sx, 0.0),
            SIMD4<Double>((2.0 * (xy - wz)) * sy, (1.0 - 2.0 * (xx + zz)) * sy, (2.0 * (yz + wx)) * sy, 0.0),
            SIMD4<Double>((2.0 * (xz + wy)) * sz, (2.0 * (yz - wx)) * sz, (1.0 - 2.0 * (xx + yy)) * sz, 0.0),
            SIMD4<Double>(tx, ty, tz, 1.0)
          )
        )
      }
      nodeInstanceMatrices[i] = mats
    }
  }

  /// Returns `true` when node `index` or any of its ancestors sets `boundsIgnore: true`.
  public func isBoundsIgnored(_ index: Int) -> Bool {
    var cur: Int? = index
    var depth = 0
    while let i = cur, i >= 0, i < nodes.count, depth < 64 {
      if nodes[i].traits?.boundsIgnore == true { return true }
      cur = parentOf[i]
      depth += 1
    }
    return false
  }

  /// World-space bounding box (`min`, `max`) of all visible mesh nodes excluding `boundsIgnore`
  /// (with an all-visible fallback when every mesh sets `boundsIgnore`), matching Web (`three-js-view.ts`)
  /// and Android (`GltfSceneIndex.computeSceneBoundingBox`).
  public var sceneBoundingBox: (min: SIMD3<Float>, max: SIMD3<Float>)? {
    var bMin = SIMD3<Float>(repeating: .greatestFiniteMagnitude)
    var bMax = SIMD3<Float>(repeating: -.greatestFiniteMagnitude)
    var allMin = SIMD3<Float>(repeating: .greatestFiniteMagnitude)
    var allMax = SIMD3<Float>(repeating: -.greatestFiniteMagnitude)
    var found = false
    var allFound = false
    for i in 0..<nodes.count {
      guard isEffectivelyVisible(i), let local = localBounds(forNode: i) else { continue }
      let m = sceneMatrix(of: i)
      var wMin = SIMD3<Float>(m.columns.3.x, m.columns.3.y, m.columns.3.z)
      var wMax = wMin
      let lMin = [local.min.x, local.min.y, local.min.z]
      let lMax = [local.max.x, local.max.y, local.max.z]
      let cols = [m.columns.0, m.columns.1, m.columns.2]
      for j in 0..<3 {
        let col = SIMD3<Float>(cols[j].x, cols[j].y, cols[j].z)
        let a = col * lMin[j]
        let b = col * lMax[j]
        wMin += simd_min(a, b)
        wMax += simd_max(a, b)
      }
      allMin = simd_min(allMin, wMin)
      allMax = simd_max(allMax, wMax)
      allFound = true
      if !isBoundsIgnored(i) {
        bMin = simd_min(bMin, wMin)
        bMax = simd_max(bMax, wMax)
        found = true
      }
    }
    if !found && allFound {
      bMin = allMin
      bMax = allMax
      found = true
    }
    guard found, bMin.x.isFinite, bMax.x.isFinite else { return nil }
    return (min: bMin, max: bMax)
  }

  /// World-space bounding sphere (`center`, `radius`) of all visible mesh primitives in the
  /// scene, computed with the exact same transformed AABB formula as Web (`three-view.ts`) and
  /// Android (`ThreeLiveFilamentRenderer.kt`).
  public var sceneBounds: (center: SIMD3<Double>, radius: Double) {
    guard let box = sceneBoundingBox else {
      return (center: .zero, radius: 1.0)
    }
    let c = (box.min + box.max) * 0.5
    let radius = max(Double(simd_length(box.max - box.min) * 0.5), 0.5)
    return (
      center: SIMD3<Double>(Double(c.x), Double(c.y), Double(c.z)),
      radius: radius
    )
  }

  /// Computes `<model-viewer>`'s `idealAspect` (`ModelScene.updateFraming`) from the transformed
  /// bounding-box corners of all visible mesh nodes, excluding `boundsIgnore` (with an all-visible
  /// fallback). Pass `target` when `camera-target` is set so the framing sphere and aspect are
  /// measured about the camera target.
  public func sceneIdealAspect(
    forTarget target: SIMD3<Double>? = nil,
    radius: Double? = nil,
    framedFovDeg: Double = XROrbitCameraState.defaultFieldOfViewDeg
  ) -> Double {
    var corners: [SIMD3<Double>] = []
    var allCorners: [SIMD3<Double>] = []
    var bMin = SIMD3<Double>(repeating: .greatestFiniteMagnitude)
    var bMax = SIMD3<Double>(repeating: -.greatestFiniteMagnitude)
    var allMin = SIMD3<Double>(repeating: .greatestFiniteMagnitude)
    var allMax = SIMD3<Double>(repeating: -.greatestFiniteMagnitude)
    for i in 0..<nodes.count {
      guard isEffectivelyVisible(i), let local = localBounds(forNode: i) else { continue }
      let m = sceneMatrix(of: i)
      let ignored = isBoundsIgnored(i)
      for c in 0..<8 {
        let lx = (c & 1) != 0 ? local.max.x : local.min.x
        let ly = (c & 2) != 0 ? local.max.y : local.min.y
        let lz = (c & 4) != 0 ? local.max.z : local.min.z
        let w = m * SIMD4<Float>(lx, ly, lz, 1)
        let p = SIMD3<Double>(Double(w.x), Double(w.y), Double(w.z))
        guard p.x.isFinite && p.y.isFinite && p.z.isFinite else { continue }
        allCorners.append(p)
        allMin = simd_min(allMin, p)
        allMax = simd_max(allMax, p)
        if !ignored {
          corners.append(p)
          bMin = simd_min(bMin, p)
          bMax = simd_max(bMax, p)
        }
      }
    }
    let pts = corners.isEmpty ? allCorners : corners
    guard !pts.isEmpty else { return 1 }
    let minPt = corners.isEmpty ? allMin : bMin
    let maxPt = corners.isEmpty ? allMax : bMax
    let validTarget: SIMD3<Double>?
    if let t = target, t.x.isFinite && t.y.isFinite && t.z.isFinite {
      validTarget = t
    } else {
      validTarget = nil
    }
    let fc = validTarget ?? ((minPt + maxPt) * 0.5)
    var maxDist = 0.0
    for p in pts {
      let d = simd_length(p - fc)
      if d > maxDist { maxDist = d }
    }
    let defaultR: Double
    if validTarget != nil {
      defaultR = max(0.5, maxDist)
    } else {
      defaultR = max(0.5, simd_length(maxPt - minPt) * 0.5)
    }
    let r: Double
    if let rad = radius, rad.isFinite, rad > 1e-6 {
      r = max(rad, maxDist)
    } else {
      r = defaultR
    }
    return XROrbitCameraState.computeIdealAspect(
      points: pts, center: fc, radius: r, framedFovDeg: framedFovDeg)
  }

  /// The local transform of node `index`.
  public func nodeTransform(at index: Int) -> XRNodeTransform? {
    guard index >= 0, index < nodes.count else { return nil }
    return Self.transform(of: nodes[index])
  }

  /// Sets node `index`'s local transform from the host (e.g. a manipulation gesture).
  /// Does not notify the delegate. Returns `false` for an invalid index or non-finite input.
  @discardableResult
  public func setNodeTransform(_ index: Int, _ transform: XRNodeTransform) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    let t = transform.translation
    let s = transform.scale
    let q = transform.rotation.vector
    let all = [t.x, t.y, t.z, s.x, s.y, s.z, q.x, q.y, q.z, q.w]
    guard all.allSatisfy({ $0.isFinite }) else { return false }
    nodes[index].translation = SIMD3<Double>(Double(t.x), Double(t.y), Double(t.z))
    nodes[index].scale = SIMD3<Double>(Double(s.x), Double(s.y), Double(s.z))
    let r = Self.normalizedQuat([Double(q.x), Double(q.y), Double(q.z), Double(q.w)])
    nodes[index].rotation = SIMD4<Double>(r[0], r[1], r[2], r[3])
    return true
  }

  /// Batch-applies local translation + unit quaternion transforms (`[tx, ty, tz, qx, qy, qz, qw]`
  /// per entry in `localTrs`) for the given glTF `nodeIndices`, marking each updated node dirty
  /// and notifying `delegate` once via `flush()`. Returns the number of nodes updated.
  @discardableResult
  public func applyNodeLocalTransforms(
    nodeIndices: [Int],
    localTrs: UnsafeBufferPointer<Double>,
    offset: Int = 0,
    count: Int? = nil
  ) -> Int {
    let n = count ?? nodeIndices.count
    guard n > 0, offset >= 0, n <= nodeIndices.count,
      offset <= localTrs.count, n <= (localTrs.count - offset) / 7
    else {
      return 0
    }
    var applied = 0
    for i in 0..<n {
      let ni = nodeIndices[i]
      guard ni >= 0, ni < nodes.count else { continue }
      let base = offset + i * 7
      let tx = localTrs[base]
      let ty = localTrs[base + 1]
      let tz = localTrs[base + 2]
      let qx = localTrs[base + 3]
      let qy = localTrs[base + 4]
      let qz = localTrs[base + 5]
      let qw = localTrs[base + 6]
      guard tx.isFinite, ty.isFinite, tz.isFinite,
        qx.isFinite, qy.isFinite, qz.isFinite, qw.isFinite
      else { continue }
      nodes[ni].translation = SIMD3<Double>(tx, ty, tz)
      let r = Self.normalizedQuat([qx, qy, qz, qw])
      nodes[ni].rotation = SIMD4<Double>(r[0], r[1], r[2], r[3])
      dirtyTransforms.insert(ni)
      applied += 1
    }
    if applied > 0 { flush() }
    return applied
  }

  /// Sets node `index`'s world-space position and orientation while preserving its world scale,
  /// converting cleanly through parent chains and `rootTransform` and notifying `delegate`.
  @discardableResult
  public func setNodeWorldPose(_ index: Int, position: SIMD3<Float>, rotation: simd_quatf) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    let qv = rotation.vector
    guard [position.x, position.y, position.z, qv.x, qv.y, qv.z, qv.w].allSatisfy({ $0.isFinite })
    else { return false }
    let world = XRSpatialMath.decompose(worldMatrix(of: index))
    setWorldTRS(index, rotation: rotation, position: position, scale: world.scale)
    let updated = dirtyTransforms.contains(index)
    flush()
    return updated
  }

  /// Sets node `index`'s own `KHR_node_visibility` flag from the host (descendants inherit
  /// it), notifying `delegate` when it changes. Returns `false` for an invalid index.
  @discardableResult
  public func setNodeVisible(_ index: Int, _ visible: Bool) -> Bool {
    guard index >= 0, index < nodes.count else { return false }
    if nodes[index].visible != visible {
      nodes[index].visible = visible
      dirtyVisibility.insert(index)
      flush()
    }
    return true
  }

  /// Whether node `index` is visible (its own `KHR_node_visibility` flag; ancestors are
  /// not considered). `false` for an invalid index.
  public func isVisible(_ index: Int) -> Bool {
    index >= 0 && index < nodes.count ? nodes[index].visible : false
  }

  /// Whether node `index` or any ancestor is hidden.
  public func isEffectivelyVisible(_ index: Int) -> Bool {
    var cur: Int? = index
    var depth = 0
    while let c = cur, c >= 0, c < nodes.count, depth < 128 {
      if !nodes[c].visible || cutawayHidden.contains(c) { return false }
      cur = parentOf[c]
      depth += 1
    }
    return index >= 0 && index < nodes.count
  }

  /// The linear RGBA base color factor of material `index`.
  public func materialColor(_ index: Int) -> SIMD4<Float>? {
    material(at: index)?.baseColorFactor
  }

  /// All factors of material `index`.
  public func material(at index: Int) -> XRMaterialState? {
    guard index >= 0, index < materials.count else { return nil }
    return Self.publicMaterial(materials[index])
  }

  /// Validated `extras.tsl` graph on material `index`, if present.
  public func tslMaterialGraph(at index: Int) -> XRTslValidatedGraph? {
    guard index >= 0, index < materials.count else { return nil }
    return materials[index].tslGraph
  }

  /// Snapshot of the 68-float (`272 B`) TSL uniform/time buffer on material `index`, if present.
  public func tslUniformBuffer(at index: Int) -> [Float]? {
    guard index >= 0, index < materials.count else { return nil }
    return materials[index].tslBuffer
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

  /// Updates a named `TSL.uniform(initial, name)` on materials matching `materialName`
  /// (or `"*"` / `""` for all materials) at 60–120 Hz without recompiling shaders.
  @discardableResult
  public func setMaterialUniform(
    _ materialName: String,
    _ uniformName: String,
    _ value: [Float]
  ) -> Bool {
    let wildcard = materialName == "*" || materialName.isEmpty
    var updated = false
    for mi in 0..<materials.count {
      if !wildcard && materials[mi].name != materialName { continue }
      guard
        let g = materials[mi].tslGraph,
        var buf = materials[mi].tslBuffer,
        let slot = g.uniformSlotByName[uniformName],
        let vec4 = XRTslMaterialValidator.packUniformVec4(type: slot.type, raw: value)
      else { continue }
      let b = slot.slot * 4
      buf[b] = vec4.x
      buf[b + 1] = vec4.y
      buf[b + 2] = vec4.z
      buf[b + 3] = vec4.w
      materials[mi].tslBuffer = buf
      applyTslEvaluation(at: mi, graph: g, buffer: buf)
      updated = true
    }
    if updated { flush() }
    return updated
  }

  private func applyTslEvaluation(at mi: Int, graph: XRTslValidatedGraph, buffer: [Float]) {
    let eval = graph.evaluateSurfaceFactors(buf68: buffer)
    if let col = eval.baseColor {
      materials[mi].baseColor.x = Double(col.x)
      materials[mi].baseColor.y = Double(col.y)
      materials[mi].baseColor.z = Double(col.z)
    }
    if let op = eval.opacity {
      materials[mi].baseColor.w = Double(op)
    }
    if let em = eval.emissive {
      materials[mi].emissive = SIMD3<Double>(Double(em.x), Double(em.y), Double(em.z))
    }
    if let rgh = eval.roughness {
      materials[mi].roughness = Double(rgh)
    }
    if let met = eval.metalness {
      materials[mi].metallic = Double(met)
    }
    dirtyMaterials.insert(mi)
  }

  /// Whether a select trigger (`pointer/onSelect`) targets node `index` or one of its
  /// ancestors, i.e. whether tapping it can run behavior.
  public func isSelectable(_ index: Int) -> Bool {
    let savedEvalCount = evalCount
    evalCount = 0
    defer { evalCount = savedEvalCount }
    for i in selectNodes() where triggerMatches(graphIndex: i, hitNode: index, meshName: nil) {
      return true
    }
    return false
  }

  /// Marks node `index` as grabbed by the host; grabbed nodes are not moved by lazy follow
  /// or orbit, and their follow spring is re-seeded on release.
  public func setGrabbed(_ index: Int, _ isGrabbed: Bool) {
    if isGrabbed {
      grabbed.insert(index)
      followStates[index] = nil
    } else {
      grabbed.remove(index)
    }
  }

  /// Forgets cached spring / orbit state for node `index` (e.g. after a teleport).
  public func resetFollowState(_ index: Int) {
    followStates[index] = nil
    orbitTimes[index] = nil
  }

  /// Whether node `index` is currently catching up to its lazy-follow target.
  public func isFollowing(_ index: Int) -> Bool { followStates[index]?.following ?? false }

  // MARK: Public VM entry points

  /// Fires `event/onStart` once. Subsequent calls are no-ops. `step`, `dispatchSelect`,
  /// `dispatchHover` and `sendEvent` call it lazily if the host has not.
  public func start() {
    guard !started else { return }
    started = true
    evalCount = 0
    for i in opIndex["event/onStart"] ?? [] {
      var budget = 0
      followFlow(graph[i].flows["out"], budget: &budget)
    }
    flush()
  }

  /// Dispatches a select (tap / pinch) on node `nodeIndex` to every matching
  /// `pointer/onSelect` trigger (a trigger matches its configured node or any descendant).
  public func dispatchSelect(nodeIndex: Int, hitPoint: SIMD3<Float>? = nil, meshName: String? = nil)
  {
    impulsePhysicsOnSelect(nodeIndex, hitPoint: hitPoint)
    dispatchPointer(
      ops: ["pointer/onSelect", "event/onSelect", "scene/onSelect"], nodeIndex: nodeIndex,
      hitPoint: hitPoint, meshName: meshName)
  }

  private static let hoverInOps: Set<String> = [
    "pointer/onHoverIn", "event/onHoverIn", "scene/onHoverIn",
  ]
  private static let hoverOutOps: Set<String> = [
    "pointer/onHoverOut", "event/onHoverOut", "scene/onHoverOut",
  ]

  /// Raw hover enter / exit on node `nodeIndex`: fires every matching `pointer/onHoverIn` /
  /// `pointer/onHoverOut` trigger unconditionally. Hosts tracking a single hovering pointer
  /// should prefer `setHoveredNode(_:)`.
  public func dispatchHover(nodeIndex: Int, hovered: Bool) {
    let ops = hovered ? Self.hoverInOps : Self.hoverOutOps
    dispatchPointer(ops: ops, nodeIndex: nodeIndex, hitPoint: nil, meshName: nil)
  }

  /// Whether the graph has any `pointer/onHoverIn|Out` trigger (hosts can skip hover picks).
  public var hasHoverTriggers: Bool {
    graph.contains { Self.hoverInOps.contains($0.op) || Self.hoverOutOps.contains($0.op) }
  }

  /// glTF node under the hovering pointer, or -1 (see `setHoveredNode(_:)`).
  public private(set) var hoveredNode = -1

  /// Moves the hovering pointer to glTF node `nodeIndex` (`-1` for none). Each hover trigger
  /// tracks whether the pointer is inside its target subtree and fires only when that changes
  /// (moving between two children of a targeted group fires nothing); untargeted triggers follow
  /// the hovered node itself. All `onHoverOut` triggers fire before any `onHoverIn`. Mirrors Web
  /// `InteractivityVM.setHoveredNode` and Android `XRLiveRuntimeSession.setHoveredNode`.
  public func setHoveredNode(_ nodeIndex: Int) {
    let next = nodeIndex >= 0 ? nodeIndex : -1
    let prev = hoveredNode
    guard prev != next else { return }
    hoveredNode = next
    startIfNeeded()
    var outs: [Int] = []
    var ins: [Int] = []
    for i in 0..<graph.count {
      let op = graph[i].op
      let isOut = Self.hoverOutOps.contains(op)
      guard isOut || Self.hoverInOps.contains(op) else { continue }
      guard let target = hoverTriggerTarget(i) else { continue }
      let before = hoverKey(target, prev)
      let after = hoverKey(target, next)
      if before == after { continue }
      if isOut, before != nil { outs.append(i) }
      if !isOut, after != nil { ins.append(i) }
    }
    for (i, h) in outs.map({ ($0, prev) }) + ins.map({ ($0, next) }) {
      setOut(i, "nodeIndex", .number(Double(h)))
      setOut(i, "meshIndex", .number(-1))
      var budget = 0
      followFlow(graph[i].flows["out"], budget: &budget)
    }
    flush()
  }

  /// Target of hover trigger `i`: `.some(nil)` when untargeted, `nil` when its evaluation aborted.
  private func hoverTriggerTarget(_ i: Int) -> Int?? {
    let node = graph[i]
    var target = node.config["nodeIndex"] ?? node.config["node"]
    if target == nil {
      var visited = Set<Int>()
      memo.removeAll(keepingCapacity: true)
      evalAborted = nil
      evalCount = 0
      target = readInput(i, "nodeIndex", nil, &visited)
      if evalAborted != nil {
        evalAborted = nil
        evalAborts += 1
        return nil
      }
    }
    guard let t = target else { return .some(nil) }
    let n = Self.jsNumber(t)
    if n.isNaN || n < 0 { return .some(nil) }
    guard let ti = Int(exactly: n.rounded(.towardZero)) else { return .some(-2) }
    return .some(ti)
  }

  /// Per-trigger hover key: the target if `h` is in its subtree, `h` if untargeted, else nil.
  private func hoverKey(_ target: Int?, _ h: Int) -> Int? {
    guard h >= 0 else { return nil }
    guard let t = target else { return h }
    return isAncestor(h, t) ? t : nil
  }

  /// Dispatches a custom event (`event/receive`) by id. Payload values are JSON-compatible
  /// (`Bool`, numbers, `String`, numeric arrays).
  public func sendEvent(_ id: String, payload: [String: Any] = [:]) {
    startIfNeeded()
    evalCount = 0
    var budget = 0
    receiveCustomEvent(
      .string(id), payload: Self.convertPayload(payload), budget: &budget, topLevel: true)
  }

  /// Dispatches a custom event (`event/receive`) by its index in the graph's `events`.
  public func sendEvent(index: Int, payload: [String: Any] = [:]) {
    startIfNeeded()
    evalCount = 0
    var budget = 0
    receiveCustomEvent(
      .number(Double(index)), payload: Self.convertPayload(payload), budget: &budget,
      topLevel: true)
  }

  /// Advances tweens, delays and `event/onTick` by `dt` seconds (clamped to 0.25 s), then
  /// steps lazy follow (`headPose` / `handPoses` in world space) and orbit traits.
  public func step(dt: Double, headPose: XRPose? = nil, handPoses: [XRHand: XRPose] = [:]) {
    if isLifecyclePaused { return }
    if dt.isFinite && dt > 0 && dt <= 0.25 {
      let ms = dt * 1000.0
      perfFrameTimeEmaMs = perfFrameTimeEmaMs == 0.0 ? ms : (perfFrameTimeEmaMs * 0.8 + ms * 0.2)
    }
    if !externalAnimationTransportControlled && dt.isFinite && dt > 0 && animationDuration > 0 {
      let next = animationCurrentTime + min(dt, 0.25) * animationTimeScale
      let wrapped = next.truncatingRemainder(dividingBy: animationDuration)
      animationCurrentTime = wrapped < 0 ? wrapped + animationDuration : wrapped
    }
    if dt.isFinite && dt > 0 && !animationBlend.layers.isEmpty {
      _ = animationBlend.step(dt: min(dt, 0.25))
    }
    if dt.isFinite && dt > 0 && !clampedAnimations.isEmpty {
      let clampedDt = min(dt, 0.25)
      for key in Array(clampedAnimations.keys) {
        guard var st = clampedAnimations[key], st.running else { continue }
        let stepAmt = clampedDt / max(1e-4, st.duration)
        if st.targetProgress > st.progress {
          st.progress = min(st.targetProgress, st.progress + stepAmt)
        } else if st.targetProgress < st.progress {
          st.progress = max(st.targetProgress, st.progress - stepAmt)
        }
        if abs(st.progress - st.targetProgress) <= 1e-6 {
          st.progress = st.targetProgress
          st.running = false
        }
        let eu: Double
        switch st.easing {
        case "easeInOut":
          eu = st.progress * st.progress * (3.0 - 2.0 * st.progress)
        case "easeOut":
          let inv = 1.0 - st.progress
          eu = 1.0 - inv * inv
        case "easeIn":
          eu = st.progress * st.progress
        default:
          eu = st.progress
        }
        st.evaluatedTime = eu * st.clipDuration
        clampedAnimations[key] = st
        delegate?.animationEvaluate(index: st.index, name: st.name, timeSec: st.evaluatedTime)
      }
    }
    startIfNeeded()
    evalCount = 0
    tick(dt)
    stepFollowAndOrbit(dt: dt, headPose: headPose, handPoses: handPoses)
    if hasAnimatedTsl && dt.isFinite && dt > 0 {
      let clampedDt = Float(min(dt, 0.25))
      tslElapsedSec = XRTslMaterialValidator.safeMod(
        tslElapsedSec + clampedDt, XRTslMaterialValidator.timePeriodSec)
      for mi in 0..<materials.count {
        guard let g = materials[mi].tslGraph, g.usesTime, var buf = materials[mi].tslBuffer else {
          continue
        }
        buf[64] = tslElapsedSec
        materials[mi].tslBuffer = buf
        applyTslEvaluation(at: mi, graph: g, buffer: buf)
      }
    }
    if !externalAnimationTransportControlled, let player = pointerAnimPlayer {
      // The session timeline already wraps at `animationDuration`; clamp (hold the last key)
      // rather than wrapping pointer tracks a second time at their own duration.
      player.apply(at: animationCurrentTime, sink: pointerAnimSink, loop: false)
    }
    flush()
  }

  /// Reads a whitelisted glTF pointer (`/nodes/{i}/translation`, ...). `nil` when rejected.
  public func readPointer(_ pointer: String) -> XRInteractivityValue? {
    guard let s = Self.parseSafePointer(pointer), !s.isEmpty else { return nil }
    if s[0] == "nodes" {
      guard s.count >= 3, let idx = Self.parseIndex(s[1], nodes.count) else { return nil }
      let n = nodes[idx]
      switch s[2] {
      case "translation" where s.count == 3:
        return .vector([n.translation.x, n.translation.y, n.translation.z])
      case "rotation" where s.count == 3:
        return .vector([n.rotation.x, n.rotation.y, n.rotation.z, n.rotation.w])
      case "scale" where s.count == 3:
        return .vector([n.scale.x, n.scale.y, n.scale.z])
      case "visible" where s.count == 3:
        return .bool(n.visible)
      case "extensions" where s.count == 5 && s[3] == "KHR_node_visibility" && s[4] == "visible":
        return .bool(n.visible)
      default:
        return nil
      }
    }
    if s[0] == "materials" {
      guard s.count >= 3, let idx = Self.parseIndex(s[1], materials.count) else { return nil }
      let m = materials[idx]
      if s[2] == "pbrMetallicRoughness" && s.count == 4 {
        switch s[3] {
        case "baseColorFactor":
          return .vector([m.baseColor.x, m.baseColor.y, m.baseColor.z, m.baseColor.w])
        case "metallicFactor": return .number(m.metallic)
        case "roughnessFactor": return .number(m.roughness)
        default: return nil
        }
      }
      if s[2] == "emissiveFactor" && s.count == 3 {
        let base = emissiveBase(idx)
        return .vector([base.x, base.y, base.z])
      }
      if s[2] == "extensions" && s.count == 5
        && s[3] == "KHR_materials_emissive_strength" && s[4] == "emissiveStrength"
      {
        return .number(Double(m.extensions.emissiveStrength))
      }
      if s[2] == "alphaCutoff" && s.count == 3 { return .number(m.alphaCutoff) }
    }
    return nil
  }

  /// Writes a whitelisted glTF pointer. Returns `false` when rejected. Changes are delivered
  /// to the delegate at the end of the current entry point (or on the next `step`).
  @discardableResult
  public func writePointer(_ pointer: String, _ value: XRInteractivityValue) -> Bool {
    guard let s = Self.parseSafePointer(pointer), !s.isEmpty else { return false }
    if s[0] == "nodes" {
      guard s.count >= 3, let idx = Self.parseIndex(s[1], nodes.count) else { return false }
      switch s[2] {
      case "translation" where s.count == 3, "scale" where s.count == 3:
        guard case .vector(let v) = value, v.count >= 3 else { return false }
        let d: Double = s[2] == "scale" ? 1 : 0
        let next = SIMD3<Double>(Self.fin(v[0], d), Self.fin(v[1], d), Self.fin(v[2], d))
        if s[2] == "scale" { nodes[idx].scale = next } else { nodes[idx].translation = next }
        dirtyTransforms.insert(idx)
        return true
      case "rotation" where s.count == 3:
        guard case .vector(let v) = value, v.count >= 4 else { return false }
        let q = Self.normalizedQuat([
          Self.fin(v[0], 0), Self.fin(v[1], 0), Self.fin(v[2], 0), Self.fin(v[3], 1),
        ])
        nodes[idx].rotation = SIMD4<Double>(q[0], q[1], q[2], q[3])
        dirtyTransforms.insert(idx)
        return true
      case "visible" where s.count == 3:
        setVisible(idx, Self.jsBool(value))
        return true
      case "extensions" where s.count == 5 && s[3] == "KHR_node_visibility" && s[4] == "visible":
        setVisible(idx, Self.jsBool(value))
        return true
      default:
        return false
      }
    }
    if s[0] == "materials" {
      guard s.count >= 3, let idx = Self.parseIndex(s[1], materials.count) else { return false }
      if s[2] == "pbrMetallicRoughness" && s.count == 4 {
        if s[3] == "baseColorFactor" {
          guard case .vector(let v) = value, v.count >= 3 else { return false }
          let a = v.count >= 4 ? Self.clamp01(Self.fin(v[3], 1)) : materials[idx].baseColor.w
          materials[idx].baseColor = SIMD4<Double>(
            Self.clamp01(Self.fin(v[0], 1)), Self.clamp01(Self.fin(v[1], 1)),
            Self.clamp01(Self.fin(v[2], 1)), a)
          dirtyMaterials.insert(idx)
          return true
        }
        if s[3] == "metallicFactor" || s[3] == "roughnessFactor" {
          let isMetal = s[3] == "metallicFactor"
          let v = Self.clamp01(Self.num(value, isMetal ? 0 : 0.5))
          if isMetal { materials[idx].metallic = v } else { materials[idx].roughness = v }
          dirtyMaterials.insert(idx)
          return true
        }
        return false
      }
      if s[2] == "emissiveFactor" && s.count == 3 {
        guard case .vector(let v) = value, v.count >= 3 else { return false }
        let base = SIMD3<Double>(
          max(0, Self.fin(v[0], 0)), max(0, Self.fin(v[1], 0)), max(0, Self.fin(v[2], 0)))
        pointerEmissiveBaseByMat[idx] = base
        let sVal = Double(materials[idx].extensions.emissiveStrength)
        materials[idx].emissive = base * sVal
        dirtyMaterials.insert(idx)
        return true
      }
      if s[2] == "extensions" && s.count == 5
        && s[3] == "KHR_materials_emissive_strength" && s[4] == "emissiveStrength"
      {
        let sVal = max(0.0, Self.num(value, 1.0))
        let base = emissiveBase(idx)
        pointerEmissiveBaseByMat[idx] = base
        materials[idx].emissive = base * sVal
        materials[idx].extensions.emissiveStrength = Float(sVal)
        dirtyMaterials.insert(idx)
        return true
      }
      if s[2] == "alphaCutoff" && s.count == 3 {
        materials[idx].alphaCutoff = Self.clamp01(Self.num(value, 0.5))
        dirtyMaterials.insert(idx)
        return true
      }
    }
    return false
  }

  private func setVisible(_ idx: Int, _ visible: Bool) {
    nodes[idx].visible = visible
    dirtyVisibility.insert(idx)
  }

  // MARK: Pointer safety

  /// Validates and splits an RFC 6901 JSON pointer, rejecting empty segments and
  /// prototype-pollution tokens (`__proto__`, `constructor`, `prototype`).
  public static func parseSafePointer(_ pointer: String) -> [String]? {
    guard pointer.hasPrefix("/"), pointer.utf8.count <= 1024 else { return nil }
    var segments: [String] = []
    for rawSub in pointer.dropFirst().split(
      separator: Character("/"), omittingEmptySubsequences: false)
    {
      let raw = String(rawSub)
      let seg = raw.replacingOccurrences(of: "~1", with: "/")
        .replacingOccurrences(of: "~0", with: "~")
      if seg.isEmpty || forbiddenSegments.contains(seg) || forbiddenSegments.contains(raw) {
        return nil
      }
      segments.append(seg)
    }
    return segments
  }

  /// Parses a decimal array index in `0..<max`.
  static func parseIndex(_ seg: String, _ max: Int) -> Int? {
    guard !seg.isEmpty, seg.utf8.allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }), let idx = Int(seg),
      idx >= 0, idx < max
    else { return nil }
    return idx
  }

  // MARK: JS-compatible coercions

  static func fin(_ v: Double, _ fallback: Double) -> Double { v.isFinite ? v : fallback }

  static func clamp01(_ v: Double) -> Double { max(0, min(1, v)) }

  /// `Number(v)`; `NaN` for `undefined`.
  static func jsNumber(_ v: Value?) -> Double {
    guard let v = v else { return .nan }
    switch v {
    case .bool(let b): return b ? 1 : 0
    case .number(let d): return d
    case .string(let s):
      let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
      if t.isEmpty { return 0 }
      return Double(t) ?? .nan
    case .vector(let a):
      if a.isEmpty { return 0 }
      return a.count == 1 ? a[0] : .nan
    }
  }

  /// `num(v, fb)`: finite `Number(v)` or `fallback`.
  static func num(_ v: Value?, _ fallback: Double = 0) -> Double {
    let n = jsNumber(v)
    return n.isFinite ? n : fallback
  }

  /// The VM's `bool(v)` coercion.
  static func jsBool(_ v: Value?) -> Bool {
    guard let v = v else { return false }
    switch v {
    case .bool(let b): return b
    case .number(let d): return d != 0 && !d.isNaN
    case .string(let s): return !s.isEmpty && s != "false"
    case .vector: return true
    }
  }

  private static func formatNumber(_ d: Double) -> String {
    if d.isNaN { return "NaN" }
    if d.isInfinite { return d > 0 ? "Infinity" : "-Infinity" }
    if d == d.rounded(.towardZero) && abs(d) < 1e15 { return String(Int64(d)) }
    return String(d)
  }

  /// `String(v)`.
  static func jsString(_ v: Value?) -> String {
    guard let v = v else { return "undefined" }
    switch v {
    case .bool(let b): return b ? "true" : "false"
    case .number(let d): return formatNumber(d)
    case .string(let s): return s
    case .vector(let a): return a.map { formatNumber($0) }.joined(separator: ",")
    }
  }

  static func valEq(_ a: Value?, _ b: Value?) -> Bool {
    switch (a, b) {
    case (.vector(let x)?, .vector(let y)?):
      return x.count == y.count && zip(x, y).allSatisfy { abs($0 - $1) <= 1e-6 }
    case (nil, nil): return true
    case (.bool(let x)?, .bool(let y)?): return x == y
    case (.number(let x)?, .number(let y)?): return x == y
    case (.string(let x)?, .string(let y)?): return x == y
    default: return false
    }
  }

  static func normalizedQuat(_ q: [Double]) -> [Double] {
    guard q.count >= 4 else { return [0, 0, 0, 1] }
    let x = fin(q[0], 0)
    let y = fin(q[1], 0)
    let z = fin(q[2], 0)
    let w = fin(q[3], 1)
    let l = (x * x + y * y + z * z + w * w).squareRoot()
    return (l > 1e-8 && l.isFinite) ? [x / l, y / l, z / l, w / l] : [0, 0, 0, 1]
  }

  static func applyBin(_ a: Value?, _ b: Value?, _ fn: (Double, Double) -> Double) -> Value {
    switch (a, b) {
    case (.vector(let x)?, .vector(let y)?):
      return .vector(zip(x, y).map { fn(fin($0, 0), fin($1, 0)) })
    case (.vector(let x)?, _):
      let nb = num(b)
      return .vector(x.map { fn(fin($0, 0), nb) })
    case (_, .vector(let y)?):
      let na = num(a)
      return .vector(y.map { fn(na, fin($0, 0)) })
    default:
      return .number(fn(num(a), num(b)))
    }
  }

  static func applyUn(_ a: Value?, _ fn: (Double) -> Double) -> Value {
    if case .vector(let x)? = a { return .vector(x.map { fn(fin($0, 0)) }) }
    return .number(fn(num(a)))
  }

  static func lerpVal(_ a: Value?, _ b: Value?, _ t: Double, quat: Bool) -> Value? {
    switch (a, b) {
    case (.number(let x)?, .number(let y)?):
      return .number(x + (y - x) * t)
    case (.vector(let x)?, .vector(let y)?):
      if quat && x.count == 4 && y.count == 4 {
        let qa = normalizedQuat(x)
        let qb = normalizedQuat(y)
        let r = simd_slerp(
          simd_quatd(ix: qa[0], iy: qa[1], iz: qa[2], r: qa[3]),
          simd_quatd(ix: qb[0], iy: qb[1], iz: qb[2], r: qb[3]), t)
        return .vector([r.imag.x, r.imag.y, r.imag.z, r.real])
      }
      return .vector(zip(x, y).map { $0 + ($1 - $0) * t })
    default:
      return t >= 0.5 ? b : a
    }
  }

  static func unaryMath(_ m: String) -> ((Double) -> Double)? {
    switch m {
    case "neg": return { -$0 }
    case "abs": return { abs($0) }
    case "sign": return { $0 > 0 ? 1 : ($0 < 0 ? -1 : $0) }
    case "floor": return { $0.rounded(.down) }
    case "ceil": return { $0.rounded(.up) }
    case "round": return { ($0 + 0.5).rounded(.down) }
    case "trunc": return { $0.rounded(.towardZero) }
    case "fract": return { $0 - $0.rounded(.down) }
    case "sqrt": return { Swift.max(0, $0).squareRoot() }
    case "cbrt": return { cbrt($0) }
    case "exp": return { exp($0) }
    case "log": return { $0 > 0 ? log($0) : 0 }
    case "sin": return { sin($0) }
    case "cos": return { cos($0) }
    case "tan": return { tan($0) }
    case "asin": return { asin(Swift.max(-1, Swift.min(1, $0))) }
    case "acos": return { acos(Swift.max(-1, Swift.min(1, $0))) }
    case "atan": return { atan($0) }
    case "rad": return { $0 * Double.pi / 180 }
    case "deg": return { $0 * 180 / Double.pi }
    case "saturate": return { Swift.max(0, Swift.min(1, $0)) }
    default: return nil
    }
  }

  static func binaryMath(_ m: String) -> ((Double, Double) -> Double)? {
    switch m {
    case "add": return { $0 + $1 }
    case "sub": return { $0 - $1 }
    case "mul": return { $0 * $1 }
    case "div": return { abs($1) < 1e-12 ? 0 : $0 / $1 }
    case "rem", "mod": return { abs($1) < 1e-12 ? 0 : $0.truncatingRemainder(dividingBy: $1) }
    case "min": return { Swift.min($0, $1) }
    case "max": return { Swift.max($0, $1) }
    case "pow": return { pow($0, $1) }
    case "atan2": return { atan2($0, $1) }
    default: return nil
    }
  }

  // MARK: VM internals

  private func setOut(_ idx: Int, _ sock: String, _ value: Value?) {
    if Self.forbiddenSegments.contains(sock) { return }
    if let value = value {
      outputs[idx, default: [:]][sock] = value
    } else {
      outputs[idx]?[sock] = nil
    }
  }

  private static func varKey(_ v: Value?) -> VarKey? {
    switch v {
    case .number(let d)?:
      return Int(exactly: d).map { VarKey.index($0) }
    case .string(let s)?:
      return forbiddenSegments.contains(s) ? nil : .name(s)
    case .vector(let a)? where a.count == 1:
      return Int(exactly: a[0]).map { VarKey.index($0) }
    default:
      return nil
    }
  }

  private func setVar(_ key: VarKey?, _ value: Value?) {
    guard let key = key else { return }
    if vars[key] == nil && vars.count >= Self.maxVariables * 2 { return }
    vars[key] = value
    if case .index(let i) = key, let alias = variableAliases[i] {
      vars[.name(alias)] = value
    }
  }

  private func resolveEventId(_ ev: Value?) -> String {
    switch ev {
    case .number(let d)?:
      if let i = Int(exactly: d), i >= 0, i < eventIds.count, let id = eventIds[i] { return id }
      return Self.jsString(ev)
    case .string(let s)?:
      if let i = Self.parseIndex(s, eventIds.count), let id = eventIds[i] { return id }
      return s
    default:
      return ""
    }
  }

  private func isAncestor(_ hit: Int, _ target: Int) -> Bool {
    var cur: Int? = hit
    var depth = 0
    while let c = cur, c >= 0, depth < 128 {
      if c == target { return true }
      cur = parentOf[c]
      depth += 1
    }
    return false
  }

  private func cancelTween(_ key: String) {
    tweens.removeAll { $0.key == key }
  }

  private func addTween(_ tween: Tween) {
    cancelTween(tween.key)
    if tweens.count >= Self.maxActiveTweens { tweens.removeFirst() }
    tweens.append(tween)
  }

  private func readInput(
    _ nodeIdx: Int, _ sock: String, _ fallback: Value?, _ visited: inout Set<Int>
  )
    -> Value?
  {
    guard nodeIdx >= 0, nodeIdx < graph.count, let b = graph[nodeIdx].values[sock] else {
      return fallback
    }
    switch b {
    case .literal(let v):
      return v
    case .link(let node, let socket):
      return evalSocket(node, socket, &visited)
    }
  }

  /// Resolves the node's `pointer` configuration, substituting `{param}` templates from
  /// input sockets. `visited` is the caller's evaluation path so a template input that links
  /// back to this node terminates instead of recursing.
  private func resolvePointer(_ nodeIdx: Int, _ visited: inout Set<Int>) -> String? {
    guard nodeIdx >= 0, nodeIdx < graph.count,
      case .string(let raw)? = graph[nodeIdx].config["pointer"], raw.hasPrefix("/")
    else { return nil }
    var result = ""
    var i = raw.startIndex
    while i < raw.endIndex {
      let ch = raw[i]
      if ch == "{", let close = raw[i...].firstIndex(of: "}") {
        let name = String(raw[raw.index(after: i)..<close])
        let isIdent =
          !name.isEmpty
          && name.unicodeScalars.allSatisfy { s in
            let v = s.value
            return (v >= 0x30 && v <= 0x39) || (v >= 0x41 && v <= 0x5A)
              || (v >= 0x61 && v <= 0x7A) || v == 0x5F
          }
        if isIdent {
          let v = readInput(nodeIdx, name, nil, &visited) ?? graph[nodeIdx].config[name]
          let t = Self.jsNumber(v).rounded(.towardZero)
          if t.isFinite, t >= 0, t <= 9_007_199_254_740_991, let iv = Int(exactly: t) {
            result += String(iv)
          } else {
            result += "-1"
          }
          i = raw.index(after: close)
          continue
        }
      }
      result.append(ch)
      i = raw.index(after: i)
    }
    return Self.parseSafePointer(result) != nil ? result : nil
  }

  /// Evaluates output `sock` of value node `nodeIdx`, memoized per flow-node execution. A cap
  /// (`maxEvalDepth`, `maxEvaluationsPerInvocation`) or value cycle sets `evalAborted`, which
  /// aborts the executing flow node; cap failures are never memoized.
  private func evalSocket(_ nodeIdx: Int, _ sock: String, _ visited: inout Set<Int>) -> Value? {
    if evalAborted != nil { return nil }
    guard nodeIdx >= 0, nodeIdx < graph.count else { return nil }
    let op = graph[nodeIdx].op
    if op.hasPrefix("event/") || op.hasPrefix("pointer/on") || op.hasPrefix("scene/on")
      || op.hasPrefix("flow/") || op.hasPrefix("customEvent/")
    {
      return outputs[nodeIdx]?[sock]
    }
    let key = "\(nodeIdx):\(sock)"
    // Missing results (`nil`) are memoized too (Web / Android parity).
    if let cached = memo[key] { return cached }
    if visited.contains(nodeIdx) {
      evalAborted = "value cycle"
      return nil
    }
    if visited.count >= Self.maxEvalDepth {
      evalAborted = "MAX_EVAL_DEPTH"
      return nil
    }
    evalCount += 1
    if evalCount > Self.maxEvaluationsPerInvocation {
      evalAborted = "MAX_EVALS_PER_INVOCATION"
      return nil
    }
    visited.insert(nodeIdx)
    let result = evalNode(nodeIdx, sock, &visited)
    visited.remove(nodeIdx)
    if evalAborted != nil { return nil }
    memo.updateValue(result, forKey: key)
    return result
  }

  private func evalNode(_ nodeIdx: Int, _ sock: String, _ visited: inout Set<Int>) -> Value? {
    let node = graph[nodeIdx]
    let op = node.op
    func inp(_ name: String, _ fb: Value? = .number(0)) -> Value? {
      readInput(nodeIdx, name, fb, &visited)
    }

    if op == "variable/get" {
      return vars[Self.varKey(node.config["variable"] ?? node.config["id"]) ?? .index(-1)]
    }
    if op == "pointer/get" {
      guard let p = resolvePointer(nodeIdx, &visited) else { return nil }
      return readPointer(p)
    }
    if op.hasPrefix("math/") {
      let m = String(op.dropFirst(5))
      if let f = Self.unaryMath(m) { return Self.applyUn(inp("a"), f) }
      if let f = Self.binaryMath(m) {
        let dB: Double = ["mul", "div", "rem", "mod", "pow"].contains(m) ? 1 : 0
        let a = inp("a", .number(m == "mul" ? 1 : 0))
        let b = inp("b", .number(dB))
        return Self.applyBin(a, b, f)
      }
      return evalMath(m, nodeIdx: nodeIdx, sock: sock, visited: &visited)
    }
    switch op {
    case "type/boolToInt", "type/boolToFloat":
      return .number(Self.jsBool(inp("a", .bool(false))) ? 1 : 0)
    case "type/intToBool", "type/floatToBool":
      return .bool(Self.num(inp("a", .number(0))) != 0)
    case "type/intToFloat":
      return .number(Self.num(inp("a", .number(0))))
    case "type/floatToInt":
      return .number(Self.num(inp("a", .number(0))).rounded(.towardZero))
    default:
      return nil
    }
  }

  private func evalMath(_ m: String, nodeIdx: Int, sock: String, visited: inout Set<Int>)
    -> Value?
  {
    func inp(_ name: String, _ fb: Value?) -> Value? {
      readInput(nodeIdx, name, fb, &visited)
    }
    func zero(_ x: Double) -> Double { x.isNaN ? 0 : x }
    func at(_ a: [Double], _ i: Int) -> Double { i < a.count ? zero(a[i]) : 0 }
    switch m {
    case "pi": return .number(Double.pi)
    case "e": return .number(exp(1.0))
    case "random": return .number(Double.random(in: 0..<1))
    case "clamp":
      let lo = Self.applyBin(
        inp("a", .number(0)), inp("b", inp("min", .number(0))), { Swift.max($0, $1) })
      return Self.applyBin(lo, inp("c", inp("max", .number(1))), { Swift.min($0, $1) })
    case "mix", "quatSlerp":
      let t = Self.num(inp("c", inp("t", .number(0.5))), 0.5)
      return Self.lerpVal(inp("a", .number(0)), inp("b", .number(1)), t, quat: m == "quatSlerp")
    case "dot":
      let a = inp("a", .number(0))
      let b = inp("b", .number(0))
      if case .vector(let x)? = a, case .vector(let y)? = b {
        var s = 0.0
        for i in 0..<x.count { s += zero(x[i]) * at(y, i) }
        return .number(s)
      }
      return .number(Self.num(a) * Self.num(b))
    case "cross":
      let a = inp("a", .vector([0, 0, 0]))
      let b = inp("b", .vector([0, 0, 0]))
      guard case .vector(let x)? = a, case .vector(let y)? = b else { return .vector([0, 0, 0]) }
      return .vector([
        at(x, 1) * at(y, 2) - at(x, 2) * at(y, 1),
        at(x, 2) * at(y, 0) - at(x, 0) * at(y, 2),
        at(x, 0) * at(y, 1) - at(x, 1) * at(y, 0),
      ])
    case "length":
      let a = inp("a", .number(0))
      if case .vector(let x)? = a { return .number(x.reduce(0) { $0 + $1 * $1 }.squareRoot()) }
      return .number(abs(Self.num(a)))
    case "distance":
      let a = inp("a", .number(0))
      let b = inp("b", .number(0))
      if case .vector(let x)? = a, case .vector(let y)? = b {
        var s = 0.0
        for i in 0..<x.count {
          let d = zero(x[i]) - at(y, i)
          s += d * d
        }
        return .number(s.squareRoot())
      }
      return .number(abs(Self.num(a) - Self.num(b)))
    case "normalize":
      let a = inp("a", .number(0))
      guard case .vector(let x)? = a else { return .number(Self.num(a) >= 0 ? 1 : -1) }
      let l = x.reduce(0) { $0 + $1 * $1 }.squareRoot()
      return .vector(l > 1e-8 ? x.map { $0 / l } : x.map { _ in 0.0 })
    case "quatFromAxisAngle":
      // Spec sockets are `axis` / `angle`; `a` / `b` are legacy aliases.
      let axRaw = inp("axis", inp("a", .vector([0, 1, 0])))
      let angle = Self.num(inp("angle", inp("b", .number(0))), 0)
      let ax: Double
      let ay: Double
      let az: Double
      if case .vector(let v)? = axRaw, v.count >= 3 {
        ax = Self.fin(v[0], 0)
        ay = Self.fin(v[1], 1)
        az = Self.fin(v[2], 0)
      } else {
        ax = 0
        ay = 1
        az = 0
      }
      let l = (ax * ax + ay * ay + az * az).squareRoot()
      if l <= 1e-8 { return .vector([0, 0, 0, 1]) }
      let half = angle * 0.5
      let s = sin(half) / l
      return .vector([ax * s, ay * s, az * s, cos(half)])
    case "quatMul":
      let a = inp("a", .vector([0, 0, 0, 1]))
      let b = inp("b", .vector([0, 0, 0, 1]))
      var ax = 0.0, ay = 0.0, az = 0.0, aw = 1.0
      var bx = 0.0, by = 0.0, bz = 0.0, bw = 1.0
      if case .vector(let v)? = a, v.count >= 4 {
        ax = Self.fin(v[0], 0)
        ay = Self.fin(v[1], 0)
        az = Self.fin(v[2], 0)
        aw = Self.fin(v[3], 1)
      }
      if case .vector(let v)? = b, v.count >= 4 {
        bx = Self.fin(v[0], 0)
        by = Self.fin(v[1], 0)
        bz = Self.fin(v[2], 0)
        bw = Self.fin(v[3], 1)
      }
      let qx = aw * bx + ax * bw + ay * bz - az * by
      let qy = aw * by - ax * bz + ay * bw + az * bx
      let qz = aw * bz + ax * by - ay * bx + az * bw
      let qw = aw * bw - ax * bx - ay * by - az * bz
      let l = (qx * qx + qy * qy + qz * qz + qw * qw).squareRoot()
      return .vector(l > 1e-8 ? [qx / l, qy / l, qz / l, qw / l] : [0, 0, 0, 1])
    case "eq": return .bool(Self.valEq(inp("a", .number(0)), inp("b", .number(0))))
    case "ne": return .bool(!Self.valEq(inp("a", .number(0)), inp("b", .number(0))))
    case "lt": return .bool(Self.num(inp("a", .number(0))) < Self.num(inp("b", .number(0))))
    case "le": return .bool(Self.num(inp("a", .number(0))) <= Self.num(inp("b", .number(0))))
    case "gt": return .bool(Self.num(inp("a", .number(0))) > Self.num(inp("b", .number(0))))
    case "ge": return .bool(Self.num(inp("a", .number(0))) >= Self.num(inp("b", .number(0))))
    case "isNaN": return .bool(Self.jsNumber(inp("a", .number(0))).isNaN)
    case "isInf": return .bool(Self.jsNumber(inp("a", .number(0))).isInfinite)
    case "and":
      return .bool(Self.jsBool(inp("a", .bool(false))) && Self.jsBool(inp("b", .bool(false))))
    case "or":
      return .bool(Self.jsBool(inp("a", .bool(false))) || Self.jsBool(inp("b", .bool(false))))
    case "xor":
      return .bool(Self.jsBool(inp("a", .bool(false))) != Self.jsBool(inp("b", .bool(false))))
    case "not": return .bool(!Self.jsBool(inp("a", .bool(false))))
    case "select":
      return Self.jsBool(inp("condition", .bool(false)))
        ? inp("a", .number(0)) : inp("b", .number(0))
    default:
      if m.hasPrefix("combine") {
        let digit = m.dropFirst(7).first.flatMap { Int(String($0)) } ?? 0
        let n = digit > 0 ? digit : 2
        var out: [Double] = []
        for key in ["a", "b", "c", "d"].prefix(n) {
          out.append(Self.num(inp(key, .number(0))))
        }
        return .vector(out)
      }
      if m.hasPrefix("extract") {
        guard case .vector(let v)? = inp("a", .number(0)) else { return .number(0) }
        let idx: Int
        switch sock {
        case "0", "x": idx = 0
        case "1", "y": idx = 1
        case "2", "z": idx = 2
        default: idx = 3
        }
        return .number(idx < v.count ? v[idx] : 0)
      }
      return nil
    }
  }

  private static func sortedSequenceKeys(_ keys: [String]) -> [String] {
    let numeric = keys.compactMap { k -> (Double, String)? in
      guard let d = Double(k), d.isFinite else { return nil }
      return (d, k)
    }
    let numericKeys = Set(numeric.map { $0.1 })
    let sortedNumeric = numeric.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }.map { $0.1 }
    let rest = keys.filter { !numericKeys.contains($0) }.sorted()
    return sortedNumeric + rest
  }

  private func followFlow(_ start: FlowTarget?, budget: inout Int) {
    guard let start = start else { return }
    // Bounds native stack depth for nested `flow/for` bodies and `event/send` chains; a
    // rejected nesting still costs a step so loops around it stay within the budget.
    guard flowDepth < Self.maxFlowDepth else {
      budget += 1
      return
    }
    // Every top-level flow entry (fresh budget) also gets a fresh evaluation budget.
    if budget == 0 { evalCount = 0 }
    flowDepth += 1
    defer { flowDepth -= 1 }
    // Depth-first (spec `flow/sequence`: each output's subgraph completes before the next
    // output fires): a LIFO stack where each node's output flows are pushed in reverse order.
    var stack: [FlowTarget] = [start]
    while let cur = stack.popLast(), budget < Self.maxStepsPerInvocation {
      budget += 1
      guard cur.node >= 0, cur.node < graph.count else { continue }
      let nodeIdx = cur.node
      let node = graph[nodeIdx]
      let inSock = cur.socket ?? "in"
      // Spec: output value sockets are retained only until a flow node executes.
      memo.removeAll(keepingCapacity: true)
      evalAborted = nil
      var pending: [FlowTarget] = []
      func inp(_ name: String, _ fb: Value? = nil) throws -> Value? {
        var visited = Set<Int>()
        let v = readInput(nodeIdx, name, fb, &visited)
        if let reason = evalAborted { throw EvalAbort(reason: reason) }
        return v
      }
      func resolvePtr() throws -> String? {
        var visited = Set<Int>()
        let p = resolvePointer(nodeIdx, &visited)
        if let reason = evalAborted { throw EvalAbort(reason: reason) }
        return p
      }
      func push(_ target: FlowTarget?) {
        if let t = target { pending.append(t) }
      }
      func pushOut(_ sock: String = "out") { push(node.flows[sock]) }
      func cfgNum(_ key: String) -> Value? { node.config[key] }

      do {
      switch node.op {
      case "flow/branch":
        try pushOut(Self.jsBool(inp("condition", .bool(false))) ? "true" : "false")
      case "flow/sequence":
        for k in Self.sortedSequenceKeys(Array(node.flows.keys)) { pushOut(k) }
      case "flow/switch":
        let sel = try inp("selection", inp("value", .number(0)))
        push(node.flows[Self.jsString(sel)] ?? node.flows["default"])
      case "flow/for":
        let sIdx = try Self.num(inp("startIndex", .number(0))).rounded(.towardZero)
        let eIdx = try Self.num(inp("endIndex", .number(0))).rounded(.towardZero)
        let stp = try max(1, Self.num(inp("step", .number(1)), 1).rounded(.towardZero))
        if let body = node.flows["body"], eIdx > sIdx, forDepth < Self.maxForDepth {
          forDepth += 1
          defer { forDepth -= 1 }
          let maxIt = min(((eIdx - sIdx) / stp).rounded(.up), Double(Self.maxStepsPerInvocation))
          var it = 0.0
          while it < maxIt && budget < Self.maxStepsPerInvocation {
            setOut(nodeIdx, "index", .number(sIdx + it * stp))
            followFlow(body, budget: &budget)
            it += 1
          }
        }
        push(node.flows["completed"] ?? node.flows["out"])
      case "flow/doN":
        // Read `n` before any write so an aborted evaluation has no side effects.
        var maxC = 0.0
        if inSock != "reset" {
          let fb = cfgNum("stopIterations") ?? cfgNum("n") ?? .number(1)
          maxC = try Self.num(inp("n", fb), 1).rounded(.towardZero)
        }
        let c = inSock == "reset" ? 0 : (doNCounts[nodeIdx] ?? 0) + 1
        doNCounts[nodeIdx] = c
        setOut(nodeIdx, "currentCount", .number(Double(c)))
        setOut(nodeIdx, "count", .number(Double(c)))
        if inSock != "reset" && Double(c) <= maxC { pushOut() }
      case "flow/multiGate":
        if inSock == "reset" {
          multiGates[nodeIdx] = 0
          break
        }
        let keys = node.flows.keys.sorted()
        if keys.isEmpty { break }
        let idx =
          Self.jsBool(cfgNum("isRandom"))
          ? Int.random(in: 0..<keys.count) : (multiGates[nodeIdx] ?? 0)
        if idx < keys.count {
          pushOut(keys[idx])
          let loop = cfgNum("isLoop") != .bool(false)
          multiGates[nodeIdx] = loop ? (idx + 1) % keys.count : idx + 1
        }
      case "flow/waitAll":
        if inSock == "reset" {
          waitAll[nodeIdx] = nil
          break
        }
        var set = waitAll[nodeIdx] ?? []
        set.insert(inSock)
        let raw = Self.jsNumber(cfgNum("inputFlows") ?? .number(2)).rounded(.towardZero)
        let needed = (raw.isFinite && raw != 0) ? max(1, Int(max(-1e9, min(1e9, raw)))) : 2
        if set.count >= needed {
          set.removeAll()
          pushOut("out")
          pushOut("completed")
        }
        waitAll[nodeIdx] = set
      case "flow/throttle":
        if inSock == "reset" {
          throttles[nodeIdx] = nil
          break
        }
        let dur = try max(0, Self.num(inp("duration", .number(0))))
        if let last = throttles[nodeIdx], elapsed - last < dur {
          setOut(nodeIdx, "lastRemainingTime", .number(max(0, dur - (elapsed - last))))
        } else {
          throttles[nodeIdx] = elapsed
          setOut(nodeIdx, "lastRemainingTime", .number(0))
          pushOut()
        }
      case "flow/delay", "flow/setDelay":
        if inSock == "cancel" {
          delays.removeAll { $0.nodeIndex == nodeIdx }
          setOut(nodeIdx, "lastDelayIndex", .number(-1))
          break
        }
        let dur = try max(0, Self.num(inp("duration", cfgNum("duration") ?? .number(0))))
        let done = node.flows["done"] ?? node.flows["out"]
        if dur <= 0 {
          setOut(nodeIdx, "lastDelayIndex", .number(-1))
          push(done)
          break
        }
        if delays.count >= Self.maxActiveDelays { delays.removeFirst() }
        let id = nextDelayId
        nextDelayId += 1
        setOut(nodeIdx, "lastDelayIndex", .number(Double(id)))
        delays.append(Delay(id: id, nodeIndex: nodeIdx, remaining: dur, done: done))
        if node.op == "flow/setDelay" && node.flows["out"] != nil && node.flows["done"] != nil {
          pushOut("out")
        }
      case "flow/cancelDelay":
        let dIdx = try Self.num(inp("delayIndex", .number(-1)), -1).rounded(.towardZero)
        if dIdx < 0 {
          delays.removeAll()
        } else {
          delays.removeAll { Double($0.id) == dIdx }
        }
        pushOut()
      case "variable/set":
        try setVar(Self.varKey(cfgNum("variable") ?? cfgNum("id")), inp("value"))
        pushOut()
      case "variable/interpolate":
        let key = Self.varKey(cfgNum("variable") ?? cfgNum("id"))
        let target = try inp("value", inp("target"))
        let dur = try max(0, Self.num(inp("duration", cfgNum("duration") ?? .number(0.3)), 0.3))
        if let key = key, let target = target {
          try addTween(
            Tween(
              key: "var:\(key)", pointer: nil, varKey: key,
              from: inp("from") ?? vars[key] ?? .number(0), to: target, duration: dur,
              elapsed: 0, quat: false, linear: cfgNum("easing") == .string("linear"),
              done: node.flows["done"]))
        }
        pushOut()
      case "pointer/set":
        let val = try inp("value")
        if let ptr = try resolvePtr(), let val = val {
          cancelTween("ptr:" + ptr)
          writePointer(ptr, val)
        }
        pushOut()
      case "pointer/interpolate":
        let target = try inp("value", inp("target"))
        let dur = try max(0, Self.num(inp("duration", cfgNum("duration") ?? .number(0.3)), 0.3))
        if let ptr = try resolvePtr(), let target = target,
          let current = try inp("from") ?? readPointer(ptr)
        {
          if dur <= 0 {
            writePointer(ptr, target)
            // Spec: `out` fires when started, `done` on completion.
            pushOut()
            pushOut("done")
            break
          } else {
            addTween(
              Tween(
                key: "ptr:" + ptr, pointer: ptr, varKey: nil, from: current, to: target,
                duration: dur, elapsed: 0, quat: ptr.hasSuffix("/rotation"),
                linear: cfgNum("easing") == .string("linear"), done: node.flows["done"]))
          }
        }
        pushOut()
      case "animation/start":
        let ref = try inp("animation") ?? cfgNum("animation") ?? cfgNum("clipName")
        var index: Int?
        var name: String?
        switch ref {
        case .number(let d)?:
          if let i = Int(exactly: d), i >= 0 {
            index = i
            if i < animationNames.count { name = animationNames[i] }
          }
        case .string(let s)?:
          name = s
          if let found = animationNames.firstIndex(where: { $0 == s }) { index = found }
        default:
          break
        }
        let clipDur: Double
        if let idx = index, idx >= 0, idx < animationClipDurations.count, animationClipDurations[idx] > 0 {
          clipDur = animationClipDurations[idx]
          setAnimationDuration(clipDur)
        } else {
          clipDur = animationDuration > 0 ? animationDuration : 1.0
        }
        let isClamp: Bool
        if case .bool(true)? = cfgNum("clamp") {
          isClamp = true
        } else if case .bool(true)? = try inp("clamp") {
          isClamp = true
        } else {
          isClamp = false
        }
        if isClamp {
          let speedVal: Double
          if case .number(let s)? = try inp("speed"), s.isFinite {
            speedVal = s
          } else if case .number(let s)? = cfgNum("speed"), s.isFinite {
            speedVal = s
          } else {
            speedVal = 1.0
          }
          let durOverride: Double?
          if case .number(let d)? = try inp("duration"), d.isFinite, d > 0 {
            durOverride = d
          } else if case .number(let d)? = cfgNum("duration"), d.isFinite, d > 0 {
            durOverride = d
          } else {
            durOverride = nil
          }
          let easing: String
          if case .string(let e)? = cfgNum("easing"), !e.isEmpty {
            easing = e
          } else {
            easing = "linear"
          }
          let dir = speedVal < 0 ? -1.0 : 1.0
          let speedMag = max(1e-4, abs(speedVal))
          let durSec = max(1e-4, durOverride ?? (clipDur / speedMag))
          if let idx = index, idx >= 0 {
            let key = name ?? "#\(idx)"
            if var existing = clampedAnimations[key] {
              existing.targetProgress = dir > 0 ? 1.0 : 0.0
              existing.duration = durSec
              existing.easing = easing
              existing.running = true
              clampedAnimations[key] = existing
            } else {
              let startU = dir < 0 ? 1.0 : 0.0
              clampedAnimations[key] = XRLiveClampedAnimationState(
                index: idx,
                name: key,
                progress: startU,
                targetProgress: dir > 0 ? 1.0 : 0.0,
                duration: durSec,
                clipDuration: clipDur,
                easing: easing,
                running: true,
                evaluatedTime: startU * clipDur)
            }
            if let st = clampedAnimations[key] {
              delegate?.animationEvaluate(index: st.index, name: st.name, timeSec: st.evaluatedTime)
            }
          } else if animationNames.isEmpty, let n = name {
            if var existing = clampedAnimations[n] {
              existing.targetProgress = dir > 0 ? 1.0 : 0.0
              existing.duration = durSec
              existing.easing = easing
              existing.running = true
              clampedAnimations[n] = existing
            } else {
              let startU = dir < 0 ? 1.0 : 0.0
              clampedAnimations[n] = XRLiveClampedAnimationState(
                index: nil,
                name: n,
                progress: startU,
                targetProgress: dir > 0 ? 1.0 : 0.0,
                duration: durSec,
                clipDuration: clipDur,
                easing: easing,
                running: true,
                evaluatedTime: startU * clipDur)
            }
            if let st = clampedAnimations[n] {
              delegate?.animationEvaluate(index: st.index, name: st.name, timeSec: st.evaluatedTime)
            }
          }
        } else {
          let key = name ?? (index.map { "#\($0)" } ?? "__default__")
          clampedAnimations.removeValue(forKey: key)
          delegate?.animationStart(index: index, name: name)
        }
        pushOut()
      case "animation/stop", "animation/resetAt":
        let hadClamped = !clampedAnimations.isEmpty
        for key in Array(clampedAnimations.keys) {
          if var st = clampedAnimations[key] {
            st.running = false
            if node.op == "animation/resetAt" {
              let t: Double
              if case .number(let n)? = try inp("time"), n.isFinite {
                t = max(0.0, n)
              } else {
                t = 0.0
              }
              st.progress = max(0.0, min(1.0, t / max(1e-4, st.clipDuration)))
              st.evaluatedTime = t
              delegate?.animationEvaluate(index: st.index, name: st.name, timeSec: t)
            }
            clampedAnimations[key] = st
          }
        }
        if node.op == "animation/stop" || !hadClamped {
          delegate?.animationStop()
        }
        pushOut()
      case "event/send", "customEvent/send":
        let id = resolveEventId(cfgNum("event") ?? cfgNum("id"))
        var payload: [String: Value] = [:]
        for k in node.valueKeys where !Self.forbiddenSegments.contains(k) {
          if let v = try inp(k) { payload[k] = v }
        }
        if !id.isEmpty {
          delegate?.interactivityEvent(id: id, payloadJSON: Self.payloadJSON(payload))
          receiveCustomEvent(.string(id), payload: payload, budget: &budget)
        }
        pushOut()
      default:
        pushOut()
      }
      } catch {
        // A value cap / cycle aborts the flow node: no side effects, no output flows.
        pending.removeAll()
        evalAborts += 1
      }
      // Never stack more work than the remaining step budget can run. Keep the *first* `room`
      // outputs (activation order, like the Rust sim), pushed in reverse so output 0 runs first.
      let room = max(0, Self.maxStepsPerInvocation - budget - stack.count)
      for t in pending.prefix(room).reversed() {
        stack.append(t)
      }
    }
  }

  private func selectNodes() -> [Int] {
    (opIndex["pointer/onSelect"] ?? []) + (opIndex["event/onSelect"] ?? [])
      + (opIndex["scene/onSelect"] ?? [])
  }

  private func triggerMatches(graphIndex i: Int, hitNode: Int, meshName: String?) -> Bool {
    let node = graph[i]
    if case .string(let mesh)? = node.config["meshName"], !mesh.isEmpty {
      return meshName == mesh
    }
    var visited = Set<Int>()
    memo.removeAll(keepingCapacity: true)
    evalAborted = nil
    var target = node.config["nodeIndex"] ?? node.config["node"]
    if target == nil {
      // Each trigger's target evaluation has its own budget (Web / Android parity).
      evalCount = 0
      target = readInput(i, "nodeIndex", nil, &visited)
    }
    if evalAborted != nil {
      // A cap hit while resolving the trigger target: the trigger does not fire.
      evalAborted = nil
      evalAborts += 1
      return false
    }
    guard let t = target else { return true }
    let n = Self.jsNumber(t)
    if n.isNaN || n < 0 { return true }
    guard let ti = Int(exactly: n.rounded(.towardZero)) else { return false }
    return isAncestor(hitNode, ti)
  }

  private func startIfNeeded() {
    if !started { start() }
  }

  private func dispatchPointer(
    ops: Set<String>, nodeIndex: Int, hitPoint: SIMD3<Float>?, meshName: String?
  ) {
    startIfNeeded()
    evalCount = 0
    let indices = ops.flatMap { opIndex[$0] ?? [] }.sorted()
    for i in indices where triggerMatches(graphIndex: i, hitNode: nodeIndex, meshName: meshName) {
      setOut(i, "nodeIndex", .number(Double(nodeIndex)))
      setOut(i, "meshIndex", .number(-1))
      if let p = hitPoint {
        let pt = Value.vector([Double(p.x), Double(p.y), Double(p.z)])
        setOut(i, "hitPoint", pt)
        setOut(i, "point", pt)
        setOut(i, "intersectionPoint", pt)
      }
      var budget = 0
      followFlow(graph[i].flows["out"], budget: &budget)
    }
    flush()
  }

  /// Runs matching `event/receive` triggers, charging steps to the caller's `budget` so
  /// nested `event/send` chains share one `maxStepsPerInvocation` budget.
  private func receiveCustomEvent(
    _ ev: Value, payload: [String: Value], budget: inout Int, topLevel: Bool = false
  ) {
    guard eventDepth < Self.maxEventNestingDepth else { return }
    eventDepth += 1
    defer { eventDepth -= 1 }
    let targetId = resolveEventId(ev)
    let evString = Self.jsString(ev)
    let indices = ((opIndex["event/receive"] ?? []) + (opIndex["customEvent/receive"] ?? []))
      .sorted()
    for i in indices {
      let cfgEv = graph[i].config["event"] ?? graph[i].config["id"]
      if resolveEventId(cfgEv) != targetId && Self.jsString(cfgEv) != evString { continue }
      for (k, v) in payload where !Self.forbiddenSegments.contains(k) {
        setOut(i, k, v)
      }
      if topLevel {
        // Each top-level receiver is its own flow entry with a fresh budget.
        var fresh = 0
        followFlow(graph[i].flows["out"], budget: &fresh)
      } else {
        followFlow(graph[i].flows["out"], budget: &budget)
      }
    }
    flush()
  }

  private func tick(_ dt: Double) {
    guard dt.isFinite, dt >= 0 else { return }
    // Only the per-tick delta (integration, tweens, delays) is clamped; elapsed time tracks the
    // real clock (THREE.Clock parity, no drift after hitches).
    let d = min(dt, 0.25)
    elapsed += dt
    for i in opIndex["event/onTick"] ?? [] {
      // Spec sockets plus legacy aliases.
      setOut(i, "timeSinceLastTick", .number(d))
      setOut(i, "timeSinceStart", .number(elapsed))
      setOut(i, "timeDelta", .number(d))
      setOut(i, "deltaTime", .number(d))
      setOut(i, "dt", .number(d))
      setOut(i, "timeElapsed", .number(elapsed))
      setOut(i, "elapsedTime", .number(elapsed))
      evalCount = 0
      var budget = 0
      followFlow(graph[i].flows["out"], budget: &budget)
    }
    var doneFlows: [FlowTarget] = []
    var i = tweens.count - 1
    while i >= 0 {
      if i < tweens.count {
        tweens[i].elapsed += d
        let tw = tweens[i]
        let rt = tw.duration > 1e-6 ? Self.clamp01(tw.elapsed / tw.duration) : 1
        let et = tw.linear ? rt : rt * rt * (3 - 2 * rt)
        if let cur = Self.lerpVal(tw.from, tw.to, et, quat: tw.quat) {
          if let ptr = tw.pointer {
            writePointer(ptr, cur)
          } else if let key = tw.varKey {
            setVar(key, cur)
          }
        }
        if rt >= 1 {
          tweens.remove(at: i)
          if let done = tw.done { doneFlows.append(done) }
        }
      }
      i -= 1
    }
    var j = delays.count - 1
    while j >= 0 {
      delays[j].remaining -= d
      if delays[j].remaining <= 0 {
        let dl = delays.remove(at: j)
        if let done = dl.done { doneFlows.append(done) }
      }
      j -= 1
    }
    for f in doneFlows {
      var budget = 0
      followFlow(f, budget: &budget)
    }
  }

  // MARK: Lazy follow and orbit

  private static func transform(of n: NodeState) -> XRNodeTransform {
    XRNodeTransform(
      translation: SIMD3<Float>(
        Float(n.translation.x), Float(n.translation.y), Float(n.translation.z)),
      rotation: simd_quatf(
        ix: Float(n.rotation.x), iy: Float(n.rotation.y), iz: Float(n.rotation.z),
        r: Float(n.rotation.w)),
      scale: SIMD3<Float>(Float(n.scale.x), Float(n.scale.y), Float(n.scale.z))
    )
  }

  /// Scene-space matrix of node `index` (`parents × local`, excluding `rootTransform`).
  public func sceneMatrix(of index: Int) -> simd_float4x4 {
    guard index >= 0, index < nodes.count else { return matrix_identity_float4x4 }
    var m = Self.transform(of: nodes[index]).matrix
    var cur = parentOf[index]
    var depth = 0
    while let c = cur, c >= 0, c < nodes.count, c != index, depth < 128 {
      m = Self.transform(of: nodes[c]).matrix * m
      cur = parentOf[c]
      depth += 1
    }
    return m
  }

  /// World matrix of node `index` (`rootTransform × parents × local`).
  public func worldMatrix(of index: Int) -> simd_float4x4 {
    guard index >= 0, index < nodes.count else { return rootTransform }
    return rootTransform * sceneMatrix(of: index)
  }

  private func parentWorld(of index: Int) -> simd_float4x4 {
    if let p = parentOf[index], p >= 0, p < nodes.count { return worldMatrix(of: p) }
    return rootTransform
  }

  private func setWorldTRS(
    _ index: Int, rotation: simd_quatf, position: SIMD3<Float>, scale: SIMD3<Float>
  ) {
    let parent = parentWorld(of: index)
    let det = simd_determinant(parent)
    guard det.isFinite, abs(det) > 1e-12 else { return }
    let desired = XRSpatialMath.compose(translation: position, rotation: rotation, scale: scale)
    let local = parent.inverse * desired
    let trs = XRSpatialMath.decompose(local)
    let t = trs.translation
    let s = trs.scale
    let q = trs.rotation.vector
    guard [t.x, t.y, t.z, s.x, s.y, s.z, q.x, q.y, q.z, q.w].allSatisfy({ $0.isFinite }) else {
      return
    }
    nodes[index].translation = SIMD3<Double>(Double(t.x), Double(t.y), Double(t.z))
    nodes[index].rotation = SIMD4<Double>(Double(q.x), Double(q.y), Double(q.z), Double(q.w))
    nodes[index].scale = SIMD3<Double>(Double(s.x), Double(s.y), Double(s.z))
    dirtyTransforms.insert(index)
  }

  private func stepFollowAndOrbit(dt: Double, headPose: XRPose?, handPoses: [XRHand: XRPose]) {
    let stepDt = Float(dt.isFinite ? max(0, min(0.1, dt)) : 1.0 / 60.0)
    for i in 0..<nodes.count {
      guard let traits = nodes[i].traits else { continue }
      if grabbed.contains(i) {
        followStates[i] = nil
        physicsStates[i] = nil
      } else if let follow = traits.lazyFollow {
        stepFollow(i, follow, headPose: headPose, handPoses: handPoses, dt: stepDt)
      } else {
        if let orbit = traits.orbit {
          stepOrbit(i, orbit, headPose: headPose, dt: stepDt)
        }
        if let bb = traits.billboard, !bb.isEmpty, let head = headPose {
          stepBillboard(i, mode: bb, headPose: head, dt: stepDt)
        }
      }
      if let ik = traits.ik {
        stepIK(i, ik: ik, headPose: headPose, handPoses: handPoses)
      }
      if let lod = traits.lod {
        stepLod(i, lod: lod, headPose: headPose)
      }
      if let cutaway = traits.cutaway {
        stepCutaway(i, cutaway, headPose: headPose)
      }
    }
    stepPhysics(dt: stepDt)
    recordTouchFrame(headPose: headPose, dt: stepDt)
  }

  private func readNodeWorldPosition(_ i: Int) -> SIMD3<Float> {
    let m = worldMatrix(of: i)
    return SIMD3<Float>(m.columns.3.x, m.columns.3.y, m.columns.3.z)
  }

  private func blendSegmentPosition(
    parentPos: SIMD3<Float>,
    restChildPos: SIMD3<Float>,
    solvedChildPos: SIMD3<Float>,
    segLen: Float,
    weight: Float
  ) -> SIMD3<Float> {
    let w = max(Float(0), min(Float(1), weight))
    let blended = restChildPos + (solvedChildPos - restChildPos) * w
    let delta = blended - parentPos
    let d = simd_length(delta)
    if d > 1e-6 && segLen > 1e-6 {
      return parentPos + delta * (segLen / d)
    }
    // Rest and solved children mirror each other about the parent, so the lerp collapsed onto it:
    // keep the bone length by following the solved direction.
    let solvedDelta = solvedChildPos - parentPos
    let sl = simd_length(solvedDelta)
    if sl > 1e-6 && segLen > 1e-6 {
      return parentPos + solvedDelta * (segLen / sl)
    }
    return blended
  }

  /// Resolves an IK target or pole into world space: a literal scene-space point goes through the
  /// scene root; a name resolves to a node, `head`, `hand-left` or `hand-right`.
  private func resolveIKPoint(
    point: SIMD3<Float>?,
    name: String?,
    headPose: XRPose?,
    handPoses: [XRHand: XRPose]
  ) -> SIMD3<Float>? {
    if let pt = point {
      return XRSpatialMath.transformPoint(rootTransform, pt)
    }
    guard let name = name else { return nil }
    if let ref = nodeIndexByName[name] {
      return readNodeWorldPosition(ref)
    } else if name == "head", let head = headPose {
      return head.position
    } else if name == "hand-left", let hp = handPoses[.left] {
      return hp.position
    } else if name == "hand-right", let hp = handPoses[.right] {
      return hp.position
    }
    return nil
  }

  private func stepIK(
    _ nodeIndex: Int,
    ik: XRLiveIK,
    headPose: XRPose?,
    handPoses: [XRHand: XRPose]
  ) {
    guard ik.weight > 0,
      let rootIdx = nodeIndexByName[ik.root],
      let effIdx = nodeIndexByName[ik.effector]
    else { return }
    let midIdx = ik.mid.flatMap { nodeIndexByName[$0] }
    let chainIndices = midIdx != nil ? [rootIdx, midIdx!, effIdx] : [rootIdx, effIdx]

    guard
      let targetPos = resolveIKPoint(
        point: ik.targetPoint, name: ik.targetName, headPose: headPose, handPoses: handPoses)
    else { return }

    if isJointHierarchy(chainIndices) {
      stepIKHierarchy(
        nodeIndex, ik: ik, chainIndices: chainIndices, midIdx: midIdx, targetPos: targetPos,
        headPose: headPose, handPoses: handPoses)
      return
    }

    let offsets: [SIMD3<Float>]
    if let cached = ikRestOffsets[nodeIndex] {
      offsets = cached
    } else {
      let cur = chainIndices.map { readNodeWorldPosition($0) }
      var offs: [SIMD3<Float>] = []
      for k in 0..<(cur.count - 1) {
        offs.append(cur[k + 1] - cur[k])
      }
      ikRestOffsets[nodeIndex] = offs
      offsets = offs
    }

    let curRoot = readNodeWorldPosition(rootIdx)
    var restChain: [SIMD3<Float>] = [curRoot]
    var segLengths: [Float] = []
    for k in 0..<offsets.count {
      let next = restChain[k] + offsets[k]
      restChain.append(next)
      segLengths.append(simd_length(offsets[k]))
    }

    if ik.solver == "two-bone", let midIdx = midIdx, restChain.count == 3 {
      let solved = IKSolver.solveTwoBoneIK(
        rootPos: restChain[0],
        midPos: restChain[1],
        effectorPos: restChain[2],
        targetPos: targetPos,
        // The pole goes through the scene root like the target, since joints are in world space.
        polePos: resolveIKPoint(
          point: ik.pole, name: ik.poleName, headPose: headPose, handPoses: handPoses)
      )
      let blendedMid = blendSegmentPosition(
        parentPos: restChain[0],
        restChildPos: restChain[1],
        solvedChildPos: solved.midPos,
        segLen: segLengths[0],
        weight: ik.weight
      )
      let effRestFromMid = blendedMid + offsets[1]
      let solvedEffFromMid = blendedMid + (solved.effectorPos - solved.midPos)
      let blendedEff = blendSegmentPosition(
        parentPos: blendedMid,
        restChildPos: effRestFromMid,
        solvedChildPos: solvedEffFromMid,
        segLen: segLengths[1],
        weight: ik.weight
      )
      let midWorld = XRSpatialMath.decompose(worldMatrix(of: midIdx))
      setWorldTRS(midIdx, rotation: midWorld.rotation, position: blendedMid, scale: midWorld.scale)
      let effWorld = XRSpatialMath.decompose(worldMatrix(of: effIdx))
      setWorldTRS(effIdx, rotation: effWorld.rotation, position: blendedEff, scale: effWorld.scale)
    } else {
      let solved = IKSolver.solveFABRIK(
        positions: restChain,
        targetPos: targetPos,
        maxIterations: ik.iterations,
        tolerance: ik.tolerance
      )
      var parentPos = restChain[0]
      for k in 1..<chainIndices.count {
        let off = offsets[k - 1]
        let restFromParent = parentPos + off
        let solvedFromParent = parentPos + (solved.positions[k] - solved.positions[k - 1])
        let blended = blendSegmentPosition(
          parentPos: parentPos,
          restChildPos: restFromParent,
          solvedChildPos: solvedFromParent,
          segLen: segLengths[k - 1],
          weight: ik.weight
        )
        let idx = chainIndices[k]
        let wTrs = XRSpatialMath.decompose(worldMatrix(of: idx))
        setWorldTRS(idx, rotation: wTrs.rotation, position: blended, scale: wTrs.scale)
        parentPos = blended
      }
    }
  }

  /// IK on a proper joint hierarchy (each joint an ancestor of the next): restores the chain's rest
  /// local rotations, solves in world space, then rotates each joint so children follow.
  private func stepIKHierarchy(
    _ nodeIndex: Int,
    ik: XRLiveIK,
    chainIndices: [Int],
    midIdx: Int?,
    targetPos: SIMD3<Float>,
    headPose: XRPose?,
    handPoses: [XRHand: XRPose]
  ) {
    // Rest local rotations of the chain joints, captured on first use and restored every frame
    // so the solved delta rotations never accumulate. Keyed by the trait node and chain names.
    let cacheKey = "\(nodeIndex):\(ik.root)>\(ik.mid ?? "")>\(ik.effector)"
    let restRotations: [SIMD4<Double>]
    if let cached = ikRestRotations[cacheKey] {
      restRotations = cached
    } else {
      restRotations = chainIndices.map { nodes[$0].rotation }
      ikRestRotations[cacheKey] = restRotations
    }
    for (j, idx) in chainIndices.enumerated() {
      nodes[idx].rotation = restRotations[j]
      dirtyTransforms.insert(idx)
    }

    let restChain = chainIndices.map { readNodeWorldPosition($0) }
    let solvedChain: [SIMD3<Float>]
    if ik.solver == "two-bone", midIdx != nil, restChain.count == 3 {
      let solved = IKSolver.solveTwoBoneIK(
        rootPos: restChain[0],
        midPos: restChain[1],
        effectorPos: restChain[2],
        targetPos: targetPos,
        // The pole goes through the scene root like the target, since joints are in world space.
        polePos: resolveIKPoint(
          point: ik.pole, name: ik.poleName, headPose: headPose, handPoses: handPoses)
      )
      solvedChain = [restChain[0], solved.midPos, solved.effectorPos]
    } else {
      solvedChain =
        IKSolver.solveFABRIK(
          positions: restChain,
          targetPos: targetPos,
          maxIterations: ik.iterations,
          tolerance: ik.tolerance
        ).positions
    }

    // Rotate each joint (root first) by the weighted shortest arc that aligns its bone with the
    // solved bone direction; children (including attached geometry) follow through the hierarchy,
    // so bone lengths are preserved and joints turn instead of sliding.
    let weight = max(Float(0), min(Float(1), ik.weight))
    let identity = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    for j in 0..<(chainIndices.count - 1) {
      let a = readNodeWorldPosition(chainIndices[j])
      let b = readNodeWorldPosition(chainIndices[j + 1])
      let cur = b - a
      let want = solvedChain[j + 1] - solvedChain[j]
      guard simd_length(cur) > 1e-9, simd_length(want) > 1e-9 else { continue }
      let full = IKSolver.quatFromUnitVectors(simd_normalize(cur), simd_normalize(want))
      let delta = weight >= 1 ? full : simd_slerp(identity, full, weight)
      let world = XRSpatialMath.decompose(worldMatrix(of: chainIndices[j]))
      setWorldTRS(
        chainIndices[j], rotation: simd_normalize(delta * world.rotation), position: a,
        scale: world.scale)
    }
  }

  private func isJointHierarchy(_ chain: [Int]) -> Bool {
    for k in 1..<chain.count {
      var p = parentOf[chain[k]] ?? -1
      var guardCount = 0
      while p >= 0 && p != chain[k - 1] && guardCount < 256 {
        p = parentOf[p] ?? -1
        guardCount += 1
      }
      if p != chain[k - 1] { return false }
    }
    return true
  }

  private func stepBillboard(_ i: Int, mode: String, headPose: XRPose, dt: Float) {
    let world = XRSpatialMath.decompose(worldMatrix(of: i))
    let targetRot = XRSpatialMath.billboardTowards(
      from: world.translation, to: headPose.position, mode: mode)
    let alpha = min(Float(1.0), max(Float(0.0), dt * 10.0))
    let rotation = simd_slerp(world.rotation, targetRot, alpha)
    setWorldTRS(i, rotation: rotation, position: world.translation, scale: world.scale)
  }

  private func ensureStaticColliders() {
    guard !collidersInitialized else { return }
    collidersInitialized = true
    staticColliders.removeAll()
    touchBlockers.removeAll()
    var floorY: Float = -0.85
    var foundWideFloor = false
    for i in 0..<nodes.count {
      let t = nodes[i].traits
      let isColliderOnly = t?.collider == "only"
      guard nodes[i].visible || isColliderOnly else { continue }
      let isDynamic = t?.physics?.caseInsensitiveCompare("dynamic") == .orderedSame
      if isDynamic { continue }
      // Anything visible hides the body behind it from a finger tap, even
      // when it is not a physics collider (grabbable, moving, or
      // `collider: "false"`); `pointerEvents: "none"` is tap-through.
      let isBlocker = isColliderOnly || t?.pointerEventsNone != true
      let isColliderCandidate =
        t?.collider != "false" && t?.lazyFollow == nil && t?.orbit == nil
        && (t?.billboard ?? "").isEmpty && t?.grabbable != true
      let untraitedMesh: Bool = {
        guard nodes[i].mesh != nil else { return false }
        guard var rest = t else { return true }
        rest.boundsIgnore = false
        rest.collider = nil
        return rest.isEmpty
      }()
      let hasExplicitCollider =
        t?.collider == "true" || t?.collider == "box" || t?.collider == "capsule" || isColliderOnly
      let isStaticCollider =
        t?.physics?.caseInsensitiveCompare("static") == .orderedSame
        || t?.anchor != nil
        || hasExplicitCollider
        || untraitedMesh
      guard isBlocker || (isColliderCandidate && isStaticCollider),
        let meshIdx = nodes[i].mesh,
        meshIdx >= 0, meshIdx < meshLocalBounds.count,
        let bounds = meshLocalBounds[meshIdx]
      else { continue }
      let m = sceneMatrix(of: i)
      var minP = SIMD3<Float>(
        .greatestFiniteMagnitude, .greatestFiniteMagnitude, .greatestFiniteMagnitude)
      var maxP = SIMD3<Float>(
        -.greatestFiniteMagnitude, -.greatestFiniteMagnitude, -.greatestFiniteMagnitude)
      for c in 0..<8 {
        let lx = (c & 1) == 0 ? bounds.min.x : bounds.max.x
        let ly = (c & 2) == 0 ? bounds.min.y : bounds.max.y
        let lz = (c & 4) == 0 ? bounds.min.z : bounds.max.z
        let p = XRSpatialMath.transformPoint(m, SIMD3<Float>(lx, ly, lz))
        minP = simd_min(minP, p)
        maxP = simd_max(maxP, p)
      }
      if isBlocker { touchBlockers.append(StaticAabb(min: minP, max: maxP)) }
      guard isColliderCandidate && isStaticCollider else { continue }
      let spanX = maxP.x - minP.x
      let spanZ = maxP.z - minP.z
      if spanX > 1.8 && spanZ > 1.8 {
        floorY = foundWideFloor ? max(floorY, maxP.y) : maxP.y
        foundWideFloor = true
      } else {
        staticColliders.append(StaticAabb(min: minP, max: maxP))
      }
    }
    if !foundWideFloor, let lowestAny = staticColliders.map(\.max.y).min() {
      floorY = min(floorY, lowestAny)
    }
    physicsDefaultFloorY = floorY
  }

  private func estimateNodeRadius(_ i: Int) -> Float {
    guard let meshIdx = nodes[i].mesh,
      meshIdx >= 0, meshIdx < meshLocalBounds.count,
      let b = meshLocalBounds[meshIdx]
    else { return 0.08 }
    let s = nodes[i].scale
    let rx = 0.5 * abs(b.max.x - b.min.x) * max(0.1, abs(Float(s.x)))
    let ry = 0.5 * abs(b.max.y - b.min.y) * max(0.1, abs(Float(s.y)))
    let rz = 0.5 * abs(b.max.z - b.min.z) * max(0.1, abs(Float(s.z)))
    let r = max(rx, max(ry, rz))
    return (r.isFinite && r > 0.01) ? min(r, 1.0) : 0.08
  }

  /// Tapping a dynamic body (or a part inside it) tosses only that body; others move only if it
  /// hits them. A tap that just misses a body still counts as touching it. Tapping anything else
  /// tosses every body.
  private func impulsePhysicsOnSelect(_ hitNode: Int, hitPoint: SIMD3<Float>?) {
    func isDynamic(_ c: Int) -> Bool {
      nodes[c].traits?.physics?.caseInsensitiveCompare("dynamic") == .orderedSame
    }
    var cur: Int? = hitNode
    var depth = 0
    while let c = cur, c >= 0, c < nodes.count, depth < 32, !isDynamic(c) {
      cur = parentOf[c]
      depth += 1
    }
    let onBody = cur.map { $0 >= 0 && $0 < nodes.count && isDynamic($0) } ?? false
    if !onBody { cur = bodyNearTouch(hitPoint) }
    depth = 0
    while let c = cur, c >= 0, c < nodes.count, depth < 32 {
      if isDynamic(c) {
        toss(c)
        return
      }
      cur = parentOf[c]
      depth += 1
    }
    // Tapping a static collider (pedestal or floor) launches all dynamic bodies in a fountain
    for (orderIdx, (nodeIdx, var st)) in physicsStates.enumerated() {
      let angle = Float(orderIdx) * 2.39996
      st.velocity.x = -st.position.x * 0.85 + cos(angle) * 0.55
      st.velocity.y = 3.6 + Float(orderIdx % 5) * 0.38
      st.velocity.z = -st.position.z * 0.85 + sin(angle) * 0.55
      st.sleepTimer = 0
      physicsStates[nodeIdx] = st
    }
  }

  private func toss(_ node: Int) {
    guard var st = physicsStates[node] else { return }
    let phase = Float(node * 137) * 0.7 + Float(elapsed)
    let hitPos = st.position
    st.velocity.x = -hitPos.x * 0.9 + cos(phase) * 0.65
    st.velocity.y = max(st.velocity.y + 3.8, 3.8)
    st.velocity.z = -hitPos.z * 0.9 + sin(phase) * 0.65
    st.sleepTimer = 0
    physicsStates[node] = st
  }

  /// A tap that hit no mesh, given as a world-space `point` far along the ray under it. It still
  /// counts for a dynamic body it only just missed, for example a ball in the air with nothing
  /// behind it. Returns whether it did.
  @discardableResult
  public func dispatchTapMiss(point: SIMD3<Float>) -> Bool {
    guard let node = bodyNearTouch(point) else { return false }
    toss(node)
    return true
  }

  /// Remembers where the eye and the bodies are now, for `bodyNearTouch`.
  private func recordTouchFrame(headPose: XRPose?, dt: Float) {
    touchClock += Double(dt)
    let wallTime = ProcessInfo.processInfo.systemUptime
    XRTouchTargets.expire(&touchFrames, clock: touchClock, wallTime: wallTime)
    guard let head = headPose?.position, !physicsStates.isEmpty,
      abs(rootTransform.determinant) > 1e-12
    else { return }
    // Physics runs in scene space, before the root transform.
    let eye = XRSpatialMath.transformPoint(rootTransform.inverse, head)
    let bodies = physicsStates.map {
      XRTouchTargets.Body(node: $0.key, center: $0.value.position, radius: $0.value.radius)
    }
    touchFrames.append(
      XRTouchTargets.Frame(time: touchClock, eye: eye, bodies: bodies, wallTime: wallTime))
  }

  /// The body a tap at world point `hitPoint` was probably aimed at, if any.
  private func bodyNearTouch(_ hitPoint: SIMD3<Float>?) -> Int? {
    guard let hitPoint, abs(rootTransform.determinant) > 1e-12 else { return nil }
    // Stepping may have been paused since the frames were recorded; expire
    // them in wall time too, not only by the simulation clock.
    XRTouchTargets.expire(
      &touchFrames, clock: touchClock, wallTime: ProcessInfo.processInfo.systemUptime)
    let frames = touchFrames.map { frame in
      XRTouchTargets.Frame(
        time: frame.time, eye: frame.eye,
        bodies: frame.bodies.filter { !grabbed.contains($0.node) && nodes[$0.node].visible })
    }
    return XRTouchTargets.bodyNear(
      frames: frames, point: XRSpatialMath.transformPoint(rootTransform.inverse, hitPoint),
      blockers: touchBlockers.map { ($0.min, $0.max) })
  }

  private func fountainLaunchDynamicBodies(_ dynamicIndices: [Int]) {
    for (orderIdx, idx) in dynamicIndices.enumerated() {
      if grabbed.contains(idx) { continue }
      guard var st = physicsStates[idx] else { continue }
      if dynamicIndices.count == 1 {
        st.velocity = SIMD3<Float>(-st.position.x * 1.5, 2.8, -st.position.z * 1.5)
      } else {
        let angle = Float(orderIdx) * 2.39996
        st.velocity = SIMD3<Float>(
          -st.position.x * 0.85 + cos(angle) * 0.55,
          3.6 + Float(orderIdx % 5) * 0.38,
          -st.position.z * 0.85 + sin(angle) * 0.55
        )
      }
      st.sleepTimer = 0
      physicsStates[idx] = st
    }
  }

  private func stepPhysics(dt: Float) {
    guard dt > 0 else { return }
    let clampedDt = max(Float(0.001), min(Float(0.05), dt))
    var dynamicIndices: [Int] = []
    for i in 0..<nodes.count {
      if grabbed.contains(i) || !nodes[i].visible { continue }
      if nodes[i].traits?.physics?.caseInsensitiveCompare("dynamic") == .orderedSame {
        dynamicIndices.append(i)
      }
    }
    guard !dynamicIndices.isEmpty else { return }
    ensureStaticColliders()

    let gravity: Float = -9.81
    let restitution: Float = 0.68
    let friction: Float = 0.25
    let wallBound: Float = 1.55

    for (orderIdx, idx) in dynamicIndices.enumerated() {
      var st =
        physicsStates[idx]
        ?? {
          let n = nodes[idx]
          let seed = Float(idx * 97 + 13)
          let p0 = SIMD3<Float>(
            Float(n.translation.x), Float(n.translation.y), Float(n.translation.z))
          let initVel: SIMD3<Float>
          if dynamicIndices.count > 1 {
            let angle = (Float(orderIdx) / Float(dynamicIndices.count)) * Float.pi * 2.0
            initVel = SIMD3<Float>(
              cos(angle) * 0.85,
              1.1 + Float(orderIdx % 4) * 0.45,
              sin(angle) * 0.85
            )
          } else {
            initVel = .zero
          }
          return PhysicsBodyState(
            position: p0,
            velocity: initVel,
            angularVelocity: SIMD3<Float>(sin(seed) * 2.2, cos(seed * 0.7) * 1.8, cos(seed) * 2.2),
            spawnPosition: p0,
            radius: estimateNodeRadius(idx),
            sleepTimer: 0
          )
        }()

      // 1. Semi-implicit Euler gravity integration
      st.velocity.y += gravity * clampedDt
      st.position += st.velocity * clampedDt

      let r = st.radius

      // 2. Collide against static scene mesh AABBs / circular pedestals (e.g. Pedestal_Table)
      for box in staticColliders {
        let spanX = box.max.x - box.min.x
        let spanZ = box.max.z - box.min.z
        let isRoundPedestal =
          box.max.y > physicsDefaultFloorY + 0.12
          && spanX > 0.25 && spanX < 2.2
          && abs(spanX - spanZ) < 0.05
        var cx = max(box.min.x, min(box.max.x, st.position.x))
        let cy = max(box.min.y, min(box.max.y, st.position.y))
        var cz = max(box.min.z, min(box.max.z, st.position.z))
        if isRoundPedestal {
          let centerX = 0.5 * (box.min.x + box.max.x)
          let centerZ = 0.5 * (box.min.z + box.max.z)
          let rad = 0.5 * spanX
          let rdx = st.position.x - centerX
          let rdz = st.position.z - centerZ
          let rDist = hypot(rdx, rdz)
          if rDist > rad && rDist > 1e-5 {
            cx = centerX + (rdx / rDist) * rad
            cz = centerZ + (rdz / rDist) * rad
          } else {
            cx = st.position.x
            cz = st.position.z
          }
        }
        let dx = st.position.x - cx
        let dy = st.position.y - cy
        let dz = st.position.z - cz
        let dist = sqrt(dx * dx + dy * dy + dz * dz)
        if dist < r {
          var nx: Float = 0
          var ny: Float = 1
          var nz: Float = 0
          if dist > 1e-5 {
            nx = dx / dist
            ny = dy / dist
            nz = dz / dist
            st.position.x = cx + nx * r
            st.position.y = cy + ny * r
            st.position.z = cz + nz * r
          } else {
            st.position.y = box.max.y + r
          }
          let vDotN = st.velocity.x * nx + st.velocity.y * ny + st.velocity.z * nz
          if vDotN < 0 {
            let j = -(1 + restitution) * vDotN
            st.velocity.x += j * nx
            st.velocity.y += j * ny
            st.velocity.z += j * nz
            if ny > 0.7 {
              st.velocity.x *= 1 - friction * clampedDt * 5
              st.velocity.z *= 1 - friction * clampedDt * 5
              if abs(st.velocity.y) < 0.08 { st.velocity.y = 0 }
              if box.max.y > physicsDefaultFloorY + 0.12
                && (st.velocity.x * st.velocity.x + st.velocity.z * st.velocity.z) < 0.02
              {
                let angle = Float(orderIdx) * 2.39996
                st.velocity.x += cos(angle) * 0.35
                st.velocity.z += sin(angle) * 0.35
              }
            }
          }
        }
      }

      // 3. Floor plane & room wall bounce
      if st.position.y - r < physicsDefaultFloorY {
        st.position.y = physicsDefaultFloorY + r
        if st.velocity.y < 0 {
          st.velocity.y = -st.velocity.y * restitution
          st.velocity.x *= 1 - friction * clampedDt * 5
          st.velocity.z *= 1 - friction * clampedDt * 5
          if abs(st.velocity.y) < 0.08 {
            st.velocity.y = 0
          }
        }
      }

      let maxHoriz: Float = wallBound - r
      if st.position.x < -maxHoriz {
        st.position.x = -maxHoriz
        if st.velocity.x < 0 { st.velocity.x = -st.velocity.x * restitution }
      } else if st.position.x > maxHoriz {
        st.position.x = maxHoriz
        if st.velocity.x > 0 { st.velocity.x = -st.velocity.x * restitution }
      }
      if st.position.z < -maxHoriz {
        st.position.z = -maxHoriz
        if st.velocity.z < 0 { st.velocity.z = -st.velocity.z * restitution }
      } else if st.position.z > maxHoriz {
        st.position.z = maxHoriz
        if st.velocity.z > 0 { st.velocity.z = -st.velocity.z * restitution }
      }

      physicsStates[idx] = st
    }

    // 4. Pairwise sphere-to-sphere elastic collisions
    if dynamicIndices.count > 1 {
      for a in 0..<(dynamicIndices.count - 1) {
        let ia = dynamicIndices[a]
        guard var sa = physicsStates[ia] else { continue }
        for b in (a + 1)..<dynamicIndices.count {
          let ib = dynamicIndices[b]
          guard var sb = physicsStates[ib] else { continue }
          let delta = sb.position - sa.position
          let minDist = sa.radius + sb.radius
          let distSq = simd_length_squared(delta)
          if distSq > 1e-8 && distSq < minDist * minDist {
            let dist = sqrt(distSq)
            let n = delta / dist
            let overlap = 0.5 * (minDist - dist)
            sa.position -= n * overlap
            sb.position += n * overlap
            let relV = simd_dot(sb.velocity - sa.velocity, n)
            if relV < 0 {
              let j = -(1 + restitution) * 0.5 * relV
              sa.velocity -= n * j
              sb.velocity += n * j
            }
            physicsStates[ib] = sb
          }
        }
        physicsStates[ia] = sa
      }

      // 5. Periodic auto-fountain (matching Web & Android Ballpit Lab autoFountain)
      physicsFountainTimer += clampedDt
      if elapsed >= 2.2 && physicsFountainTimer >= 1.8 {
        physicsFountainTimer = 0
        let pickOrder = physicsFountainIndex % dynamicIndices.count
        physicsFountainIndex += 1
        let pickNode = dynamicIndices[pickOrder]
        if var st = physicsStates[pickNode] {
          let angle = Float(pickOrder) * 2.39996 + Float(elapsed)
          st.velocity.x = -st.position.x * 0.8 + cos(angle) * 0.45
          st.velocity.y = 3.4 + Float(pickOrder % 4) * 0.45
          st.velocity.z = -st.position.z * 0.8 + sin(angle) * 0.45
          st.sleepTimer = 0
          physicsStates[pickNode] = st
        }
      }
    }

    var maxSpeedSq: Float = 0
    for idx in dynamicIndices {
      if let st = physicsStates[idx] {
        let spSq = simd_length_squared(st.velocity)
        if spSq > maxSpeedSq { maxSpeedSq = spSq }
      }
    }
    if maxSpeedSq < 0.025 {
      physicsSettledTime += clampedDt
      if physicsSettledTime >= 1.8 {
        physicsSettledTime = 0
        fountainLaunchDynamicBodies(dynamicIndices)
      }
    } else {
      physicsSettledTime = 0
    }

    for idx in dynamicIndices {
      guard let st = physicsStates[idx] else { continue }
      nodes[idx].translation = SIMD3<Double>(
        Double(st.position.x), Double(st.position.y), Double(st.position.z))
      let horizSpeed = hypot(st.velocity.x, st.velocity.z)
      if horizSpeed > 0.03 {
        let angle = horizSpeed * clampedDt / max(0.04, st.radius)
        let axis = XRSpatialMath.normalize(
          SIMD3<Float>(st.velocity.z, 0, -st.velocity.x), fallback: SIMD3<Float>(1, 0, 0))
        let dq = simd_quatf(angle: angle, axis: axis)
        let cur = simd_quatf(
          ix: Float(nodes[idx].rotation.x), iy: Float(nodes[idx].rotation.y),
          iz: Float(nodes[idx].rotation.z), r: Float(nodes[idx].rotation.w))
        let next = simd_normalize(dq * cur)
        nodes[idx].rotation = SIMD4<Double>(
          Double(next.imag.x), Double(next.imag.y), Double(next.imag.z), Double(next.real))
      }
      dirtyTransforms.insert(idx)
    }
  }

  private func stepFollow(
    _ i: Int, _ options: XRLiveLazyFollow, headPose: XRPose?, handPoses: [XRHand: XRPose],
    dt: Float
  ) {
    let anchor: XRPose?
    switch options.mode {
    case "hand-left": anchor = handPoses[.left]
    case "hand-right": anchor = handPoses[.right]
    default: anchor = headPose
    }
    guard let anchorPose = anchor else { return }
    let world = XRSpatialMath.decompose(worldMatrix(of: i))
    let target = XRSpatialMath.computeFollowTarget(anchor: anchorPose, options: options)
    var state =
      followStates[i]
      ?? FollowState(
        spring: XRSpringState(position: options.snapOnStart ? target : world.translation),
        following: false)
    if !state.following
      && XRSpatialMath.shouldStartFollowing(
        position: state.spring.position, target: target, anchor: anchorPose, options: options)
    {
      state.following = true
    }
    if state.following {
      XRSpatialMath.stepCriticallyDampedSpring(
        &state.spring, target: target, omega: options.stiffness, dt: dt)
      if simd_length(state.spring.position - target) < 0.01
        && simd_length(state.spring.velocity) < 0.01
      {
        state.following = false
      }
    }
    followStates[i] = state
    var rotation = world.rotation
    if options.faceUser, let head = headPose {
      rotation = XRSpatialMath.yawTowards(from: state.spring.position, to: head.position)
    }
    setWorldTRS(i, rotation: rotation, position: state.spring.position, scale: world.scale)
  }

  private func stepOrbit(_ i: Int, _ options: XRLiveOrbit, headPose: XRPose?, dt: Float) {
    let center: SIMD3<Float>
    if let name = options.targetName {
      if name == "head" {
        guard let head = headPose else { return }
        center = head.position
      } else {
        guard let ref = nodeIndexByName[name], ref != i else { return }
        let m = worldMatrix(of: ref)
        center = SIMD3<Float>(m.columns.3.x, m.columns.3.y, m.columns.3.z)
      }
    } else {
      // Literal targets are authored in scene (model) space.
      center = XRSpatialMath.transformPoint(rootTransform, options.targetPoint)
    }
    let t = (orbitTimes[i] ?? 0) + Double(dt)
    orbitTimes[i] = t
    let world = XRSpatialMath.decompose(worldMatrix(of: i))
    let pos = XRSpatialMath.computeOrbitPosition(center: center, options: options, t: Float(t))
    let rotation =
      options.faceCenter ? XRSpatialMath.yawTowards(from: pos, to: center) : world.rotation
    setWorldTRS(i, rotation: rotation, position: pos, scale: world.scale)
  }

  // MARK: Delivery

  private static func publicMaterial(_ m: MaterialData) -> XRMaterialState {
    XRMaterialState(
      baseColorFactor: SIMD4<Float>(
        Float(m.baseColor.x), Float(m.baseColor.y), Float(m.baseColor.z), Float(m.baseColor.w)),
      metallicFactor: Float(m.metallic),
      roughnessFactor: Float(m.roughness),
      emissiveFactor: SIMD3<Float>(Float(m.emissive.x), Float(m.emissive.y), Float(m.emissive.z)),
      alphaCutoff: Float(m.alphaCutoff),
      alphaBlend: m.alphaBlend,
      alphaMask: m.alphaMask,
      clearcoatFactor: Float(m.clearcoat),
      clearcoatRoughnessFactor: Float(m.clearcoatRoughness),
      envMapIntensity: m.envMapIntensity.map { Float($0) },
      extensions: m.extensions
    )
  }

  static func payloadJSON(_ payload: [String: Value]) -> String {
    var obj: [String: Any] = [:]
    for (k, v) in payload { obj[k] = v.jsonObject }
    guard JSONSerialization.isValidJSONObject(obj),
      let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
      let s = String(data: data, encoding: .utf8)
    else { return "{}" }
    return s
  }

  private static func convertPayload(_ payload: [String: Any]) -> [String: Value] {
    var out: [String: Value] = [:]
    for (k, raw) in payload where !forbiddenSegments.contains(k) {
      if let v = Value(json: raw) { out[k] = v }
    }
    return out
  }

  /// Feeds a GPU-paced frame duration (ms) into the adaptive quality ladder, updating
  /// `getPerfStats()` (`qualityTier`, `dynamicDprScale`) and invoking `onQualityChange` on change.
  @discardableResult
  public func recordAdaptiveFrame(
    frameMs: Double,
    interactive: Bool,
    nowSec: Double,
    deviceDpr: Double = 2.0,
    minRenderScale: Double = 0.5,
    hints: AdaptiveEffectHints = AdaptiveEffectHints()
  ) -> AdaptiveQualityStepResult {
    let res = adaptiveQuality.recordFrame(
      sampleMs: frameMs,
      interactive: interactive,
      nowSec: nowSec,
      baseDpr: deviceDpr,
      minRenderScale: minRenderScale,
      hints: hints
    )
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if res.changed || res.dprChanged {
      onQualityChange?(res)
    }
    return res
  }

  /// Restores crisp Tier 0 once the 250 ms idle settle debounce has elapsed without interaction.
  @discardableResult
  public func checkAdaptiveSettle(
    nowSec: Double,
    interactive: Bool = false
  ) -> AdaptiveQualityStepResult {
    let res = adaptiveQuality.settleIfDue(nowSec: nowSec, interactive: interactive)
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if res.changed || res.dprChanged {
      onQualityChange?(res)
    }
    return res
  }

  /// Enables or disables automatic adaptive quality degradation (disabling restores Tier 0).
  public func setAdaptiveQualityEnabled(_ enabled: Bool) {
    let res = adaptiveQuality.setEnabled(enabled)
    perfQualityTier = res.state.tier
    perfDynamicDprScale = res.state.dprScale
    if res.changed || res.dprChanged {
      onQualityChange?(res)
    }
  }

  /// Returns the effective adaptive quality state (forced to Tier 0 while `capturing` is `true`).
  public func getAdaptiveQualityState(capturing: Bool = false) -> AdaptiveQualityState {
    adaptiveQuality.effectiveState(capturing: capturing)
  }

  /// Updates live host renderer telemetry reported by `getPerfStats()`.
  public func updatePerfMetrics(
    frameMs: Double? = nil,
    renderSubmitMs: Double? = nil,
    dpr: Double? = nil,
    dynamicDprScale: Double? = nil,
    drawCalls: Int? = nil,
    triangles: Int? = nil,
    textures: Int? = nil,
    geometries: Int? = nil,
    shadowBakeCount: Int? = nil,
    shadowInvalidationCount: Int? = nil,
    activeMirrors: Int? = nil,
    qualityTier: Int? = nil,
    qualityPreset: String? = nil,
    backend: String? = nil
  ) {
    if let v = frameMs, v.isFinite && v >= 0 { perfFrameTimeEmaMs = v }
    if let v = renderSubmitMs, v.isFinite && v >= 0 { perfRenderSubmitMs = v }
    if let v = dpr, v.isFinite && v > 0 { perfDpr = v }
    if let v = dynamicDprScale, v.isFinite && v > 0 { perfDynamicDprScale = v }
    if let v = drawCalls { perfDrawCalls = max(0, v) }
    if let v = triangles { perfTriangles = max(0, v) }
    if let v = textures { perfTextures = max(0, v) }
    if let v = geometries { perfGeometries = max(0, v) }
    if let v = shadowBakeCount { perfShadowBakeCount = max(0, v) }
    if let v = shadowInvalidationCount { perfShadowInvalidationCount = max(0, v) }
    if let v = activeMirrors { perfActiveMirrors = max(0, v) }
    if let v = qualityTier { perfQualityTier = max(0, v) }
    if let v = qualityPreset { perfQualityPreset = v }
    if let v = backend { perfBackend = v }
  }

  /// Returns a lightweight snapshot of live runtime performance metrics (Web `getPerfStats()` parity).
  public func getPerfStats() -> XRPerfStats {
    let activeLights = punctualLights.filter { $0.intensity > 0 }.count
    let shadowCastingLights = punctualLights.filter { $0.intensity > 0 && ($0.shadow?.cast ?? false) }.count
    let fps = perfFrameTimeEmaMs > 0.0 ? (1000.0 / perfFrameTimeEmaMs) : 0.0
    return XRPerfStats(
      fps: fps,
      frameMs: perfFrameTimeEmaMs,
      renderSubmitMs: perfRenderSubmitMs,
      dpr: perfDpr,
      dynamicDprScale: perfDynamicDprScale,
      drawCalls: perfDrawCalls,
      triangles: perfTriangles,
      textures: perfTextures,
      geometries: perfGeometries,
      activeLights: activeLights,
      shadowCastingLights: shadowCastingLights,
      shadowBakeCount: perfShadowBakeCount,
      shadowInvalidationCount: perfShadowInvalidationCount,
      activeMirrors: perfActiveMirrors,
      qualityTier: perfQualityTier,
      qualityPreset: perfQualityPreset,
      backend: perfBackend
    )
  }

  private func flush() {
    let transforms = dirtyTransforms.sorted()
    let visibility = dirtyVisibility.sorted()
    let mats = dirtyMaterials.sorted()
    dirtyTransforms.removeAll()
    dirtyVisibility.removeAll()
    dirtyMaterials.removeAll()
    guard let d = delegate else { return }
    for i in transforms where i < nodes.count {
      d.nodeTransformChanged(i, transform: Self.transform(of: nodes[i]))
    }
    for i in visibility where i < nodes.count {
      d.visibilityChanged(i, visible: nodes[i].visible && !cutawayHidden.contains(i))
    }
    for i in mats where i < materials.count {
      d.materialChanged(i, material: Self.publicMaterial(materials[i]))
    }
  }
}

/// Lightweight snapshot of live rendering performance metrics (Web `PerfStats` parity).
public struct XRPerfStats: Sendable, Equatable {
  public var fps: Double
  public var frameMs: Double
  public var renderSubmitMs: Double
  public var dpr: Double
  public var dynamicDprScale: Double
  public var drawCalls: Int
  public var triangles: Int
  public var textures: Int
  public var geometries: Int
  public var activeLights: Int
  public var shadowCastingLights: Int
  public var shadowBakeCount: Int
  public var shadowInvalidationCount: Int
  public var activeMirrors: Int
  public var qualityTier: Int
  public var qualityPreset: String
  public var backend: String

  public init(
    fps: Double = 0.0,
    frameMs: Double = 0.0,
    renderSubmitMs: Double = 0.0,
    dpr: Double = 1.0,
    dynamicDprScale: Double = 1.0,
    drawCalls: Int = 0,
    triangles: Int = 0,
    textures: Int = 0,
    geometries: Int = 0,
    activeLights: Int = 0,
    shadowCastingLights: Int = 0,
    shadowBakeCount: Int = 0,
    shadowInvalidationCount: Int = 0,
    activeMirrors: Int = 0,
    qualityTier: Int = 0,
    qualityPreset: String = "auto",
    backend: String = "metal"
  ) {
    self.fps = fps
    self.frameMs = frameMs
    self.renderSubmitMs = renderSubmitMs
    self.dpr = dpr
    self.dynamicDprScale = dynamicDprScale
    self.drawCalls = drawCalls
    self.triangles = triangles
    self.textures = textures
    self.geometries = geometries
    self.activeLights = activeLights
    self.shadowCastingLights = shadowCastingLights
    self.shadowBakeCount = shadowBakeCount
    self.shadowInvalidationCount = shadowInvalidationCount
    self.activeMirrors = activeMirrors
    self.qualityTier = qualityTier
    self.qualityPreset = qualityPreset
    self.backend = backend
  }
}

/// AR tracking state (`<model-viewer>` `ar-tracking` parity).
public enum XRARTrackingStatus: String, Sendable, Equatable {
  case tracking = "tracking"
  case notTracking = "not-tracking"
}

/// Declarative `<extra-model>` specification (`<model-viewer>` v4.4.0 multi-model parity).
public struct XRExtraModelSpec: Sendable, Equatable {
  public let id: String
  public var src: String
  /// Offset in meters (`x, y, z`).
  public var offset: SIMD3<Double>
  /// Orientation in radians (`roll, pitch, yaw`, YXZ Euler order).
  public var orientation: SIMD3<Double>
  /// Non-uniform or uniform scale factor (`sx, sy, sz`).
  public var scale: SIMD3<Double>
  public var animationName: String?
  public var animationDuration: Double
  /// When `true`, excluded from combined framing/bounds/shadows and AR USDZ export.
  public var background: Bool
  public var localBoundsMin: SIMD3<Double>
  public var localBoundsMax: SIMD3<Double>

  public init(
    id: String,
    src: String,
    offset: SIMD3<Double> = .zero,
    orientation: SIMD3<Double> = .zero,
    scale: SIMD3<Double> = SIMD3<Double>(1, 1, 1),
    animationName: String? = nil,
    animationDuration: Double = 0.0,
    background: Bool = false,
    localBoundsMin: SIMD3<Double> = SIMD3<Double>(-0.5, -0.5, -0.5),
    localBoundsMax: SIMD3<Double> = SIMD3<Double>(0.5, 0.5, 0.5)
  ) {
    self.id = id
    self.src = src
    self.offset = offset
    self.orientation = orientation
    self.scale = scale
    self.animationName = animationName
    self.animationDuration = (animationDuration.isFinite && animationDuration > 0.0) ? animationDuration : 0.0
    self.background = background
    self.localBoundsMin = localBoundsMin
    self.localBoundsMax = localBoundsMax
  }

  /// Quaternion matching `<model-viewer>` YXZ Euler (`roll, pitch, yaw`).
  public var quaternion: simd_quatd {
    let roll = orientation.x
    let pitch = orientation.y
    let yaw = orientation.z
    let c1 = cos(pitch * 0.5), s1 = sin(pitch * 0.5)
    let c2 = cos(yaw * 0.5), s2 = sin(yaw * 0.5)
    let c3 = cos(roll * 0.5), s3 = sin(roll * 0.5)
    return simd_quatd(
      ix: s1 * c2 * c3 + c1 * s2 * s3,
      iy: c1 * s2 * c3 - s1 * c2 * s3,
      iz: c1 * c2 * s3 - s1 * s2 * c3,
      r: c1 * c2 * c3 + s1 * s2 * s3
    )
  }

  public func transformPoint(_ p: SIMD3<Double>) -> SIMD3<Double> {
    quaternion.act(p * scale) + offset
  }

  public func transformNormal(_ n: SIMD3<Double>) -> SIMD3<Double> {
    let invScaled = SIMD3<Double>(
      abs(scale.x) > 1e-12 ? (n.x / scale.x) : n.x,
      abs(scale.y) > 1e-12 ? (n.y / scale.y) : n.y,
      abs(scale.z) > 1e-12 ? (n.z / scale.z) : n.z
    )
    let rotated = quaternion.act(invScaled)
    let len = simd_length(rotated)
    return len > 1e-12 ? (rotated / len) : SIMD3<Double>(0, 1, 0)
  }

  public func worldBounds() -> (min: SIMD3<Double>, max: SIMD3<Double>) {
    var lo = SIMD3<Double>(.infinity, .infinity, .infinity)
    var hi = SIMD3<Double>(-.infinity, -.infinity, -.infinity)
    for mask in 0..<8 {
      let corner = SIMD3<Double>(
        (mask & 1) != 0 ? localBoundsMax.x : localBoundsMin.x,
        (mask & 2) != 0 ? localBoundsMax.y : localBoundsMin.y,
        (mask & 4) != 0 ? localBoundsMax.z : localBoundsMin.z
      )
      let wp = transformPoint(corner)
      lo = simd_min(lo, wp)
      hi = simd_max(hi, wp)
    }
    return (lo, hi)
  }
}
