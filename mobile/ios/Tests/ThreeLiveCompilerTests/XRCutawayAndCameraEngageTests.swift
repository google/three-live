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

import XCTest
import simd

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// `cutaway` dollhouse culling and `character.cameraEngage` (parity with the Web runtime).
final class XRCutawayAndCameraEngageTests: XCTestCase {

  private func pose(_ x: Float, _ y: Float, _ z: Float) -> XRPose {
    XRPose(position: SIMD3<Float>(x, y, z))
  }

  func testParseCutawayNormalizesAndRejectsInvalidInput() {
    let parsed = XRLiveTraitParser.parseCutaway(["normal": [0.0, 0.0, 2.0]])
    XCTAssertEqual(parsed?.normal, SIMD3<Float>(0, 0, 1))
    XCTAssertEqual(parsed?.castShadow, true)
    let noShd = XRLiveTraitParser.parseCutaway(["normal": [0.0, 2.0, 0.0], "castShadow": false])
    XCTAssertEqual(noShd?.normal, SIMD3<Float>(0, 1, 0))
    XCTAssertEqual(noShd?.castShadow, false)
    XCTAssertEqual(
      XRLiveTraitParser.parseCutaway([3.0, 0.0, 4.0])?.normal, SIMD3<Float>(0.6, 0, 0.8))
    XCTAssertNil(XRLiveTraitParser.parseCutaway(["normal": [0.0, 0.0, 0.0]]))
    XCTAssertNil(XRLiveTraitParser.parseCutaway(["normal": [1.0, 0.0, 0.0], "enabled": false]))
    XCTAssertNil(XRLiveTraitParser.parseCutaway("front"))
  }

  func testCutawayCastShadowFalseSuppressesShadowsOnlyWhileCutAway() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        [
          "name": "Roof", "translation": [0, 3, 0],
          "extras": ["xr": ["cutaway": ["normal": [0, 1, 0], "castShadow": false]]],
        ],
        [
          "name": "FrontWall", "translation": [0, 0, 2],
          "extras": ["xr": ["cutaway": ["normal": [0, 0, 1]]]],
        ],
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)
    s.step(dt: 1.0 / 60, headPose: pose(0, 8, 8))
    XCTAssertTrue(s.isCutAway(0))
    XCTAssertTrue(s.isCutAwayShadowSuppressed(0))
    XCTAssertFalse(s.effectiveCastShadow(0, authoredCastShadow: true))
    XCTAssertTrue(s.isCutAway(1))
    XCTAssertFalse(s.isCutAwayShadowSuppressed(1), "default cutaway keeps casting shadows")
    XCTAssertTrue(s.effectiveCastShadow(1, authoredCastShadow: true))

    s.step(dt: 1.0 / 60, headPose: pose(0, 1, 8))
    XCTAssertFalse(s.isCutAway(0))
    XCTAssertFalse(s.isCutAwayShadowSuppressed(0))
    XCTAssertTrue(s.effectiveCastShadow(0, authoredCastShadow: true))

    s.step(dt: 1.0 / 60, headPose: pose(0, 8, 8))
    XCTAssertTrue(s.isCutAwayShadowSuppressed(0))
    s.cutawayEnabled = false
    s.step(dt: 1.0 / 60, headPose: pose(0, 8, 8))
    XCTAssertFalse(s.isCutAwayShadowSuppressed(0))
    XCTAssertTrue(s.effectiveCastShadow(0, authoredCastShadow: true))
  }

  func testCutawayHidesCameraFacingWallsAndRestoresThem() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        [
          "name": "FrontWall", "translation": [0, 0, 2],
          "extras": ["xr": ["cutaway": ["normal": [0, 0, 1]]]],
        ],
        ["name": "BackWall", "translation": [0, 0, -2]],
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)
    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, 8))
    XCTAssertTrue(s.isCutAway(0))
    XCTAssertFalse(s.isEffectivelyVisible(0))
    XCTAssertTrue(s.isVisible(0), "authored visibility is untouched")
    XCTAssertTrue(s.isEffectivelyVisible(1))

    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, -8))
    XCTAssertFalse(s.isCutAway(0))
    XCTAssertTrue(s.isEffectivelyVisible(0))

    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, 8))
    XCTAssertTrue(s.isCutAway(0))
    s.cutawayEnabled = false
    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, 8))
    XCTAssertFalse(s.isCutAway(0), "cutawayEnabled = false shows every wall")
  }

  func testCutawayUsesTheWorldRotationOfTheNode() {
    // Rotated 180 degrees about Y: the authored +Z normal now points to -Z.
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        [
          "name": "Wall", "translation": [0, 0, -2], "rotation": [0, 1, 0, 0],
          "extras": ["xr": ["cutaway": [0, 0, 1]]],
        ]
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)
    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, -8))
    XCTAssertTrue(s.isCutAway(0))
    s.step(dt: 1.0 / 60, headPose: pose(0, 1.5, 8))
    XCTAssertFalse(s.isCutAway(0))
  }

  private func characterWorld(
    _ character: [String: Any], configure: (XRSimWorld) -> Void = { _ in }
  ) -> XRSimWorld {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [["name": "Spawn", "translation": [2, 0, 1], "extras": ["xr": ["character": character]]]],
    ]
    let w = XRSimWorld(session: XRLiveRuntimeSession(gltf: gltf), gltf: gltf)
    configure(w)
    return w
  }

  private func run(_ w: XRSimWorld, frames: Int) {
    for _ in 0..<frames { w.step(dt: 1.0 / 60, headPose: pose(0, 1.6, 6)) }
  }

  func testOnInputCameraEngageWaitsForMovementOrJump() {
    XCTAssertEqual(XRSimTraits.parseCharacter(["cameraEngage": "on-input"])?.cameraEngage, "on-input")
    XCTAssertEqual(XRSimTraits.parseCharacter([String: Any]())?.cameraEngage, "immediate")

    let lazy = characterWorld(["cameraEngage": "on-input"])
    run(lazy, frames: 30)
    XCTAssertNil(CharacterController.cameraRig(lazy), "no follow camera before input")
    lazy.moveZ = 1
    run(lazy, frames: 6)
    lazy.moveZ = 0
    XCTAssertNotNil(CharacterController.cameraRig(lazy), "movement engages the follow camera")

    let jumper = characterWorld([:]) { $0.characterCamera = "on-input" }
    run(jumper, frames: 30)
    XCTAssertNil(CharacterController.cameraRig(jumper))
    jumper.jump()
    run(jumper, frames: 2)
    XCTAssertNotNil(CharacterController.cameraRig(jumper), "a jump engages the follow camera")

    let eager = characterWorld(["cameraEngage": "on-input"]) { $0.characterCamera = "immediate" }
    run(eager, frames: 2)
    XCTAssertNotNil(CharacterController.cameraRig(eager))

    let defaults = characterWorld([:])
    run(defaults, frames: 2)
    XCTAssertNotNil(CharacterController.cameraRig(defaults), "default engages immediately")

    // First-person spawn yaw (`thetaDeg`), `frameFollow`, `viewHidden` cleanup, and `boundsIgnore`.
    let rotGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        [
          "name": "Spawn",
          "translation": [0.0, 0.0, 0.0],
          "rotation": [0.0, 0.70710678, 0.0, 0.70710678],
          "extras": ["xr": ["character": ["mode": "first-person", "height": 1.65]]],
        ]
      ],
    ]
    let fpWorld = XRSimWorld(session: XRLiveRuntimeSession(gltf: rotGltf), gltf: rotGltf)
    run(fpWorld, frames: 2)
    let fpRig = try! XCTUnwrap(CharacterController.cameraRig(fpWorld))
    XCTAssertEqual(fpRig.phiDeg, 90, accuracy: 1e-4)
    XCTAssertEqual(fpRig.distance, 0.05, accuracy: 1e-4)
    XCTAssertEqual(fpRig.thetaDeg ?? 0, -90, accuracy: 1e-2)
    XCTAssertTrue(fpWorld.bodies[0].viewHidden)

    var orbit = XROrbitCameraState()
    orbit.setBounds(center: .zero, radius: 10)
    orbit.follow(fpRig.target)
    orbit.frameFollow(polarDeg: fpRig.phiDeg, distance: fpRig.distance, thetaDeg: fpRig.thetaDeg)
    orbit.snap()
    XCTAssertEqual(orbit.phi * 180 / .pi, 0, accuracy: 1e-3)
    XCTAssertEqual(orbit.distance, 0.05, accuracy: 1e-4)
    XCTAssertEqual(orbit.theta * 180 / .pi, -90, accuracy: 1e-2)
    orbit.follow(nil)
    orbit.snap()
    XCTAssertGreaterThan(orbit.distance, 10.0, "follow(nil) restores scene orbit distance")

    fpWorld.characterMode = "none"
    run(fpWorld, frames: 2)
    XCTAssertFalse(fpWorld.bodies[0].viewHidden, "character-controller=none restores viewHidden")

    let boundsGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        ["name": "House", "mesh": 0, "translation": [0.0, 1.0, 0.0]],
        ["name": "SiteGroup", "children": [2], "extras": ["boundsIgnore": true]],
        ["name": "Lawn", "mesh": 1],
        ["name": "Ball", "mesh": 0, "translation": [0.0, 1.5, 0.0], "extras": ["xr": ["physics": "dynamic"]]],
      ],
      "meshes": [
        ["primitives": [["attributes": ["POSITION": 0]]]],
        ["primitives": [["attributes": ["POSITION": 1]]]],
      ],
      "accessors": [
        ["componentType": 5126, "count": 8, "type": "VEC3", "min": [-0.2, -0.2, -0.2], "max": [0.2, 0.2, 0.2]],
        ["componentType": 5126, "count": 8, "type": "VEC3", "min": [-20.0, -0.1, -20.0], "max": [20.0, 0.1, 20.0]],
      ],
    ]
    let bSession = XRLiveRuntimeSession(gltf: boundsGltf)
    XCTAssertLessThan(bSession.sceneBounds.radius, 2.0)
    for _ in 0..<120 { bSession.step(dt: 1.0 / 60.0) }
    XCTAssertGreaterThan(
      bSession.nodeTransform(at: 3)?.translation.y ?? -10, -0.1,
      "boundsIgnore floor remains a static physics collider on iOS")
  }

  func testCollisionProxiesAndInvisibleOnlyColliders() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        [
          "name": "DecorativeLeaves",
          "mesh": 1,
          "translation": [0.0, 0.5, 0.0],
          "extras": ["xr": ["collider": false]],
        ],
        [
          "name": "InvisibleFloorProxy",
          "mesh": 1,
          "translation": [0.0, 0.0, 0.0],
          "extras": ["xr": ["collider": "only"]],
        ],
        [
          "name": "BoxProxy",
          "mesh": 0,
          "translation": [5.0, 0.0, 0.0],
          "extras": ["xr": ["collider": "box"]],
        ],
        [
          "name": "CapsuleProxy",
          "mesh": 0,
          "translation": [8.0, 0.0, 0.0],
          "extras": ["collider": "capsule"],
        ],
        [
          "name": "FallingBall",
          "mesh": 0,
          "translation": [0.0, 1.2, 0.0],
          "extras": ["xr": ["physics": "dynamic"]],
        ],
      ],
      "meshes": [
        ["primitives": [["attributes": ["POSITION": 0]]]],
        ["primitives": [["attributes": ["POSITION": 1]]]],
      ],
      "accessors": [
        [
          "componentType": 5126,
          "count": 8,
          "type": "VEC3",
          "min": [-0.15, -0.15, -0.15],
          "max": [0.15, 0.15, 0.15],
        ],
        [
          "componentType": 5126,
          "count": 8,
          "type": "VEC3",
          "min": [-3.0, -0.1, -3.0],
          "max": [3.0, 0.1, 3.0],
        ],
      ],
    ]

    let traitsByNode = XRLiveTraitParser.traits(fromGLTF: gltf)
    XCTAssertEqual(traitsByNode[0]?.collider, "false")
    XCTAssertEqual(traitsByNode[1]?.collider, "only")
    XCTAssertEqual(traitsByNode[2]?.collider, "box")
    XCTAssertEqual(traitsByNode[3]?.collider, "capsule")

    let usdNorm = XRLiveTraitParser.normalize(usdCustomData: ["collider": "only"])
    XCTAssertEqual(usdNorm?.collider, "only")

    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertTrue(session.isVisible(0), "collider:false decorative mesh stays visible")
    XCTAssertFalse(session.isVisible(1), "collider:only proxy is hidden from rendering")

    for _ in 0..<120 { session.step(dt: 1.0 / 60.0) }
    let ballY = session.nodeTransform(at: 4)?.translation.y ?? -10
    XCTAssertGreaterThan(ballY, 0.05, "ball should rest on collider:only floor")
    XCTAssertLessThan(ballY, 0.45, "ball should pass through collider:false leaves")
  }

  func testGlassAndAuthoredNoCastShadowPreservedAcrossCutawayRestoration() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        ["name": "Opaque", "pbrMetallicRoughness": ["baseColorFactor": [0.8, 0.8, 0.8, 1.0]]],
        [
          "name": "BlendGlass",
          "alphaMode": "BLEND",
          "pbrMetallicRoughness": ["baseColorFactor": [0.7, 0.85, 0.95, 0.35]],
        ],
        [
          "name": "LowAlphaGlass",
          "alphaMode": "OPAQUE",
          "pbrMetallicRoughness": ["baseColorFactor": [0.7, 0.85, 0.95, 0.4]],
        ],
        [
          "name": "TxGlass",
          "pbrMetallicRoughness": ["baseColorFactor": [1.0, 1.0, 1.0, 1.0]],
          "extensions": ["KHR_materials_transmission": ["transmissionFactor": 0.9]],
        ],
      ],
      "meshes": [
        ["name": "OpaqueMesh", "primitives": [["material": 0]]],
        ["name": "BlendGlassMesh", "primitives": [["material": 1]]],
        ["name": "LowAlphaMesh", "primitives": [["material": 2]]],
        ["name": "TxGlassMesh", "primitives": [["material": 3]]],
        ["name": "MixedMesh", "primitives": [["material": 0], ["material": 1]]],
      ],
      "nodes": [
        ["name": "OpaqueWall", "mesh": 0],
        ["name": "BlendWindow", "mesh": 1],
        ["name": "LowAlphaWindow", "mesh": 2],
        ["name": "TxWindow", "mesh": 3],
        ["name": "NoCastShadowObj", "mesh": 0, "extras": ["shadow": ["cast": false]]],
        ["name": "NoCastFlat", "mesh": 0, "extras": ["castShadow": false]],
        ["name": "NoCastXrObj", "mesh": 0, "extras": ["xr": ["shadow": ["cast": false]]]],
        ["name": "NoCastXrFlat", "mesh": 0, "extras": ["xr": ["castShadow": false]]],
        [
          "name": "OpaqueCutRoof",
          "mesh": 0,
          "translation": [0.0, 3.0, 0.0],
          "extras": ["xr": ["cutaway": ["normal": [0.0, 1.0, 0.0], "castShadow": false]]],
        ],
        [
          "name": "GlassCutRoof",
          "mesh": 1,
          "translation": [0.0, 3.0, 0.0],
          "extras": ["xr": ["cutaway": ["normal": [0.0, 1.0, 0.0], "castShadow": false]]],
        ],
        [
          "name": "NoCastCutRoof",
          "mesh": 0,
          "translation": [0.0, 3.0, 0.0],
          "extras": [
            "shadow": ["cast": false],
            "xr": ["cutaway": ["normal": [0.0, 1.0, 0.0], "castShadow": false]],
          ],
        ],
        ["name": "MixedWallWindow", "mesh": 4],
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)

    // Base castShadow flags
    XCTAssertTrue(s.baseCastShadow(forNode: 0), "opaque wall casts shadows")
    XCTAssertFalse(s.baseCastShadow(forNode: 1), "BLEND glass does not cast shadows")
    XCTAssertTrue(s.isGlassNode(at: 1))
    XCTAssertFalse(s.baseCastShadow(forNode: 2), "baseColorFactor[3] < 0.99 does not cast shadows")
    XCTAssertFalse(s.baseCastShadow(forNode: 3), "KHR_materials_transmission does not cast shadows")
    XCTAssertFalse(s.baseCastShadow(forNode: 4), "extras.shadow.cast == false opted out")
    XCTAssertFalse(s.baseCastShadow(forNode: 5), "extras.castShadow == false opted out")
    XCTAssertFalse(s.baseCastShadow(forNode: 6), "extras.xr.shadow.cast == false opted out")
    XCTAssertFalse(s.baseCastShadow(forNode: 7), "extras.xr.castShadow == false opted out")
    XCTAssertTrue(s.baseCastShadow(forNode: 8), "opaque cutaway roof starts casting shadows")
    XCTAssertFalse(s.baseCastShadow(forNode: 9), "glass cutaway roof starts non-casting")
    XCTAssertFalse(s.baseCastShadow(forNode: 10), "extras.shadow.cast == false cutaway roof starts non-casting")
    XCTAssertTrue(s.baseCastShadow(forNode: 11), "mixed opaque+glass mesh still casts shadows")

    // Step with camera above roofs: all 3 cutaway roofs are cut away
    s.step(dt: 1.0 / 60.0, headPose: pose(0, 8, 5))
    XCTAssertTrue(s.isCutAway(8))
    XCTAssertFalse(s.effectiveCastShadow(forNode: 8), "opaque roof shadow suppressed while cut away")
    XCTAssertFalse(s.effectiveCastShadow(forNode: 9), "glass roof stays non-casting while cut away")
    XCTAssertFalse(s.effectiveCastShadow(forNode: 10), "no-cast roof stays non-casting while cut away")
    XCTAssertFalse(s.effectiveCastShadow(1, authoredCastShadow: true), "non-cutaway glass stays non-casting")
    XCTAssertFalse(s.effectiveCastShadow(4, authoredCastShadow: true), "non-cutaway cast=false stays non-casting")

    // Step with camera below roofs: un-cut-away restores ONLY OpaqueCutRoof
    s.step(dt: 1.0 / 60.0, headPose: pose(0, 1, 5))
    XCTAssertFalse(s.isCutAway(8))
    XCTAssertTrue(s.effectiveCastShadow(forNode: 8), "opaque roof restores shadow when un-cut-away")
    XCTAssertFalse(s.effectiveCastShadow(forNode: 9), "glass roof stays non-casting after cutaway restore")
    XCTAssertFalse(s.effectiveCastShadow(9, authoredCastShadow: true))
    XCTAssertFalse(s.effectiveCastShadow(forNode: 10), "no-cast roof stays non-casting after cutaway restore")
    XCTAssertFalse(s.effectiveCastShadow(10, authoredCastShadow: true))

    // Cut away again, then disable cutawayEnabled -> only OpaqueCutRoof casts
    s.step(dt: 1.0 / 60.0, headPose: pose(0, 8, 5))
    XCTAssertFalse(s.effectiveCastShadow(forNode: 8))
    s.cutawayEnabled = false
    s.step(dt: 1.0 / 60.0, headPose: pose(0, 8, 5))
    XCTAssertTrue(s.effectiveCastShadow(forNode: 8))
    XCTAssertFalse(s.effectiveCastShadow(forNode: 9))
    XCTAssertFalse(s.effectiveCastShadow(forNode: 10))
  }

  func testShadowInheritanceAndExplicitGlassOverride() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        ["name": "Opaque", "pbrMetallicRoughness": ["baseColorFactor": [0.8, 0.8, 0.8, 1.0]]],
        [
          "name": "Glass",
          "alphaMode": "BLEND",
          "pbrMetallicRoughness": ["baseColorFactor": [0.7, 0.9, 1.0, 0.3]],
        ],
      ],
      "meshes": [
        ["primitives": [["material": 0]]],
        ["primitives": [["material": 1]]],
      ],
      "nodes": [
        ["name": "NoCastParent", "children": [1, 2], "extras": ["shadow": ["cast": false]]],
        ["name": "InheritedChild", "mesh": 0],
        ["name": "OverrideChild", "mesh": 0, "extras": ["shadow": ["cast": true]]],
        ["name": "ExplicitGlass", "mesh": 1, "extras": ["shadow": ["cast": true]]],
        ["name": "ImplicitGlass", "mesh": 1],
        ["name": "OpaqueWall", "mesh": 0],
        ["name": "CastTrueParent", "children": [7, 8], "extras": ["shadow": ["cast": true]]],
        ["name": "OpaqueUnderTrueParent", "mesh": 0],
        ["name": "GlassUnderTrueParent", "mesh": 1],
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertFalse(s.baseCastShadow(forNode: 1), "child inherits parent extras.shadow.cast == false")
    XCTAssertTrue(s.baseCastShadow(forNode: 2), "child explicit extras.shadow.cast == true overrides parent")
    XCTAssertTrue(s.baseCastShadow(forNode: 3), "explicit extras.shadow.cast == true opts glass in")
    XCTAssertFalse(s.baseCastShadow(forNode: 4), "unflagged glass stays non-casting")
    XCTAssertTrue(
      s.baseCastShadow(forNode: 5),
      "unflagged OpaqueWall stays casting when only glass/child override sets cast:true")
    XCTAssertTrue(s.baseCastShadow(forNode: 7), "opaque child under cast:true parent casts shadows")
    XCTAssertFalse(
      s.baseCastShadow(forNode: 8),
      "unflagged glass child under cast:true parent stays non-casting")
  }

  func testSelectVariantRefreshesGlassShadowAndParentGroupCutawaySuppressesChildShadow() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "extensionsUsed": ["KHR_materials_variants"],
      "extensions": [
        "KHR_materials_variants": [
          "variants": [["name": "GlassLook"], ["name": "SolidLook"]]
        ]
      ],
      "materials": [
        ["name": "Solid", "pbrMetallicRoughness": ["baseColorFactor": [0.8, 0.8, 0.8, 1.0]]],
        [
          "name": "Glass",
          "alphaMode": "BLEND",
          "pbrMetallicRoughness": ["baseColorFactor": [0.7, 0.9, 1.0, 0.3]],
        ],
      ],
      "meshes": [
        [
          "primitives": [
            [
              "material": 0,
              "extensions": [
                "KHR_materials_variants": [
                  "mappings": [
                    ["material": 1, "variants": [0]],
                    ["material": 0, "variants": [1]],
                  ]
                ]
              ],
            ]
          ]
        ],
        [
          "primitives": [
            [
              "material": 1,
              "extensions": [
                "KHR_materials_variants": [
                  "mappings": [
                    ["material": 1, "variants": [0]],
                    ["material": 0, "variants": [1]],
                  ]
                ]
              ],
            ]
          ]
        ],
      ],
      "nodes": [
        ["name": "AutoPane", "mesh": 0],
        ["name": "ExplicitTruePane", "mesh": 1, "extras": ["shadow": ["cast": true]]],
        ["name": "ExplicitFalsePane", "mesh": 0, "extras": ["shadow": ["cast": false]]],
        [
          "name": "RoofGroup",
          "translation": [0.0, 3.0, 0.0],
          "children": [4],
          "extras": ["xr": ["cutaway": ["normal": [0.0, 1.0, 0.0], "castShadow": false]]],
        ],
        ["name": "RoofMeshChild", "mesh": 0],
      ],
    ]
    let s = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertTrue(s.baseCastShadow(forNode: 0))
    XCTAssertTrue(s.baseCastShadow(forNode: 1))
    XCTAssertFalse(s.baseCastShadow(forNode: 2))

    XCTAssertTrue(s.selectVariant("GlassLook"))
    XCTAssertFalse(s.baseCastShadow(forNode: 0), "AutoPane flips to non-casting on GlassLook")
    XCTAssertTrue(s.baseCastShadow(forNode: 1), "ExplicitTruePane keeps casting on GlassLook")
    XCTAssertFalse(s.baseCastShadow(forNode: 2), "ExplicitFalsePane stays non-casting")

    XCTAssertTrue(s.selectVariant("SolidLook"))
    XCTAssertTrue(s.baseCastShadow(forNode: 0), "AutoPane restores casting on SolidLook")
    XCTAssertFalse(s.baseCastShadow(forNode: 2), "ExplicitFalsePane stays non-casting on SolidLook")

    // Parent-group cutaway with castShadow:false suppresses child mesh shadow
    s.step(dt: 1.0 / 60.0, headPose: pose(0, 8, 5))
    XCTAssertTrue(s.isCutAway(3))
    XCTAssertTrue(s.isCutAwayShadowSuppressed(4), "child inherits parent cutaway shadow suppression")
    XCTAssertFalse(s.effectiveCastShadow(forNode: 4))

    s.step(dt: 1.0 / 60.0, headPose: pose(0, 1, 5))
    XCTAssertFalse(s.isCutAwayShadowSuppressed(4))
    XCTAssertTrue(s.effectiveCastShadow(forNode: 4), "child restores shadow when parent un-cut-away")
  }
}
