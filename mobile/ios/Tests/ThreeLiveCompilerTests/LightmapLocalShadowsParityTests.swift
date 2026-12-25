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

@testable import ThreeLiveRuntime

/// P4-lite cross-platform parity tests for `MOZ_lightmap` (`TEXCOORD_1` + `extras.xr.lightMapMoods`)
/// and deterministic nearest-N local shadow light selection (`max-local-shadow-lights`).
final class LightmapLocalShadowsParityTests: XCTestCase {

  func testMozLightmapAndMoodSwapRoundTrip() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "extensionsUsed": ["MOZ_lightmap"],
      "images": [
        ["uri": "lightmap_day.png", "mimeType": "image/png"],
        ["uri": "lightmap_dusk.png", "mimeType": "image/png"],
        ["uri": "lightmap_night.png", "mimeType": "image/png"],
      ],
      "textures": [
        ["name": "lmDay", "source": 0],
        ["name": "lmDusk", "source": 1],
        ["name": "lmNight", "source": 2],
      ],
      "materials": [
        [
          "name": "PlasterWall",
          "extensions": [
            "MOZ_lightmap": [
              "index": 0,
              "texCoord": 1,
              "intensity": 1.25,
            ]
          ],
          "extras": [
            "xr": [
              "lightMapMoods": [
                "dusk": ["index": 1, "texCoord": 1, "intensity": 0.9],
                "night": ["index": 2, "intensity": 0.45],
              ]
            ]
          ],
        ]
      ],
      "meshes": [
        [
          "primitives": [
            [
              "attributes": ["POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2],
              "material": 0,
            ]
          ]
        ]
      ],
      "nodes": [["name": "Wall", "mesh": 0]],
    ]

    let session = XRLiveRuntimeSession(gltf: gltf)
    let slots = try XCTUnwrap(session.materialTextureSlots(for: 0))
    XCTAssertEqual(slots.texture(for: .lightMap)?.name, "lmDay")
    XCTAssertEqual(slots.lightMapTexCoord, 1)
    XCTAssertEqual(slots.lightMapIntensity, 1.25, accuracy: 1e-6)
    XCTAssertEqual(slots.lightMapMoods["dusk"]?.name, "lmDusk")
    XCTAssertEqual(slots.lightMapMoods["night"]?.name, "lmNight")

    // base -> dusk -> night -> unlisted -> nil (zero drift)
    let base = try XCTUnwrap(session.activeLightMap(forMaterial: 0))
    XCTAssertEqual(base.texture.source.uri, "lightmap_day.png")
    XCTAssertEqual(base.texCoord, 1)
    XCTAssertEqual(base.intensity, 1.25, accuracy: 1e-6)

    let dusk = try XCTUnwrap(session.activeLightMap(forMaterial: 0, mood: "dusk"))
    XCTAssertEqual(dusk.texture.source.uri, "lightmap_dusk.png")
    XCTAssertEqual(dusk.texCoord, 1)
    XCTAssertEqual(dusk.intensity, 0.9, accuracy: 1e-6)

    let night = try XCTUnwrap(session.activeLightMap(forMaterial: 0, mood: "NIGHT"))
    XCTAssertEqual(night.texture.source.uri, "lightmap_night.png")
    XCTAssertEqual(night.texCoord, 1)
    XCTAssertEqual(night.intensity, 0.45, accuracy: 1e-6)

    let restored = try XCTUnwrap(session.activeLightMap(forMaterial: 0, mood: "unknown"))
    XCTAssertEqual(restored, base)
    XCTAssertEqual(session.activeLightMap(forMaterial: 0, mood: nil), base)
    XCTAssertEqual(session.activeLightMap(forMaterial: 0, mood: "off"), base)
  }

  func testMozLightmapDefaultsTexCoordZeroWithoutUv1() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["uri": "lm0.png"]],
      "textures": [["name": "lm0", "source": 0]],
      "materials": [
        ["extensions": ["MOZ_lightmap": ["index": 0]]]
      ],
      "meshes": [
        ["primitives": [["attributes": ["POSITION": 0, "TEXCOORD_0": 1], "material": 0]]]
      ],
    ]
    let parsed = XRMaterialTextureSlots.parseFromGLTF(gltf)
    let first = try XCTUnwrap(parsed.first)
    XCTAssertEqual(first.lightMapTexCoord, 0)
    XCTAssertEqual(first.lightMapIntensity, 1.0, accuracy: 1e-6)
  }

  func testSelectNearestLocalShadowLightsGoldenParity() {
    // Identical golden fixture shared with Web TS, Rust, and Android Kotlin.
    let candidates: [XRLocalShadowLightCandidate] = [
      XRLocalShadowLightCandidate(id: 0, position: SIMD3<Double>(10, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 1, position: SIMD3<Double>(1, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 2, position: SIMD3<Double>(3, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 3, position: SIMD3<Double>(2, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 4, position: SIMD3<Double>(8, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 5, position: SIMD3<Double>(4, 0, 0), intensity: 30),
      XRLocalShadowLightCandidate(
        id: 6, position: SIMD3<Double>(0.5, 0, 0), intensity: 100, range: 0.1),
      XRLocalShadowLightCandidate(id: 7, position: SIMD3<Double>(5, 0, 0), intensity: 10),
    ]
    let top4 = RenderScalePolicy.selectNearestLocalShadowLights(
      candidates: candidates,
      cameraPosition: SIMD3<Double>(0, 0, 0),
      maxCount: 4
    )
    XCTAssertEqual(top4, [1, 3, 5, 2])
    XCTAssertEqual(
      RenderScalePolicy.selectNearestLocalShadowLights(
        candidates: candidates,
        cameraPosition: SIMD3<Double>(0, 0, 0),
        maxCount: 0
      ),
      []
    )
  }

  func testSelectNearestLocalShadowLightsHysteresisAndTieBreak() {
    let pair: [XRLocalShadowLightCandidate] = [
      XRLocalShadowLightCandidate(
        id: 0, position: SIMD3<Double>(0, 0, 0), intensity: 10, isCurrentlyActive: true),
      XRLocalShadowLightCandidate(
        id: 1, position: SIMD3<Double>(10, 0, 0), intensity: 10, isCurrentlyActive: false),
    ]
    // Slightly past midpoint (ratio 1.166 < 1.25) -> stick to active light 0.
    XCTAssertEqual(
      RenderScalePolicy.selectNearestLocalShadowLights(
        candidates: pair, cameraPosition: SIMD3<Double>(5.2, 0, 0), maxCount: 1),
      [0]
    )
    // Clearly past 1.25x margin (ratio 1.589 > 1.25) -> switch cleanly to light 1.
    XCTAssertEqual(
      RenderScalePolicy.selectNearestLocalShadowLights(
        candidates: pair, cameraPosition: SIMD3<Double>(5.6, 0, 0), maxCount: 1),
      [1]
    )

    // Deterministic ascending id tie-break.
    let tied: [XRLocalShadowLightCandidate] = [
      XRLocalShadowLightCandidate(id: 7, position: SIMD3<Double>(2, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 2, position: SIMD3<Double>(-2, 0, 0), intensity: 10),
      XRLocalShadowLightCandidate(id: 5, position: SIMD3<Double>(0, 2, 0), intensity: 10),
    ]
    XCTAssertEqual(
      RenderScalePolicy.selectNearestLocalShadowLights(
        candidates: tied, cameraPosition: SIMD3<Double>(0, 0, 0), maxCount: 2),
      [2, 5]
    )

    // Clamping + non-finite guards.
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(-5), 0)
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(99), 16)
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(double: .nan), 4)
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(double: .infinity), 4)
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(double: -2.0), 0)
    XCTAssertEqual(RenderScalePolicy.clampMaxLocalShadowLights(double: 1e12), 16)
  }

  func testSessionLocalShadowSelectionExcludesDirectionalAndNonShadowLights() {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "extensions": [
        "KHR_lights_punctual": [
          "lights": [
            ["type": "directional", "intensity": 50, "extras": ["shadow": ["cast": true]]],
            ["type": "point", "intensity": 100, "extras": ["shadow": ["cast": false]]],
            ["type": "point", "intensity": 10, "extras": ["shadow": ["cast": true]]],
            ["type": "spot", "intensity": 10, "extras": ["shadow": ["cast": true]]],
            ["type": "point", "intensity": 10, "extras": ["shadow": ["cast": true]]],
          ]
        ]
      ],
      "nodes": [
        ["translation": [0, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 0]]],
        ["translation": [0.1, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 1]]],
        ["translation": [9, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 2]]],
        ["translation": [1, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 3]]],
        ["translation": [3, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 4]]],
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertEqual(session.maxLocalShadowLights, 4)
    session.setMaxLocalShadowLights(99)
    XCTAssertEqual(session.maxLocalShadowLights, 16)
    session.setMaxLocalShadowLights(-1)
    XCTAssertEqual(session.maxLocalShadowLights, 0)
    XCTAssertEqual(session.activeLocalShadowLightIndices(cameraPosition: SIMD3<Float>(0, 0, 0)), [])
    session.setMaxLocalShadowLights(2)
    let active = session.activeLocalShadowLightIndices(cameraPosition: SIMD3<Float>(0, 0, 0))
    XCTAssertEqual(active, [3, 4])

    // Verify KHR_texture_transform.texCoord precedence + extras.castShadow alias + zero-intensity exclusion.
    let xtGltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["uri": "lm.png"]],
      "textures": [["name": "lm", "source": 0]],
      "materials": [
        [
          "extensions": [
            "MOZ_lightmap": [
              "index": 0,
              "texCoord": 1,
              "extensions": ["KHR_texture_transform": ["texCoord": 0]],
            ]
          ]
        ]
      ],
      "extensions": [
        "KHR_lights_punctual": [
          "lights": [
            ["type": "spot", "intensity": 0, "extras": ["castShadow": true]],
            ["type": "spot", "intensity": 8, "extras": ["xr": ["castShadow": true]]],
          ]
        ]
      ],
      "nodes": [
        ["translation": [0.5, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 0]]],
        ["translation": [4, 0, 0], "extensions": ["KHR_lights_punctual": ["light": 1]]],
      ],
    ]
    let xtSession = XRLiveRuntimeSession(gltf: xtGltf)
    XCTAssertEqual(xtSession.materialTextureSlots(for: 0)?.lightMapTexCoord, 0)
    XCTAssertEqual(xtSession.activeLocalShadowLightIndices(cameraPosition: SIMD3<Float>(0, 0, 0)), [1])
  }

  private static func packGlb(json: [String: Any], bin: Data = Data()) throws -> Data {
    var jsonData = try JSONSerialization.data(withJSONObject: json)
    while jsonData.count % 4 != 0 { jsonData.append(0x20) }
    var binData = bin
    while binData.count % 4 != 0 { binData.append(0x00) }
    let hasBin = !binData.isEmpty
    let total = 12 + 8 + jsonData.count + (hasBin ? 8 + binData.count : 0)
    var out = Data(capacity: total)
    func putU32(_ v: UInt32) {
      var le = v.littleEndian
      withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
    }
    putU32(0x46546C67)
    putU32(2)
    putU32(UInt32(total))
    putU32(UInt32(jsonData.count))
    putU32(0x4E4F534A)
    out.append(jsonData)
    if hasBin {
      putU32(UInt32(binData.count))
      putU32(0x004E4942)
      out.append(binData)
    }
    return out
  }

  private static func unpackGlbJson(_ glb: Data) throws -> [String: Any] {
    let jlen = glb.withUnsafeBytes { ptr -> Int in
      Int(UInt32(littleEndian: ptr.loadUnaligned(fromByteOffset: 12, as: UInt32.self)))
    }
    let obj = try JSONSerialization.jsonObject(with: glb.subdata(in: 20..<(20 + jlen)))
    return try XCTUnwrap(obj as? [String: Any])
  }

  func testF1BatchedPooledExternalGlbAndAssetResolverLightmapRemap() throws {
    // 1. Batched + pooled external GLB (shared bufferViews with non-zero byteOffset, normalized
    //    u16 TEXCOORD_1, RGB8 PNG lightmaps, JPEG albedo, EXT_meshopt_compression fallback buffer).
    let processedGltf: [String: Any] = [
      "asset": ["version": "2.0", "generator": "F1-External-PassThrough"],
      "extensionsUsed": ["MOZ_lightmap", "KHR_mesh_quantization", "EXT_meshopt_compression"],
      "buffers": [
        ["byteLength": 512],
        ["byteLength": 256, "extensions": ["EXT_meshopt_compression": ["fallback": true]]],
      ],
      "bufferViews": [
        ["buffer": 0, "byteOffset": 0, "byteLength": 64],
        ["buffer": 0, "byteOffset": 64, "byteLength": 64],
        ["buffer": 0, "byteOffset": 128, "byteLength": 64],
        ["buffer": 0, "byteOffset": 192, "byteLength": 64],
        ["buffer": 1, "byteOffset": 0, "byteLength": 96, "byteStride": 4, "target": 34962],
      ],
      "accessors": [
        ["bufferView": 4, "componentType": 5122, "normalized": true, "count": 3, "type": "VEC3"],
        ["bufferView": 4, "byteOffset": 24, "componentType": 5123, "normalized": true, "count": 3, "type": "VEC2"],
        ["bufferView": 4, "byteOffset": 36, "componentType": 5123, "normalized": true, "count": 3, "type": "VEC2"],
      ],
      "images": [
        ["bufferView": 0, "mimeType": "image/jpeg", "name": "albedo_jpg"],
        ["bufferView": 1, "mimeType": "image/png", "name": "lm_day_rgb8"],
        ["bufferView": 2, "mimeType": "image/png", "name": "lm_dusk_rgb8"],
        ["bufferView": 3, "mimeType": "image/png", "name": "lm_night_rgb8"],
      ],
      "textures": [
        ["name": "albedoTex", "source": 0],
        ["name": "lmDayRgb8", "source": 1],
        ["name": "lmDuskRgb8", "source": 2],
        ["name": "lmNightRgb8", "source": 3],
      ],
      "materials": [
        [
          "name": "BatchedBakedWall",
          "pbrMetallicRoughness": ["baseColorTexture": ["index": 0]],
          "extensions": [
            "MOZ_lightmap": ["index": 1, "texCoord": 1, "intensity": 1.4],
          ],
          "extras": [
            "xr": [
              "lightMapMoods": [
                "dusk": ["index": 2, "texCoord": 1, "intensity": 0.85],
                "night": ["index": 3, "intensity": 0.35],
              ],
            ],
          ],
        ],
      ],
      "meshes": [
        [
          "name": "Batch_default_mat0_0",
          "primitives": [
            ["attributes": ["POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2], "material": 0],
          ],
        ],
      ],
      "nodes": [["name": "Batch_default_mat0_0", "mesh": 0]],
    ]
    let session = XRLiveRuntimeSession(gltf: processedGltf)
    let slots = try XCTUnwrap(session.materialTextureSlots(for: 0))
    XCTAssertEqual(slots.lightMapTexCoord, 1)
    XCTAssertEqual(slots.lightMapIntensity, 1.4, accuracy: 1e-6)
    let baseLm = try XCTUnwrap(session.activeLightMap(forMaterial: 0))
    XCTAssertEqual(baseLm.texture.name, "lmDayRgb8")
    XCTAssertEqual(baseLm.texture.source.bufferView, 1)
    XCTAssertEqual(baseLm.texture.source.mimeType, "image/png")
    let duskLm = try XCTUnwrap(session.activeLightMap(forMaterial: 0, mood: "dusk"))
    XCTAssertEqual(duskLm.texture.name, "lmDuskRgb8")
    XCTAssertEqual(duskLm.texture.source.bufferView, 2)
    XCTAssertEqual(duskLm.texCoord, 1)
    let nightLm = try XCTUnwrap(session.activeLightMap(forMaterial: 0, mood: "NIGHT"))
    XCTAssertEqual(nightLm.texture.name, "lmNightRgb8")
    XCTAssertEqual(nightLm.intensity, 0.35, accuracy: 1e-6)
    XCTAssertEqual(session.activeLightMap(forMaterial: 0, mood: nil), baseLm)

    // 2. AssetResolver remaps MOZ_lightmap (with intensity) + lightMapMoods by texBase = 2,
    //    auto-propagates MOZ_lightmap to extensionsUsed, and rejects out-of-range mood indices.
    let bin = Data(repeating: 0, count: 96)
    let baseGlb = try Self.packGlb(
      json: [
        "asset": ["version": "2.0"],
        "buffers": [["byteLength": 16]],
        "bufferViews": [
          ["buffer": 0, "byteOffset": 0, "byteLength": 8],
          ["buffer": 0, "byteOffset": 8, "byteLength": 8],
        ],
        "images": [
          ["bufferView": 0, "mimeType": "image/png"],
          ["bufferView": 1, "mimeType": "image/png"],
        ],
        "textures": [["name": "base0", "source": 0], ["name": "base1", "source": 1]],
        "materials": [["name": "BaseMat"]],
        "nodes": [
          ["name": "Slot", "extras": ["asset": ["id": "prop", "fit": "none", "anchor": "origin"]]],
        ],
        "scenes": [["nodes": [0]]],
        "scene": 0,
      ],
      bin: Data(repeating: 0, count: 16)
    )
    func makeAssetGlb(duskIndex: Int) throws -> Data {
      return try Self.packGlb(
        json: [
          "asset": ["version": "2.0"],
          "buffers": [["byteLength": 96]],
          "bufferViews": [
            ["buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962],
            ["buffer": 0, "byteOffset": 36, "byteLength": 24, "target": 34962],
            ["buffer": 0, "byteOffset": 60, "byteLength": 24, "target": 34962],
            ["buffer": 0, "byteOffset": 84, "byteLength": 4],
            ["buffer": 0, "byteOffset": 88, "byteLength": 4],
          ],
          "accessors": [
            ["bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]],
            ["bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2"],
            ["bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC2"],
          ],
          "images": [
            ["bufferView": 3, "mimeType": "image/png"],
            ["bufferView": 4, "mimeType": "image/png"],
          ],
          "textures": [["name": "assetDay", "source": 0], ["name": "assetDusk", "source": 1]],
          "materials": [
            [
              "name": "AssetMat",
              "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 1.2]],
              "extras": ["xr": ["lightMapMoods": ["dusk": ["index": duskIndex, "texCoord": 1, "intensity": 0.7]], "lightMapElectric": ["index": 1, "texCoord": 1, "intensity": 0.6]]],
            ],
          ],
          "meshes": [
            ["primitives": [["attributes": ["POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2], "material": 0]]],
          ],
          "nodes": [["name": "PropRoot", "mesh": 0]],
          "scenes": [["nodes": [0]]],
          "scene": 0,
        ],
        bin: bin
      )
    }
    let goodAsset = try makeAssetGlb(duskIndex: 1)
    let res = AssetResolver.resolve(sceneGlb: baseGlb) { _, _ in goodAsset }
    XCTAssertEqual(res.resolved.count, 1)
    XCTAssertTrue(res.diagnostics.isEmpty)
    let outJson = try Self.unpackGlbJson(res.glb)
    let extsUsed = (outJson["extensionsUsed"] as? [String]) ?? []
    XCTAssertTrue(extsUsed.contains("MOZ_lightmap"))
    let splicedSession = XRLiveRuntimeSession(gltf: outJson)
    XCTAssertEqual(splicedSession.activeLightMap(forMaterial: 1)?.texture.name, "assetDay")
    XCTAssertEqual(splicedSession.activeLightMap(forMaterial: 1, mood: "dusk")?.texture.name, "assetDusk")
    XCTAssertEqual(splicedSession.effectiveElectricLightMap(forMaterial: 1, daylight: nil)?.texture.name, "assetDusk")

    let badAsset = try makeAssetGlb(duskIndex: 99)
    let badRes = AssetResolver.resolve(sceneGlb: baseGlb) { _, _ in badAsset }
    XCTAssertTrue(badRes.resolved.isEmpty)
    XCTAssertEqual(badRes.diagnostics.first?.code, "ASSET_INVALID_GLB")
  }

  func testDualAdditiveLightMapElectricParsingAndModulation() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["uri": "sky.png"], ["uri": "elec.png"]],
      "textures": [["name": "lmSky", "source": 0], ["name": "lmElec", "source": 1]],
      "materials": [
        [
          "name": "DualWall",
          "extensions": ["MOZ_lightmap": ["index": 0, "texCoord": 1, "intensity": 1.4]],
          "extras": [
            "xr": [
              "lightMapRole": "sky-ambient",
              "lightMapElectric": ["index": 1, "texCoord": 1, "intensity": 0.9],
            ],
          ],
        ],
        [
          "name": "ElecOnly",
          "extras": ["xr": ["lightMapElectric": ["index": 1]]],
        ],
      ],
      "meshes": [
        ["primitives": [["attributes": ["POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2], "material": 0]]],
        ["primitives": [["attributes": ["POSITION": 0, "TEXCOORD_0": 1], "material": 1]]],
      ],
      "accessors": [[:], [:], [:]],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    let dualEl = try XCTUnwrap(session.effectiveElectricLightMap(forMaterial: 0, daylight: nil))
    XCTAssertEqual(dualEl.texture.name, "lmElec")
    XCTAssertEqual(dualEl.texCoord, 1)
    XCTAssertEqual(dualEl.intensity, 0.9, accuracy: 1e-6)
    XCTAssertEqual(dualEl.role, .electric)
    let elecOnly = try XCTUnwrap(session.effectiveElectricLightMap(forMaterial: 1, daylight: nil))
    XCTAssertEqual(elecOnly.texCoord, 0)
    XCTAssertEqual(elecOnly.intensity, 1.0, accuracy: 1e-6)

    let noon = DaylightController.evaluateDaylightState(hour: 12.0, sunAzimuthDeg: 145.0)
    let night = DaylightController.evaluateDaylightState(hour: 22.5, sunAzimuthDeg: 145.0)
    let elNoon = try XCTUnwrap(
      session.effectiveElectricLightMap(forMaterial: 0, daylight: noon, lampsMode: .auto))
    let elNight = try XCTUnwrap(
      session.effectiveElectricLightMap(forMaterial: 0, daylight: night, lampsMode: .auto))
    let elNightOff = try XCTUnwrap(
      session.effectiveElectricLightMap(forMaterial: 0, daylight: night, lampsMode: .off))
    XCTAssertLessThan(elNoon.intensity, 0.05)
    XCTAssertEqual(elNight.intensity, 0.9, accuracy: 0.05)
    XCTAssertEqual(elNightOff.intensity, 0.0, accuracy: 1e-6)
  }
}
