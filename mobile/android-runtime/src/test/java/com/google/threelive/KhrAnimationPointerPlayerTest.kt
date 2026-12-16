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
import org.junit.Assert.assertTrue
import org.junit.Test

class KhrAnimationPointerPlayerTest {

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

  @Test
  fun parsesAndEvaluatesPointerAndMorphWeightChannelsInSession() {
    // BIN layout (float indices):
    // [0..2]: times [0.0, 2.0]
    // [2..4]: visibility STEP [1.0, 0.0]
    // [4..12]: baseColorFactor LINEAR [1,0,0,1 -> 0,0,1,0.5]
    // [12..14]: emissiveStrength LINEAR [0.0 -> 4.0]
    // [14..16]: light intensity LINEAR [1.0 -> 5.0]
    // [16..20]: morph weights (2 targets x 2 keys) [0,0 -> 1,0.5]
    // [20..24]: texture offset LINEAR [0,0 -> 1,0.5]
    val binFloats =
      floatArrayOf(
        0f, 2f,
        1f, 0f,
        1f, 0f, 0f, 1f, 0f, 0f, 1f, 0.5f,
        0f, 4f,
        1f, 5f,
        0f, 0f, 1f, 0.5f,
        0f, 0f, 1f, 0.5f,
      )
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_animation_pointer", "KHR_node_visibility", "KHR_materials_emissive_strength", "KHR_lights_punctual", "KHR_texture_transform"],
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "MorphCube", "mesh": 0}],
        "meshes": [{"name": "MorphCube", "weights": [0.0, 0.0], "primitives": [{"attributes": {"POSITION": 0}, "material": 0, "targets": [{"POSITION": 0}, {"POSITION": 0}]}]}],
        "materials": [{"name": "Mat0", "pbrMetallicRoughness": {"baseColorFactor": [1, 0, 0, 1]}, "emissiveFactor": [1, 0.5, 0]}],
        "buffers": [{"byteLength": ${binFloats.size * 4}}],
        "bufferViews": [
          {"buffer": 0, "byteOffset": 0, "byteLength": 8},
          {"buffer": 0, "byteOffset": 8, "byteLength": 8},
          {"buffer": 0, "byteOffset": 16, "byteLength": 32},
          {"buffer": 0, "byteOffset": 48, "byteLength": 8},
          {"buffer": 0, "byteOffset": 56, "byteLength": 8},
          {"buffer": 0, "byteOffset": 64, "byteLength": 16},
          {"buffer": 0, "byteOffset": 80, "byteLength": 16}
        ],
        "accessors": [
          {"bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [2]},
          {"bufferView": 1, "componentType": 5126, "count": 2, "type": "SCALAR"},
          {"bufferView": 2, "componentType": 5126, "count": 2, "type": "VEC4"},
          {"bufferView": 3, "componentType": 5126, "count": 2, "type": "SCALAR"},
          {"bufferView": 4, "componentType": 5126, "count": 2, "type": "SCALAR"},
          {"bufferView": 5, "componentType": 5126, "count": 4, "type": "SCALAR"},
          {"bufferView": 6, "componentType": 5126, "count": 2, "type": "VEC2"}
        ],
        "animations": [{
          "name": "ProceduralLoop",
          "samplers": [
            {"input": 0, "interpolation": "STEP", "output": 1},
            {"input": 0, "interpolation": "LINEAR", "output": 2},
            {"input": 0, "interpolation": "LINEAR", "output": 3},
            {"input": 0, "interpolation": "LINEAR", "output": 4},
            {"input": 0, "interpolation": "LINEAR", "output": 5},
            {"input": 0, "interpolation": "LINEAR", "output": 6}
          ],
          "channels": [
            {"sampler": 0, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/nodes/0/extensions/KHR_node_visibility/visible"}}}},
            {"sampler": 1, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/pbrMetallicRoughness/baseColorFactor"}}}},
            {"sampler": 2, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength"}}}},
            {"sampler": 3, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/extensions/KHR_lights_punctual/lights/0/intensity"}}}},
            {"sampler": 4, "target": {"node": 0, "path": "weights"}},
            {"sampler": 5, "target": {"path": "pointer", "extensions": {"KHR_animation_pointer": {"pointer": "/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset"}}}}
          ]
        }]
      }
      """
        .trimIndent()

    val glb = packGlb(gltfJson, binFloats)
    val session = XRLiveRuntimeSession.fromGlb(glb)
    assertNotNull(session.pointerAnimPlayer)
    assertTrue(session.pointerAnimPlayer!!.warnings.isEmpty())
    assertEquals(2.0, session.animationDuration, 1e-6)

    var lastBaseColor: FloatArray? = null
    var lastEmissive: FloatArray? = null
    var lastLightIntensity: Float? = null
    var lastMorphWeights: FloatArray? = null
    var lastTexOffset: Pair<Float, Float>? = null
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onMaterialChanged(
          materialIndex: Int,
          baseColorFactor: FloatArray,
          emissiveFactor: FloatArray,
          metallicFactor: Float,
          roughnessFactor: Float,
        ) {
          lastBaseColor = baseColorFactor.copyOf()
          lastEmissive = emissiveFactor.copyOf()
        }

        override fun onLightChanged(lightIndex: Int, color: FloatArray?, intensity: Float?) {
          if (intensity != null) lastLightIntensity = intensity
        }

        override fun onMorphWeightsChanged(nodeIndex: Int, weights: FloatArray) {
          lastMorphWeights = weights.copyOf()
        }

        override fun onTextureOffsetChanged(materialIndex: Int, offsetU: Float, offsetV: Float) {
          lastTexOffset = offsetU to offsetV
        }
      }

    // Step to t = 0 first (emissiveStrength = 0 -> emissive = [0, 0, 0])
    session.start()
    session.step(0.0, XRPose())
    assertEquals(0f, lastEmissive!![0], 1e-4f)

    // Step 4 x 0.25s = 1.0s (midpoint): baseColor = [0.5, 0, 0.5, 0.75], emissiveStrength = 2.0 -> [2, 1, 0]
    repeat(4) { session.step(0.25, XRPose()) }
    assertEquals(0.5f, lastBaseColor!![0], 1e-3f)
    assertEquals(0.5f, lastBaseColor!![2], 1e-3f)
    assertEquals(0.75f, lastBaseColor!![3], 1e-3f)
    assertEquals(2.0f, lastEmissive!![0], 1e-3f)
    assertEquals(1.0f, lastEmissive!![1], 1e-3f)
    assertEquals(3.0f, lastLightIntensity!!, 1e-3f)
    assertEquals(0.5f, lastMorphWeights!![0], 1e-3f)
    assertEquals(0.25f, lastMorphWeights!![1], 1e-3f)
    assertEquals(0.5f, lastTexOffset!!.first, 1e-3f)
    assertEquals(0.25f, lastTexOffset!!.second, 1e-3f)

    // Direct CUBICSPLINE evaluation check
    val cubic =
      KhrAnimationPointerPlayer.Channel(
        pointer = "/materials/0/pbrMetallicRoughness/roughnessFactor",
        kind = KhrAnimationPointerPlayer.ChannelKind.MAT_ROUGHNESS,
        targetIndex = 0,
        components = 1,
        interpolation = KhrAnimationPointerPlayer.Interpolation.CUBICSPLINE,
        times = floatArrayOf(0f, 1f),
        values = floatArrayOf(0f, 0f, 0f, 0f, 1f, 0f), // zero tangents -> smoothstep 3s^2 - 2s^3
      )
    val out = FloatArray(1)
    KhrAnimationPointerPlayer.evaluateChannel(cubic, 0.5f, out)
    assertEquals(0.5f, out[0], 1e-5f)
    KhrAnimationPointerPlayer.evaluateChannel(cubic, 0.25f, out)
    assertEquals(0.15625f, out[0], 1e-5f) // 3*(0.25)^2 - 2*(0.25)^3 = 0.15625

    // Verify STEP visibility stays true before t=2 and false at t>=2
    val visCh = session.pointerAnimPlayer!!.clips[0].channels[0]
    KhrAnimationPointerPlayer.evaluateChannel(visCh, 1.9f, out)
    assertTrue(out[0] >= 0.5f)
    KhrAnimationPointerPlayer.evaluateChannel(visCh, 2.0f, out)
    assertFalse(out[0] >= 0.5f)
  }

  @Test
  fun warnsWhenMorphWeightsExceedSixteenTargets() {
    val targetCount = 17
    // BIN: times [0, 1], then 2 keys x 17 weights (key 1 ramps weight k to k / 16).
    val weights = FloatArray(2 * targetCount) { i -> if (i < targetCount) 0f else (i - targetCount) / 16f }
    val binFloats = floatArrayOf(0f, 1f) + weights
    val targets = (0 until targetCount).joinToString(",") { "{\"POSITION\": 0}" }
    val zeroWeights = (0 until targetCount).joinToString(",") { "0.0" }
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "ManyMorphs", "mesh": 0}],
        "meshes": [{"name": "ManyMorphs", "weights": [$zeroWeights], "primitives": [{"attributes": {"POSITION": 0}, "targets": [$targets]}]}],
        "buffers": [{"byteLength": ${binFloats.size * 4}}],
        "bufferViews": [
          {"buffer": 0, "byteOffset": 0, "byteLength": 8},
          {"buffer": 0, "byteOffset": 8, "byteLength": ${weights.size * 4}}
        ],
        "accessors": [
          {"bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1]},
          {"bufferView": 1, "componentType": 5126, "count": ${weights.size}, "type": "SCALAR"}
        ],
        "animations": [{
          "name": "Morphs",
          "samplers": [{"input": 0, "interpolation": "LINEAR", "output": 1}],
          "channels": [{"sampler": 0, "target": {"node": 0, "path": "weights"}}]
        }]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession.fromGlb(packGlb(gltfJson, binFloats))
    val player = session.pointerAnimPlayer
    assertNotNull(player)
    assertEquals(1, player!!.warnings.size)
    assertTrue(player.warnings[0].startsWith("TL114"))
    assertTrue(player.warnings[0].contains("17 morph targets"))
    val ch = player.clips[0].channels[0]
    assertEquals(KhrAnimationPointerPlayer.MAX_MORPH_WEIGHTS, ch.components)
    val out = FloatArray(KhrAnimationPointerPlayer.MAX_MORPH_WEIGHTS)
    KhrAnimationPointerPlayer.evaluateChannel(ch, 1f, out)
    assertEquals(15f / 16f, out[15], 1e-5f)
  }
}
