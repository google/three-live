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

package com.google.threelive

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * P4-lite cross-platform parity tests for `MOZ_lightmap` (`TEXCOORD_1` + `extras.xr.lightMapMoods`)
 * and deterministic nearest-N local shadow light selection (`max-local-shadow-lights`).
 */
class LightmapLocalShadowsParityTest {

  private fun packGlb(json: String): ByteBuffer {
    val raw = json.toByteArray(Charsets.UTF_8)
    val paddedLen = (raw.size + 3) and 3.inv()
    val totalLen = 12 + 8 + paddedLen
    val buf = ByteBuffer.allocate(totalLen).order(ByteOrder.LITTLE_ENDIAN)
    buf.putInt(0x46546C67) // glTF
    buf.putInt(2)
    buf.putInt(totalLen)
    buf.putInt(paddedLen)
    buf.putInt(0x4E4F534A) // JSON
    buf.put(raw)
    repeat(paddedLen - raw.size) { buf.put(0x20.toByte()) }
    buf.flip()
    return buf
  }

  @Test
  fun mozLightmapAndMoodSwapRoundTrip() {
    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "extensionsUsed": ["MOZ_lightmap"],
        "images": [
          {"uri": "lightmap_day.png", "mimeType": "image/png"},
          {"uri": "lightmap_dusk.png", "mimeType": "image/png"},
          {"uri": "lightmap_night.png", "mimeType": "image/png"}
        ],
        "textures": [
          {"name": "lmDay", "source": 0},
          {"name": "lmDusk", "source": 1},
          {"name": "lmNight", "source": 2}
        ],
        "materials": [
          {
            "name": "PlasterWall",
            "extensions": {
              "MOZ_lightmap": {"index": 0, "texCoord": 1, "intensity": 1.25}
            },
            "extras": {
              "xr": {
                "lightMapMoods": {
                  "dusk": {"index": 1, "texCoord": 1, "intensity": 0.9},
                  "night": {"index": 2, "intensity": 0.45}
                }
              }
            }
          }
        ],
        "meshes": [
          {
            "primitives": [
              {"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2}, "material": 0}
            ]
          }
        ],
        "nodes": [{"name": "Wall", "mesh": 0}]
      }"""

    val session = XRLiveRuntimeSession.fromGlb(packGlb(gltfJson))
    val slots = session.materialTextureSlots(0)
    assertNotNull(slots)
    assertEquals("lmDay", slots!!.texture(TextureSlot.LIGHT_MAP)?.name)
    assertEquals(1, slots.lightMapTexCoord)
    assertEquals(1.25, slots.lightMapIntensity, 1e-6)
    assertEquals("lmDusk", slots.lightMapMoods["dusk"]?.texture?.name)
    assertEquals("lmNight", slots.lightMapMoods["night"]?.texture?.name)

    // base -> dusk -> night -> unlisted -> null (zero drift)
    val base = session.activeLightMap(0)
    assertNotNull(base)
    assertEquals("lightmap_day.png", base!!.texture.source.uri)
    assertEquals(1, base.texCoord)
    assertEquals(1.25, base.intensity, 1e-6)

    val dusk = session.activeLightMap(0, "dusk")
    assertNotNull(dusk)
    assertEquals("lightmap_dusk.png", dusk!!.texture.source.uri)
    assertEquals(1, dusk.texCoord)
    assertEquals(0.9, dusk.intensity, 1e-6)

    val night = session.activeLightMap(0, "NIGHT")
    assertNotNull(night)
    assertEquals("lightmap_night.png", night!!.texture.source.uri)
    assertEquals(1, night.texCoord)
    assertEquals(0.45, night.intensity, 1e-6)

    assertEquals(base, session.activeLightMap(0, "unknown"))
    assertEquals(base, session.activeLightMap(0, null))
    assertEquals(base, session.activeLightMap(0, "off"))
  }

  @Test
  fun mozLightmapDefaultsTexCoordZeroWithoutUv1() {
    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "images": [{"uri": "lm0.png"}],
        "textures": [{"name": "lm0", "source": 0}],
        "materials": [{"extensions": {"MOZ_lightmap": {"index": 0}}}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "material": 0}]}],
        "nodes": [{"name": "Quad", "mesh": 0}]
      }"""
    val session = XRLiveRuntimeSession.fromGlb(packGlb(gltfJson))
    val slots = session.materialTextureSlots(0)!!
    assertEquals(0, slots.lightMapTexCoord)
    assertEquals(1.0, slots.lightMapIntensity, 1e-6)
  }

  @Test
  fun selectNearestLocalShadowLightsGoldenParity() {
    // Identical golden fixture shared with Web TS, Rust, and iOS Swift.
    val candidates =
      listOf(
        LocalShadowLightCandidate(id = 0, x = 10.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 1, x = 1.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 2, x = 3.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 3, x = 2.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 4, x = 8.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 5, x = 4.0, y = 0.0, z = 0.0, intensity = 30.0),
        LocalShadowLightCandidate(
          id = 6,
          x = 0.5,
          y = 0.0,
          z = 0.0,
          intensity = 100.0,
          range = 0.1,
        ),
        LocalShadowLightCandidate(id = 7, x = 5.0, y = 0.0, z = 0.0, intensity = 10.0),
      )
    assertEquals(
      listOf(1, 3, 5, 2),
      RenderScalePolicy.selectNearestLocalShadowLights(candidates, 0.0, 0.0, 0.0, maxCount = 4),
    )
    assertEquals(
      emptyList<Int>(),
      RenderScalePolicy.selectNearestLocalShadowLights(candidates, 0.0, 0.0, 0.0, maxCount = 0),
    )
  }

  @Test
  fun selectNearestLocalShadowLightsHysteresisAndTieBreak() {
    val pair =
      listOf(
        LocalShadowLightCandidate(
          id = 0,
          x = 0.0,
          y = 0.0,
          z = 0.0,
          intensity = 10.0,
          isCurrentlyActive = true,
        ),
        LocalShadowLightCandidate(
          id = 1,
          x = 10.0,
          y = 0.0,
          z = 0.0,
          intensity = 10.0,
          isCurrentlyActive = false,
        ),
      )
    // Ratio 1.166 < 1.25 -> keep active light 0.
    assertEquals(
      listOf(0),
      RenderScalePolicy.selectNearestLocalShadowLights(pair, 5.2, 0.0, 0.0, maxCount = 1),
    )
    // Ratio 1.589 > 1.25 -> switch cleanly to light 1.
    assertEquals(
      listOf(1),
      RenderScalePolicy.selectNearestLocalShadowLights(pair, 5.6, 0.0, 0.0, maxCount = 1),
    )

    // Deterministic ascending id tie-break.
    val tied =
      listOf(
        LocalShadowLightCandidate(id = 7, x = 2.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 2, x = -2.0, y = 0.0, z = 0.0, intensity = 10.0),
        LocalShadowLightCandidate(id = 5, x = 0.0, y = 2.0, z = 0.0, intensity = 10.0),
      )
    assertEquals(
      listOf(2, 5),
      RenderScalePolicy.selectNearestLocalShadowLights(tied, 0.0, 0.0, 0.0, maxCount = 2),
    )

    // Clamping + non-finite guards.
    assertEquals(0, RenderScalePolicy.clampMaxLocalShadowLights(-5))
    assertEquals(16, RenderScalePolicy.clampMaxLocalShadowLights(99))
    assertEquals(4, RenderScalePolicy.clampMaxLocalShadowLights(Double.NaN))
    assertEquals(4, RenderScalePolicy.clampMaxLocalShadowLights(Double.POSITIVE_INFINITY))
    assertEquals(0, RenderScalePolicy.clampMaxLocalShadowLights(-2.0))
    assertEquals(16, RenderScalePolicy.clampMaxLocalShadowLights(1e12))
    assertEquals(3, RenderScalePolicy.clampMaxLocalShadowLights(2.5))
  }

  @Test
  fun sessionLocalShadowSelectionExcludesDirectionalAndNonShadowLights() {
    val gltfJson =
      """{
        "asset": {"version": "2.0"},
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [
              {"type": "directional", "intensity": 50, "extras": {"shadow": {"cast": true}}},
              {"type": "point", "intensity": 100, "extras": {"shadow": {"cast": false}}},
              {"type": "point", "intensity": 10, "extras": {"shadow": {"cast": true}}},
              {"type": "spot", "intensity": 10, "extras": {"shadow": {"cast": true}}},
              {"type": "point", "intensity": 10, "extras": {"shadow": {"cast": true}}}
            ]
          }
        },
        "nodes": [
          {"translation": [0, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 0}}},
          {"translation": [0.1, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 1}}},
          {"translation": [9, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 2}}},
          {"translation": [1, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 3}}},
          {"translation": [3, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 4}}}
        ]
      }"""
    val session = XRLiveRuntimeSession.fromGlb(packGlb(gltfJson))
    assertEquals(4, session.maxLocalShadowLights)
    session.setMaxLocalShadowLights(99)
    assertEquals(16, session.maxLocalShadowLights)
    session.setMaxLocalShadowLights(-1)
    assertEquals(0, session.maxLocalShadowLights)
    assertEquals(emptyList<Int>(), session.activeLocalShadowLightIndices(0.0, 0.0, 0.0))
    session.setMaxLocalShadowLights(2)
    assertEquals(listOf(3, 4), session.activeLocalShadowLightIndices(0.0, 0.0, 0.0))

    // Verify KHR_texture_transform.texCoord precedence, proto-key rejection, castShadow alias & zero-intensity exclusion.
    val xtJson =
      """{
        "asset": {"version": "2.0"},
        "images": [{"uri": "lm.png"}],
        "textures": [{"name": "lm", "source": 0}],
        "materials": [{
          "extensions": {
            "MOZ_lightmap": {
              "index": 0,
              "texCoord": 1,
              "extensions": {"KHR_texture_transform": {"texCoord": 0}}
            }
          }
        }],
        "extensions": {
          "KHR_lights_punctual": {
            "lights": [
              {"type": "spot", "intensity": 0, "extras": {"castShadow": true}},
              {"type": "spot", "intensity": 8, "extras": {"xr": {"castShadow": true}}}
            ]
          }
        },
        "nodes": [
          {"translation": [0.5, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 0}}},
          {"translation": [4, 0, 0], "extensions": {"KHR_lights_punctual": {"light": 1}}}
        ]
      }"""
    val xtGlb = packGlb(xtJson)
    val xtSession = XRLiveRuntimeSession.fromGlb(xtGlb)
    val xtSlots = xtSession.materialTextureSlots(0)!!
    assertEquals(0, xtSlots.lightMapTexCoord)
    xtSlots.putLightMapMood("__proto__", LightMapMoodEntry(TextureState(name = "bad"), -1, Double.NaN))
    assertEquals(null, xtSlots.lightMapMoods["__proto__"])
    assertEquals(listOf(1), xtSession.activeLocalShadowLightIndices(0.0, 0.0, 0.0))
    val idx = GltfSceneIndex.fromGlb(packGlb(xtJson))!!
    assertEquals(true, idx.punctualLights[0].shadow?.cast)
    assertEquals(true, idx.punctualLights[1].shadow?.cast)
  }
}
