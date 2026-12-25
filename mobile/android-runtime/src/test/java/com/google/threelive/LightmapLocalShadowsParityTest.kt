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

  private fun packGlbBytes(json: String, binSize: Int): ByteArray {
    val raw = json.toByteArray(Charsets.UTF_8)
    val paddedJson = (raw.size + 3) and 3.inv()
    val paddedBin = (binSize + 3) and 3.inv()
    val totalLen = 12 + 8 + paddedJson + if (paddedBin > 0) 8 + paddedBin else 0
    val buf = ByteBuffer.allocate(totalLen).order(ByteOrder.LITTLE_ENDIAN)
    buf.putInt(0x46546C67)
    buf.putInt(2)
    buf.putInt(totalLen)
    buf.putInt(paddedJson)
    buf.putInt(0x4E4F534A)
    buf.put(raw)
    repeat(paddedJson - raw.size) { buf.put(0x20.toByte()) }
    if (paddedBin > 0) {
      buf.putInt(paddedBin)
      buf.putInt(0x004E4942)
      buf.put(ByteArray(paddedBin))
    }
    return buf.array()
  }

  @Test
  fun f1BatchedPooledExternalGlbAndAssetResolverLightmapRemap() {
    // 1. Batched + pooled external GLB (shared bufferView with non-zero byteOffset, normalized
    //    u16 TEXCOORD_1, RGB8 PNG lightmaps, JPEG albedo, EXT_meshopt_compression fallback buffer).
    val processedJson =
      """{
        "asset": {"version": "2.0", "generator": "F1-External-PassThrough"},
        "extensionsUsed": ["MOZ_lightmap", "KHR_mesh_quantization", "EXT_meshopt_compression"],
        "buffers": [
          {"byteLength": 512},
          {"byteLength": 256, "extensions": {"EXT_meshopt_compression": {"fallback": true}}}
        ],
        "bufferViews": [
          {"buffer": 0, "byteOffset": 0, "byteLength": 64},
          {"buffer": 0, "byteOffset": 64, "byteLength": 64},
          {"buffer": 0, "byteOffset": 128, "byteLength": 64},
          {"buffer": 0, "byteOffset": 192, "byteLength": 64},
          {"buffer": 1, "byteOffset": 0, "byteLength": 96, "byteStride": 4, "target": 34962}
        ],
        "accessors": [
          {"bufferView": 4, "componentType": 5122, "normalized": true, "count": 3, "type": "VEC3"},
          {"bufferView": 4, "byteOffset": 24, "componentType": 5123, "normalized": true, "count": 3, "type": "VEC2"},
          {"bufferView": 4, "byteOffset": 36, "componentType": 5123, "normalized": true, "count": 3, "type": "VEC2"}
        ],
        "images": [
          {"bufferView": 0, "mimeType": "image/jpeg", "name": "albedo_jpg"},
          {"bufferView": 1, "mimeType": "image/png", "name": "lm_day_rgb8"},
          {"bufferView": 2, "mimeType": "image/png", "name": "lm_dusk_rgb8"},
          {"bufferView": 3, "mimeType": "image/png", "name": "lm_night_rgb8"}
        ],
        "textures": [
          {"name": "albedoTex", "source": 0},
          {"name": "lmDayRgb8", "source": 1},
          {"name": "lmDuskRgb8", "source": 2},
          {"name": "lmNightRgb8", "source": 3}
        ],
        "materials": [{
          "name": "BatchedBakedWall",
          "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
          "extensions": {"MOZ_lightmap": {"index": 1, "texCoord": 1, "intensity": 1.4}},
          "extras": {
            "xr": {
              "lightMapMoods": {
                "dusk": {"index": 2, "texCoord": 1, "intensity": 0.85},
                "night": {"index": 3, "intensity": 0.35}
              }
            }
          }
        }],
        "meshes": [{
          "name": "Batch_default_mat0_0",
          "primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2}, "material": 0}]
        }],
        "nodes": [{"name": "Batch_default_mat0_0", "mesh": 0}]
      }"""
    val session = XRLiveRuntimeSession.fromGlb(packGlb(processedJson))
    val slots = session.materialTextureSlots(0)!!
    assertEquals(1, slots.lightMapTexCoord)
    assertEquals(1.4, slots.lightMapIntensity, 1e-6)
    val baseLm = session.activeLightMap(0)!!
    assertEquals("lmDayRgb8", baseLm.texture.name)
    assertEquals(1, baseLm.texture.source.bufferView)
    assertEquals("image/png", baseLm.texture.source.mimeType)
    val duskLm = session.activeLightMap(0, "dusk")!!
    assertEquals("lmDuskRgb8", duskLm.texture.name)
    assertEquals(2, duskLm.texture.source.bufferView)
    assertEquals(1, duskLm.texCoord)
    val nightLm = session.activeLightMap(0, "NIGHT")!!
    assertEquals("lmNightRgb8", nightLm.texture.name)
    assertEquals(0.35, nightLm.intensity, 1e-6)
    assertEquals(baseLm, session.activeLightMap(0, null))

    // 2. AssetResolver remaps MOZ_lightmap (with intensity) + lightMapMoods by texBase = 2,
    //    auto-propagates MOZ_lightmap to extensionsUsed, and rejects out-of-range mood indices.
    val baseGlb =
      packGlbBytes(
        """{
          "asset": {"version": "2.0"},
          "buffers": [{"byteLength": 16}],
          "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 8},
            {"buffer": 0, "byteOffset": 8, "byteLength": 8}
          ],
          "images": [
            {"bufferView": 0, "mimeType": "image/png"},
            {"bufferView": 1, "mimeType": "image/png"}
          ],
          "textures": [{"name": "base0", "source": 0}, {"name": "base1", "source": 1}],
          "materials": [{"name": "BaseMat"}],
          "nodes": [{"name": "Slot", "extras": {"asset": {"id": "prop", "fit": "none", "anchor": "origin"}}}],
          "scenes": [{"nodes": [0]}],
          "scene": 0
        }""",
        16,
      )
    fun makeAssetGlb(duskIndex: Int): ByteArray =
      packGlbBytes(
        """{
          "asset": {"version": "2.0"},
          "buffers": [{"byteLength": 96}],
          "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962},
            {"buffer": 0, "byteOffset": 36, "byteLength": 24, "target": 34962},
            {"buffer": 0, "byteOffset": 60, "byteLength": 24, "target": 34962},
            {"buffer": 0, "byteOffset": 84, "byteLength": 4},
            {"buffer": 0, "byteOffset": 88, "byteLength": 4}
          ],
          "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]},
            {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2"},
            {"bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC2"}
          ],
          "images": [
            {"bufferView": 3, "mimeType": "image/png"},
            {"bufferView": 4, "mimeType": "image/png"}
          ],
          "textures": [{"name": "assetDay", "source": 0}, {"name": "assetDusk", "source": 1}],
          "materials": [{
            "name": "AssetMat",
            "extensions": {"MOZ_lightmap": {"index": 0, "texCoord": 1, "intensity": 1.2}},
            "extras": {"xr": {"lightMapMoods": {"dusk": {"index": $duskIndex, "texCoord": 1, "intensity": 0.7}}, "lightMapElectric": {"index": 1, "texCoord": 1, "intensity": 0.6}}}
          }],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2}, "material": 0}]}],
          "nodes": [{"name": "PropRoot", "mesh": 0}],
          "scenes": [{"nodes": [0]}],
          "scene": 0
        }""",
        96,
      )
    val goodAsset = makeAssetGlb(1)
    val res = AssetResolver.resolve(baseGlb) { _, _ -> goodAsset }
    assertEquals(1, res.resolved.size)
    assertEquals(0, res.diagnostics.size)
    val splicedJlen = ByteBuffer.wrap(res.glb, 12, 4).order(ByteOrder.LITTLE_ENDIAN).int
    val splicedJsonStr = String(res.glb, 20, splicedJlen, Charsets.UTF_8).trimEnd('\u0000', ' ')
    val splicedRoot = MiniJson.parseObjectOrNull(splicedJsonStr)!!
    val extsUsed = MiniJson.asList(splicedRoot["extensionsUsed"])!!
    assertEquals(true, extsUsed.contains("MOZ_lightmap"))
    val splicedSession = XRLiveRuntimeSession.fromGlb(ByteBuffer.wrap(res.glb))
    assertEquals("assetDay", splicedSession.activeLightMap(1)?.texture?.name)
    assertEquals("assetDusk", splicedSession.activeLightMap(1, "dusk")?.texture?.name)
    assertEquals("assetDusk", splicedSession.effectiveElectricLightMap(1)?.texture?.name)

    val badAsset = makeAssetGlb(99)
    val badRes = AssetResolver.resolve(baseGlb) { _, _ -> badAsset }
    assertEquals(0, badRes.resolved.size)
    assertEquals("ASSET_INVALID_GLB", badRes.diagnostics.firstOrNull()?.code)
  }

  @Test
  fun testDualAdditiveLightMapElectricParsingAndModulation() {
    val json =
      """{
        "asset": {"version": "2.0"},
        "images": [{"uri": "sky.png"}, {"uri": "elec.png"}],
        "textures": [{"name": "lmSky", "source": 0}, {"name": "lmElec", "source": 1}],
        "materials": [
          {
            "name": "DualWall",
            "extensions": {"MOZ_lightmap": {"index": 0, "texCoord": 1, "intensity": 1.4}},
            "extras": {
              "xr": {
                "lightMapRole": "sky-ambient",
                "lightMapElectric": {"index": 1, "texCoord": 1, "intensity": 0.9}
              }
            }
          },
          {
            "name": "ElecOnly",
            "extras": {"xr": {"lightMapElectric": {"index": 1}}}
          }
        ],
        "meshes": [
          {"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2}, "material": 0}]},
          {"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "material": 1}]}
        ],
        "accessors": [{}, {}, {}]
      }"""
    val session = XRLiveRuntimeSession.fromGlb(packGlb(json))
    val dualEl = session.effectiveElectricLightMap(0)!!
    assertEquals("lmElec", dualEl.texture.name)
    assertEquals(1, dualEl.texCoord)
    assertEquals(0.9, dualEl.intensity, 1e-6)
    assertEquals(LightMapRole.ELECTRIC, dualEl.role)
    val elecOnly = session.effectiveElectricLightMap(1)!!
    assertEquals(0, elecOnly.texCoord)
    assertEquals(1.0, elecOnly.intensity, 1e-6)

    val noon = DaylightController.evaluateDaylightState(12.0, 145.0)
    val night = DaylightController.evaluateDaylightState(22.5, 145.0)
    val elNoon = session.effectiveElectricLightMap(0, noon, DaylightLampsMode.AUTO)!!
    val elNight = session.effectiveElectricLightMap(0, night, DaylightLampsMode.AUTO)!!
    val elNightOff = session.effectiveElectricLightMap(0, night, DaylightLampsMode.OFF)!!
    assertEquals(true, elNoon.intensity < 0.05)
    assertEquals(0.9, elNight.intensity, 0.05)
    assertEquals(0.0, elNightOff.intensity, 1e-6)

    val copy = session.materialTextureSlots(0)!!.copy()
    assertEquals("lmElec", copy.lightMapElectric?.texture?.name)
  }
}
