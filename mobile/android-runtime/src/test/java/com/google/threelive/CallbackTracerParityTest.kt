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

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cross-platform parity tests for Phase C6 (`compiler:callback-state-diff`):
 * replays traced `KHR_interactivity` graphs (`cycleStates` via `flow/switch`,
 * cross-node `cycleMaterialColor`, `toggleVisibility`, and `onHoverIn`/`onHoverOut`)
 * through Android `XRLiveRuntimeSession`.
 */
class CallbackTracerParityTest {

  private val head = XRPose(floatArrayOf(0f, 1.6f, 2f), floatArrayOf(0f, 0f, 0f, 1f))

  @Test
  fun replaysThreeStateMultiPropertyCycleStatesAndCrossNodeVisibility() {
    // Compiled KHR_interactivity equivalent to:
    // - Button (node 1) clicking Lamp (node 0) across 3 states (rotation + baseColorFactor)
    // - Toggle (node 2) toggling Lamp visibility + hover highlight on Button
    val gltfJson =
      """
      {
        "asset": { "version": "2.0", "generator": "ThreeLiveConvert" },
        "extensionsUsed": ["KHR_interactivity", "KHR_node_visibility"],
        "scene": 0,
        "scenes": [{ "nodes": [0, 1, 2] }],
        "nodes": [
          { "name": "Lamp", "mesh": 0, "rotation": [0, 0, 0, 1], "extensions": { "KHR_node_visibility": { "visible": true } } },
          { "name": "CycleButton", "mesh": 1, "scale": [1, 1, 1] },
          { "name": "VisSwitch", "mesh": 1 }
        ],
        "meshes": [
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }] },
          { "primitives": [{ "attributes": { "POSITION": 0 }, "material": 1 }] }
        ],
        "materials": [
          { "name": "LampMat", "pbrMetallicRoughness": { "baseColorFactor": [1, 0, 0, 1] } },
          { "name": "BtnMat", "pbrMetallicRoughness": { "baseColorFactor": [0.2, 0.2, 0.2, 1] } }
        ],
        "accessors": [{ "type": "VEC3", "componentType": 5126, "count": 3, "min": [0, 0, 0], "max": [1, 1, 1] }],
        "extensions": {
          "KHR_interactivity": {
            "graph": 0,
            "graphs": [{
              "declarations": [
                { "op": "pointer/onSelect" },
                { "op": "variable/get" },
                { "op": "math/add" },
                { "op": "math/rem" },
                { "op": "variable/set" },
                { "op": "flow/switch" },
                { "op": "flow/sequence" },
                { "op": "pointer/interpolate" },
                { "op": "math/not" },
                { "op": "pointer/set" },
                { "op": "pointer/onHoverIn" },
                { "op": "pointer/onHoverOut" }
              ],
              "variables": [
                { "id": "__state_idx_1_0", "type": "int", "value": 0 },
                { "id": "__vis_0_0", "type": "bool", "value": true }
              ],
              "events": [],
              "nodes": [
                { "declaration": 0, "configuration": { "nodeIndex": 1 }, "flows": { "out": { "node": 4 } } },
                { "declaration": 1, "configuration": { "variable": 0 } },
                { "declaration": 2, "values": { "a": { "node": 1, "socket": "value" }, "b": { "value": 1 } } },
                { "declaration": 3, "values": { "a": { "node": 2, "socket": "value" }, "b": { "value": 3 } } },
                { "declaration": 4, "configuration": { "variable": 0 }, "values": { "value": { "node": 3, "socket": "value" } }, "flows": { "out": { "node": 5 } } },
                { "declaration": 5, "values": { "selection": { "node": 1, "socket": "value" } }, "flows": { "0": { "node": 6 }, "1": { "node": 9 }, "2": { "node": 12 } } },
                { "declaration": 6, "flows": { "0": { "node": 7 }, "1": { "node": 8 } } },
                { "declaration": 7, "configuration": { "pointer": "/nodes/0/rotation" }, "values": { "value": { "value": [0, 0, 0, 1] }, "duration": { "value": 0.2 } } },
                { "declaration": 7, "configuration": { "pointer": "/materials/0/pbrMetallicRoughness/baseColorFactor" }, "values": { "value": { "value": [1, 0, 0, 1] }, "duration": { "value": 0.2 } } },
                { "declaration": 6, "flows": { "0": { "node": 10 }, "1": { "node": 11 } } },
                { "declaration": 7, "configuration": { "pointer": "/nodes/0/rotation" }, "values": { "value": { "value": [0, 0.707107, 0, 0.707107] }, "duration": { "value": 0.2 } } },
                { "declaration": 7, "configuration": { "pointer": "/materials/0/pbrMetallicRoughness/baseColorFactor" }, "values": { "value": { "value": [0, 1, 0, 1] }, "duration": { "value": 0.2 } } },
                { "declaration": 6, "flows": { "0": { "node": 13 }, "1": { "node": 14 } } },
                { "declaration": 7, "configuration": { "pointer": "/nodes/0/rotation" }, "values": { "value": { "value": [0, 1, 0, 0] }, "duration": { "value": 0.2 } } },
                { "declaration": 7, "configuration": { "pointer": "/materials/0/pbrMetallicRoughness/baseColorFactor" }, "values": { "value": { "value": [0, 0, 1, 1] }, "duration": { "value": 0.2 } } },
                { "declaration": 0, "configuration": { "nodeIndex": 2 }, "flows": { "out": { "node": 18 } } },
                { "declaration": 1, "configuration": { "variable": 1 } },
                { "declaration": 8, "values": { "a": { "node": 16, "socket": "value" } } },
                { "declaration": 4, "configuration": { "variable": 1 }, "values": { "value": { "node": 17, "socket": "value" } }, "flows": { "out": { "node": 19 } } },
                { "declaration": 9, "configuration": { "pointer": "/nodes/0/extensions/KHR_node_visibility/visible" }, "values": { "value": { "node": 16, "socket": "value" } } },
                { "declaration": 10, "configuration": { "nodeIndex": 1 }, "flows": { "out": { "node": 21 } } },
                { "declaration": 7, "configuration": { "pointer": "/nodes/1/scale" }, "values": { "value": { "value": [1.2, 1.2, 1.2] }, "duration": { "value": 0.1 } } },
                { "declaration": 11, "configuration": { "nodeIndex": 1 }, "flows": { "out": { "node": 23 } } },
                { "declaration": 7, "configuration": { "pointer": "/nodes/1/scale" }, "values": { "value": { "value": [1, 1, 1] }, "duration": { "value": 0.1 } } }
              ]
            }]
          }
        }
      }
      """.trimIndent()

    val session = XRLiveRuntimeSession(gltfJson)
    fun advance(sec: Double) {
      var rem = sec
      while (rem > 1e-6) {
        val dt = minOf(0.1, rem)
        session.step(dt, head)
        rem -= dt
      }
    }

    // Click 1 -> state 1 (green + 90deg Y)
    session.dispatchSelect(1)
    advance(0.5)
    assertEquals(0f, session.materialColor(0)!![0], 1e-2f)
    assertEquals(1f, session.materialColor(0)!![1], 1e-2f)
    assertEquals(0.7071f, kotlin.math.abs(session.nodeTransform(0)!!.rotation[1]), 1e-2f)

    // Click 2 -> state 2 (blue + 180deg Y)
    session.dispatchSelect(1)
    advance(0.5)
    assertEquals(1f, session.materialColor(0)!![2], 1e-2f)
    assertEquals(1f, kotlin.math.abs(session.nodeTransform(0)!!.rotation[1]), 1e-2f)

    // Click 3 -> wraps to state 0 (red + 0deg Y)
    session.dispatchSelect(1)
    advance(0.5)
    assertEquals(1f, session.materialColor(0)!![0], 1e-2f)
    assertEquals(0f, kotlin.math.abs(session.nodeTransform(0)!!.rotation[1]), 1e-2f)

    // Cross-node visibility toggle
    session.dispatchSelect(2)
    assertFalse(session.isNodeVisible(0))
    session.dispatchSelect(2)
    assertTrue(session.isNodeVisible(0))

    // Hover in / out highlight
    session.dispatchHover(1, true)
    advance(0.3)
    assertEquals(1.2f, session.nodeTransform(1)!!.scale[0], 1e-2f)
    session.dispatchHover(1, false)
    advance(0.3)
    assertEquals(1.0f, session.nodeTransform(1)!!.scale[0], 1e-2f)
  }
}
