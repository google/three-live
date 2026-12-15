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
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase C8b cross-platform parity test verifying Android `XRLiveRuntimeSession`
 * and `GltfSceneIndex` support:
 * 1. `event/onTick` `deltaTime` & `elapsedTime` outputs,
 * 2. `math/quatFromAxisAngle`, `math/quatMul`, `math/sin`, `math/combine3`,
 *    and `/materials/{m}/extensions/KHR_materials_emissive_strength/emissiveStrength`,
 * 3. Dual-mode `extras.supersededByInteractivity` clip suppression when
 *    `KHR_interactivity` `event/onTick` is active.
 */
class AnimateToOnTickParityTest {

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
  fun onTickQuatAndEmissiveStrengthExecuteAndSuppressFallbackClip() {
    // Minimal binary chunk for a superseded fallback clip
    val binFloats = floatArrayOf(0.0f, 1.0f, 0.0f, 1.0f)
    // Graph nodes:
    //  0: event/onTick -> out: 7
    //  1: variable/get (var 0 = angle, init 0.0)
    //  2: math/mul (2.0 * deltaTime)
    //  3: math/add (var0 + 2.0*dt)
    //  4: math/quatFromAxisAngle ([0,1,0], node 3)
    //  5: math/quatFromAxisAngle ([1,0,0], 0.5)
    //  6: math/quatMul (node 5, node 4)  -- XYZ order: qx * qy
    //  7: pointer/set (/nodes/0/rotation = node 6) -> out: 11
    //  8: math/mul (elapsedTime * 2.0)
    //  9: math/sin (node 8)
    // 10: math/combine3 (1.5, node 9, -2.0)
    // 11: pointer/set (/nodes/0/translation = node 10) -> out: 13
    // 12: math/add (1.5, node 9)
    // 13: pointer/set (/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength = node 12) -> out: 14
    // 14: variable/set (var 0 = node 3)
    val gltfJson =
      """
      {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "Wheel", "translation": [1.5, 0.0, -2.0], "rotation": [0, 0, 0, 1]}],
        "materials": [{
          "name": "GlowMat",
          "emissiveFactor": [0.0, 1.0, 0.5],
          "extensions": {"KHR_materials_emissive_strength": {"emissiveStrength": 1.0}}
        }],
        "buffers": [{"byteLength": ${binFloats.size * 4}}],
        "bufferViews": [
          {"buffer": 0, "byteOffset": 0, "byteLength": 8},
          {"buffer": 0, "byteOffset": 8, "byteLength": 8}
        ],
        "accessors": [
          {"bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0.0], "max": [1.0]},
          {"bufferView": 1, "componentType": 5126, "count": 2, "type": "SCALAR"}
        ],
        "animations": [{
          "name": "ProceduralLoop",
          "extras": {"supersededByInteractivity": true},
          "samplers": [{"input": 0, "interpolation": "LINEAR", "output": 1}],
          "channels": [{
            "sampler": 0,
            "target": {
              "path": "pointer",
              "extensions": {
                "KHR_animation_pointer": {
                  "pointer": "/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength"
                }
              }
            }
          }]
        }],
        "extensionsUsed": ["KHR_interactivity", "KHR_materials_emissive_strength"],
        "extensions": {
          "KHR_interactivity": {
            "graph": 0,
            "graphs": [{
              "declarations": [
                {"op": "event/onTick"},
                {"op": "variable/get"},
                {"op": "math/mul"},
                {"op": "math/add"},
                {"op": "math/quatFromAxisAngle"},
                {"op": "math/quatMul"},
                {"op": "pointer/set"},
                {"op": "math/sin"},
                {"op": "math/combine3"},
                {"op": "variable/set"}
              ],
              "variables": [{"id": "c8b_rot_0_y", "type": "float", "value": 0.0}],
              "nodes": [
                {"declaration": 0, "flows": {"out": {"node": 7, "socket": "in"}}},
                {"declaration": 1, "configuration": {"variable": 0}},
                {"declaration": 2, "values": {"a": {"value": 2.0}, "b": {"node": 0, "socket": "deltaTime"}}},
                {"declaration": 3, "values": {"a": {"node": 1, "socket": "value"}, "b": {"node": 2, "socket": "value"}}},
                {"declaration": 4, "values": {"a": {"value": [0.0, 1.0, 0.0]}, "b": {"node": 3, "socket": "value"}}},
                {"declaration": 4, "values": {"a": {"value": [1.0, 0.0, 0.0]}, "b": {"value": 0.5}}},
                {"declaration": 5, "values": {"a": {"node": 5, "socket": "value"}, "b": {"node": 4, "socket": "value"}}},
                {"declaration": 6, "configuration": {"pointer": "/nodes/0/rotation"}, "values": {"value": {"node": 6, "socket": "value"}}, "flows": {"out": {"node": 11, "socket": "in"}}},
                {"declaration": 2, "values": {"a": {"node": 0, "socket": "elapsedTime"}, "b": {"value": 2.0}}},
                {"declaration": 7, "values": {"a": {"node": 8, "socket": "value"}}},
                {"declaration": 8, "values": {"a": {"value": 1.5}, "b": {"node": 9, "socket": "value"}, "c": {"value": -2.0}}},
                {"declaration": 6, "configuration": {"pointer": "/nodes/0/translation"}, "values": {"value": {"node": 10, "socket": "value"}}, "flows": {"out": {"node": 13, "socket": "in"}}},
                {"declaration": 3, "values": {"a": {"value": 1.5}, "b": {"node": 9, "socket": "value"}}},
                {"declaration": 6, "configuration": {"pointer": "/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength"}, "values": {"value": {"node": 12, "socket": "value"}}, "flows": {"out": {"node": 14, "socket": "in"}}},
                {"declaration": 9, "configuration": {"variable": 0}, "values": {"value": {"node": 3, "socket": "value"}}}
              ]
            }]
          }
        }
      }
      """
        .trimIndent()

    val glb = packGlb(gltfJson, binFloats)
    val index = GltfSceneIndex.fromGlb(glb)
    assertNotNull(index)
    assertEquals(listOf(true), index!!.animationSupersededByInteractivity)

    val session = XRLiveRuntimeSession.fromGlb(glb)
    assertTrue(session.hasOnTickInteractivity)
    assertTrue(session.isAnimationSupersededByInteractivity(0))
    assertNull(session.defaultAutoplayAnimationIndex)
    assertNull(session.pointerAnimPlayer)

    var lastTrans: FloatArray? = null
    var lastRot: FloatArray? = null
    var lastEmissive: FloatArray? = null
    session.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onNodeTransformChanged(
          nodeIndex: Int,
          translation: FloatArray,
          rotation: FloatArray,
          scale: FloatArray,
        ) {
          if (nodeIndex == 0) {
            lastTrans = translation.copyOf()
            lastRot = rotation.copyOf()
          }
        }

        override fun onMaterialChanged(
          materialIndex: Int,
          baseColorFactor: FloatArray,
          emissiveFactor: FloatArray,
          metallicFactor: Float,
          roughnessFactor: Float,
        ) {
          if (materialIndex == 0) {
            lastEmissive = emissiveFactor.copyOf()
          }
        }
      }

    session.start()
    repeat(10) { session.step(0.1, XRPose()) } // t = 1.0s

    assertNotNull(lastTrans)
    assertEquals(1.5f, lastTrans!![0], 1e-4f)
    assertEquals(sin(2.0).toFloat(), lastTrans!![1], 1e-3f)
    assertEquals(-2.0f, lastTrans!![2], 1e-4f)

    // Expected q = qx(0.5) * qy(2.0)
    val sx = sin(0.25)
    val cx = cos(0.25)
    val sy = sin(1.0)
    val cy = cos(1.0)
    val expX = sx * cy
    val expY = cx * sy
    val expZ = sx * sy
    val expW = cx * cy
    assertNotNull(lastRot)
    val dot =
      abs(
        lastRot!![0] * expX + lastRot!![1] * expY + lastRot!![2] * expZ + lastRot!![3] * expW
      )
    assertTrue("expected quat dot > 0.999, got $dot", dot > 0.999)

    assertNotNull(lastEmissive)
    val expectedStrength = (1.5 + sin(2.0)).toFloat()
    assertEquals(expectedStrength, lastEmissive!![1], 1e-3f)
    assertEquals(expectedStrength * 0.5f, lastEmissive!![2], 1e-3f)
  }
}
