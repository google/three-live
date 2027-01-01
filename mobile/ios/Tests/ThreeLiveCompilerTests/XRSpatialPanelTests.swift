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

import XCTest
import simd

#if canImport(SwiftUI)
  import SwiftUI
#endif
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import RealityKit
#endif

@testable import ThreeLiveRuntime

final class XRSpatialPanelTests: XCTestCase {
  func testSpecClampingAndDefaults() {
    let raw = XRSpatialPanelSpec(
      id: "   ",
      anchor: .head(distance: 99, offset: SIMD3<Float>(.nan, 0.2, .infinity), lazy: false),
      widthMeters: 10.0,
      maxHeightMeters: -2.0,
      billboard: .full,
      movable: true,
      dpi: 99999
    )
    XCTAssertEqual(raw.id, "spatial-panel")
    XCTAssertEqual(raw.widthMeters, XRSpatialPanelSpec.maxDimensionMeters, accuracy: 1e-6)
    XCTAssertEqual(raw.maxHeightMeters, XRSpatialPanelSpec.minDimensionMeters, accuracy: 1e-6)
    XCTAssertEqual(raw.dpi, 4096)
    XCTAssertTrue(raw.movable)
    if case .head(let dist, let offset, let lazy) = raw.anchor {
      XCTAssertEqual(dist, 10.0, accuracy: 1e-6)
      XCTAssertEqual(offset.x, 0, accuracy: 1e-6)
      XCTAssertEqual(offset.y, 0.2, accuracy: 1e-6)
      XCTAssertEqual(offset.z, 0, accuracy: 1e-6)
      XCTAssertFalse(lazy)
    } else {
      XCTFail("Expected head anchor")
    }
  }

  func testBillboardRotationFacesViewer() {
    // Panel at origin, viewer at (+2, 0.5, 0): Y-billboard rotates +Z toward +X (+90 deg around Y).
    let qY = XRSpatialPanelMath.computeBillboardRotation(
      panelPosition: .zero,
      viewerPosition: SIMD3<Float>(2, 0.5, 0),
      mode: .y
    )
    let forwardY = qY.act(SIMD3<Float>(0, 0, 1))
    XCTAssertEqual(forwardY.x, 1, accuracy: 1e-4)
    XCTAssertEqual(forwardY.y, 0, accuracy: 1e-4)
    XCTAssertEqual(forwardY.z, 0, accuracy: 1e-4)

    // Full billboard tilts upward toward an elevated viewer at (0, 1, 1).
    let qFull = XRSpatialPanelMath.computeBillboardRotation(
      panelPosition: .zero,
      viewerPosition: SIMD3<Float>(0, 1, 1),
      mode: .full
    )
    let forwardFull = qFull.act(SIMD3<Float>(0, 0, 1))
    let invSqrt2: Float = 1 / sqrt(2)
    XCTAssertEqual(forwardFull.x, 0, accuracy: 1e-4)
    XCTAssertEqual(forwardFull.y, invSqrt2, accuracy: 1e-4)
    XCTAssertEqual(forwardFull.z, invSqrt2, accuracy: 1e-4)

    // Capsule billboard clamps pitch to +-30 deg (sin(30 deg) == 0.5) for steep viewers.
    let qCapsule = XRSpatialPanelMath.computeBillboardRotation(
      panelPosition: .zero,
      viewerPosition: SIMD3<Float>(0, 10, 1),
      mode: .capsule
    )
    let forwardCapsule = qCapsule.act(SIMD3<Float>(0, 0, 1))
    XCTAssertEqual(forwardCapsule.x, 0, accuracy: 1e-4)
    XCTAssertEqual(forwardCapsule.y, 0.5, accuracy: 1e-3)
    XCTAssertEqual(forwardCapsule.z, sqrt(3) / 2, accuracy: 1e-3)

    // Non-finite viewer positions never produce NaN quaternions.
    let qInf = XRSpatialPanelMath.computeBillboardRotation(
      panelPosition: .zero,
      viewerPosition: SIMD3<Float>(.infinity, 0, 1),
      mode: .full
    )
    XCTAssertTrue(qInf.vector.x.isFinite && qInf.vector.w.isFinite)
  }

  func testComputeLocalPoseForNodeAndWorldAnchors() {
    var mat = matrix_identity_float4x4
    mat.columns.3 = SIMD4<Float>(1.5, 0.5, -2.0, 1.0)
    let spec = XRSpatialPanelSpec(
      id: "inspector",
      anchor: .node(name: "Engine", offset: SIMD3<Float>(0, 0.3, 0)),
      billboard: .none
    )

    let unparented = XRSpatialPanelMath.computeLocalPose(
      spec: spec,
      targetWorldMatrix: mat,
      parentedToTarget: false
    )
    XCTAssertEqual(unparented.position.x, 1.5, accuracy: 1e-5)
    XCTAssertEqual(unparented.position.y, 0.8, accuracy: 1e-5)
    XCTAssertEqual(unparented.position.z, -2.0, accuracy: 1e-5)

    let parented = XRSpatialPanelMath.computeLocalPose(
      spec: spec,
      targetWorldMatrix: mat,
      parentedToTarget: true
    )
    XCTAssertEqual(parented.position.x, 0, accuracy: 1e-5)
    XCTAssertEqual(parented.position.y, 0.3, accuracy: 1e-5)
    XCTAssertEqual(parented.position.z, 0, accuracy: 1e-5)
  }

  func testProjectWorldPointFrontAndBehindCamera() {
    // Simple perspective-like VP matrix: identity maps (0,0,0) -> NDC (0,0,0) -> center of 800x600.
    let center = XRSpatialPanelMath.projectWorldPoint(
      SIMD3<Float>(0, 0, 0),
      viewProjection: matrix_identity_float4x4,
      viewportSize: SIMD2<Float>(800, 600)
    )
    XCTAssertTrue(center.visible)
    XCTAssertEqual(center.x, 400, accuracy: 1e-4)
    XCTAssertEqual(center.y, 300, accuracy: 1e-4)

    // Top-right NDC (+1, +1, 0) -> (800, 0) in top-left pixel coordinates.
    let topRight = XRSpatialPanelMath.projectWorldPoint(
      SIMD3<Float>(1, 1, 0),
      viewProjection: matrix_identity_float4x4,
      viewportSize: SIMD2<Float>(800, 600)
    )
    XCTAssertTrue(topRight.visible)
    XCTAssertEqual(topRight.x, 800, accuracy: 1e-4)
    XCTAssertEqual(topRight.y, 0, accuracy: 1e-4)

    // Metal [0, 1] default rejects ndcZ = -0.5; OpenGL [-1, 1] accepts it.
    let nearPlaneMetal = XRSpatialPanelMath.projectWorldPoint(
      SIMD3<Float>(0, 0, -0.5),
      viewProjection: matrix_identity_float4x4,
      viewportSize: SIMD2<Float>(800, 600)
    )
    XCTAssertFalse(nearPlaneMetal.visible)
    let nearPlaneOpenGL = XRSpatialPanelMath.projectWorldPoint(
      SIMD3<Float>(0, 0, -0.5),
      viewProjection: matrix_identity_float4x4,
      viewportSize: SIMD2<Float>(800, 600),
      ndcDepthRange: -1...1
    )
    XCTAssertTrue(nearPlaneOpenGL.visible)

    // Behind camera (clip.w <= 0): build matrix where w = -z so z = +2 yields clip.w = -2.
    var behindVP = matrix_identity_float4x4
    behindVP.columns.2.w = -1
    behindVP.columns.3.w = 0
    let behind = XRSpatialPanelMath.projectWorldPoint(
      SIMD3<Float>(0, 0, 2),
      viewProjection: behindVP,
      viewportSize: SIMD2<Float>(800, 600)
    )
    XCTAssertFalse(behind.visible)
  }

  #if canImport(Combine)
    @MainActor
    func testSpatialPanelStoreLifecycle() {
      let store = XRSpatialPanelStore()
      let spec = XRSpatialPanelSpec(
        id: "hud",
        anchor: .world(position: SIMD3<Float>(0, 1.2, -1.0)),
        widthMeters: 0.45,
        movable: false
      )
      #if canImport(SwiftUI)
        store.mountPanel(spec) { AnyView(EmptyView()) }
        XCTAssertNotNil(store.content(for: "hud"))
      #else
        store.mountSpec(spec)
      #endif
      XCTAssertEqual(store.panels.count, 1)
      XCTAssertEqual(store.panel(id: "hud")?.widthMeters ?? 0, 0.45, accuracy: 1e-6)

      XCTAssertTrue(
        store.updatePanel(id: "hud") {
          $0.widthMeters = 0.65
          $0.movable = true
        }
      )
      XCTAssertEqual(store.panel(id: "hud")?.widthMeters ?? 0, 0.65, accuracy: 1e-6)
      XCTAssertEqual(store.panel(id: "hud")?.movable, true)
      XCTAssertFalse(store.updatePanel(id: "missing") { $0.movable = true })

      XCTAssertTrue(store.unmountPanel(id: " hud "))
      XCTAssertFalse(store.unmountPanel(id: "hud"))
      XCTAssertTrue(store.panels.isEmpty)
      #if canImport(SwiftUI)
        XCTAssertNil(store.content(for: "hud"))
      #endif
    }
  #endif

  #if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
    @MainActor
    func testRealityKitSessionResolvesNodeAndSlotAnchorsAndParentsAttachment() throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      let gltfJSON = """
      {
        "asset": {"version": "2.0"},
        "nodes": [
          {"name": "Engine", "translation": [1.0, 2.0, -3.0], "extras": {"xr": {"spatialSlot": "engine-inspector"}}}
        ]
      }
      """
      let glb = Self.makeGLB(json: gltfJSON)
      let runtime = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
      let root = Entity()
      let engineEntity = Entity()
      engineEntity.name = "Engine"
      // Place engineEntity at its glTF translation so it is a live (non-baked) RealityKit entity.
      engineEntity.position = SIMD3<Float>(1.0, 2.0, -3.0)
      root.addChild(engineEntity)
      let rkSession = XRLiveRealityKitSession(session: runtime, root: root)

      XCTAssertEqual(rkSession.nodeIndex(named: "Engine"), 0)
      XCTAssertEqual(rkSession.nodeIndex(forSpatialSlot: "engine-inspector"), 0)
      XCTAssertNil(rkSession.nodeIndex(forSpatialSlot: "missing"))

      let worldPos = try XCTUnwrap(
        rkSession.worldPosition(for: .slot(name: "engine-inspector", offset: SIMD3<Float>(0, 0.5, 0)))
      )
      XCTAssertEqual(worldPos.x, 1.0, accuracy: 1e-5)
      XCTAssertEqual(worldPos.y, 2.5, accuracy: 1e-5)
      XCTAssertEqual(worldPos.z, -3.0, accuracy: 1e-5)

      let attachment = Entity()
      let panelSpec = XRSpatialPanelSpec(
        id: "engine-card",
        anchor: .slot(name: "engine-inspector", offset: SIMD3<Float>(0, 0.4, 0)),
        widthMeters: 0.42,
        movable: true
      )
      let parent = rkSession.attachSpatialPanelEntity(attachment, for: panelSpec)
      XCTAssertTrue(parent === engineEntity)
      XCTAssertTrue(attachment.parent === engineEntity)
      XCTAssertEqual(attachment.position.y, 0.4, accuracy: 1e-5)
      XCTAssertTrue(attachment.components.has(CollisionComponent.self))

      // Movable panels preserve user-dragged pose across repeated update calls.
      attachment.position = SIMD3<Float>(0.5, 0.9, 0.2)
      _ = rkSession.attachSpatialPanelEntity(attachment, for: panelSpec)
      XCTAssertEqual(attachment.position.x, 0.5, accuracy: 1e-5)

      // Toggling movable -> false removes the managed CollisionComponent.
      var staticSpec = panelSpec
      staticSpec.movable = false
      _ = rkSession.attachSpatialPanelEntity(attachment, for: staticSpec)
      XCTAssertFalse(attachment.components.has(CollisionComponent.self))

      // World-anchored panel under a translated root does not double-apply rootTransform.
      root.position = SIMD3<Float>(10.0, 0.0, 0.0)
      let worldCard = Entity()
      let worldSpec = XRSpatialPanelSpec(
        id: "world-card",
        anchor: .world(position: SIMD3<Float>(1.0, 1.5, -2.0)),
        billboard: .none
      )
      let worldParent = rkSession.attachSpatialPanelEntity(worldCard, for: worldSpec)
      XCTAssertTrue(worldParent === rkSession.sceneSpaceEntity)
      let resolvedWorldPos = worldCard.position(relativeTo: nil)
      XCTAssertEqual(resolvedWorldPos.x, 1.0, accuracy: 1e-4)
      XCTAssertEqual(resolvedWorldPos.y, 1.5, accuracy: 1e-4)
      XCTAssertEqual(resolvedWorldPos.z, -2.0, accuracy: 1e-4)
    }

    @MainActor
    func testRealityKitBakedUsdzNodeAppliesBakedOffset() throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      let gltfJSON = """
      {
        "asset": {"version": "2.0"},
        "nodes": [
          {"name": "BakedEngine", "translation": [2.0, 1.0, -4.0], "rotation": [0.0, 0.70710678, 0.0, 0.70710678]}
        ]
      }
      """
      let glb = Self.makeGLB(json: gltfJSON)
      let runtime = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
      let root = Entity()
      // Identity entity mimics a USDZ-baked mesh whose initial glTF transform was baked into vertices.
      let bakedEntity = Entity()
      bakedEntity.name = "BakedEngine"
      root.addChild(bakedEntity)
      let rkSession = XRLiveRealityKitSession(session: runtime, root: root)

      let attachment = Entity()
      let spec = XRSpatialPanelSpec(
        id: "baked-callout",
        anchor: .node(name: "BakedEngine", offset: SIMD3<Float>(0, 0.5, 0)),
        billboard: .none
      )
      _ = rkSession.attachSpatialPanelEntity(attachment, for: spec)
      XCTAssertEqual(attachment.position.x, 2.0, accuracy: 1e-4)
      XCTAssertEqual(attachment.position.y, 1.5, accuracy: 1e-4)
      XCTAssertEqual(attachment.position.z, -4.0, accuracy: 1e-4)
      // Baked 90-degree Y rotation turns local +Z forward to (+1, 0, 0) when billboard == .none.
      let forward = attachment.orientation.act(SIMD3<Float>(0, 0, 1))
      XCTAssertEqual(forward.x, 1.0, accuracy: 1e-3)
      XCTAssertEqual(forward.y, 0.0, accuracy: 1e-3)
      XCTAssertEqual(forward.z, 0.0, accuracy: 1e-3)

      let queriedPose = try XCTUnwrap(rkSession.spatialPanelPose(for: "baked-callout"))
      XCTAssertEqual(queriedPose.position.x, 2.0, accuracy: 1e-4)
      XCTAssertEqual(queriedPose.position.y, 1.5, accuracy: 1e-4)
      XCTAssertEqual(queriedPose.position.z, -4.0, accuracy: 1e-4)
      XCTAssertNil(rkSession.spatialPanelPose(for: "missing"))

      // Remounting the same panel id on a replacement entity prunes the old mapping deterministically.
      let replacement = Entity()
      let relocated = XRSpatialPanelSpec(
        id: "baked-callout",
        anchor: .world(position: SIMD3<Float>(5, 2, -1)),
        billboard: .none
      )
      _ = rkSession.attachSpatialPanelEntity(replacement, for: relocated)
      let newPose = try XCTUnwrap(rkSession.spatialPanelPose(for: "baked-callout"))
      XCTAssertEqual(newPose.position.x, 5.0, accuracy: 1e-4)
      replacement.removeFromParent()
      XCTAssertNil(rkSession.spatialPanelPose(for: "baked-callout"))
    }

    private static func makeGLB(json: String) -> Data {
      var jsonBytes = Data(json.utf8)
      while jsonBytes.count % 4 != 0 { jsonBytes.append(0x20) }
      let totalLength = UInt32(20 + jsonBytes.count)
      var data = Data()
      var magic: UInt32 = 0x46546C67
      var version: UInt32 = 2
      var length = totalLength
      var chunkLen = UInt32(jsonBytes.count)
      var chunkType: UInt32 = 0x4E4F534A
      data.append(Data(bytes: &magic, count: 4))
      data.append(Data(bytes: &version, count: 4))
      data.append(Data(bytes: &length, count: 4))
      data.append(Data(bytes: &chunkLen, count: 4))
      data.append(Data(bytes: &chunkType, count: 4))
      data.append(jsonBytes)
      return data
    }
  #endif

  func testFitPanelHeightMetersMatchesAspectAndClamps() {
    let half = XRSpatialPanelMath.fitPanelHeightMeters(
      widthMeters: 0.48, maxHeightMeters: 0.60, contentWidthPx: 480, contentHeightPx: 240)
    XCTAssertEqual(half, 0.24, accuracy: 1e-5)
    let clampedMax = XRSpatialPanelMath.fitPanelHeightMeters(
      widthMeters: 0.48, maxHeightMeters: 0.60, contentWidthPx: 400, contentHeightPx: 1200)
    XCTAssertEqual(clampedMax, 0.60, accuracy: 1e-5)
    let clampedMin = XRSpatialPanelMath.fitPanelHeightMeters(
      widthMeters: 0.48, maxHeightMeters: 0.60, contentWidthPx: 480, contentHeightPx: 10)
    XCTAssertEqual(clampedMin, XRSpatialPanelSpec.minDimensionMeters, accuracy: 1e-5)
    let invalidFallback = XRSpatialPanelMath.fitPanelHeightMeters(
      widthMeters: 0.48, maxHeightMeters: 0.60, contentWidthPx: 0, contentHeightPx: 200)
    XCTAssertEqual(invalidFallback, 0.60, accuracy: 1e-5)
  }
}
