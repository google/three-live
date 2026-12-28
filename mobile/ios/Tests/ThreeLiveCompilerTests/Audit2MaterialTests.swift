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
import XCTest
import simd
@testable import ThreeLiveRuntime

/// Audit-2 regressions: pointer clip selection & duration (ANIM-10) and emissive strength
/// handling in the pointer sink / session (PARITY-3, PARITY-4).
final class Audit2MaterialTests: XCTestCase {
  private final class SpyDelegate: XRLiveRuntimeSessionDelegate {
    var lastMaterial: XRMaterialState?
    func materialChanged(_ materialIndex: Int, material: XRMaterialState) {
      lastMaterial = material
    }
  }

  // BIN (floats): [0..2] times 0,1 | [2..4] values 0,1 | [4..6] times 0,4 | [6..12] 2x vec3
  // | [12..18] emissiveFactor 2x vec3 (0.25, 0, 0)
  private static let floats: [Float] = [
    0, 1, 0, 1, 0, 4, 0, 0, 0, 1, 0, 0, 0.25, 0, 0, 0.25, 0, 0,
  ]

  private static var binData: Data {
    var d = Data()
    for f in floats {
      withUnsafeBytes(of: f.bitPattern.littleEndian) { d.append(contentsOf: $0) }
    }
    return d
  }

  private static let common = """
    "asset": {"version": "2.0"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"name": "N"}],
    "buffers": [{"byteLength": 72}],
    "bufferViews": [
      {"buffer": 0, "byteOffset": 0, "byteLength": 8},
      {"buffer": 0, "byteOffset": 8, "byteLength": 8},
      {"buffer": 0, "byteOffset": 16, "byteLength": 8},
      {"buffer": 0, "byteOffset": 24, "byteLength": 24},
      {"buffer": 0, "byteOffset": 48, "byteLength": 24}
    ],
    "accessors": [
      {"bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1]},
      {"bufferView": 1, "componentType": 5126, "count": 2, "type": "SCALAR"},
      {"bufferView": 2, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [4]},
      {"bufferView": 3, "componentType": 5126, "count": 2, "type": "VEC3"},
      {"bufferView": 4, "componentType": 5126, "count": 2, "type": "VEC3"}
    ]
    """

  private static let twoClipJSON = """
    {
      \(common),
      "materials": [{"name": "M", "pbrMetallicRoughness": {"roughnessFactor": 0.3}}],
      "animations": [
        {"name": "Walk", "samplers": [{"input": 2, "output": 3}],
         "channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}]},
        {"samplers": [{"input": 2, "output": 3}, {"input": 0, "output": 1}],
         "channels": [
           {"sampler": 0, "target": {"node": 0, "path": "translation"}},
           {"sampler": 1, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/pbrMetallicRoughness/roughnessFactor"}}}}
         ]}
      ]
    }
    """

  private static func makeGLB(_ json: String, bin: Data) -> Data {
    var payload = Array(json.utf8)
    while payload.count % 4 != 0 { payload.append(0x20) }
    var binBytes = [UInt8](bin)
    while binBytes.count % 4 != 0 { binBytes.append(0) }
    var d = Data()
    func u32(_ v: UInt32) {
      d.append(contentsOf: [
        UInt8(truncatingIfNeeded: v), UInt8(truncatingIfNeeded: v >> 8),
        UInt8(truncatingIfNeeded: v >> 16), UInt8(truncatingIfNeeded: v >> 24),
      ])
    }
    u32(0x4654_6C67)
    u32(2)
    u32(UInt32(12 + 8 + payload.count + 8 + binBytes.count))
    u32(UInt32(payload.count))
    u32(0x4E4F_534A)
    d.append(contentsOf: payload)
    u32(UInt32(binBytes.count))
    u32(0x004E_4942)
    d.append(contentsOf: binBytes)
    return d
  }

  func testPointerClipsMapToTheirAnimationAndSpanTheFullClip() throws {
    let root = try XCTUnwrap(
      try JSONSerialization.jsonObject(with: Data(Self.twoClipJSON.utf8)) as? [String: Any])
    let player = try XCTUnwrap(KhrAnimationPointerPlayer.fromGLTF(root: root, bin: Self.binData))
    let clip = try XCTUnwrap(player.clip(index: 1))
    XCTAssertEqual(clip.animIndex, 1)
    XCTAssertEqual(clip.duration, 4.0, accuracy: 1e-6, "TRS channels extend the pointer clip")
    XCTAssertEqual(clip.name, "animation_1")
    XCTAssertNotNil(player.clip(named: "animation_1"))
    XCTAssertNil(player.clip(index: 0), "TRS-only animation has no pointer clip")
    XCTAssertNil(player.clip(named: "Walk"))
    XCTAssertNil(player.clip(named: "nope"), "unknown names no longer fall back to clips[0]")

    player.defaultAnimIndex = 0
    var roughness: Float?
    var sink = KhrAnimationPointerPlayer.Sink()
    sink.setMaterialRoughness = { _, r in roughness = r }
    XCTAssertFalse(player.apply(at: 0.5, sink: sink))
    XCTAssertNil(roughness, "active TRS-only clip applies no other clip's tracks")
    player.apply(at: 2.5, sink: sink, index: 1)
    XCTAssertEqual(roughness ?? -1, 1, accuracy: 1e-6, "pointer track holds its last key")
    player.apply(at: 4.5, sink: sink, index: 1)
    XCTAssertEqual(roughness ?? -1, 0.5, accuracy: 1e-6)
  }

  func testSessionAppliesOnlyTheAutoplayedClipsPointerTracks() throws {
    let session = try XCTUnwrap(
      XRLiveRuntimeSession(glbData: Self.makeGLB(Self.twoClipJSON, bin: Self.binData)))
    let spy = SpyDelegate()
    session.delegate = spy
    session.start()
    for _ in 0..<3 { session.step(dt: 0.25) }
    XCTAssertNil(spy.lastMaterial, "animation 0 (autoplayed) has no pointer tracks")
  }

  func testEmissiveFactorPointerKeepsMaterialEmissiveStrength() throws {
    let json = """
      {
        \(Self.common),
        "materials": [{"name": "M", "emissiveFactor": [0.5, 0, 0],
          "extensions": {"KHR_materials_emissive_strength": {"emissiveStrength": 5}}}],
        "animations": [{"name": "Glow", "samplers": [{"input": 0, "output": 4}],
          "channels": [{"sampler": 0, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/emissiveFactor"}}}}]}]
      }
      """
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: Self.makeGLB(json, bin: Self.binData)))
    XCTAssertEqual(
      session.materialEmissiveFactor(0)?.x ?? -1, 2.5, accuracy: 1e-5,
      "load stores the strength-premultiplied emissive")
    let spy = SpyDelegate()
    session.delegate = spy
    session.start()
    session.step(dt: 0.25)
    XCTAssertEqual(
      spy.lastMaterial?.emissiveFactor.x ?? -1, 1.25, accuracy: 1e-5,
      "emissiveFactor pointer keeps the file's emissiveStrength (0.25 * 5)")

    session.setMaterialEmissiveFactor(SIMD3<Float>(0.1, 0, 0), materialIndex: 0)
    XCTAssertEqual(session.materialEmissiveFactor(0)?.x ?? -1, 0.5, accuracy: 1e-5)
  }

  func testHostEmissiveStrengthSetterUsesTheSingleStrengthStore() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [["name": "N", "mesh": 0]],
      "meshes": [["primitives": [["attributes": [String: Any](), "material": 0]]]],
      "materials": [
        [
          "name": "M",
          "emissiveFactor": [0.5, 0.0, 0.0],
          "extensions": ["KHR_materials_emissive_strength": ["emissiveStrength": 3.5]],
        ]
      ],
    ]
    // Strength first, then factor.
    let a = XRLiveRuntimeSession(gltf: gltf)
    a.setMaterialEmissiveStrength(5.0, materialIndex: 0)
    XCTAssertEqual(
      a.materialEmissiveFactor(0)?.x ?? -1, 2.5, accuracy: 1e-5, "strength setter recomputes emission")
    a.setMaterialEmissiveFactor(SIMD3<Float>(1, 0, 0), materialIndex: 0)
    XCTAssertEqual(a.materialEmissiveFactor(0)?.x ?? -1, 5.0, accuracy: 1e-5)
    // Factor first, then strength: same result (matches Android).
    let b = XRLiveRuntimeSession(gltf: gltf)
    b.setMaterialEmissiveFactor(SIMD3<Float>(1, 0, 0), materialIndex: 0)
    XCTAssertEqual(b.materialEmissiveFactor(0)?.x ?? -1, 3.5, accuracy: 1e-5)
    b.setMaterialEmissiveStrength(5.0, materialIndex: 0)
    XCTAssertEqual(b.materialEmissiveFactor(0)?.x ?? -1, 5.0, accuracy: 1e-5)
    XCTAssertEqual(b.materialExtensions(for: 0)?.emissiveStrength ?? -1, 5.0, accuracy: 1e-5)

    // Clones keep base x strength separately (R-5).
    let clone = try XCTUnwrap(
      b.createMaterialInstanceForVariant(
        originalMaterialIndex: 0, newMaterialName: "Clone", variantName: "Alt",
        activateVariant: false))
    XCTAssertEqual(b.materialEmissiveFactor(clone)?.x ?? -1, 5.0, accuracy: 1e-5)
    b.setMaterialEmissiveFactor(SIMD3<Float>(0.2, 0, 0), materialIndex: clone)
    XCTAssertEqual(b.materialEmissiveFactor(clone)?.x ?? -1, 1.0, accuracy: 1e-5)
    b.setMaterialEmissiveStrength(2.0, materialIndex: clone)
    XCTAssertEqual(b.materialEmissiveFactor(clone)?.x ?? -1, 0.4, accuracy: 1e-5)
    XCTAssertEqual(b.materialEmissiveFactor(0)?.x ?? -1, 5.0, accuracy: 1e-5, "original untouched")
  }

  func testInvalidGraphIndexSelectsNoGraph() {
    func session(graph: Any?) -> XRLiveRuntimeSession {
      var ext: [String: Any] = [
        "graphs": [["declarations": [["op": "event/onTick"]], "nodes": [["declaration": 0]]]]
      ]
      if let graph = graph { ext["graph"] = graph }
      return XRLiveRuntimeSession(gltf: [
        "asset": ["version": "2.0"],
        "nodes": [["name": "N"]],
        "extensions": ["KHR_interactivity": ext],
      ])
    }
    XCTAssertTrue(session(graph: nil).hasOnTickInteractivity, "absent graph selects 0")
    XCTAssertTrue(session(graph: 0).hasOnTickInteractivity)
    XCTAssertFalse(session(graph: -1).hasOnTickInteractivity, "-1 selects no graph")
    XCTAssertFalse(session(graph: 0.5).hasOnTickInteractivity, "fractional index selects no graph")
    XCTAssertFalse(session(graph: 1).hasOnTickInteractivity)
  }

  func testRejectedGraphDoesNotSupersedeFallbackClip() {
    func session(nodeCount: Int) -> XRLiveRuntimeSession {
      XRLiveRuntimeSession(gltf: [
        "asset": ["version": "2.0"],
        "nodes": [["name": "N"]],
        "animations": [
          ["name": "Fallback", "extras": ["supersededByInteractivity": true], "samplers": [Any](), "channels": [Any]()]
        ],
        "extensions": [
          "KHR_interactivity": [
            "graph": 0,
            "graphs": [
              [
                "declarations": [["op": "event/onTick"]],
                "nodes": Array(repeating: ["declaration": 0], count: nodeCount),
              ]
            ],
          ]
        ],
      ])
    }
    XCTAssertTrue(session(nodeCount: 2).isAnimationSupersededByInteractivity(0))
    XCTAssertFalse(
      session(nodeCount: XRLiveRuntimeSession.maxGraphNodes + 1).isAnimationSupersededByInteractivity(0),
      "a graph over maxGraphNodes never runs, so it supersedes nothing (PARITY-9)")
  }

  func testTextureSlotTexCoordAndAlphaMaskParity() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [["name": "Card", "mesh": 0]],
      "meshes": [
        [
          "primitives": [
            ["attributes": ["POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2], "material": 0]
          ]
        ]
      ],
      "images": [["name": "img0", "uri": "data:image/png;base64,AAAA"]],
      "textures": [["name": "tex0", "source": 0]],
      "materials": [
        [
          "name": "MaskedMultiUv",
          "alphaMode": "MASK",
          "alphaCutoff": 0.35,
          "pbrMetallicRoughness": [
            "baseColorTexture": ["index": 0],
            "metallicRoughnessTexture": ["index": 0, "texCoord": 1],
          ],
          "emissiveTexture": ["index": 0, "texCoord": 1],
          "normalTexture": [
            "index": 0,
            "texCoord": 0,
            "extensions": ["KHR_texture_transform": ["texCoord": 1, "scale": [2.0, 2.0]]],
          ],
          "occlusionTexture": ["index": 0, "texCoord": 1],
          "extensions": [
            "MOZ_lightmap": ["index": 0, "intensity": 1.25]
          ],
          "extras": [
            "xr": [
              "lightMapMoods": [
                "night": ["index": 0, "intensity": 0.5]
              ]
            ]
          ],
        ],
        [
          "name": "OpaqueDefault",
          "pbrMetallicRoughness": ["baseColorFactor": [1, 1, 1, 1]],
          "extensions": [
            "MOZ_lightmap": ["index": 0]
          ],
        ],
      ],
    ]
    let slots = XRMaterialTextureSlots.parseFromGLTF(gltf)
    XCTAssertEqual(slots.count, 2)
    XCTAssertEqual(slots[0].texture(for: .baseColor)?.texCoord, 0)
    XCTAssertEqual(slots[0].texture(for: .emissive)?.texCoord, 1)
    XCTAssertEqual(slots[0].texture(for: .metallicRoughness)?.texCoord, 1)
    XCTAssertEqual(slots[0].texture(for: .occlusion)?.texCoord, 1)
    XCTAssertEqual(
      slots[0].texture(for: .normal)?.texCoord, 1,
      "KHR_texture_transform.texCoord overrides TextureInfo.texCoord")
    XCTAssertEqual(
      slots[0].texture(for: .lightMap)?.texCoord, 1,
      "MOZ_lightmap without explicit texCoord inherits defaultLmTc (1 with TEXCOORD_1)")
    XCTAssertEqual(slots[0].lightMapTexCoord, 1)
    XCTAssertEqual(slots[0].lightMapMoods["night"]?.texCoord, 1)
    XCTAssertEqual(
      slots[1].texture(for: .lightMap)?.texCoord, 0,
      "MOZ_lightmap without TEXCOORD_1 inherits defaultLmTc (0)")
    XCTAssertEqual(slots[1].lightMapTexCoord, 0)

    let session = XRLiveRuntimeSession(gltf: gltf)
    let mat0 = try XCTUnwrap(session.material(at: 0))
    XCTAssertTrue(mat0.alphaMask, "MASK material exposes alphaMask == true")
    XCTAssertFalse(mat0.alphaBlend)
    XCTAssertEqual(mat0.alphaCutoff, 0.35, accuracy: 1e-5)

    let mat1 = try XCTUnwrap(session.material(at: 1))
    XCTAssertFalse(mat1.alphaMask, "OPAQUE material exposes alphaMask == false")
    XCTAssertEqual(mat1.alphaCutoff, 0.5, accuracy: 1e-5)
  }

  func testDefaultMaterialDoubleSidedFollowsGltf2FrontSideSpec() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "nodes": [
        ["name": "Omitted", "mesh": 0],
        ["name": "ExplicitFalse", "mesh": 1],
        ["name": "ExplicitTrue", "mesh": 2],
      ],
      "meshes": [
        ["primitives": [["material": 0]]],
        ["primitives": [["material": 1]]],
        ["primitives": [["material": 2]]],
      ],
      "materials": [
        ["name": "OmittedMat", "pbrMetallicRoughness": ["baseColorFactor": [1, 1, 1, 1]]],
        ["name": "FrontMat", "doubleSided": false],
        ["name": "DoubleMat", "doubleSided": true],
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertFalse(session.isNodeDoubleSided(0), "Omitted doubleSided must default to FrontSide (false)")
    XCTAssertFalse(session.isNodeDoubleSided(1), "Explicit doubleSided:false must remain false")
    XCTAssertTrue(session.isNodeDoubleSided(2), "Explicit doubleSided:true must preserve true")
  }
}
