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
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * Phase C8a cross-platform parity test verifying Android `XRLiveRuntimeSession`
 * replays hat-weighted core glTF 2.0 morph target `weights` tracks baked from
 * deforming-mesh vertex animations (smooth cross-fade + cyclic return to rest).
 */
class VertexAnimMorphBakeParityTest {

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
  fun hatWeightedVertexAnimMorphTargetsCrossFadeAndWrapCyclically() {
    // 3 baked poses across [0, 2.0]:
    // times: [0.0, 0.5, 1.0, 1.5, 2.0] (5 keys)
    // hat weights (5 x 3): [0,0,0], [1,0,0], [0,1,0], [0,0,1], [0,0,0]
    val binFloats =
      floatArrayOf(
        0.0f, 0.5f, 1.0f, 1.5f, 2.0f,
        0f, 0f, 0f,
        1f, 0f, 0f,
        0f, 1f, 0f,
        0f, 0f, 1f,
        0f, 0f, 0f,
      )
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "WaveFlag", "mesh": 0}],
        "meshes": [{
          "name": "WaveFlag",
          "weights": [0.0, 0.0, 0.0],
          "extras": {"targetNames": ["pose_0", "pose_1", "pose_2"]},
          "primitives": [{
            "attributes": {"POSITION": 0},
            "targets": [{"POSITION": 0}, {"POSITION": 0}, {"POSITION": 0}]
          }]
        }],
        "buffers": [{"byteLength": ${binFloats.size * 4}}],
        "bufferViews": [
          {"buffer": 0, "byteOffset": 0, "byteLength": 20},
          {"buffer": 0, "byteOffset": 20, "byteLength": 60}
        ],
        "accessors": [
          {"bufferView": 0, "componentType": 5126, "count": 5, "type": "SCALAR", "min": [0.0], "max": [2.0]},
          {"bufferView": 1, "componentType": 5126, "count": 15, "type": "SCALAR"}
        ],
        "animations": [{
          "name": "ProceduralAnimation",
          "samplers": [{"input": 0, "interpolation": "LINEAR", "output": 1}],
          "channels": [{"sampler": 0, "target": {"node": 0, "path": "weights"}}]
        }]
      }
      """
        .trimIndent()

    val session = XRLiveRuntimeSession.fromGlb(packGlb(gltfJson, binFloats))
    var lastWeights: FloatArray? = null
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onMorphWeightsChanged(nodeIndex: Int, weights: FloatArray) {
          if (nodeIndex == 0) lastWeights = weights.copyOf()
        }
      }

    session.start()
    session.step(0.0, XRPose())
    assertNotNull(lastWeights)
    assertEquals(0f, lastWeights!![0], 1e-4f)

    // t = 0.5s -> pose_0 active (w = [1, 0, 0])
    repeat(2) { session.step(0.25, XRPose()) }
    assertEquals(1f, lastWeights!![0], 1e-3f)
    assertEquals(0f, lastWeights!![1], 1e-3f)

    // t = 0.75s -> midpoint cross-fade between pose_0 and pose_1 (w = [0.5, 0.5, 0])
    session.step(0.25, XRPose())
    assertEquals(0.5f, lastWeights!![0], 1e-3f)
    assertEquals(0.5f, lastWeights!![1], 1e-3f)
    assertEquals(0f, lastWeights!![2], 1e-3f)

    // t = 1.5s -> pose_2 active (w = [0, 0, 1])
    repeat(3) { session.step(0.25, XRPose()) }
    assertEquals(0f, lastWeights!![0], 1e-3f)
    assertEquals(0f, lastWeights!![1], 1e-3f)
    assertEquals(1f, lastWeights!![2], 1e-3f)

    // t = 2.0s -> cyclic return to rest pose (w = [0, 0, 0])
    repeat(2) { session.step(0.25, XRPose()) }
    assertEquals(0f, lastWeights!![0], 1e-3f)
    assertEquals(0f, lastWeights!![1], 1e-3f)
    assertEquals(0f, lastWeights!![2], 1e-3f)
  }
}
