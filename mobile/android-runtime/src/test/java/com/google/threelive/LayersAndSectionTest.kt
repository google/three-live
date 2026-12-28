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
 * Phase P2 cross-platform parity tests for [LayersController] (`three-live/layers`) and
 * [SectionController] (`three-live/section`) on Android.
 */
class LayersAndSectionTest {

  private val multiLayerGltf =
    """
    {
      "nodes": [
        {"name": "Floor 1", "children": [1, 2]},
        {"name": "Wall_A", "mesh": 0},
        {"name": "Door_A", "mesh": 0, "extras": {"layer": "Doors"}},
        {"name": "Floor 2", "children": [4]},
        {"name": "Wall_B", "mesh": 0},
        {"name": "__internal_helper", "mesh": 0},
        {"name": "Roof", "mesh": 0, "extras": {"xr": {"layer": "Roofing"}}}
      ],
      "meshes": [{"primitives": []}]
    }
    """
      .trimIndent()

  @Test
  fun layersDiscoveryVisibilitySoloAndDispose() {
    val session = XRLiveRuntimeSession(multiLayerGltf)
    val layers = LayersController(session)

    // Discovery: explicit extras.layer > ancestor group > node name; __internal skipped.
    val initial = layers.getLayers()
    assertEquals(listOf("Floor 1", "Doors", "Floor 2", "Roofing"), initial.map { it.name })
    assertEquals(listOf(1, 1, 1, 1), initial.map { it.meshCount })
    assertTrue(initial.all { it.visible })

    // Hide a single layer.
    var callbackCount = 0
    layers.onChange = { callbackCount += 1 }
    assertTrue(layers.setLayerVisible("Floor 1", false))
    assertFalse(layers.setLayerVisible("DoesNotExist", false))
    assertFalse(session.isNodeVisible(1))
    assertTrue(session.isNodeVisible(2))
    assertEquals(1, callbackCount)

    // Solo a layer hides all others.
    layers.soloLayer("Doors")
    assertEquals(
      listOf("Floor 1:false", "Doors:true", "Floor 2:false", "Roofing:false"),
      layers.getLayers().map { "${it.name}:${it.visible}" },
    )
    assertTrue(session.isNodeVisible(2))
    assertFalse(session.isNodeVisible(1))
    assertFalse(session.isNodeVisible(4))

    // Clear solo restores all layers.
    layers.soloLayer(null)
    assertTrue(layers.getLayers().all { it.visible })
    assertTrue(session.isNodeVisible(1))

    // Declarative hidden-layers & solo-layer attributes.
    layers.applyAttributes(hiddenLayers = "Floor 2, Roofing", soloLayer = null)
    assertFalse(session.isNodeVisible(4))
    assertFalse(session.isNodeVisible(6))
    assertTrue(session.isNodeVisible(1))

    // Dispose restores initial visibility.
    layers.dispose()
    assertTrue(session.isNodeVisible(4))
    assertTrue(session.isNodeVisible(6))
  }

  @Test
  fun sectionControllerOffsetsUnitsAndExplodedViewBridge() {
    val sec =
      SectionController(
        boundsMin = doubleArrayOf(0.0, 0.0, 0.0),
        boundsMax = doubleArrayOf(10.0, 4.0, 8.0),
      )
    var lastPlane: ExplodedView.SectionPlaneState? = null
    sec.onChange = { _, plane -> lastPlane = plane }

    // Normalized fraction on Y axis ([0..4] -> 0.5 == 2.0m).
    sec.setSectionPlane(SectionAxis.Y, "0.5")
    assertEquals(SectionAxis.Y, sec.getSectionPlane().axis)
    assertEquals(2.0, sec.getSectionPlane().offsetMeters, 1e-4)
    assertEquals(0.5, sec.getSectionPlane().normalized, 1e-4)
    assertEquals("y:2.0000", sec.getSectionPlane().sectionPlaneAttribute)
    assertEquals(true, lastPlane?.enabled)
    assertEquals(1.0, lastPlane!!.normal[1], 1e-6)

    // Physical unit strings: cm, mm, ft, in.
    sec.setSectionPlane(SectionAxis.Y, "120cm")
    assertEquals(1.2, sec.getSectionPlane().offsetMeters, 1e-4)
    assertEquals(0.3, sec.getSectionPlane().normalized, 1e-4)

    sec.setSectionPlane(SectionAxis.X, "2500mm")
    assertEquals(2.5, sec.getSectionPlane().offsetMeters, 1e-4)
    assertEquals(0.25, sec.getSectionPlane().normalized, 1e-4)

    sec.setSectionPlane(SectionAxis.NEG_Z, "10ft")
    assertEquals(3.048, sec.getSectionPlane().offsetMeters, 1e-3)
    assertEquals(-1.0, lastPlane!!.normal[2], 1e-6)

    // Declarative syncAttributes.
    sec.syncAttributes(sectionPlane = null, sectionAxis = "y", sectionOffset = "48in")
    assertEquals(1.2192, sec.getSectionPlane().offsetMeters, 1e-4)

    sec.syncAttributes(sectionPlane = "x:7.5", sectionAxis = null, sectionOffset = null)
    assertEquals(SectionAxis.X, sec.getSectionPlane().axis)
    assertEquals(7.5, sec.getSectionPlane().offsetMeters, 1e-4)

    // Clear disables clipping.
    sec.clearSectionPlane()
    assertEquals(SectionAxis.NONE, sec.getSectionPlane().axis)
    assertFalse(sec.currentPlaneState().enabled)

    // SectionCapMode & SectionCapColor sync parity.
    sec.syncAttributes(sectionPlane = "y:1.0", sectionCap = "solid", sectionCapColor = "#ff5500")
    assertEquals(SectionCapMode.SOLID, sec.getSectionPlane().capMode)
    assertEquals("solid", sec.getSectionPlane().sectionCapAttribute)
    assertEquals("#ff5500", sec.getSectionPlane().capColor)
    sec.setSectionCap(SectionCapMode.NONE)
    assertEquals(SectionCapMode.NONE, sec.getSectionPlane().capMode)
  }

  @Test
  fun sectionCapBuilderParityBatchedAndInstanced() {
    fun makeBox(cx: Float, cy: Float, cz: Float, sx: Float, sy: Float, sz: Float): Pair<FloatArray, IntArray> {
      val hx = sx * 0.5f; val hy = sy * 0.5f; val hz = sz * 0.5f
      val x0 = cx - hx; val x1 = cx + hx
      val y0 = cy - hy; val y1 = cy + hy
      val z0 = cz - hz; val z1 = cz + hz
      val pos = floatArrayOf(
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
        x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0,
        x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1,
        x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0,
        x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0,
        x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1,
      )
      val idx = IntArray(36)
      for (f in 0 until 6) {
        val b = f * 4
        idx[f * 6] = b; idx[f * 6 + 1] = b + 1; idx[f * 6 + 2] = b + 2
        idx[f * 6 + 3] = b; idx[f * 6 + 4] = b + 2; idx[f * 6 + 5] = b + 3
      }
      return pos to idx
    }

    fun capArea(g: SectionCapGeometry, n: DoubleArray): Double {
      var a = 0.0
      var t = 0
      while (t + 2 < g.indices.size) {
        val i = g.indices[t] * 3; val j = g.indices[t + 1] * 3; val k = g.indices[t + 2] * 3
        val ux = (g.positions[j] - g.positions[i]).toDouble()
        val uy = (g.positions[j + 1] - g.positions[i + 1]).toDouble()
        val uz = (g.positions[j + 2] - g.positions[i + 2]).toDouble()
        val vx = (g.positions[k] - g.positions[i]).toDouble()
        val vy = (g.positions[k + 1] - g.positions[i + 1]).toDouble()
        val vz = (g.positions[k + 2] - g.positions[i + 2]).toDouble()
        a += ((uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2]) * 0.5
        t += 3
      }
      return a
    }

    // 1. Batched touching boxes of different depths + attached open sheet tail.
    val (p1, i1) = makeBox(0f, 0.5f, 0.5f, 2f, 1f, 1f)
    val (p2, i2) = makeBox(0f, 0.5f, 1.5f, 4f, 1f, 1f)
    val tailP = floatArrayOf(-2f, 1f, 2f, 2f, 1f, 2f, 2f, 1f, 4f, -2f, 1f, 4f)
    val pos = FloatArray(p1.size + p2.size + tailP.size)
    System.arraycopy(p1, 0, pos, 0, p1.size)
    System.arraycopy(p2, 0, pos, p1.size, p2.size)
    System.arraycopy(tailP, 0, pos, p1.size + p2.size, tailP.size)
    val o2 = p1.size / 3
    val o3 = (p1.size + p2.size) / 3
    val idx = IntArray(i1.size + i2.size + 6)
    System.arraycopy(i1, 0, idx, 0, i1.size)
    for (k in i2.indices) idx[i1.size + k] = i2[k] + o2
    idx[i1.size + i2.size] = o3; idx[i1.size + i2.size + 1] = o3 + 1; idx[i1.size + i2.size + 2] = o3 + 2
    idx[i1.size + i2.size + 3] = o3; idx[i1.size + i2.size + 4] = o3 + 2; idx[i1.size + i2.size + 5] = o3 + 3

    val batched =
      SectionCapBuilder.buildSectionCaps(
        listOf(SectionCapSource(pos, idx)),
        SectionCapPlane(doubleArrayOf(1.0, 0.0, 0.0), 0.25),
      )
    assertEquals(1, batched.cappedMeshes)
    assertEquals(2.0, capArea(batched, doubleArrayOf(1.0, 0.0, 0.0)), 1e-3)

    // 2. Instanced boxes cap only intersecting instances on a uniform plane.
    val (bp, bi) = makeBox(0f, 0f, 0f, 1f, 1f, 1f)
    val insts =
      listOf(
        doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0),
        doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 5.0, 0.0, 1.0),
        doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 3.0, 0.0, 0.0, 1.0),
      )
    val instCap =
      SectionCapBuilder.buildSectionCaps(
        listOf(SectionCapSource(bp, bi, instanceMatrices = insts)),
        SectionCapPlane(doubleArrayOf(0.0, 1.0, 0.0), 0.1),
      )
    assertEquals(2, instCap.cappedMeshes)
    assertEquals(2.0, capArea(instCap, doubleArrayOf(0.0, 1.0, 0.0)), 1e-3)
    val y0 = instCap.positions[1]
    var p = 1
    while (p < instCap.positions.size) {
      assertEquals(y0, instCap.positions[p], 1e-5f)
      p += 3
    }
    assertEquals(null, SectionCapBuilder.chainSegments(listOf("a" to "b", "b" to "c")))
  }

  /**
   * P5b cross-platform parity: real Rust `three-live-cli convert --batch-static` glTF JSON
   * (pruned `{}` stubs at 0..3, preserved interactive DoorPivot/DoorLeaf at 4/5, and batched
   * static layers `Trim` at 6 and `Walls` at 7).
   */
  @Test
  fun batchedStaticGltfPreservesLayersAndInteractivity() {
    val batchedJson =
      """
      {
        "asset": {"version": "2.0", "generator": "ThreeLiveConvert"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [4, 6, 7]}],
        "nodes": [
          {}, {}, {}, {},
          {"name": "DoorPivot", "translation": [0, 0, -1], "children": [5]},
          {"name": "DoorLeaf", "mesh": 0, "translation": [0, 0.9, 0]},
          {"name": "Batch_Trim_mat1_0", "mesh": 1, "extras": {"layer": "Trim", "xr": {"layer": "Trim"}}},
          {"name": "Batch_Walls_mat0_0", "mesh": 2, "extras": {"layer": "Walls", "xr": {"layer": "Walls"}}}
        ],
        "meshes": [
          {"name": "DoorLeaf", "primitives": []},
          {"name": "Batch_Trim_mat1_0", "primitives": []},
          {"name": "Batch_Walls_mat0_0", "primitives": []}
        ],
        "extensions": {
          "KHR_interactivity": {
            "graph": 0,
            "graphs": [{
              "declarations": [
                {"op": "variable/get"}, {"op": "math/not"}, {"op": "variable/set"},
                {"op": "pointer/set"}, {"op": "pointer/onSelect"}
              ],
              "variables": [{"id": "__vis_4_0", "type": "bool", "value": true}],
              "events": [],
              "nodes": [
                {"declaration": 0, "configuration": {"variable": 0}},
                {"declaration": 1, "values": {"a": {"node": 0, "socket": "value"}}},
                {"declaration": 2, "configuration": {"variable": 0}, "values": {"value": {"node": 1, "socket": "value"}}, "flows": {"out": {"node": 3}}},
                {"declaration": 3, "configuration": {"pointer": "/nodes/4/extensions/KHR_node_visibility/visible"}, "values": {"value": {"node": 0, "socket": "value"}}},
                {"declaration": 4, "configuration": {"nodeIndex": 4}, "flows": {"out": {"node": 2}}}
              ]
            }]
          }
        }
      }
      """
        .trimIndent()
    val session = XRLiveRuntimeSession(batchedJson)
    val layers = LayersController(session)

    // Pruned `{}` stubs are ignored; batched static nodes retain exact explicit layers.
    val discovered = layers.getLayers()
    assertEquals(listOf("DoorPivot", "Trim", "Walls"), discovered.map { it.name })
    assertEquals(listOf(1, 1, 1), discovered.map { it.meshCount })

    assertTrue(layers.setLayerVisible("Walls", false))
    assertFalse(session.isNodeVisible(7))
    assertTrue(session.isNodeVisible(6))
    assertTrue(session.isNodeVisible(5))
    assertTrue(layers.setLayerVisible("Trim", false))
    assertFalse(session.isNodeVisible(6))

    // Preserved KHR_interactivity target on DoorPivot (node 4) fires when selecting DoorLeaf (5).
    assertTrue(session.interactivityEnabled)
    assertEquals(null, session.interactivityError)
    session.start()
    assertTrue(session.isVisible(4))
    session.dispatchSelect(5)
    assertFalse(session.isVisible(4))
    assertFalse(session.isEffectivelyVisible(5))
    session.dispatchSelect(5)
    assertTrue(session.isVisible(4))
  }
}
