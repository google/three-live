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
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Audit-2 (vm slice) parity tests for the Android `KHR_interactivity` VM: memoized value sockets,
 * shared caps that abort instead of substituting defaults, depth-first `flow/sequence`, spec
 * `event/onTick` / `math/quatFromAxisAngle` sockets, drift-free elapsed time, invalid graph index,
 * and the shared compiler-generated C8b golden (`testdata/golden/c8b_ontick.glb`).
 */
class InteractivityVmAudit2Test {

  private val pose = XRPose()

  private fun gltf(nodesJson: String, variables: String = "[]", graphIndex: String = "0"): String =
    """
    {
      "asset": {"version": "2.0"},
      "scenes": [{"nodes": [0]}],
      "nodes": [{"name": "m", "translation": [0, 42, 0]}],
      "extensions": {"KHR_interactivity": {"graph": $graphIndex, "graphs": [
        {"variables": $variables, "nodes": [$nodesJson]}
      ]}}
    }
    """
      .trimIndent()

  private fun y(s: XRLiveRuntimeSession): Float = s.nodeTransform(0)!!.translation[1]

  /** onTick -> `len` chained `+ 0.01` -> translation.y, then `variable/set` marker. */
  private fun chain(len: Int): String {
    val nodes = ArrayList<String>()
    nodes += """{"op": "event/onTick", "flows": {"out": {"node": ${len + 3}}}}"""
    nodes +=
      """{"op": "math/mul", "values": {"a": {"node": 0, "socket": "timeSinceStart"}, "b": {"value": 1}}}"""
    for (i in 0 until len) {
      nodes += """{"op": "math/add", "values": {"a": {"node": ${i + 1}}, "b": {"value": 0.01}}}"""
    }
    nodes +=
      """{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": ${len + 1}}, "c": {"value": 0}}}"""
    nodes +=
      """{"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
          "values": {"value": {"node": ${len + 2}}}}"""
    return nodes.joinToString(",\n")
  }

  @Test
  fun deepChainWithinCapIsExact() {
    val s = XRLiveRuntimeSession(gltf(chain(60)))
    repeat(60) { s.step(0.1, pose) }
    assertEquals(6.6f, y(s), 1e-4f)
    assertEquals(0, s.evalAbortCount)
  }

  @Test
  fun overDeepChainAbortsWithoutDefaultSubstitution() {
    val s = XRLiveRuntimeSession(gltf(chain(XRLiveRuntimeSession.MAX_EVAL_DEPTH + 10)))
    s.step(0.1, pose)
    assertEquals(42f, y(s), 0f)
    assertEquals(1, s.evalAbortCount)
  }

  @Test
  fun diamondGraphIsMemoizedAndExact() {
    val nodes = ArrayList<String>()
    nodes += """{"op": "event/onTick", "flows": {"out": {"node": 40}}}"""
    nodes += """{"op": "math/sin", "values": {"a": {"node": 0, "socket": "timeSinceStart"}}}"""
    nodes += """{"op": "math/mul", "values": {"a": {"node": 1}, "b": {"value": 0.5}}}"""
    var a = 2
    repeat(9) {
      val base = nodes.size
      nodes += """{"op": "math/mul", "values": {"a": {"node": $a}, "b": {"node": $a}}}"""
      nodes += """{"op": "math/mul", "values": {"a": {"node": $base}, "b": {"value": 0.5}}}"""
      nodes += """{"op": "math/mul", "values": {"a": {"node": $a}, "b": {"value": 0.5}}}"""
      nodes += """{"op": "math/add", "values": {"a": {"node": ${base + 1}}, "b": {"node": ${base + 2}}}}"""
      a = base + 3
    }
    nodes +=
      """{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": $a}, "c": {"value": 0}}}"""
    nodes +=
      """{"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
          "values": {"value": {"node": ${nodes.size - 1}}}}"""
    assertEquals(41, nodes.size)
    val s = XRLiveRuntimeSession(gltf(nodes.joinToString(",\n")))
    repeat(10) { s.step(0.1, pose) }
    var want = sin(1.0) * 0.5
    repeat(9) { want = want * want * 0.5 + want * 0.5 }
    assertEquals(want.toFloat(), y(s), 1e-6f)
    assertEquals(0, s.evalAbortCount)
  }

  @Test
  fun sequenceIsDepthFirst() {
    // onStart -> sequence{0: v=1 -> y = v*10, 1: v=2}; spec / Rust: y = 10 (was 20 breadth-first).
    val nodes =
      """
      {"op": "event/onStart", "flows": {"out": {"node": 1}}},
      {"op": "flow/sequence", "flows": {"0": {"node": 2}, "1": {"node": 7}}},
      {"op": "variable/set", "configuration": {"variable": 0}, "values": {"value": {"value": 1}},
       "flows": {"out": {"node": 6}}},
      {"op": "variable/get", "configuration": {"variable": 0}},
      {"op": "math/mul", "values": {"a": {"node": 3}, "b": {"value": 10}}},
      {"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": 4}, "c": {"value": 0}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
       "values": {"value": {"node": 5}}},
      {"op": "variable/set", "configuration": {"variable": 0}, "values": {"value": {"value": 2}}}
      """
    val s = XRLiveRuntimeSession(gltf(nodes, """[{"id": "v", "value": 0}]"""))
    s.start()
    assertEquals(10f, y(s), 1e-6f)
  }

  @Test
  fun specOnTickSocketsQuatInputsAndRealElapsed() {
    val nodes =
      """
      {"op": "event/onTick", "flows": {"out": {"node": 2}}},
      {"op": "math/combine3", "values": {"a": {"node": 0, "socket": "timeSinceStart"},
        "b": {"node": 0, "socket": "timeSinceLastTick"}, "c": {"node": 0, "socket": "elapsedTime"}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
       "values": {"value": {"node": 1}}, "flows": {"out": {"node": 4}}},
      {"op": "math/quatFromAxisAngle", "values": {"axis": {"value": [1, 0, 0]},
        "angle": {"value": ${Math.PI / 2}}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/rotation"},
       "values": {"value": {"node": 3}}}
      """
    val s = XRLiveRuntimeSession(gltf(nodes))
    s.step(1.0, pose) // a 1 s hitch
    val t = s.nodeTransform(0)!!.translation
    assertEquals(1.0f, t[0], 1e-6f) // real elapsed, no drift
    assertEquals(0.25f, t[1], 1e-6f) // clamped delta
    assertEquals(1.0f, t[2], 1e-6f) // legacy alias
    s.step(0.5, pose)
    assertEquals(1.5f, s.nodeTransform(0)!!.translation[0], 1e-6f)
    val q = s.nodeTransform(0)!!.rotation
    assertEquals(Math.sqrt(0.5).toFloat(), q[0], 1e-6f)
    assertEquals(Math.sqrt(0.5).toFloat(), q[3], 1e-6f)
  }

  @Test
  fun negativeGraphIndexMeansNoGraph() {
    val nodes =
      """
      {"op": "event/onStart", "flows": {"out": {"node": 1}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"},
       "values": {"value": {"value": [0, 1, 0]}}}
      """
    val s = XRLiveRuntimeSession(gltf(nodes, graphIndex = "-1"))
    assertFalse(s.interactivityEnabled)
    s.start()
    assertEquals(42f, y(s), 0f)
    val ok = XRLiveRuntimeSession(gltf(nodes, graphIndex = "0"))
    ok.start()
    assertEquals(1f, y(ok), 0f)
  }

  @Test
  fun compilerGoldenRunsPastTheBakeWindow() {
    val dir =
      listOfNotNull(
          System.getenv("THREE_LIVE_GOLDEN_DIR")?.let { java.io.File(it) },
          java.io.File("testdata/golden"),
          java.io.File("../../testdata/golden"),
        )
        .firstOrNull { java.io.File(it, "c8b_ontick.glb").isFile }
        ?: error("testdata/golden not found from ${java.io.File(".").absolutePath}")
    val glb = ByteBuffer.wrap(java.io.File(dir, "c8b_ontick.glb").readBytes())
    val index = GltfSceneIndex.fromGlb(glb.duplicate())!!
    val wheel = index.nodeNames.indexOf("wheel")
    val bob = index.nodeNames.indexOf("bob")
    assertTrue(wheel >= 0 && bob >= 0)
    val s = XRLiveRuntimeSession.fromGlb(glb.duplicate())
    assertTrue(s.hasOnTickInteractivity)
    assertTrue(s.isAnimationSupersededByInteractivity(0))
    s.start()
    repeat(60) { s.step(0.1, pose) } // t = 6 s (the fallback clip bakes 4 s)
    assertEquals(0, s.evalAbortCount)
    // q = qx(0.5) * qy(12) (Euler XYZ).
    val sx = sin(0.25)
    val cx = cos(0.25)
    val sy = sin(6.0)
    val cy = cos(6.0)
    val q = s.nodeTransform(wheel)!!.rotation
    val dot = abs(q[0] * sx * cy + q[1] * cx * sy + q[2] * sx * sy + q[3] * cx * cy)
    assertTrue("wheel quat dot $dot", dot > 0.999)
    assertEquals((1.0 + sin(12.0) * 0.25).toFloat(), s.nodeTransform(bob)!!.translation[1], 1e-4f)
  }

  // ---- Review follow-ups (VM-R-2 .. VM-R-5) ----------------------------------------------------

  /** Scene `group(children a, b)`, `other`; graph events `inG, outG, inAny, outAny`. */
  private fun multiNodeGltf(nodesJson: String): String =
    """
    {
      "asset": {"version": "2.0"},
      "scenes": [{"nodes": [0, 3]}],
      "nodes": [{"name": "group", "children": [1, 2]}, {"name": "a"}, {"name": "b"},
                {"name": "other"}],
      "extensions": {"KHR_interactivity": {"graphs": [
        {"events": [{"id": "inG"}, {"id": "outG"}, {"id": "inAny"}, {"id": "outAny"}],
         "nodes": [$nodesJson]}
      ]}}
    }
    """
      .trimIndent()

  private fun yOf(s: XRLiveRuntimeSession, i: Int): Float = s.nodeTransform(i)!!.translation[1]

  @Test
  fun stepCapKeepsTheFirstPendingOutputs() {
    // onStart -> for(0..2045){debug/log} -> sequence{0: a.y = 1, 1: b.y = 1}. After 2047 steps only
    // one slot is left: output 0 runs (Rust sim / Web order), output 1 is dropped.
    val nodes =
      """
      {"op": "event/onStart", "flows": {"out": {"node": 1}}},
      {"op": "flow/for", "values": {"startIndex": {"value": 0}, "endIndex": {"value": 2045}},
       "flows": {"body": {"node": 2}, "completed": {"node": 3}}},
      {"op": "debug/log"},
      {"op": "flow/sequence", "flows": {"0": {"node": 4}, "1": {"node": 5}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/1/translation"},
       "values": {"value": {"value": [0, 1, 0]}}},
      {"op": "pointer/set", "configuration": {"pointer": "/nodes/2/translation"},
       "values": {"value": {"value": [0, 1, 0]}}}
      """
    val s = XRLiveRuntimeSession(multiNodeGltf(nodes))
    s.start()
    assertEquals(1f, yOf(s, 1), 0f)
    assertEquals(0f, yOf(s, 2), 0f)
  }

  @Test
  fun abortedDoNHasNoSideEffects() {
    // onStart -> sequence{0: doN(n = over-deep chain), 1: y = doN.currentCount}.
    val len = XRLiveRuntimeSession.MAX_EVAL_DEPTH + 10
    val nodes = ArrayList<String>()
    nodes += """{"op": "event/onStart", "flows": {"out": {"node": 1}}}"""
    nodes += """{"op": "flow/sequence", "flows": {"0": {"node": 2}, "1": {"node": 5}}}"""
    nodes += """{"op": "flow/doN", "values": {"n": {"node": ${6 + len - 1}}}}"""
    nodes +=
      """{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": 2, "socket": "currentCount"}, "c": {"value": 0}}}"""
    nodes += """{"op": "debug/log"}"""
    nodes +=
      """{"op": "pointer/set", "configuration": {"pointer": "/nodes/0/translation"}, "values": {"value": {"node": 3}}}"""
    nodes += """{"op": "math/add", "values": {"a": {"value": 0}, "b": {"value": 1}}}"""
    for (i in 1 until len) {
      nodes += """{"op": "math/add", "values": {"a": {"node": ${6 + i - 1}}, "b": {"value": 0}}}"""
    }
    val s = XRLiveRuntimeSession(gltf(nodes.joinToString(",\n")))
    s.start()
    assertEquals(1, s.evalAbortCount)
    assertEquals(0f, y(s), 0f) // currentCount was never written
  }

  @Test
  fun evaluationBudgetResetsPerTrigger() {
    // Two select triggers on node 0, each ~6060 evaluations (60 flow nodes x 101-node chain):
    // both must run (a shared per-dispatch budget would abort the second at 10000).
    val nodes = ArrayList<String>()
    nodes += """{"op": "math/add", "values": {"a": {"value": 0}, "b": {"value": 1}}}"""
    for (i in 1..100) {
      nodes += """{"op": "math/add", "values": {"a": {"node": ${i - 1}}, "b": {"value": 0}}}"""
    }
    for (k in 0 until 2) {
      val base = nodes.size
      nodes += """{"op": "pointer/onSelect", "configuration": {"nodeIndex": 0}, "flows": {"out": {"node": ${base + 1}}}}"""
      nodes +=
        """{"op": "flow/for", "values": {"startIndex": {"value": 0}, "endIndex": {"value": 60}},
            "flows": {"body": {"node": ${base + 2}}, "completed": {"node": ${base + 4}}}}"""
      nodes +=
        """{"op": "pointer/set", "configuration": {"pointer": "/nodes/3/translation"},
            "values": {"value": {"node": ${base + 3}}}}"""
      nodes +=
        """{"op": "math/combine3", "values": {"a": {"value": 0}, "b": {"node": 100}, "c": {"value": 0}}}"""
      nodes +=
        """{"op": "pointer/set", "configuration": {"pointer": "/nodes/${k + 1}/translation"},
            "values": {"value": {"value": [0, 1, 0]}}}"""
    }
    val s = XRLiveRuntimeSession(multiNodeGltf(nodes.joinToString(",\n")))
    s.dispatchSelect(0)
    assertEquals(0, s.evalAbortCount)
    assertEquals(1f, yOf(s, 1), 0f)
    assertEquals(1f, yOf(s, 2), 0f)
  }

  @Test
  fun hoverTracksPerTriggerInsideState() {
    val nodes =
      """
      {"op": "pointer/onHoverIn", "configuration": {"nodeIndex": 0}, "flows": {"out": {"node": 4}}},
      {"op": "pointer/onHoverOut", "configuration": {"nodeIndex": 0}, "flows": {"out": {"node": 5}}},
      {"op": "pointer/onHoverIn", "flows": {"out": {"node": 6}}},
      {"op": "pointer/onHoverOut", "flows": {"out": {"node": 7}}},
      {"op": "event/send", "configuration": {"event": 0}},
      {"op": "event/send", "configuration": {"event": 1}},
      {"op": "event/send", "configuration": {"event": 2}},
      {"op": "event/send", "configuration": {"event": 3}}
      """
    val s = XRLiveRuntimeSession(multiNodeGltf(nodes))
    assertTrue(s.hasHoverTriggers)
    val events = ArrayList<String>()
    s.listener =
      object : XRLiveRuntimeSession.Listener {
        override fun onInteractivityEvent(eventId: String, payloadJson: String) {
          events.add(eventId)
        }
      }
    s.setHoveredNode(1)
    assertEquals(listOf("inG", "inAny"), events)
    events.clear()
    s.setHoveredNode(2) // a -> b: still inside the group
    assertEquals(listOf("outAny", "inAny"), events)
    events.clear()
    s.setHoveredNode(2)
    assertTrue(events.isEmpty())
    s.setHoveredNode(3) // leaves the group
    assertEquals(listOf("outG", "outAny", "inAny"), events)
    events.clear()
    s.setHoveredNode(-1)
    assertEquals(listOf("outAny"), events)
    assertFalse(XRLiveRuntimeSession(gltf("""{"op": "event/onStart"}""")).hasHoverTriggers)
  }
}
