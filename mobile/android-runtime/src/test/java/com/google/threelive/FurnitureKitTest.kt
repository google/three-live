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
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Cross-platform parity tests for `kit-furniture` (`THREE.Furniture`) and its pluggable Layer 4
 * semantic domain pack ([SemanticDomainTypePacks.furniture]) on Android.
 */
class FurnitureKitTest {

  private fun parse(json: String): Map<String, Any?> =
    requireNotNull(MiniJson.parseObjectOrNull(json)) { "Invalid JSON: $json" }

  private fun loadFurnitureParityGltf(): String {
    val stream =
      requireNotNull(javaClass.classLoader?.getResourceAsStream("furniture_kit_parity.gltf.json")) {
        "Missing furniture_kit_parity.gltf.json test resource"
      }
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  @Test
  fun compiledFurnitureFixtureLoadsAllNodesAndMetadata() {
    val gltfJson = loadFurnitureParityGltf()
    val session = XRLiveRuntimeSession(gltfJson)
    session.start()

    for (name in listOf(
      "FurnSofa", "FurnChaise", "FurnBed", "FurnNightstand", "FurnDining",
      "FurnDesk", "FurnStool", "FurnCredenza", "FurnRug", "FurnLamp", "FurnPlanter",
    )) {
      assertTrue("Missing compiled furniture node $name", session.nodeIndexOf(name) >= 0)
    }

    assertTrue("Expected EXT_mesh_gpu_instancing in compiled furniture fixture", gltfJson.contains("EXT_mesh_gpu_instancing"))
    assertTrue("Expected furniture/sofa asset hook in compiled furniture fixture", gltfJson.contains("furniture/sofa"))
    assertTrue("Expected furniture/bed asset hook in compiled furniture fixture", gltfJson.contains("furniture/bed"))
    assertTrue("Expected clearance metadata in compiled furniture fixture", gltfJson.contains("clearance"))
    assertTrue("Expected KHR_interactivity for credenza/nightstand/lamp rigs", gltfJson.contains("KHR_interactivity"))
  }

  @Test
  fun furnitureSemanticPackRegistersValidatesAndEmitsScript() {
    val doc = SemanticSceneDocument("android_furniture_doc", domainPacks = SemanticDomainTypePacks.all)
    val listRes = parse(doc.call("""{"op":"listTypes"}"""))
    assertEquals(true, listRes["ok"])
    val types = (MiniJson.asList(listRes["result"]) ?: emptyList()).map { it.toString() }.toSet()
    val expectedTypes = listOf(
      "furniture.sofa", "furniture.loungeChair", "furniture.bed", "furniture.nightstand",
      "furniture.table", "furniture.chair", "furniture.desk", "furniture.stool",
      "furniture.credenza", "furniture.rug", "furniture.lamp", "furniture.planter",
    )
    for (t in expectedTypes) {
      assertTrue("Missing semantic type $t", types.contains(t))
    }

    val applyRes = parse(
      doc.call(
        """
        {
          "op": "apply",
          "baseRevision": 0,
          "ops": [
            {"op": "addNode", "node": {"id": "sofa1", "type": "furniture.sofa", "props": {"seats": 3, "detail": "low"}}},
            {"op": "addNode", "node": {"id": "lounge1", "type": "furniture.loungeChair", "props": {"type": "accent", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "bed1", "type": "furniture.bed", "props": {"size": "queen", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "ns1", "type": "furniture.nightstand", "props": {"storage": "two-drawer", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "table1", "type": "furniture.table", "props": {"topShape": "oval", "base": "pedestal", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "chair1", "type": "furniture.chair", "props": {"base": "tapered-leg", "back": "crest", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "desk1", "type": "furniture.desk", "props": {"base": "panel", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "stool1", "type": "furniture.stool", "props": {"base": "pedestal", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "credenza1", "type": "furniture.credenza", "props": {"bays": 3, "detail": "low"}}},
            {"op": "addNode", "node": {"id": "rug1", "type": "furniture.rug", "props": {"width": 2.4, "depth": 1.7, "detail": "low"}}},
            {"op": "addNode", "node": {"id": "lamp1", "type": "furniture.lamp", "props": {"mount": "table", "detail": "low"}}},
            {"op": "addNode", "node": {"id": "planter1", "type": "furniture.planter", "props": {"plant": "shrub", "detail": "low"}}}
          ]
        }
        """.trimIndent()
      )
    )
    assertEquals(true, applyRes["ok"])

    val script = doc.toScript()
    assertTrue("Expected SofaGeometry in script", script.contains("THREE.Furniture.SofaGeometry"))
    assertTrue("Expected BedGeometry in script", script.contains("THREE.Furniture.BedGeometry"))
    assertTrue("Expected createPlanter in script", script.contains("THREE.Furniture.createPlanter"))

    // Reject invalid sofa shape enum cleanly
    val badRes = parse(
      doc.call(
        """{"op":"apply","baseRevision":1,"ops":[{"op":"addNode","node":{"id":"bad","type":"furniture.sofa","props":{"shape":"circular"}}}]}"""
      )
    )
    assertEquals(false, badRes["ok"])
  }
}
