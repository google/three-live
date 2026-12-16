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
