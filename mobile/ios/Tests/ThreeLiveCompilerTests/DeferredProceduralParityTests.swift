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
import ThreeLiveRuntime
import XCTest
import simd

/// Cross-platform parity tests for P1a deferred procedural PBR preset hydration on iOS.
final class DeferredProceduralParityTests: XCTestCase {

  func testParseAll24PresetsShiplapAndClamping() throws {
    XCTAssertEqual(XRDeferredProceduralRecipe.presetNames.count, 24)
    for (idx, name) in XRDeferredProceduralRecipe.presetNames.enumerated() {
      let extras: [String: Any] = [
        "xr": [
          "material": [
            "preset": name,
            "size": 32,
            "deferred": true,
          ]
        ]
      ]
      let rec = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: extras))
      XCTAssertEqual(rec.kind, UInt32(idx))
      XCTAssertEqual(rec.size, 32)
      XCTAssertEqual(rec.expectsOcclusionSlot, XRDeferredProceduralRecipe.presetHasAo(kind: UInt32(idx)))
    }

    // Shiplap with buttJoints / boardAspect + asphalt + clamping
    let shiplapExtras: [String: Any] = [
      "xr": [
        "material": [
          "preset": "shiplap",
          "size": 256,
          "scale": 8,
          "buttJoints": 0,
          "boardAspect": 4.0,
          "aoStrength": 0.65,
          "baseTint": [0.8, 0.5, 0.25],
          "baseRoughness": 0.9,
          "baseMetalness": 0.0,
          "repeat": [3.0, 2.0],
          "offset": [0.25, 0.5],
          "rotation": 0.5,
          "deferred": true,
        ]
      ]
    ]
    let shiplap = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: shiplapExtras))
    XCTAssertEqual(shiplap.kind, 12)
    XCTAssertEqual(shiplap.buttJoints, 0)
    XCTAssertEqual(shiplap.boardAspect, 4.0, accuracy: 1e-9)
    XCTAssertEqual(shiplap.aoStrength, 0.65, accuracy: 1e-9)
    XCTAssertEqual(shiplap.baseTint.x, 0.8, accuracy: 1e-9)
    XCTAssertEqual(shiplap.baseTint.y, 0.5, accuracy: 1e-9)
    XCTAssertEqual(shiplap.baseTint.z, 0.25, accuracy: 1e-9)
    XCTAssertEqual(shiplap.baseRoughness, 0.9, accuracy: 1e-9)
    XCTAssertEqual(shiplap.baseMetalness, 0.0, accuracy: 1e-9)
    XCTAssertEqual(shiplap.repeatScale.x, 3.0, accuracy: 1e-9)
    XCTAssertEqual(shiplap.repeatScale.y, 2.0, accuracy: 1e-9)
    XCTAssertTrue(shiplap.expectsOcclusionSlot)

    // Oversized size & negative scale clamped; malformed inputs rejected
    let clamped = try XCTUnwrap(
      XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
        "xr": [
          "material": [
            "preset": "brick",
            "size": 99999,
            "scale": -5,
            "color": "#AA5500",
            "deferred": true,
          ]
        ]
      ])
    )
    XCTAssertEqual(clamped.size, 1024)
    XCTAssertEqual(clamped.scale, 2)
    XCTAssertEqual(clamped.color, "#aa5500")

    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "unknown", "deferred": true]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "asphalt", "deferred": false]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "asphalt", "color": "#zzzzzz", "deferred": true]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "asphalt", "size": Double.nan, "deferred": true]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "shiplap", "boardAspect": 0.0, "deferred": true]]
    ]))
  }

  func testSessionMemoDeduplicationSharedOrmAndFactorRestoration() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        [
          "name": "road_a",
          "pbrMetallicRoughness": [
            "baseColorFactor": [0.1, 0.1, 0.1, 0.75],
            "roughnessFactor": 0.85,
            "metallicFactor": 0.0,
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "asphalt",
                "size": 16,
                "scale": 32,
                "seed": 7,
                "color": "#3b3e43",
                "color2": "#909398",
                "roughness": 0.9,
                "normalStrength": 1.0,
                "aoStrength": 0.7,
                "baseTint": [0.9, 0.8, 0.7],
                "baseRoughness": 1.0,
                "baseMetalness": 0.0,
                "repeat": [4.0, 2.0],
                "deferred": true,
              ]
            ]
          ],
        ],
        [
          "name": "road_b_same_recipe",
          "pbrMetallicRoughness": [
            "baseColorFactor": [0.1, 0.1, 0.1, 1.0],
            "roughnessFactor": 0.85,
            "metallicFactor": 0.0,
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "asphalt",
                "size": 16,
                "scale": 32,
                "seed": 7,
                "color": "#3b3e43",
                "color2": "#909398",
                "roughness": 0.9,
                "normalStrength": 1.0,
                "includeAo": false,
                "repeat": [1.0, 1.0],
                "deferred": true,
              ]
            ]
          ],
        ],
      ],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    session.setTextureAnisotropy(16)
    XCTAssertEqual(session.deferredProceduralRecipes.count, 2)
    XCTAssertEqual(
      session.deferredProceduralRecipes[0]?.memoKey,
      session.deferredProceduralRecipes[1]?.memoKey
    )

    var synthCalls = 0
    let hydrated = session.materializeDeferredProceduralTextures { recipe in
      synthCalls += 1
      let byteCount = recipe.size * recipe.size * 4
      var orm = Data(repeating: 255, count: byteCount)
      orm[0] = 140 // cavity AO in orm.R
      return XRDeferredProceduralMaps(
        size: recipe.size,
        albedo: Data(repeating: 120, count: byteCount),
        normal: Data(repeating: 128, count: byteCount),
        orm: orm,
        hasAo: recipe.hasAo
      )
    }
    XCTAssertEqual(hydrated, 2)
    XCTAssertEqual(synthCalls, 1, "Shared recipe across 2 materials must synthesize once")

    // Verify restored pre-fallback PBR factors + preserved alpha
    let m0 = try XCTUnwrap(session.material(at: 0))
    XCTAssertEqual(m0.baseColorFactor.x, 0.9, accuracy: 1e-5)
    XCTAssertEqual(m0.baseColorFactor.y, 0.8, accuracy: 1e-5)
    XCTAssertEqual(m0.baseColorFactor.z, 0.7, accuracy: 1e-5)
    XCTAssertEqual(m0.baseColorFactor.w, 0.75, accuracy: 1e-5)
    XCTAssertEqual(m0.roughnessFactor, 1.0, accuracy: 1e-5)
    XCTAssertEqual(m0.metallicFactor, 0.0, accuracy: 1e-5)

    // Verify shared ORM slot & UV transform on material 0, and includeAo: false on material 1
    let slots0 = try XCTUnwrap(session.materialTextureSlots(for: 0))
    let mr0 = try XCTUnwrap(slots0.texture(for: .metallicRoughness))
    let occ0 = try XCTUnwrap(slots0.texture(for: .occlusion))
    XCTAssertEqual(mr0.source, occ0.source, "OCCLUSION must share packed ORM source")
    XCTAssertEqual(mr0.sampler.scaleU, 4.0, accuracy: 1e-9)
    XCTAssertEqual(mr0.sampler.scaleV, 2.0, accuracy: 1e-9)
    XCTAssertEqual(mr0.sampler.wrapS, 10497)
    XCTAssertEqual(mr0.sampler.maxAnisotropy, 16)

    let slots1 = try XCTUnwrap(session.materialTextureSlots(for: 1))
    XCTAssertNotNil(slots1.texture(for: .metallicRoughness))
    XCTAssertNil(slots1.texture(for: .occlusion), "includeAo: false must skip occlusion slot")

    // Second call is idempotent
    XCTAssertEqual(session.materializeDeferredProceduralTextures { _ in nil }, 0)
  }

  func testAuditRegressionsSlotsAoNullByteCapAndPopulatedSlotSkip() throws {
    XCTAssertEqual(XRDeferredProceduralRecipe.maxDeferredSynthBytes, 128 * 1024 * 1024)
    // Non-null non-array slots rejected
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "brick", "slots": "bad", "deferred": true]]
    ]))
    // aoMapIntensity: NSNull() falls through to aoStrength
    let aoRec = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": [
        "material": [
          "preset": "brick",
          "aoMapIntensity": NSNull(),
          "aoStrength": 0.42,
          "deferred": true,
        ]
      ]
    ]))
    XCTAssertEqual(aoRec.aoStrength, 0.42, accuracy: 1e-9)

    // Material whose recipe slot already has an embedded texture skips synthesizer completely
    let populatedGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["uri": "data:image/png;base64,iVBORw0KGgo="]],
      "textures": [["source": 0]],
      "materials": [
        [
          "name": "already_bound",
          "pbrMetallicRoughness": [
            "baseColorTexture": ["index": 0]
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "brick",
                "size": 1024,
                "slots": ["map"],
                "deferred": true,
              ]
            ]
          ],
        ]
      ],
    ]
    let populatedSession = XRLiveRuntimeSession(gltf: populatedGltf)
    var calls = 0
    let hydrated = populatedSession.materializeDeferredProceduralTextures { _ in
      calls += 1
      return nil
    }
    XCTAssertEqual(hydrated, 0)
    XCTAssertEqual(calls, 0, "Already-populated deferred slot must not invoke synthesizer")
  }

  func testM1AnisotropyDefaultsAndM2RecipeKnobsAndAliases() throws {
    XCTAssertEqual(XRDeferredProceduralRecipe.defaultTextureAnisotropy, 8)
    XCTAssertEqual(XRDeferredProceduralRecipe.effectiveTextureAnisotropy(), 8)
    XCTAssertEqual(XRDeferredProceduralRecipe.effectiveTextureAnisotropy(requested: 8, deviceMax: 4), 4)

    // Calmed stucco & concrete defaults
    let stucco = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "stucco", "deferred": true]]
    ]))
    XCTAssertEqual(stucco.normalStrength, 0.45, accuracy: 1e-9)
    XCTAssertEqual(stucco.aoStrength, 0.55, accuracy: 1e-9)

    let concrete = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "concrete", "deferred": true]]
    ]))
    XCTAssertEqual(concrete.normalStrength, 0.5, accuracy: 1e-9)
    XCTAssertEqual(concrete.aoStrength, 0.6, accuracy: 1e-9)

    // Wood grain & waviness
    let woodStr = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "wood", "grain": "straight", "deferred": true]]
    ]))
    XCTAssertEqual(woodStr.grain, "straight")
    XCTAssertEqual(woodStr.waviness, 0.12, accuracy: 1e-9)
    XCTAssertTrue(woodStr.memoKey.hasSuffix("|g=straight|w=0.12"))

    // Tile groutColor alias, groutWidth, bevel, variation
    let tile = try XCTUnwrap(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": [
        "material": [
          "preset": "stackedTile",
          "groutColor": "#AAB0B8",
          "groutWidth": 0.05,
          "bevel": 0.8,
          "variation": 0.9,
          "deferred": true,
        ]
      ]
    ]))
    XCTAssertEqual(tile.color2, "#aab0b8")
    XCTAssertEqual(tile.groutWidth, 0.05, accuracy: 1e-9)
    XCTAssertEqual(tile.bevel, 0.8, accuracy: 1e-9)
    XCTAssertEqual(tile.variation, 0.9, accuracy: 1e-9)
    XCTAssertTrue(tile.memoKey.hasSuffix("|gw=0.05|bv=0.8|vr=0.9"))

    // Fabric monochrome color2 fallback + weave + default 8x anisotropy on deferred session sampler
    let fabGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        [
          "name": "sofa_twill",
          "pbrMetallicRoughness": ["baseColorFactor": [1.0, 1.0, 1.0, 1.0]],
          "extras": [
            "xr": [
              "material": [
                "preset": "fabric",
                "size": 16,
                "color": "#556677",
                "weave": "twill",
                "variation": 0.7,
                "deferred": true,
              ]
            ]
          ],
        ]
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: fabGltf)
    let fabRec = try XCTUnwrap(session.deferredProceduralRecipes[0])
    XCTAssertEqual(fabRec.color2, "#556677")
    XCTAssertEqual(fabRec.weave, "twill")
    XCTAssertTrue(fabRec.memoKey.hasSuffix("|wv=twill|vr=0.7"))
    let count = session.materializeDeferredProceduralTextures { rec in
      let n = rec.size * rec.size * 4
      return XRDeferredProceduralMaps(
        size: rec.size,
        albedo: Data(repeating: 128, count: n),
        normal: Data(repeating: 128, count: n),
        orm: Data(repeating: 220, count: n),
        hasAo: rec.hasAo
      )
    }
    XCTAssertEqual(count, 1)
    let slots = try XCTUnwrap(session.materialTextureSlots(for: 0))
    let baseTex = try XCTUnwrap(slots.texture(for: .baseColor))
    XCTAssertEqual(baseTex.sampler.maxAnisotropy, 8)

    // Invalid M2 knobs rejected cleanly
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "wood", "grain": "curly", "deferred": true]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "fabric", "weave": "basket", "deferred": true]]
    ]))
    XCTAssertNil(XRDeferredProceduralRecipe.parse(fromMaterialExtras: [
      "xr": ["material": ["preset": "subwayTile", "groutWidth": 0.0, "deferred": true]]
    ]))
  }

  /// Deferred neutral-albedo ProceduralTexture.bark shared across multiple tree habits on
  /// Trunk meshes carrying COLOR_0 vertex AO synthesizes once, restores distinct per-habit
  /// baseTint / baseRoughness / baseMetalness, and wires shared ORM to occlusion.
  func testDeferredTreeBarkWithVertexAOAndPerHabitBaseTint() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "meshes": [
        [
          "name": "OakTrunk",
          "primitives": [
            ["attributes": ["POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "COLOR_0": 3], "material": 0]
          ],
        ],
        [
          "name": "PineTrunk",
          "primitives": [
            ["attributes": ["POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "COLOR_0": 3], "material": 1]
          ],
        ],
      ],
      "nodes": [
        ["name": "OakTrunkNode", "mesh": 0],
        ["name": "PineTrunkNode", "mesh": 1],
      ],
      "materials": [
        [
          "name": "oak_bark",
          "pbrMetallicRoughness": [
            "baseColorFactor": [0.132, 0.092, 0.062, 1.0],
            "roughnessFactor": 0.92,
            "metallicFactor": 0.0,
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "bark",
                "size": 256,
                "scale": 12,
                "color": "#e2e0dc",
                "color2": "#585552",
                "roughness": 0.92,
                "normalStrength": 1.0,
                "seed": 1,
                "slots": ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"],
                "baseTint": [0.2307, 0.1620, 0.1095],
                "baseMetalness": 0.0,
                "deferred": true,
              ]
            ]
          ],
        ],
        [
          "name": "pine_bark",
          "pbrMetallicRoughness": [
            "baseColorFactor": [0.160, 0.075, 0.041, 1.0],
            "roughnessFactor": 0.92,
            "metallicFactor": 0.0,
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "bark",
                "size": 256,
                "scale": 12,
                "color": "#e2e0dc",
                "color2": "#585552",
                "roughness": 0.92,
                "normalStrength": 1.0,
                "seed": 1,
                "slots": ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"],
                "baseTint": [0.2789, 0.1329, 0.0723],
                "baseMetalness": 0.0,
                "deferred": true,
              ]
            ]
          ],
        ],
      ],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    let r0 = try XCTUnwrap(session.deferredProceduralRecipes[0])
    let r1 = try XCTUnwrap(session.deferredProceduralRecipes[1])
    XCTAssertEqual(r0.kind, 20, "bark preset kernel index must be 20")
    XCTAssertEqual(r0.memoKey, r1.memoKey, "Shared neutral bark across habits must share memoKey")
    XCTAssertTrue(r0.expectsOcclusionSlot, "bark preset must wire packed ORM cavity AO")
    XCTAssertEqual(r0.aoStrength, 1.0, accuracy: 1e-9)

    var synthCalls = 0
    let hydrated = session.materializeDeferredProceduralTextures { rec in
      synthCalls += 1
      let byteCount = rec.size * rec.size * 4
      var orm = Data(repeating: 235, count: byteCount)
      orm[0] = 160 // bark furrow cavity AO in orm.R
      return XRDeferredProceduralMaps(
        size: rec.size,
        albedo: Data(repeating: 192, count: byteCount),
        normal: Data(repeating: 128, count: byteCount),
        orm: orm,
        hasAo: rec.hasAo
      )
    }
    XCTAssertEqual(hydrated, 2)
    XCTAssertEqual(synthCalls, 1, "Neutral bark shared across habits must synthesize once")

    let m0 = try XCTUnwrap(session.material(at: 0))
    let m1 = try XCTUnwrap(session.material(at: 1))
    XCTAssertEqual(m0.baseColorFactor.x, 0.2307, accuracy: 1e-4)
    XCTAssertEqual(m0.baseColorFactor.y, 0.1620, accuracy: 1e-4)
    XCTAssertEqual(m0.baseColorFactor.z, 0.1095, accuracy: 1e-4)
    XCTAssertEqual(m0.roughnessFactor, 1.0, accuracy: 1e-5)
    XCTAssertEqual(m0.metallicFactor, 0.0, accuracy: 1e-5)
    XCTAssertEqual(m1.baseColorFactor.x, 0.2789, accuracy: 1e-4)
    XCTAssertEqual(m1.baseColorFactor.y, 0.1329, accuracy: 1e-4)
    XCTAssertEqual(m1.baseColorFactor.z, 0.0723, accuracy: 1e-4)

    let s0 = try XCTUnwrap(session.materialTextureSlots(for: 0))
    let s1 = try XCTUnwrap(session.materialTextureSlots(for: 1))
    XCTAssertEqual(s0.texture(for: .baseColor)?.source, s1.texture(for: .baseColor)?.source)
    XCTAssertEqual(s0.texture(for: .metallicRoughness)?.source, s0.texture(for: .occlusion)?.source)
    XCTAssertNotNil(s0.texture(for: .normal))
  }
}
