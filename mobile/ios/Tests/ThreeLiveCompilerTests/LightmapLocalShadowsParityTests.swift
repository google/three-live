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
}
