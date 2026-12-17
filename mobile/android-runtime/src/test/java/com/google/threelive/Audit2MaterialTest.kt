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
import java.nio.charset.StandardCharsets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Audit-2 regressions: pointer clip selection & duration (ANIM-10), emissive strength handling
 * (PARITY-3/4), graph-liveness gating of superseded clips (PARITY-9), and host camera option
 * explicitness (PARITY-18).
 */
class Audit2MaterialTest {

  private fun packGlb(gltfJson: String, floats: FloatArray): ByteBuffer {
    val jsonRaw = gltfJson.toByteArray(StandardCharsets.UTF_8)
    val jsonPad = (4 - (jsonRaw.size % 4)) % 4
    val jsonLen = jsonRaw.size + jsonPad
    val binLen = floats.size * 4
    val total = 12 + 8 + jsonLen + 8 + binLen
    val buf = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
    buf.putInt(0x46546C67)
    buf.putInt(2)
    buf.putInt(total)
    buf.putInt(jsonLen)
    buf.putInt(0x4E4F534A)
    buf.put(jsonRaw)
    repeat(jsonPad) { buf.put(0x20.toByte()) }
    buf.putInt(binLen)
    buf.putInt(0x004E4942)
    for (f in floats) buf.putFloat(f)
    buf.flip()
    return buf
  }

  // BIN (floats): [0..2] times 0,1 | [2..4] values 0,1 | [4..6] times 0,4 | [6..12] 2x vec3
  // | [12..18] emissiveFactor 2x vec3 (0.25, 0, 0)
  private val binFloats =
    floatArrayOf(0f, 1f, 0f, 1f, 0f, 4f, 0f, 0f, 0f, 1f, 0f, 0f, 0.25f, 0f, 0f, 0.25f, 0f, 0f)

  private val commonJson =
    """
    "asset": {"version": "2.0"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"name": "N"}],
    "buffers": [{"byteLength": ${18 * 4}}],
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
      .trimIndent()

  private fun roughnessPtr(sampler: Int) =
    """{"sampler": $sampler, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/pbrMetallicRoughness/roughnessFactor"}}}}"""

  private val twoClipJson =
    """
    {
      $commonJson,
      "materials": [{"name": "M", "pbrMetallicRoughness": {"roughnessFactor": 0.3}}],
      "animations": [
        {"name": "Walk", "samplers": [{"input": 2, "output": 3}],
         "channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}]},
        {"samplers": [{"input": 2, "output": 3}, {"input": 0, "output": 1}],
         "channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}, ${roughnessPtr(1)}]}
      ]
    }
    """
      .trimIndent()

  private class RoughnessSink : KhrAnimationPointerPlayer.Sink {
    var roughness: Float? = null

    override fun setMaterialRoughness(materialIndex: Int, roughness: Float) {
      this.roughness = roughness
    }
  }

  @Test
  fun pointerClipsMapToTheirAnimationAndSpanTheFullClip() {
    val player = KhrAnimationPointerPlayer.fromGlb(packGlb(twoClipJson, binFloats))
    assertNotNull(player)
    val clip = player!!.clipFor(1)
    assertNotNull(clip)
    assertEquals(1, clip!!.animIndex)
    assertEquals("TRS channels extend the pointer clip", 4.0, clip.duration, 1e-6)
    assertEquals("animation_1", clip.name)
    assertSame(clip, player.clipFor("animation_1"))
    assertNull("TRS-only animation has no pointer clip", player.clipFor(0))
    assertNull(player.clipFor("Walk"))
    assertNull("unknown names no longer fall back to clips[0]", player.clipFor("nope"))

    player.defaultAnimIndex = 0
    val sink = RoughnessSink()
    assertFalse(player.apply(0.5, sink))
    assertNull("active TRS-only clip applies no other clip's tracks", sink.roughness)

    player.apply(2.5, sink, 1, loop = true)
    assertEquals("pointer track holds its last key until the 4 s clip ends", 1f, sink.roughness!!, 1e-6f)
    player.apply(4.5, sink, 1, loop = true)
    assertEquals(0.5f, sink.roughness!!, 1e-6f)
  }

  @Test
  fun sessionAppliesOnlyTheAutoplayedClipsPointerTracks() {
    val session = XRLiveRuntimeSession.fromGlb(packGlb(twoClipJson, binFloats))
    var lastRoughness: Float? = null
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onMaterialChanged(
          materialIndex: Int,
          baseColorFactor: FloatArray,
          emissiveFactor: FloatArray,
          metallicFactor: Float,
          roughnessFactor: Float,
        ) {
          lastRoughness = roughnessFactor
        }
      }
    session.start()
    repeat(3) { session.step(0.25, XRPose()) }
    assertNull("animation 0 (autoplayed) has no pointer tracks", lastRoughness)
  }

  @Test
  fun emissiveIsPremultipliedByStrengthOnLoadAndPointerWrites() {
    val json =
      """
      {
        $commonJson,
        "materials": [{"name": "M", "emissiveFactor": [0.5, 0, 0],
          "extensions": {"KHR_materials_emissive_strength": {"emissiveStrength": 4}}}],
        "animations": [{"name": "Glow", "samplers": [{"input": 0, "output": 4}],
          "channels": [{"sampler": 0, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/emissiveFactor"}}}}]}]
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession.fromGlb(packGlb(json, binFloats))
    assertEquals("load stores effective emissive", 2f, session.materialEmissive(0)!![0], 1e-6f)
    var lastEmissive: FloatArray? = null
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onMaterialChanged(
          materialIndex: Int,
          baseColorFactor: FloatArray,
          emissiveFactor: FloatArray,
          metallicFactor: Float,
          roughnessFactor: Float,
        ) {
          lastEmissive = emissiveFactor.copyOf()
        }
      }
    session.start()
    session.step(0.25, XRPose())
    assertEquals("emissiveFactor pointer keeps the file's strength", 1f, lastEmissive!![0], 1e-5f)

    session.setMaterialEmissiveFactor(0, 0.1f, 0f, 0f)
    assertEquals("host factor is scaled by strength", 0.4f, session.materialEmissive(0)!![0], 1e-5f)
  }

  @Test
  fun hostEmissiveStrengthSetterUsesTheSingleStrengthStore() {
    val json =
      """
      {
        "asset": {"version": "2.0"},
        "nodes": [{"name": "N", "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {}, "material": 0}]}],
        "materials": [{"name": "M", "emissiveFactor": [0.5, 0, 0],
          "extensions": {"KHR_materials_emissive_strength": {"emissiveStrength": 3.5}}}]
      }
      """
        .trimIndent()
    // Strength first, then factor.
    val a = XRLiveRuntimeSession(json)
    a.setMaterialEmissiveStrength(0, 5f)
    assertEquals("strength setter recomputes emission", 2.5f, a.materialEmissive(0)!![0], 1e-5f)
    a.setMaterialEmissiveFactor(0, 1f, 0f, 0f)
    assertEquals(5f, a.materialEmissive(0)!![0], 1e-5f)
    // Factor first, then strength: same result (matches iOS).
    val b = XRLiveRuntimeSession(json)
    b.setMaterialEmissiveFactor(0, 1f, 0f, 0f)
    assertEquals(3.5f, b.materialEmissive(0)!![0], 1e-5f)
    b.setMaterialEmissiveStrength(0, 5f)
    assertEquals(5f, b.materialEmissive(0)!![0], 1e-5f)
    assertEquals(5f, b.materialExtensions(0)!!.emissiveStrength, 1e-5f)

    // Clones keep base x strength separately (R-5).
    val clone = b.createMaterialInstanceForVariant(0, "Clone", "Alt", activateVariant = false)!!
    assertEquals("clone copies effective emission", 5f, b.materialEmissive(clone)!![0], 1e-5f)
    b.setMaterialEmissiveFactor(clone, 0.2f, 0f, 0f)
    assertEquals("clone factor scaled by strength", 1f, b.materialEmissive(clone)!![0], 1e-5f)
    b.setMaterialEmissiveStrength(clone, 2f)
    assertEquals("clone strength recomputes", 0.4f, b.materialEmissive(clone)!![0], 1e-5f)
    assertEquals("original untouched", 5f, b.materialEmissive(0)!![0], 1e-5f)
  }

  private fun onTickGraphJson(nodes: Int, graph: String = "0"): String {
    val nodeList = (0 until nodes).joinToString(",") { """{"declaration": 0}""" }
    return """
      {
        "asset": {"version": "2.0"},
        "nodes": [{"name": "N"}],
        "animations": [{"name": "Fallback", "extras": {"supersededByInteractivity": true}, "samplers": [], "channels": []}],
        "extensions": {"KHR_interactivity": {"graph": $graph, "graphs": [
          {"declarations": [{"op": "event/onTick"}], "nodes": [$nodeList]}
        ]}}
      }
      """
      .trimIndent()
  }

  @Test
  fun rejectedGraphsDoNotSupersedeFallbackClips() {
    assertEquals(listOf(true), GltfSceneIndex(onTickGraphJson(2)).animationSupersededByInteractivity)
    assertEquals(
      listOf(false),
      GltfSceneIndex(onTickGraphJson(XRLiveRuntimeSession.MAX_GRAPH_NODES + 1))
        .animationSupersededByInteractivity,
    )
  }

  @Test
  fun invalidGraphIndexSelectsNoGraphInSessionAndSceneIndex() {
    for (bad in listOf("-1", "0.5", "1")) {
      val json = onTickGraphJson(2, graph = bad)
      assertFalse(
        "session runs no graph for index $bad",
        XRLiveRuntimeSession(json).hasOnTickInteractivity,
      )
      assertEquals(listOf(false), GltfSceneIndex(json).animationSupersededByInteractivity)
    }
    val integral = onTickGraphJson(2, graph = "0.0")
    assertTrue(XRLiveRuntimeSession(integral).hasOnTickInteractivity)
    assertEquals(listOf(true), GltfSceneIndex(integral).animationSupersededByInteractivity)
  }

  @Test
  fun hostCameraOptionCopyMarksBooleansExplicitLikeIos() {
    val scene = ThreeLiveSceneCameraOptions(cameraControls = false, disablePan = true)
    // Default options already hold cameraControls=true / disablePan=false; passing the same value
    // must still override the scene defaults (Swift `didSet` semantics).
    val host = ThreeLiveCameraOptions().copy(cameraControls = true, disablePan = false)
    val merged = scene.applyAsDefaults(host)
    assertTrue(merged.cameraControls)
    assertFalse(merged.disablePan)
    // Fields not passed to copy() keep inheriting scene defaults.
    val partial = ThreeLiveCameraOptions().copy(cameraOrbit = "0deg 75deg 2m")
    val mergedPartial = scene.applyAsDefaults(partial)
    assertFalse(mergedPartial.cameraControls)
    assertTrue(mergedPartial.disablePan)
  }

  @Test
  fun textureSlotTexCoordAndAlphaMaskParity() {
    val json =
      """
      {
        "asset": {"version": "2.0"},
        "nodes": [{"name": "Card", "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2}, "material": 0}]}],
        "images": [{"name": "img0", "uri": "data:image/png;base64,AAAA"}],
        "textures": [{"name": "tex0", "source": 0}],
        "materials": [
          {
            "name": "MaskedMultiUv",
            "alphaMode": "MASK",
            "alphaCutoff": 0.35,
            "pbrMetallicRoughness": {
              "baseColorTexture": {"index": 0},
              "metallicRoughnessTexture": {"index": 0, "texCoord": 1}
            },
            "emissiveTexture": {"index": 0, "texCoord": 1},
            "normalTexture": {
              "index": 0,
              "texCoord": 0,
              "extensions": {"KHR_texture_transform": {"texCoord": 1, "scale": [2.0, 2.0]}}
            },
            "occlusionTexture": {"index": 0, "texCoord": 1},
            "extensions": {
              "MOZ_lightmap": {"index": 0, "intensity": 1.25}
            },
            "extras": {
              "xr": {
                "lightMapMoods": {
                  "night": {"index": 0, "intensity": 0.5}
                }
              }
            }
          },
          {
            "name": "OpaqueDefault",
            "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]},
            "extensions": {
              "MOZ_lightmap": {"index": 0}
            }
          }
        ]
      }
      """
        .trimIndent()
    val root = MiniJson.asMap(MiniJson.parse(json))!!
    val slots = MaterialTextureSlots.parseFromGltf(root)
    assertEquals(2, slots.size)
    assertEquals(0, slots[0].texture(TextureSlot.BASE_COLOR)?.texCoord)
    assertEquals(1, slots[0].texture(TextureSlot.EMISSIVE)?.texCoord)
    assertEquals(1, slots[0].texture(TextureSlot.METALLIC_ROUGHNESS)?.texCoord)
    assertEquals(1, slots[0].texture(TextureSlot.OCCLUSION)?.texCoord)
    assertEquals(
      "KHR_texture_transform.texCoord overrides TextureInfo.texCoord",
      1,
      slots[0].texture(TextureSlot.NORMAL)?.texCoord,
    )
    assertEquals(
      "MOZ_lightmap without explicit texCoord inherits defaultLmTc (1 with TEXCOORD_1)",
      1,
      slots[0].texture(TextureSlot.LIGHT_MAP)?.texCoord,
    )
    assertEquals(1, slots[0].lightMapTexCoord)
    assertEquals(1, slots[0].lightMapMoods["night"]?.texture?.texCoord)
    assertEquals(
      "MOZ_lightmap without TEXCOORD_1 inherits defaultLmTc (0)",
      0,
      slots[1].texture(TextureSlot.LIGHT_MAP)?.texCoord,
    )
    assertEquals(0, slots[1].lightMapTexCoord)

    val index = GltfSceneIndex(json)
    assertTrue(index.materialAlphaMask[0])
    assertFalse(index.materialAlphaBlend[0])
    assertFalse(index.materialAlphaMask[1])

    val session = XRLiveRuntimeSession(json)
    assertEquals(0.35f, session.materialAlphaCutoff(0), 1e-5f)
    assertEquals(0.5f, session.materialAlphaCutoff(1), 1e-5f)
  }
}
