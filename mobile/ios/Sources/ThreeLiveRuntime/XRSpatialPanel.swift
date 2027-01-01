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

import Foundation
import simd

#if canImport(SwiftUI)
  import SwiftUI
#endif
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import RealityKit
#endif

/// Cross-platform spatial anchor for mounting a 2D UI panel inside a 3D scene
/// (parity with Web `SpatialPanelAnchor` and Android `XRSpatialPanelAnchor`).
public enum XRSpatialPanelAnchor: Equatable, Hashable, Sendable {
  /// Floats in front of the viewer's head at `distance` meters plus optional `offset`.
  case head(distance: Float = 1.2, offset: SIMD3<Float> = .zero, lazy: Bool = true)
  /// Fixed pose in scene/world space.
  case world(position: SIMD3<Float>, rotation: simd_quatf = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1))
  /// Anchored to a named glTF scene node plus optional local offset.
  case node(name: String, offset: SIMD3<Float> = .zero)
  /// Anchored to a glTF node declaring `extras.xr.spatialSlot` / `ANDROID_xr_scenecore.spatialPanel.slot`.
  case slot(name: String, offset: SIMD3<Float> = .zero)

  public static func == (lhs: XRSpatialPanelAnchor, rhs: XRSpatialPanelAnchor) -> Bool {
    switch (lhs, rhs) {
    case (.head(let ld, let lo, let ll), .head(let rd, let ro, let rl)):
      return ld == rd && lo == ro && ll == rl
    case (.world(let lp, let lr), .world(let rp, let rr)):
      return lp == rp && lr.vector == rr.vector
    case (.node(let ln, let lo), .node(let rn, let ro)):
      return ln == rn && lo == ro
    case (.slot(let ln, let lo), .slot(let rn, let ro)):
      return ln == rn && lo == ro
    default:
      return false
    }
  }

  public func hash(into hasher: inout Hasher) {
    switch self {
    case .head(let d, let o, let l):
      hasher.combine(0)
      hasher.combine(d)
      hasher.combine(o.x)
      hasher.combine(o.y)
      hasher.combine(o.z)
      hasher.combine(l)
    case .world(let p, let r):
      hasher.combine(1)
      hasher.combine(p.x)
      hasher.combine(p.y)
      hasher.combine(p.z)
      hasher.combine(r.vector.x)
      hasher.combine(r.vector.y)
      hasher.combine(r.vector.z)
      hasher.combine(r.vector.w)
    case .node(let n, let o):
      hasher.combine(2)
      hasher.combine(n)
      hasher.combine(o.x)
      hasher.combine(o.y)
      hasher.combine(o.z)
    case .slot(let n, let o):
      hasher.combine(3)
      hasher.combine(n)
      hasher.combine(o.x)
      hasher.combine(o.y)
      hasher.combine(o.z)
    }
  }
}

/// Facing behavior for a spatial panel (matches Web & Android).
public enum XRSpatialPanelBillboard: String, Codable, Equatable, Hashable, Sendable {
  case none
  case y
  case full
  case capsule
}

/// Framework-agnostic descriptor for a 3D spatial UI panel.
public struct XRSpatialPanelSpec: Identifiable, Equatable, Sendable {
  public static let minDimensionMeters: Float = 0.05
  public static let maxDimensionMeters: Float = 4.0
  public static let defaultWidthMeters: Float = 0.48
  public static let defaultMaxHeightMeters: Float = 0.60
  public static let defaultDpi: Int = 1000

  public let id: String
  public var anchor: XRSpatialPanelAnchor
  public var widthMeters: Float
  public var maxHeightMeters: Float
  public var billboard: XRSpatialPanelBillboard
  public var movable: Bool
  public var dpi: Int

  public init(
    id: String,
    anchor: XRSpatialPanelAnchor,
    widthMeters: Float = defaultWidthMeters,
    maxHeightMeters: Float = defaultMaxHeightMeters,
    billboard: XRSpatialPanelBillboard = .y,
    movable: Bool = false,
    dpi: Int = defaultDpi
  ) {
    let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
    self.id = trimmed.isEmpty ? "spatial-panel" : trimmed
    self.anchor = Self.sanitized(anchor)
    self.widthMeters = Self.clamp(
      widthMeters, fallback: Self.defaultWidthMeters,
      min: Self.minDimensionMeters, max: Self.maxDimensionMeters
    )
    self.maxHeightMeters = Self.clamp(
      maxHeightMeters, fallback: Self.defaultMaxHeightMeters,
      min: Self.minDimensionMeters, max: Self.maxDimensionMeters
    )
    self.billboard = billboard
    self.movable = movable
    self.dpi = Swift.min(4096, Swift.max(100, dpi))
  }

  /// Returns a copy with all numeric fields clamped to valid bounds.
  public func clamped() -> XRSpatialPanelSpec {
    XRSpatialPanelSpec(
      id: id,
      anchor: anchor,
      widthMeters: widthMeters,
      maxHeightMeters: maxHeightMeters,
      billboard: billboard,
      movable: movable,
      dpi: dpi
    )
  }

  private static func clamp(_ v: Float, fallback: Float, min lo: Float, max hi: Float) -> Float {
    guard v.isFinite else { return fallback }
    return Swift.min(hi, Swift.max(lo, v))
  }

  private static func finiteVec3(_ v: SIMD3<Float>, fallback: SIMD3<Float> = .zero) -> SIMD3<Float> {
    SIMD3<Float>(
      v.x.isFinite ? v.x : fallback.x,
      v.y.isFinite ? v.y : fallback.y,
      v.z.isFinite ? v.z : fallback.z
    )
  }

  private static func sanitized(_ anchor: XRSpatialPanelAnchor) -> XRSpatialPanelAnchor {
    switch anchor {
    case .head(let dist, let offset, let lazy):
      return .head(
        distance: clamp(dist, fallback: 1.2, min: 0.25, max: 10.0),
        offset: finiteVec3(offset),
        lazy: lazy
      )
    case .world(let pos, let rot):
      let finiteRot =
        (rot.vector.x.isFinite && rot.vector.y.isFinite && rot.vector.z.isFinite
          && rot.vector.w.isFinite && simd_length_squared(rot.vector) > 1e-8)
        ? simd_normalize(rot)
        : simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
      return .world(position: finiteVec3(pos), rotation: finiteRot)
    case .node(let name, let offset):
      return .node(name: name.trimmingCharacters(in: .whitespacesAndNewlines), offset: finiteVec3(offset))
    case .slot(let name, let offset):
      return .slot(name: name.trimmingCharacters(in: .whitespacesAndNewlines), offset: finiteVec3(offset))
    }
  }
}

/// 2D viewport screen projection of a 3D world point (used for 2D progressive fallback callouts).
public struct XRProjectedScreenPoint: Equatable, Sendable {
  public let x: Float
  public let y: Float
  public let z: Float
  public let visible: Bool

  public init(x: Float, y: Float, z: Float, visible: Bool) {
    self.x = x
    self.y = y
    self.z = z
    self.visible = visible
  }
}

/// Pure, platform-neutral math for spatial panel placement, billboarding, and 2D screen projection.
public enum XRSpatialPanelMath {
  /// Computes local position and orientation relative to the panel's parent entity.
  ///
  /// When parented directly to a resolved `.node`/`.slot` entity, pass `parentedToTarget = true`
  /// so the returned position is the local `offset` rather than the world-space position.
  public static func computeLocalPose(
    spec: XRSpatialPanelSpec,
    targetWorldMatrix: simd_float4x4? = nil,
    headPose: XRPose? = nil,
    parentedToTarget: Bool = false
  ) -> (position: SIMD3<Float>, rotation: simd_quatf) {
    let clamped = spec.clamped()
    let identity = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    let pos: SIMD3<Float>
    let baseRot: simd_quatf

    switch clamped.anchor {
    case .world(let p, let r):
      pos = p
      baseRot = r
    case .head(let distance, let offset, _):
      if let hp = headPose {
        let forward = hp.orientation.act(SIMD3<Float>(0, 0, -distance))
        let worldOffset = hp.orientation.act(offset)
        pos = hp.position + forward + worldOffset
      } else {
        pos = SIMD3<Float>(offset.x, 1.5 + offset.y, -distance + offset.z)
      }
      baseRot = identity
    case .node(_, let offset), .slot(_, let offset):
      if parentedToTarget {
        pos = offset
        baseRot = identity
      } else if let m = targetWorldMatrix {
        let p4 = m * SIMD4<Float>(offset.x, offset.y, offset.z, 1.0)
        pos = SIMD3<Float>(p4.x, p4.y, p4.z)
        baseRot = rotationQuaternion(from: m)
      } else {
        pos = offset
        baseRot = identity
      }
    }

    if clamped.billboard != .none, let viewerPos = headPose?.position, !parentedToTarget {
      return (pos, computeBillboardRotation(panelPosition: pos, viewerPosition: viewerPos, mode: clamped.billboard))
    }
    return (pos, baseRot)
  }

  /// Extracts a normalized right-handed rotation quaternion from the upper-left 3x3 of `m`,
  /// tolerating non-uniform scale or minor shear and falling back to identity when degenerate.
  private static func rotationQuaternion(from m: simd_float4x4) -> simd_quatf {
    let identity = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    var c0 = SIMD3<Float>(m.columns.0.x, m.columns.0.y, m.columns.0.z)
    var c1 = SIMD3<Float>(m.columns.1.x, m.columns.1.y, m.columns.1.z)
    let c2Raw = SIMD3<Float>(m.columns.2.x, m.columns.2.y, m.columns.2.z)
    let l0 = simd_length(c0)
    let l1 = simd_length(c1)
    let l2 = simd_length(c2Raw)
    guard l0.isFinite, l1.isFinite, l2.isFinite, l0 > 1e-6, l1 > 1e-6, l2 > 1e-6 else {
      return identity
    }
    c0 /= l0
    c1 /= l1
    c1 = c1 - simd_dot(c1, c0) * c0
    let l1Ortho = simd_length(c1)
    guard l1Ortho.isFinite, l1Ortho > 1e-6 else { return identity }
    c1 /= l1Ortho
    let c2 = simd_cross(c0, c1)
    let q = simd_quatf(simd_float3x3(columns: (c0, c1, c2)))
    guard q.vector.x.isFinite, q.vector.y.isFinite, q.vector.z.isFinite, q.vector.w.isFinite,
      simd_length_squared(q.vector) > 1e-8
    else {
      return identity
    }
    return simd_normalize(q)
  }

  /// Computes a right-handed quaternion orienting a +Z-facing panel toward `viewerPosition`.
  public static func computeBillboardRotation(
    panelPosition: SIMD3<Float>,
    viewerPosition: SIMD3<Float>,
    mode: XRSpatialPanelBillboard
  ) -> simd_quatf {
    let identity = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    if mode == .none { return identity }

    let delta = viewerPosition - panelPosition
    switch mode {
    case .none:
      return identity
    case .y:
      let horizLen = hypot(delta.x, delta.z)
      guard horizLen.isFinite, horizLen > 1e-5 else { return identity }
      let yaw = atan2(delta.x, delta.z)
      return simd_quatf(angle: yaw, axis: SIMD3<Float>(0, 1, 0))
    case .capsule:
      let horizLen = hypot(delta.x, delta.z)
      let totalLen = simd_length(delta)
      guard horizLen.isFinite, totalLen.isFinite, totalLen > 1e-5 else { return identity }
      let yaw = atan2(delta.x, delta.z)
      let maxPitch: Float = 30.0 * .pi / 180.0
      let rawPitch = -atan2(delta.y, max(horizLen, 1e-5))
      let pitch = min(maxPitch, max(-maxPitch, rawPitch))
      return simd_quatf(angle: yaw, axis: SIMD3<Float>(0, 1, 0))
        * simd_quatf(angle: pitch, axis: SIMD3<Float>(1, 0, 0))
    case .full:
      let len = simd_length(delta)
      guard len.isFinite, len > 1e-5 else { return identity }
      let zAxis = delta / len
      let worldUp = abs(zAxis.y) > 0.99 ? SIMD3<Float>(0, 0, 1) : SIMD3<Float>(0, 1, 0)
      let xAxis = simd_normalize(simd_cross(worldUp, zAxis))
      let yAxis = simd_cross(zAxis, xAxis)
      let rotMat = simd_float3x3(columns: (xAxis, yAxis, zAxis))
      return simd_quatf(rotMat)
    }
  }

  /// Projects a 3D world-space point into 2D viewport pixel coordinates (top-left origin).
  ///
  /// Defaults to Metal/RealityKit's `[0, 1]` NDC depth range (`ndcDepthRange = 0...1`); pass
  /// `-1...1` when supplying an OpenGL-style projection matrix.
  public static func projectWorldPoint(
    _ worldPoint: SIMD3<Float>,
    viewProjection: simd_float4x4,
    viewportSize: SIMD2<Float>,
    ndcDepthRange: ClosedRange<Float> = 0...1
  ) -> XRProjectedScreenPoint {
    guard viewportSize.x > 0, viewportSize.y > 0 else {
      return XRProjectedScreenPoint(x: 0, y: 0, z: 1, visible: false)
    }
    let clip = viewProjection * SIMD4<Float>(worldPoint.x, worldPoint.y, worldPoint.z, 1.0)
    guard clip.w.isFinite, clip.w > 1e-5 else {
      return XRProjectedScreenPoint(x: 0, y: 0, z: 1, visible: false)
    }
    let ndcX = clip.x / clip.w
    let ndcY = clip.y / clip.w
    let ndcZ = clip.z / clip.w
    guard ndcX.isFinite, ndcY.isFinite, ndcZ.isFinite else {
      return XRProjectedScreenPoint(x: 0, y: 0, z: 1, visible: false)
    }
    let x = (ndcX * 0.5 + 0.5) * viewportSize.x
    let y = (-ndcY * 0.5 + 0.5) * viewportSize.y
    let visible =
      ndcDepthRange.contains(ndcZ) && ndcX >= -1.0 && ndcX <= 1.0 && ndcY >= -1.0 && ndcY <= 1.0
    return XRProjectedScreenPoint(x: x, y: y, z: ndcZ, visible: visible)
  }

  /// Computes auto-fitted physical panel height in meters from content aspect ratio,
  /// clamped to `[XRSpatialPanelSpec.minDimensionMeters, maxHeightMeters]`
  /// (parity with Web `fitPanelHeightMeters` and Android `XRSpatialPanelMath.fitPanelHeightMeters`).
  public static func fitPanelHeightMeters(
    widthMeters: Float,
    maxHeightMeters: Float,
    contentWidthPx: Float,
    contentHeightPx: Float
  ) -> Float {
    let safeW =
      widthMeters.isFinite
      ? Swift.min(
        XRSpatialPanelSpec.maxDimensionMeters,
        Swift.max(XRSpatialPanelSpec.minDimensionMeters, widthMeters))
      : XRSpatialPanelSpec.defaultWidthMeters
    let safeMaxH =
      maxHeightMeters.isFinite
      ? Swift.min(
        XRSpatialPanelSpec.maxDimensionMeters,
        Swift.max(XRSpatialPanelSpec.minDimensionMeters, maxHeightMeters))
      : XRSpatialPanelSpec.defaultMaxHeightMeters
    guard contentWidthPx.isFinite, contentHeightPx.isFinite,
      contentWidthPx > 0, contentHeightPx > 0
    else {
      return safeMaxH
    }
    let aspect = contentHeightPx / contentWidthPx
    return Swift.min(safeMaxH, Swift.max(XRSpatialPanelSpec.minDimensionMeters, safeW * aspect))
  }
}

#if canImport(Combine)
  import Combine

  /// Observable store of mounted spatial panels for SwiftUI / RealityView hosts.
  ///
  /// On visionOS, a `RealityView` host iterates `store.panels` inside `attachments:` using
  /// `Attachment(id: panel.id) { store.content(for: panel.id) }` and passes each resolved
  /// attachment entity to `XRLiveRealityKitSession.attachSpatialPanelEntity(_:for:headPose:)`.
  @MainActor
  public final class XRSpatialPanelStore: ObservableObject {
    @Published public private(set) var panels: [XRSpatialPanelSpec] = []
    #if canImport(SwiftUI)
      private var builders: [String: @MainActor () -> AnyView] = [:]
    #endif

    public init() {}

    /// Registers or replaces a panel spec without SwiftUI view content (e.g. headless / non-UI tests).
    public func mountSpec(_ spec: XRSpatialPanelSpec) {
      let clamped = spec.clamped()
      if let idx = panels.firstIndex(where: { $0.id == clamped.id }) {
        panels[idx] = clamped
      } else {
        panels.append(clamped)
      }
    }

    #if canImport(SwiftUI)
      /// Registers or replaces a spatial panel backed by an arbitrary SwiftUI view builder.
      public func mountPanel(
        _ spec: XRSpatialPanelSpec,
        content: @escaping @MainActor () -> AnyView
      ) {
        let clamped = spec.clamped()
        builders[clamped.id] = content
        mountSpec(clamped)
      }

      /// Builds the mounted SwiftUI content for `id`, or `nil` when not mounted.
      public func content(for id: String) -> AnyView? {
        let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
        return builders[key]?()
      }
    #endif

    /// Updates an already-mounted panel spec in place. Returns `false` if `id` is not mounted.
    @discardableResult
    public func updatePanel(_ spec: XRSpatialPanelSpec) -> Bool {
      let clamped = spec.clamped()
      guard let idx = panels.firstIndex(where: { $0.id == clamped.id }) else { return false }
      panels[idx] = clamped
      return true
    }

    /// Mutates an already-mounted panel spec in place. Returns `false` if `id` is not mounted.
    @discardableResult
    public func updatePanel(id: String, _ mutate: (inout XRSpatialPanelSpec) -> Void) -> Bool {
      let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let idx = panels.firstIndex(where: { $0.id == key }) else { return false }
      var copy = panels[idx]
      mutate(&copy)
      panels[idx] = copy.clamped()
      return true
    }

    /// Unmounts the panel with `id`. Returns `true` if a panel was removed.
    @discardableResult
    public func unmountPanel(id: String) -> Bool {
      let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
      #if canImport(SwiftUI)
        builders.removeValue(forKey: key)
      #endif
      guard let idx = panels.firstIndex(where: { $0.id == key }) else { return false }
      panels.remove(at: idx)
      return true
    }

    /// Returns the mounted panel spec for `id`, if present.
    public func panel(id: String) -> XRSpatialPanelSpec? {
      let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
      return panels.first(where: { $0.id == key })
    }

    /// Removes all mounted panels.
    public func unmountAll() {
      #if canImport(SwiftUI)
        builders.removeAll()
      #endif
      panels.removeAll()
    }
  }
#endif

#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  @available(iOS 15.0, macOS 12.0, visionOS 1.0, tvOS 26.0, *)
  struct ManagedSpatialPanelState {
    var spec: XRSpatialPanelSpec
    var collisionSize: SIMD2<Float>?
    weak var entity: Entity?
  }

  @available(iOS 15.0, macOS 12.0, visionOS 1.0, tvOS 26.0, *)
  extension XRLiveRealityKitSession {
    /// Finds the first glTF node index whose name equals `nodeName`.
    public func nodeIndex(named nodeName: String) -> Int? {
      let trimmed = nodeName.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { return nil }
      for idx in 0..<session.nodeCount {
        if session.nodeName(at: idx) == trimmed {
          return idx
        }
      }
      return nil
    }

    /// Finds the first glTF node index declaring `spatialSlot == slotName`.
    public func nodeIndex(forSpatialSlot slotName: String) -> Int? {
      let trimmed = slotName.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { return nil }
      for idx in 0..<session.nodeCount {
        if session.traits(at: idx)?.spatialSlot == trimmed {
          return idx
        }
      }
      return nil
    }

    /// Resolves the glTF node index targeted by a `.node` or `.slot` spatial panel anchor.
    public func resolveNodeIndex(for anchor: XRSpatialPanelAnchor) -> Int? {
      switch anchor {
      case .node(let name, _):
        return nodeIndex(named: name)
      case .slot(let name, _):
        return nodeIndex(forSpatialSlot: name)
      case .head, .world:
        return nil
      }
    }

    /// Resolves the RealityKit `Entity` targeted by a `.node` or `.slot` anchor, if bound.
    public func entity(for anchor: XRSpatialPanelAnchor) -> Entity? {
      guard let idx = resolveNodeIndex(for: anchor) else { return nil }
      return entity(forNode: idx)
    }

    /// Computes the world-space position of `anchor` from the current scene graph.
    public func worldPosition(
      for anchor: XRSpatialPanelAnchor,
      headPose: XRPose? = nil
    ) -> SIMD3<Float>? {
      switch anchor {
      case .world(let pos, _):
        return pos
      case .head(let distance, let offset, _):
        let spec = XRSpatialPanelSpec(id: "_query", anchor: .head(distance: distance, offset: offset))
        return XRSpatialPanelMath.computeLocalPose(spec: spec, headPose: headPose).position
      case .node, .slot:
        guard let idx = resolveNodeIndex(for: anchor) else { return nil }
        let m = session.worldMatrix(of: idx)
        let offset: SIMD3<Float>
        switch anchor {
        case .node(_, let o), .slot(_, let o): offset = o
        default: offset = .zero
        }
        let p4 = m * SIMD4<Float>(offset.x, offset.y, offset.z, 1.0)
        return SIMD3<Float>(p4.x, p4.y, p4.z)
      }
    }

    /// Attaches a RealityKit entity (e.g. a visionOS `RealityView` `Attachment(id:)` entity)
    /// into this session's scene graph according to `spec`.
    ///
    /// - Parents `.node`/`.slot` panels to their resolved target entity (falling back to
    ///   `sceneSpaceEntity` when unresolved) and accounts for USDZ baked-vertex transforms
    ///   (`inverseBakedSceneByNode`) so panels track the visual node origin accurately.
    /// - Applies `.world`/`.head` poses in world space (`relativeTo: nil`) so `sceneSpaceEntity`'s
    ///   AR/visionOS anchor transform is never double-applied.
    /// - Preserves user-dragged poses across repeated `RealityView.update` passes when
    ///   `spec.movable` is true unless the anchor changed or `forcePoseUpdate` is `true`.
    /// - Attaches/removes `BillboardComponent` (on visionOS 2+ / iOS 18+ / macOS 15+; note that
    ///   RealityKit's built-in `BillboardComponent` is spherical, while supplying `headPose` on
    ///   older OS versions applies exact `.y`/`.capsule`/`.full` math), `CollisionComponent`, and
    ///   `InputTargetComponent`.
    @discardableResult
    public func attachSpatialPanelEntity(
      _ attachmentEntity: Entity,
      for spec: XRSpatialPanelSpec,
      headPose: XRPose? = nil,
      forcePoseUpdate: Bool = false
    ) -> Entity {
      let clamped = spec.clamped()
      let entityId = ObjectIdentifier(attachmentEntity)
      var managedSpatialKeysToPrune: [ObjectIdentifier] = []
      for (key, state) in managedSpatialPanels {
        if state.entity == nil || (state.spec.id == clamped.id && key != entityId) {
          managedSpatialKeysToPrune.append(key)
        }
      }
      for key in managedSpatialKeysToPrune {
        managedSpatialPanels.removeValue(forKey: key)
      }
      let rawPrev = managedSpatialPanels[entityId]
      let prevState = (rawPrev?.entity === attachmentEntity) ? rawPrev : nil

      let nodeIdx = resolveNodeIndex(for: clamped.anchor)
      let targetEntity = nodeIdx.flatMap { entity(forNode: $0) }
      let parent = targetEntity ?? sceneSpaceEntity
      let parentChanged = attachmentEntity.parent !== parent
      if parentChanged {
        parent.addChild(attachmentEntity)
      }

      let shouldUpdatePose =
        forcePoseUpdate || prevState == nil || !clamped.movable || parentChanged
        || prevState?.spec.anchor != clamped.anchor

      var usesNativeBillboard = false
      #if !os(tvOS) && compiler(>=6.0)
        if #available(iOS 18.0, macOS 15.0, visionOS 2.0, *) {
          if clamped.billboard != .none {
            attachmentEntity.components.set(BillboardComponent())
            usesNativeBillboard = true
          } else {
            attachmentEntity.components.remove(BillboardComponent.self)
          }
        }
      #endif

      if shouldUpdatePose {
        if let target = targetEntity {
          // If the USDZ loader baked the initial scene matrix w0 into mesh vertices,
          // target.transform starts at identity and moves by M_t * w0^{-1}; placing the
          // attachment at w0 * offset ensures its scene-space position is M_t * offset.
          let bakedW0: simd_float4x4? = nodeIdx.flatMap { idx in
            inverseBakedSceneByNode[idx].map { $0.inverse }
          }
          let pose = XRSpatialPanelMath.computeLocalPose(
            spec: clamped,
            targetWorldMatrix: bakedW0,
            headPose: nil,
            parentedToTarget: bakedW0 == nil
          )
          attachmentEntity.position = pose.position
          if !usesNativeBillboard && clamped.billboard != .none, let viewerPos = headPose?.position {
            let worldPanelPos = target.convert(position: pose.position, to: nil)
            let worldRot = XRSpatialPanelMath.computeBillboardRotation(
              panelPosition: worldPanelPos,
              viewerPosition: viewerPos,
              mode: clamped.billboard
            )
            attachmentEntity.setOrientation(worldRot, relativeTo: nil)
          } else {
            attachmentEntity.orientation = pose.rotation
          }
        } else {
          // `.world`, `.head`, or unresolved `.node`/`.slot`: compute in world space and apply
          // with `relativeTo: nil` so `sceneSpaceEntity`'s rootTransform is never double-applied.
          let targetWorld = nodeIdx.map { session.worldMatrix(of: $0) }
          let pose = XRSpatialPanelMath.computeLocalPose(
            spec: clamped,
            targetWorldMatrix: targetWorld,
            headPose: headPose,
            parentedToTarget: false
          )
          attachmentEntity.setPosition(pose.position, relativeTo: nil)
          attachmentEntity.setOrientation(pose.rotation, relativeTo: nil)
        }
      }

      var managedCollisionSize = prevState?.collisionSize
      if clamped.movable {
        let desiredSize = SIMD2<Float>(clamped.widthMeters, clamped.maxHeightMeters)
        if managedCollisionSize != desiredSize || !attachmentEntity.components.has(CollisionComponent.self) {
          let box = ShapeResource.generateBox(
            width: clamped.widthMeters,
            height: clamped.maxHeightMeters,
            depth: 0.02
          )
          attachmentEntity.components.set(CollisionComponent(shapes: [box]))
          managedCollisionSize = desiredSize
        }
        #if os(visionOS)
          attachmentEntity.components.set(InputTargetComponent(allowedInputTypes: .all))
        #elseif os(iOS) && compiler(>=6.0)
          if #available(iOS 18.0, *) {
            attachmentEntity.components.set(InputTargetComponent(allowedInputTypes: .all))
          }
        #endif
      } else {
        if managedCollisionSize != nil {
          attachmentEntity.components.remove(CollisionComponent.self)
          managedCollisionSize = nil
        }
        #if os(visionOS)
          attachmentEntity.components.remove(InputTargetComponent.self)
        #elseif os(iOS) && compiler(>=6.0)
          if #available(iOS 18.0, *) {
            attachmentEntity.components.remove(InputTargetComponent.self)
          }
        #endif
      }

      managedSpatialPanels[entityId] = ManagedSpatialPanelState(
        spec: clamped,
        collisionSize: managedCollisionSize,
        entity: attachmentEntity
      )
      return parent
    }

    /// Returns the current scene-space position and orientation of the managed panel entity
    /// with `id`, or `nil` if no live attachment entity is tracked for `id`
    /// (parity with Web `getSpatialPanelPose(id)` and Android `ThreeLiveSceneCorePanel.getPanelPose(id)`).
    public func spatialPanelPose(
      for id: String
    ) -> (position: SIMD3<Float>, rotation: simd_quatf)? {
      let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !key.isEmpty else { return nil }
      for state in managedSpatialPanels.values where state.spec.id == key {
        if let entity = state.entity, entity.parent != nil {
          return (
            position: entity.position(relativeTo: sceneSpaceEntity),
            rotation: entity.orientation(relativeTo: sceneSpaceEntity)
          )
        }
      }
      return nil
    }
  }
#endif
